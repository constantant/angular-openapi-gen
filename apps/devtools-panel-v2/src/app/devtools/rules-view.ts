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
  endpointsFromRules,
  parseCurl,
  humanize,
  operationFor,
  responseKeyFor,
  responseSchemaFor,
  sampleValue,
  toPack,
  toPlaywrightSpec,
  toVitestSnippet,
  type EdgeCase,
  type IndexedOperation,
  type RequestTarget,
} from '@angular-openapi-gen/devtools-core';
import { AiGenerate } from '../ai/ai-generate';
import { CONTRACT_STORE } from '../contract-store';
import { ValueEditor } from '../editor/value-editor';
import { BROWSER, PANEL_CONTEXT } from '../panel-context';
import { RUNTIME_STORE } from '../runtime-store';
import { SAVE_FILE, fileName } from '../save-file';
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
  imports: [ValueEditor, AiGenerate],
  templateUrl: './rules-view.html',
  styleUrl: './rules-view.less',
})
export class RulesView {
  protected readonly S = S;
  protected readonly METHODS = METHODS;
  protected readonly runtime = inject(RUNTIME_STORE);
  private readonly site = inject(SITE_STORE);
  private readonly contract = inject(CONTRACT_STORE);
  private readonly browser = inject(BROWSER);
  private readonly tabId = inject(PANEL_CONTEXT).tabId;
  private readonly save = inject(SAVE_FILE);
  /** Whether the "From the spec" list is open, and what it is filtered by. */
  protected readonly showSpec = signal(false);
  protected readonly specFilter = signal('');
  /** Every operation of the site's packs and specs, to start an answer from. */
  protected readonly specOperations = computed(() => {
    const packs = this.site.packs()?.packs ?? [];
    const words = this.specFilter()
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return this.contract
      .index()
      .map((op) => {
        const pack = packs.find((p) => p.id === op.packId);
        const summary =
          pack?.operations?.[op.operationId]?.summary ??
          humanize(op.operationId);
        return {
          op,
          summary,
          pack: pack?.name ?? op.packId,
          hasSchema: !!pack?.operations?.[op.operationId],
          text: `${op.method} ${op.path} ${op.operationId} ${summary} ${op.tag ?? ''}`.toLowerCase(),
        };
      })
      .filter((item) => words.every((word) => item.text.includes(word)))
      .sort(
        (a, b) =>
          a.pack.localeCompare(b.pack) ||
          a.op.path.localeCompare(b.op.path) ||
          a.op.method.localeCompare(b.op.method),
      );
  });
  protected readonly contractIndexEmpty = computed(
    () => this.contract.index().length === 0,
  );
  /** Whether the "Add from cURL" form is open, and what is typed in it. */
  protected readonly showCurl = signal(false);
  protected readonly curl = signal('');
  /** What the last export left out, and the file it wrote. */
  protected readonly exported = signal<
    { file: string; skipped: string[] } | undefined
  >(undefined);
  protected readonly exportable = computed(
    () => endpointsFromRules(this.runtime.rules()).output.length > 0,
  );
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
    const rule = this.selected();
    return rule
      ? responseSchemaFor(
          this.site.packs()?.packs ?? [],
          rule.key,
          this.status() || undefined,
          this.target(rule),
        )
      : undefined;
  });
  /** The statuses the spec documents for the selected rule's operation, for the status field. */
  protected readonly statuses = computed(() => {
    const rule = this.selected();
    const operation = rule
      ? operationFor(
          this.site.packs()?.packs ?? [],
          rule.key,
          this.target(rule),
        )
      : undefined;
    return Object.keys(operation?.responses ?? {}).filter((code) =>
      /^\d{3}$/.test(code),
    );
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

  /** Where a rule's requests go, to find its operation when no pack rule has its key. */
  private target(rule: RuleSnapshot): RequestTarget {
    return {
      index: this.contract.index(),
      method: rule.rule.method === '*' ? 'GET' : rule.rule.method,
      url: rule.rule.baseUrl + rule.rule.path,
    };
  }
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

  /**
   * Starts an answer for an operation of a pack or spec: its rule (the app's own, or a new one answered by the real
   * API until an answer is set here) is shown with an example made from the spec, ready to change and send.
   */
  protected async fromSpec(op: IndexedOperation): Promise<void> {
    const rules = this.runtime.rules();
    let key =
      op.key && rules.some((r) => r.key === op.key) ? op.key : undefined;
    if (!key) {
      key = op.key ?? `${op.method} ${new URL(op.base).host}${op.path}`;
      const registered = await this.runtime
        .run({
          type: 'register',
          endpoint: {
            key,
            rule: { method: op.method, baseUrl: op.base, path: op.path },
          },
        })
        .then(() => true)
        .catch(() => false);
      if (!registered) return;
    }
    this.showSpec.set(false);
    this.specFilter.set('');
    this.selectedKey.set(key);
    const rule = this.selected();
    const behavior = rule?.behavior;
    if (behavior && ('value' in behavior || 'error' in behavior)) return; // it answers already: keep that
    const operation = operationFor(this.site.packs()?.packs ?? [], key, {
      index: [op],
      method: op.method,
      url: op.base + op.path,
    });
    const code = operation ? responseKeyFor(operation.responses) : undefined;
    if (!operation || !code) return;
    // Read both first, so the new rule's starting values are in place before they are replaced.
    this.value();
    this.status();
    this.value.set(sampleValue(operation.responses[code], operation.pack));
    if (/^\d{3}$/.test(code) && code !== '200') this.status.set(Number(code));
  }

  /** A rule for the request of a cURL command, answered by the real API until an answer is set here. */
  protected async addFromCurl(): Promise<void> {
    let request: ReturnType<typeof parseCurl>;
    try {
      request = parseCurl(this.curl());
    } catch (error) {
      this.runtime.error.set(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    const url = new URL(request.url);
    const key = `${request.method} ${url.host}${url.pathname}`;
    await this.runtime
      .run({
        type: 'register',
        endpoint: {
          key,
          rule: {
            method: request.method,
            baseUrl: url.origin,
            path: url.pathname,
          },
        },
      })
      .then(() => {
        this.curl.set('');
        this.showCurl.set(false);
        this.selectedKey.set(key);
      })
      .catch(() => undefined);
  }

  /** Writes what the page is answered with now as a Playwright test, a component test or a pack. */
  protected async export(
    kind: 'playwright' | 'vitest' | 'pack',
  ): Promise<void> {
    const { output: endpoints, skipped: notWritable } = endpointsFromRules(
      this.runtime.rules(),
    );
    const pageUrl =
      (await this.browser.tabUrl(this.tabId)) ?? this.site.origin() ?? '';
    let path = pageUrl;
    try {
      path = new URL(pageUrl).pathname;
    } catch {
      // keep it
    }
    const title = `${path} as mocked`;
    const name = fileName(path === '/' ? 'home' : path, 'page');
    let file: string;
    let content: string;
    let skipped: string[];
    if (kind === 'playwright') {
      const result = toPlaywrightSpec(endpoints, {
        title,
        pageUrl,
        createdAt: new Date(),
      });
      [file, content, skipped] = [
        `${name}.spec.ts`,
        result.output,
        result.skipped,
      ];
    } else if (kind === 'vitest') {
      const result = toVitestSnippet(endpoints);
      [file, content, skipped] = [
        `${name}.mocks.ts`,
        result.output,
        result.skipped,
      ];
    } else {
      const result = toPack(endpoints, { name: `Exported: ${path}`, title });
      [file, content, skipped] = [
        `${name}.pack.json`,
        JSON.stringify(result.output, null, 2),
        result.skipped,
      ];
    }
    this.save(
      file,
      content,
      kind === 'pack' ? 'application/json' : 'text/plain',
    );
    this.exported.set({ file, skipped: [...notWritable, ...skipped] });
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
