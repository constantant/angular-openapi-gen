import { Component, inject, input, output, signal } from '@angular/core';
import {
  isV1Scenario,
  v1ScenarioToPack,
} from '@angular-openapi-gen/devtools-core';
import { readPack, type ReadPackResult } from '../read-pack';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

/** Beside `app/app.html` in the extension (see scripts/build.mjs). */
export const DEMO_PACK = '../demo/petstore.pack.json';

/**
 * Loads a pack from a link or a file and hands it to the service worker, which checks it. An OpenAPI spec (JSON or
 * YAML; OpenAPI 3 or Swagger 2.0) is made into a pack first, and a scenario file of version 1 too.
 */
@Component({
  selector: 'app-add-pack',
  template: `
    <form class="row" (submit)="$event.preventDefault(); loadUrl()">
      <label class="visually-hidden" for="pack-url">{{ S.packUrl }}</label>
      <input
        id="pack-url"
        type="url"
        data-testid="pack-url"
        [placeholder]="S.packUrlPlaceholder"
        [value]="url()"
        (input)="url.set($any($event.target).value)"
      />
      <button
        type="submit"
        data-testid="pack-load"
        [disabled]="!url().trim() || loading()"
      >
        {{ S.load }}
      </button>
    </form>
    <div class="row">
      <label class="button">
        {{ S.chooseFile }}
        <input
          type="file"
          accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
          data-testid="pack-file"
          [disabled]="loading()"
          (change)="loadFile($event)"
        />
      </label>
      @if (loading()) {
        <span class="muted" role="status" data-testid="pack-reading">{{
          S.reading
        }}</span>
      }
      @if (cancellable()) {
        <button type="button" class="quiet" (click)="done.emit()">
          {{ S.cancel }}
        </button>
      }
    </div>
    @if (offerDemo()) {
      <div class="demo" data-testid="demo-pack">
        <p class="muted">{{ S.demoText }}</p>
        <div class="row">
          <button
            type="button"
            data-testid="add-demo"
            [disabled]="loading()"
            (click)="addDemo()"
          >
            {{ S.addDemo }}
          </button>
          <a [href]="S.demoSite" target="_blank" rel="noopener">{{
            S.demoSiteLabel
          }}</a>
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 8px;
    }
    .row {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .demo {
      display: grid;
      gap: 4px;
      padding-top: 8px;
      border-top: 1px solid var(--line);
    }
    .demo p {
      margin: 0;
    }
    input[type='url'] {
      flex: 1;
      min-width: 0;
    }
    input[type='file'] {
      position: absolute;
      width: 1px;
      height: 1px;
      opacity: 0;
    }
    label.button:focus-within {
      outline: 2px solid var(--focus);
      outline-offset: 2px;
    }
  `,
})
export class AddPack {
  protected readonly S = S;
  private readonly store = inject(SITE_STORE);
  readonly cancellable = input(false);
  /** A pack was handed over, or the user cancelled. */
  readonly done = output<void>();
  protected readonly url = signal('');
  protected readonly loading = signal(false);

  protected async loadUrl(): Promise<void> {
    const url = this.url().trim();
    if (!url) return;
    this.loading.set(true);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(S.loadFailed(url, response.status));
      if (await this.hand(await response.text(), url)) this.url.set('');
    } catch (error) {
      this.store.showError(error);
    } finally {
      this.loading.set(false);
    }
  }

  /** The Petstore demo pack shipped with the extension (offered when the site has no pack yet). */
  readonly offerDemo = input(false);

  protected async addDemo(): Promise<void> {
    this.loading.set(true);
    try {
      const response = await fetch(DEMO_PACK);
      if (!response.ok)
        throw new Error(S.loadFailed(DEMO_PACK, response.status));
      this.store.addPack(await response.json());
      this.done.emit();
    } catch (error) {
      this.store.showError(error);
    } finally {
      this.loading.set(false);
    }
  }

  protected async loadFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) await this.hand(await file.text(), file.name);
  }

  private async hand(text: string, from: string): Promise<boolean> {
    this.loading.set(true);
    let read: ReadPackResult;
    try {
      read = await readPack(text, /^https?:/.test(from) ? from : undefined);
    } catch (error) {
      this.store.showError(error);
      return false;
    } finally {
      this.loading.set(false);
    }
    if (!read.ok) {
      this.store.showError(
        read.reason === 'spec' ? read.message : S.notJson(from),
      );
      return false;
    }
    const pack = read.value;
    if (isV1Scenario(pack)) {
      // A scenario file from version 1: its keys are found in the site's packs.
      const state = this.store.packs();
      const bases: Record<string, string | undefined> = {};
      for (const [id, resolved] of Object.entries(state?.bases ?? {}))
        bases[id] = resolved?.base;
      const converted = v1ScenarioToPack(pack, state?.packs ?? [], bases);
      if (converted.pack.situations[0].rules.length === 0) {
        this.store.showError(S.v1ScenarioEmpty(converted.skipped));
        return false;
      }
      this.store.addPack(converted.pack);
      if (converted.skipped.length > 0)
        this.store.showError(S.v1ScenarioSkipped(converted.skipped));
      this.done.emit();
      return true;
    }
    this.store.addPack(pack);
    this.done.emit();
    return true;
  }
}
