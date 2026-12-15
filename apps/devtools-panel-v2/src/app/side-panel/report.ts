import { Component, computed, inject, signal } from '@angular/core';
import {
  buildReplay,
  replayMarkdown,
  summarizeRedactions,
  toHar,
  type PageError,
  type Replay,
} from '@angular-openapi-gen/devtools-core';
import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { BROWSER, PANEL_CONNECTION, PANEL_CONTEXT } from '../panel-context';
import { SAVE_FILE, fileName } from '../save-file';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

/** What was collected from the page when the report was opened. */
interface Collected {
  url: string;
  title?: string;
  traffic: readonly TrafficEntry[];
  errors: PageError[];
  screenshot?: string;
}

/**
 * Report: collects the page's state (what is mocked, the traffic log, the page's errors, a screenshot), takes
 * secrets and personal data out, shows what will be saved and what was taken out, and saves a replay file (or a HAR
 * file, or a Markdown summary). Nothing leaves the computer.
 */
@Component({
  selector: 'app-report',
  templateUrl: './report.html',
  styleUrl: './report.less',
})
export class Report {
  protected readonly S = S;
  private readonly store = inject(SITE_STORE);
  private readonly browser = inject(BROWSER);
  private readonly connection = inject(PANEL_CONNECTION);
  private readonly tabId = inject(PANEL_CONTEXT).tabId;
  private readonly save = inject(SAVE_FILE);

  protected readonly open = signal(false);
  protected readonly collected = signal<Collected | undefined>(undefined);
  protected readonly title = signal('');
  protected readonly note = signal('');
  protected readonly withScreenshot = signal(true);
  protected readonly saved = signal('');

  /** The replay as it will be saved; rebuilt as the title, note and screenshot choice change. */
  protected readonly replay = computed<Replay | undefined>(() => {
    const page = this.collected();
    const packs = this.store.packs();
    if (!page || !packs) return undefined;
    const bases: Record<string, string> = {};
    for (const [id, resolved] of Object.entries(packs.bases)) {
      if (resolved) bases[id] = resolved.base;
    }
    return buildReplay({
      title: this.title() || page.title || 'Report',
      note: this.note(),
      page: {
        url: page.url,
        ...(page.title ? { title: page.title } : {}),
        userAgent: navigator.userAgent,
      },
      packs: packs.packs,
      setup: packs.setup,
      bases,
      traffic: page.traffic,
      errors: page.errors,
      ...(page.screenshot && this.withScreenshot()
        ? { screenshot: page.screenshot }
        : {}),
    });
  });

  protected readonly redactions = computed(() =>
    summarizeRedactions(this.replay()?.redactions ?? []),
  );

  protected readonly situationsOn = computed(() => {
    const replay = this.replay();
    if (!replay) return 0;
    return replay.setup.active.length + (replay.setup.preview ? 1 : 0);
  });

  protected async start(): Promise<void> {
    this.open.set(true);
    this.saved.set('');
    this.collected.set(undefined);
    const [url, title, errors, screenshot] = await Promise.all([
      this.browser.tabUrl(this.tabId),
      this.browser.tabTitle(this.tabId),
      this.browser.pageErrors(this.tabId),
      this.browser.captureTab(this.tabId),
    ]);
    this.title.set(title ?? '');
    this.collected.set({
      url: url ?? this.store.origin() ?? '',
      ...(title ? { title } : {}),
      traffic: this.connection.client.snapshot()?.traffic || [],
      errors,
      ...(screenshot ? { screenshot } : {}),
    });
  }

  protected cancel(): void {
    this.open.set(false);
    this.collected.set(undefined);
  }

  protected saveReplay(): void {
    const replay = this.replay();
    if (!replay) return;
    this.write(
      `${fileName(replay.title)}.oarm-replay.json`,
      JSON.stringify(replay, null, 2),
      'application/json',
    );
  }

  protected saveHar(): void {
    const replay = this.replay();
    if (!replay) return;
    this.write(
      `${fileName(replay.title)}.har`,
      JSON.stringify(
        toHar(replay.traffic, replay.page, new Date(replay.createdAt)),
        null,
        2,
      ),
      'application/json',
    );
  }

  protected saveSummary(): void {
    const replay = this.replay();
    if (!replay) return;
    this.write(
      `${fileName(replay.title)}.md`,
      replayMarkdown(replay),
      'text/markdown',
    );
  }

  private write(name: string, content: string, type: string): void {
    this.save(name, content, type);
    this.saved.set(S.reportSaved(name));
  }
}
