import {
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { KeyValuePipe } from '@angular/common';
import { ScrollingModule } from '@angular/cdk/scrolling';
import type {
  MockBehavior,
  TrafficEntry,
  TrafficOutcome,
} from '@constantant/openapi-resource-mocks/runtime';
import {
  mockValueFor,
  responseSchemaFor,
  valueDiff,
} from '@angular-openapi-gen/devtools-core';
import { CONTRACT_STORE } from '../contract-store';
import { AiGenerate } from '../ai/ai-generate';
import { ValueEditor } from '../editor/value-editor';
import { RUNTIME_STORE } from '../runtime-store';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';
import {
  answerLike,
  formatJson,
  mockCommands,
  shortUrl,
  startingValue,
} from './mocking';

type OutcomeFilter = 'all' | 'mocked' | 'real' | 'held' | 'failed';

const FILTERS: Record<OutcomeFilter, (outcome: TrafficOutcome) => boolean> = {
  all: () => true,
  mocked: (o) => o === 'mocked' || o === 'refused',
  real: (o) => o === 'real',
  held: (o) => o === 'held',
  failed: (o) => o === 'network-error' || o === 'aborted',
};

/**
 * Every request of the page, like the Network panel: what answered it (a mock, the real API, nobody yet), with an
 * inspector, one-click "Mock this", "Break" and "Fail", and the editor for a request that is waiting for an answer.
 */
@Component({
  selector: 'app-traffic-view',
  imports: [ScrollingModule, KeyValuePipe, ValueEditor, AiGenerate],
  templateUrl: './traffic-view.html',
  styleUrl: './traffic-view.less',
})
export class TrafficView {
  protected readonly S = S;
  protected readonly runtime = inject(RUNTIME_STORE);
  private readonly site = inject(SITE_STORE);
  protected readonly contract = inject(CONTRACT_STORE);
  /** A rule was made or changed for a request: the panel can show it. */
  readonly ruleChanged = output<string>();

  protected readonly filter = signal('');
  protected readonly outcome = signal<OutcomeFilter>('all');
  /** Requests up to this one are hidden ("Clear"). */
  private readonly clearedUpTo = signal(0);
  protected readonly selectedId = signal<string | undefined>(undefined);

  protected readonly rows = computed(() => {
    const text = this.filter().trim().toLowerCase();
    const keep = FILTERS[this.outcome()];
    const from = this.clearedUpTo();
    return this.runtime
      .traffic()
      .filter((entry) => numberOf(entry) > from && keep(entry.outcome))
      .filter(
        (entry) =>
          !text ||
          `${entry.method} ${entry.url} ${entry.key ?? ''}`
            .toLowerCase()
            .includes(text),
      );
  });

  protected readonly selected = computed(() =>
    this.runtime.traffic().find((entry) => entry.id === this.selectedId()),
  );
  /** The selected real answer against its spec, and against what the pack mocks it with. */
  protected readonly selectedDrift = computed(() => {
    const entry = this.selected();
    return entry ? this.contract.drifts().get(entry.id) : undefined;
  });
  protected readonly selectedDiff = computed(() => {
    const entry = this.selected();
    const drift = this.selectedDrift();
    if (
      !entry ||
      !drift ||
      entry.status === undefined ||
      !entry.response ||
      !('value' in entry.response)
    )
      return undefined;
    const mock = mockValueFor(
      this.site.packs()?.packs ?? [],
      drift.packId,
      drift.operationId,
      entry.status,
    );
    return mock
      ? {
          situation: mock.situation,
          differences: valueDiff(entry.response.value, mock.value),
        }
      : undefined;
  });
  protected readonly selectedRule = computed(() => {
    const key = this.selected()?.key;
    return key
      ? this.runtime.rules().find((rule) => rule.key === key)
      : undefined;
  });

  // The answer typed for a held request, prefilled from what is known about it.
  protected readonly answerStatus = linkedSignal(
    () => (this.selectedId(), 200),
  );
  protected readonly answerDelay = linkedSignal(() => (this.selectedId(), 0));
  protected readonly answerBody = linkedSignal<string | undefined, unknown>({
    source: () => this.selectedId(),
    // Every update of the traffic makes a new entry object: keep what was typed for the same request.
    computation: (id, previous) =>
      previous && previous.source === id
        ? previous.value
        : startingValue(this.selected(), this.selectedRule()),
  });
  protected readonly answerError = signal('');
  /** The response schema from a pack, for the status typed (an error status gets the error schema). */
  protected readonly answerSchema = computed(() => {
    const entry = this.selected();
    return entry
      ? responseSchemaFor(
          this.site.packs()?.packs ?? [],
          entry.key,
          Number(this.answerStatus()) || undefined,
          {
            index: this.contract.index(),
            method: entry.method,
            url: entry.url,
          },
        )
      : undefined;
  });

  constructor() {
    // A request starts waiting and nothing is selected: show it.
    effect(() => {
      const held = this.runtime.held();
      if (held.length > 0 && !this.selected()) this.selectedId.set(held[0].id);
    });
  }

  protected readonly short = (url: string): string =>
    shortUrl(url, this.site.origin());
  protected readonly label = (outcome: TrafficOutcome): string =>
    S.outcome[outcome];
  protected readonly json = formatJson;

  /** Shows a request in the inspector (its ✕ closes it). */
  protected select(entry: TrafficEntry): void {
    this.selectedId.set(entry.id);
  }

  protected clear(): void {
    const all = this.runtime.traffic();
    this.clearedUpTo.set(all.length ? numberOf(all[all.length - 1]) : 0);
    this.selectedId.set(undefined);
  }

  protected setOutcome(value: string): void {
    this.outcome.set(value as OutcomeFilter);
  }

  /** "Mock this", "Break" and "Fail": a rule for the request (or the one it matched) answers like this from now on. */
  protected async mock(
    entry: TrafficEntry,
    kind: 'like' | 'break' | 'fail',
  ): Promise<void> {
    const behavior: MockBehavior =
      kind === 'like'
        ? answerLike(entry)
        : kind === 'break'
          ? { break: true }
          : { error: { message: S.failedFromPanel }, status: 500 };
    const { key, command } = mockCommands(entry, behavior);
    await this.runtime.run(command).catch(() => undefined);
    this.ruleChanged.emit(key);
  }

  /** Answers the selected held request. */
  protected async answer(
    entry: TrafficEntry,
    kind: 'continue' | 'respond' | 'fail' | 'drop',
  ): Promise<void> {
    if (!entry.heldId) return;
    let behavior: MockBehavior;
    if (kind === 'continue') behavior = { passthrough: true };
    else if (kind === 'drop') behavior = { networkError: true };
    else {
      if (this.answerError()) return; // the editor says why
      const parsed = { value: this.answerBody() };
      const delay = Math.max(0, Number(this.answerDelay()) || 0);
      const status =
        Number(this.answerStatus()) || (kind === 'fail' ? 500 : 200);
      behavior =
        kind === 'fail'
          ? {
              error: parsed.value,
              status: status < 400 ? 500 : status,
              ...(delay ? { delay } : {}),
            }
          : { value: parsed.value, status, ...(delay ? { delay } : {}) };
    }
    await this.runtime
      .run({ type: 'answer-held', requestId: entry.heldId, behavior })
      .catch(() => undefined);
  }

  protected readonly trackId = (_: number, entry: TrafficEntry): string =>
    entry.id;
}

/** `t-12` → 12. */
function numberOf(entry: TrafficEntry): number {
  return Number(entry.id.slice(2)) || 0;
}
