import { Component, inject, input, output, signal } from '@angular/core';
import type { Pack, SchemaRef } from '@angular-openapi-gen/devtools-core';
import { S } from '../strings';
import { AI_GENERATOR } from './ai-generator';
import { AI_SETTINGS, type AiProviderId } from './ai-settings';
import { chromeAvailability } from './providers';

/**
 * "Describe an answer, get one": the words and the endpoint's response schema go to the model chosen in the
 * settings (Claude with the user's key, Chrome's built-in model, or a local Ollama); the reply is checked against
 * the schema and repaired up to twice. The value being edited is shared only when "Use the current answer as an
 * example" is ticked.
 */
@Component({
  selector: 'app-ai-generate',
  templateUrl: './ai-generate.html',
  styleUrl: './ai-generate.less',
})
export class AiGenerate {
  protected readonly S = S;
  protected readonly settings = inject(AI_SETTINGS);
  private readonly generator = inject(AI_GENERATOR);

  /** The response schema from a pack, with the pack whose components its `$ref`s point into. */
  readonly schema = input<SchemaRef | undefined>();
  /** The value being edited, sent only when the user ticks the box. */
  readonly example = input<unknown>();
  /** `GET /pet/findByStatus`: context for the model. */
  readonly operation = input<string>();
  readonly generated = output<unknown>();

  protected readonly prompt = signal('');
  protected readonly useExample = signal(false);
  protected readonly busy = signal(false);
  protected readonly attempt = signal(0);
  protected readonly error = signal('');
  protected readonly problems = signal<string[]>([]);
  protected readonly chrome = signal('');
  private controller?: AbortController;

  protected async generate(): Promise<void> {
    const schema = this.schema();
    if (!schema || this.busy()) return;
    this.controller = new AbortController();
    this.busy.set(true);
    this.error.set('');
    this.problems.set([]);
    try {
      const example = this.example();
      const result = await this.generator.generate({
        schema: schema.schema,
        components: (schema.root as Pack | undefined)?.components,
        prompt: this.prompt(),
        ...(this.useExample() && example !== undefined ? { example } : {}),
        ...(this.operation() ? { operation: this.operation() } : {}),
        signal: this.controller.signal,
        onAttempt: (n) => this.attempt.set(n),
      });
      this.problems.set(result.problems);
      this.generated.emit(result.value);
    } catch (error) {
      if (
        (error as Error).name !== 'AbortError' &&
        !this.controller.signal.aborted
      )
        this.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      this.busy.set(false);
      this.controller = undefined;
    }
  }

  protected cancel(): void {
    this.controller?.abort();
  }

  protected setProvider(provider: AiProviderId): void {
    this.settings.update({ provider });
    if (provider === 'chrome')
      void chromeAvailability().then((state) => this.chrome.set(state));
  }
}
