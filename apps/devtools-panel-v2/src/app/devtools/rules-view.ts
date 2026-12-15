import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  model,
  signal,
} from '@angular/core';
import type {
  MockBehaviorOrCases,
  RuleSnapshot,
} from '@constantant/openapi-resource-mocks/runtime';
import {
  edgeCases,
  responseSchemaFor,
  type EdgeCase,
} from '@angular-openapi-gen/devtools-core';
import { ValueEditor } from '../editor/value-editor';
import { RUNTIME_STORE } from '../runtime-store';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';
import { behaviorLabel, shortUrl } from './mocking';

const METHODS = ['*', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * The page's rules: what each endpoint answers, set from the app, a pack or here. Pick one to change its answer
 * (respond, fail, network error, timeout, break, real API) or turn catch mode on; add a breakpoint for a URL pattern.
 */
@Component({
  selector: 'app-rules-view',
  imports: [ValueEditor],
  templateUrl: './rules-view.html',
  styleUrl: './rules-view.less',
})
export class RulesView {
  protected readonly S = S;
  protected readonly METHODS = METHODS;
  protected readonly runtime = inject(RUNTIME_STORE);
  private readonly site = inject(SITE_STORE);
  /** The rule shown in the editor, by key (the panel selects one after "Mock this"). */
  readonly selectedKey = model<string | undefined>(undefined);
  /** Whether the "Add a breakpoint" form is open. */
  readonly adding = input(false);

  protected readonly selected = computed(() =>
    this.runtime.rules().find((rule) => rule.key === this.selectedKey()),
  );

  protected readonly value = linkedSignal<string | undefined, unknown>({
    source: () => this.selectedKey(),
    // Every update of the rule makes a new object: keep what was typed for the same rule.
    computation: (key, previous) =>
      previous && previous.source === key
        ? previous.value
        : startOf(this.selected()),
  });
  protected readonly status = linkedSignal(
    () => (this.selectedKey(), undefined as number | undefined),
  );
  protected readonly delay = linkedSignal(() => (this.selectedKey(), 0));
  protected readonly valueError = signal('');
  /** The response schema from a pack, when the rule is a pack's endpoint (a failure gets the error schema). */
  protected readonly schema = computed(() => {
    const key = this.selectedKey();
    return key
      ? responseSchemaFor(
          this.site.packs()?.packs ?? [],
          key,
          this.status() || undefined,
        )
      : undefined;
  });
  protected readonly showCases = signal(false);
  /** Variants of the value being edited: open the list to see them. */
  protected readonly cases = computed<EdgeCase[]>(() =>
    this.showCases()
      ? edgeCases(this.value(), this.schema()?.schema, this.schema()?.root)
      : [],
  );

  protected readonly breakMethod = signal('*');
  protected readonly breakUrl = signal('');
  protected readonly showAdd = linkedSignal(() => this.adding());

  protected readonly label = behaviorLabel;
  protected readonly where = (rule: RuleSnapshot): string =>
    `${rule.rule.method.toUpperCase()} ${shortUrl(rule.rule.baseUrl + rule.rule.path, this.site.origin())}`;

  /** Shows a rule in the editor (its ✕ closes it). */
  protected select(rule: RuleSnapshot): void {
    this.selectedKey.set(rule.key);
  }

  protected async set(
    rule: RuleSnapshot,
    kind: 'respond' | 'fail' | 'network-error' | 'timeout' | 'break' | 'real',
  ): Promise<void> {
    let behavior: MockBehaviorOrCases | undefined;
    const delay = Math.max(0, Number(this.delay()) || 0);
    const timing = delay ? { delay } : {};
    if (kind === 'respond' || kind === 'fail') {
      if (this.valueError()) return; // the editor says why
      const parsed = { value: this.value() };
      const status = Number(this.status()) || undefined;
      behavior =
        kind === 'respond'
          ? { value: parsed.value, ...(status ? { status } : {}), ...timing }
          : {
              error: parsed.value,
              status: status && status >= 400 ? status : 500,
              ...timing,
            };
    } else if (kind === 'network-error')
      behavior = { networkError: true, ...timing };
    else if (kind === 'timeout') behavior = { timeout: true };
    else if (kind === 'break') behavior = { break: true };
    else behavior = undefined; // what it was registered with; a rule added here has none: the real API
    await this.runtime
      .run({
        type: 'set-behavior',
        key: rule.key,
        ...(behavior ? { behavior } : {}),
      })
      .catch(() => undefined);
  }

  /** One click: the rule answers with the variant from now on (the editor shows it). */
  protected async applyCase(
    rule: RuleSnapshot,
    variant: EdgeCase,
  ): Promise<void> {
    this.value.set(variant.value);
    await this.set(rule, 'respond');
  }

  protected async toggleCatch(rule: RuleSnapshot): Promise<void> {
    await this.runtime
      .run({ type: 'set-catch-mode', key: rule.key, enabled: !rule.catchMode })
      .catch(() => undefined);
  }

  protected async remove(rule: RuleSnapshot): Promise<void> {
    await this.runtime
      .run({ type: 'unregister', key: rule.key })
      .catch(() => undefined);
    if (this.selectedKey() === rule.key) this.selectedKey.set(undefined);
  }

  /** A rule that holds every request to a URL pattern (`*` one path segment, `**` any number). */
  protected async addBreakpoint(): Promise<void> {
    let url: URL;
    try {
      url = new URL(this.breakUrl().trim());
    } catch {
      this.runtime.error.set(S.badUrl);
      return;
    }
    const method = this.breakMethod();
    const key = `${method === '*' ? 'ANY' : method} ${url.host}${url.pathname}`;
    await this.runtime
      .run({
        type: 'register',
        endpoint: {
          key,
          rule: { method, baseUrl: url.origin, path: url.pathname },
          behavior: { break: true },
        },
      })
      .then(() => {
        this.breakUrl.set('');
        this.showAdd.set(false);
        this.selectedKey.set(key);
      })
      .catch(() => undefined);
  }
}

/** What to start editing a rule's answer from: what it answers now, else the last real response it saw. */
function startOf(rule: RuleSnapshot | undefined): unknown {
  const behavior = rule?.behavior;
  if (behavior && 'value' in behavior) return behavior.value;
  if (behavior && 'error' in behavior) return behavior.error;
  return rule?.state.value ?? null;
}
