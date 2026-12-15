import {
  Component,
  InjectionToken,
  computed,
  effect,
  input,
  linkedSignal,
  model,
  inject,
  signal,
} from '@angular/core';
import type { SchemaRef } from '@angular-openapi-gen/devtools-core';
import { S } from '../strings';
import { FormNode } from './form-node';

/** Form or JSON, remembered across editors while the panel is open: who picks JSON once wants it everywhere. */
export const EDITOR_MODE = new InjectionToken('EDITOR_MODE', {
  providedIn: 'root',
  factory: () => signal<'form' | 'json'>('form'),
});

/**
 * Edits a response body: a form made from its schema (or from the value itself when there is no spec), or the JSON
 * as text. `value` always holds the last valid value; while the JSON text does not parse, `error` says why.
 */
@Component({
  selector: 'app-value-editor',
  imports: [FormNode],
  templateUrl: './value-editor.html',
  styleUrl: './value-editor.less',
})
export class ValueEditor {
  protected readonly S = S;
  protected readonly mode = inject(EDITOR_MODE);
  readonly value = model<unknown>(null);
  /** Why the JSON text is not a value; `''` when it is. */
  readonly error = model('');
  readonly schema = input<SchemaRef | undefined>();
  /** `data-testid` of the JSON text area; the tabs get `<testId>-form` / `<testId>-json`. */
  readonly testId = input('value');
  readonly rows = input(10);

  /** The JSON text as typed; follows the value when the form (or the parent) changes it. */
  protected readonly text = linkedSignal(() => format(this.value()));
  protected readonly hasSchema = computed(() => this.schema() !== undefined);

  constructor() {
    // A value set from outside (another rule, an edge case) replaces any text that did not parse.
    effect(() => {
      this.value();
      this.error.set('');
    });
  }

  protected typed(text: string): void {
    this.text.set(text);
    if (!text.trim()) {
      this.error.set('');
      this.setQuietly(null);
      return;
    }
    try {
      const parsed = JSON.parse(text);
      this.error.set('');
      this.setQuietly(parsed);
    } catch (error) {
      this.error.set(
        S.notJsonValue(error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /** Sets the value from the text without reformatting the text being typed. */
  private setQuietly(value: unknown): void {
    const text = this.text();
    this.value.set(value);
    this.text.set(text);
  }
}

function format(value: unknown): string {
  if (value === undefined) return '';
  return JSON.stringify(value, null, 2);
}
