import { Component, computed, inject, output, signal } from '@angular/core';
import {
  REPLAY_PACK_ID,
  harToReplay,
  parseReplay,
  replayPageUrl,
  type Replay,
} from '@angular-openapi-gen/devtools-core';
import { BROWSER, PANEL_CONTEXT } from '../panel-context';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

/**
 * Opens a replay file (from a report) or a HAR file (a browser's Network panel) on the site: the service worker
 * turns it into the replay pack and switches its situations on. Offers to open the page that was reported.
 */
@Component({
  selector: 'app-open-replay',
  template: `
    <label class="button" [title]="S.openReplayHint">
      {{ S.openReplay }}
      <input
        type="file"
        accept=".json,.har,application/json"
        data-testid="replay-file"
        (change)="load($event)"
      />
    </label>
    @if (opened(); as replay) {
      <p role="status" data-testid="replay-opened">
        {{ S.replayOpened(replay.title) }}
      </p>
      @if (reportedPage(); as url) {
        <button type="button" data-testid="replay-goto" (click)="goTo(url)">
          {{ S.goToReportedPage }}
        </button>
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 6px;
      justify-items: start;
    }
    p {
      margin: 0;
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
export class OpenReplay {
  protected readonly S = S;
  private readonly store = inject(SITE_STORE);
  private readonly browser = inject(BROWSER);
  private readonly tabId = inject(PANEL_CONTEXT).tabId;
  /** The replay pack's id, once it was handed over: the side panel shows that pack. */
  readonly openedPack = output<string>();
  protected readonly opened = signal<Replay | undefined>(undefined);
  private readonly tabUrl = signal<string | undefined>(undefined);

  /** The reported page on this site, unless the tab already shows it. */
  protected readonly reportedPage = computed(() => {
    const replay = this.opened();
    const origin = this.store.origin();
    if (!replay || !origin) return undefined;
    const url = replayPageUrl(replay, origin);
    return url === this.tabUrl() ? undefined : url;
  });

  protected async load(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    let replay: Replay;
    try {
      const json: unknown = JSON.parse(await file.text());
      replay =
        json && typeof json === 'object' && 'log' in json
          ? harToReplay(json, file.name.replace(/\.(har|json)$/i, ''))
          : parseReplay(json);
    } catch (error) {
      this.store.showError(
        S.notAReplay(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    this.tabUrl.set(await this.browser.tabUrl(this.tabId));
    this.store.openReplay(replay);
    this.opened.set(replay);
    this.openedPack.emit(REPLAY_PACK_ID);
  }

  protected async goTo(url: string): Promise<void> {
    await this.browser.navigate(this.tabId, url);
    this.tabUrl.set(url);
  }
}
