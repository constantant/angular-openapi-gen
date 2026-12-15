// A minimal panel over the protocol: enough to switch a site on, turn situations from a pack on and off, see the
// runtime and drive it. It is the test bed of the extension shell; the v2 panels replace it. Modes:
//   inside DevTools               → follows the inspected tab
//   panel.html?tabId=N[&origin=…] → follows tab N from a normal tab (the e2e tests use this)
//   panel.html?loopback=NAME      → no extension: a BroadcastChannel to a page of the same origin
import type { MockBehavior, RuleSnapshot, RuntimeSnapshot } from '@constantant/openapi-resource-mocks/runtime';
import type { RuntimeCommand } from '@angular-openapi-gen/devtools-protocol';
import { packOperations, suggestBaseUrls, type Pack, type Situation } from '@angular-openapi-gen/devtools-core';
import { sitePattern, type PacksState, type SiteState } from '../shared/shell-messages';
import { extensionConnection, loopbackConnection, type PanelConnection } from './connection';

const params = new URLSearchParams(location.search);
const loopback = params.get('loopback');
const inDevTools = typeof chrome !== 'undefined' && !!chrome.devtools?.inspectedWindow;
const tabId = inDevTools ? chrome.devtools.inspectedWindow.tabId : Number(params.get('tabId'));

const connection: PanelConnection = loopback ? loopbackConnection(loopback) : extensionConnection(tabId);
const { client, shell } = connection;

let site: SiteState | undefined;
let origin: string | undefined;
let pageAttached = loopback !== null;
let lastError = '';
let packs: PacksState | undefined;

// ── Elements ────────────────────────────────────────────────────────────────────────────────────────────────────
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const statusEl = $('status');
const siteEl = $('site');
const siteButton = $<HTMLButtonElement>('site-toggle');
const errorEl = $('error');
const rulesEl = $('rules');
const observedEl = $('observed');
const snapshotEl = $('snapshot');
const valueInput = $<HTMLTextAreaElement>('value');
const packsSection = $('packs-section');
const packsEl = $('packs');
const packsEmpty = $('packs-empty');
const problemsEl = $('problems');
const packUrl = $<HTMLInputElement>('pack-url');
const packFile = $<HTMLInputElement>('pack-file');
const situationFilter = $<HTMLInputElement>('situation-filter');

function element(tag: string, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElement {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

function button(label: string, action: string, onClick: () => void): HTMLButtonElement {
  const el = element('button', { type: 'button', 'data-action': action }, label) as HTMLButtonElement;
  el.addEventListener('click', onClick);
  return el;
}

/** The value typed in the panel, as JSON. */
function typedValue(): unknown {
  return JSON.parse(valueInput.value || 'null');
}

function run(command: RuntimeCommand | (() => RuntimeCommand)): void {
  let resolved: RuntimeCommand;
  try {
    resolved = typeof command === 'function' ? command() : command;
  } catch (error) {
    showError(error);
    return;
  }
  client.command(resolved).then(() => showError(''), showError);
}

function showError(error: unknown): void {
  lastError = error instanceof Error ? error.message : String(error ?? '');
  render();
}

function behaviorLabel(rule: RuleSnapshot): string {
  if (rule.dynamic) return 'dynamic';
  const behavior = rule.behavior as Record<string, unknown> | undefined;
  if (!behavior) return 'real API';
  const kind = ['value', 'error', 'loading', 'networkError', 'timeout', 'break', 'passthrough', 'cases', 'sequence'].find((k) => k in behavior);
  return kind ?? 'custom';
}

// ── Rendering ───────────────────────────────────────────────────────────────────────────────────────────────────
function renderRule(rule: RuleSnapshot): HTMLElement {
  /** A button that sets the endpoint's behavior; without one, it responds with the typed value. */
  const set = (behavior: MockBehavior | undefined, action: string, label: string): HTMLButtonElement =>
    button(label, action, () => run(() => ({ type: 'set-behavior', key: rule.key, behavior: behavior ?? { value: typedValue() } })));

  const held = element('ul', { class: 'held' });
  for (const request of rule.held) {
    held.append(
      element(
        'li',
        { 'data-request-id': request.requestId },
        `held ${request.requestId} ${JSON.stringify(request.args)} `,
        button('Answer', 'answer', () => run(() => ({ type: 'answer-held', requestId: request.requestId, behavior: { value: typedValue() } }))),
        button('Continue', 'continue', () => run({ type: 'answer-held', requestId: request.requestId, behavior: { passthrough: true } })),
        button('Fail', 'fail-held', () => run({ type: 'answer-held', requestId: request.requestId, behavior: { error: { message: 'Failed from the panel' }, status: 500 } })),
      ),
    );
  }

  return element(
    'li',
    { 'data-key': rule.key, 'data-status': rule.state.status },
    element('div', { class: 'rule-head' },
      element('strong', {}, rule.key), ' ',
      element('code', {}, `${rule.rule.method.toUpperCase()} ${rule.rule.baseUrl}${rule.rule.path}`), ' ',
      element('span', { class: 'pill', 'data-field': 'behavior' }, behaviorLabel(rule)), ' ',
      element('span', { class: 'pill', 'data-field': 'status' }, rule.state.status), ' ',
      element('span', { class: 'pill' }, `${rule.state.requestCount} req`), ' ',
      element('span', { class: 'pill' }, rule.source),
      rule.catchMode ? element('span', { class: 'pill catch' }, 'catch') : '',
    ),
    element('div', { class: 'actions' },
      set(undefined, 'respond', 'Respond with value'),
      set({ error: { message: 'Failed from the panel' }, status: 500 }, 'fail', 'Fail 500'),
      set({ networkError: true }, 'network-error', 'Network error'),
      set({ timeout: true }, 'timeout', 'Timeout'),
      set({ break: true }, 'break', 'Break'),
      button('Real API', 'reset', () => run({ type: 'set-behavior', key: rule.key })),
      button(rule.catchMode ? 'Catch off' : 'Catch on', 'catch', () => run({ type: 'set-catch-mode', key: rule.key, enabled: !rule.catchMode })),
      rule.source === 'tool' ? button('Remove', 'remove', () => run({ type: 'unregister', key: rule.key })) : '',
    ),
    held,
  );
}

function renderObserved(snapshot: RuntimeSnapshot): void {
  observedEl.replaceChildren();
  for (const request of snapshot.observed || []) {
    observedEl.append(
      element(
        'li',
        { 'data-url': request.url },
        element('code', {}, `${request.method} ${request.url}`), ' ',
        button('Mock this', 'mock-this', () => {
          const url = new URL(request.url);
          run({
            type: 'register',
            endpoint: {
              key: `${request.method} ${url.pathname}`,
              rule: { method: request.method, baseUrl: url.origin, path: url.pathname },
            },
          });
        }),
      ),
    );
  }
}

// ── Packs and situations ────────────────────────────────────────────────────────────────────────────────────────
function renderSituation(pack: Pack, situation: Situation, on: boolean): HTMLElement {
  const box = element('input', { type: 'checkbox', 'data-situation': situation.id }) as HTMLInputElement;
  box.checked = on;
  box.addEventListener('change', () => {
    if (!origin || !shell) return;
    shell.request({ type: 'set-situation', origin, packId: pack.id, situationId: situation.id, enabled: box.checked });
  });
  return element(
    'label',
    { class: 'situation', title: situation.description ?? '' },
    box,
    element('span', {}, situation.title),
    situation.description ? element('small', {}, situation.description) : '',
  );
}

function renderPack(pack: Pack, state: PacksState): HTMLElement {
  const active = new Set(state.setup.active.filter((a) => a.packId === pack.id).map((a) => a.situationId));
  const resolved = state.bases[pack.id];
  const manual = state.setup.bases?.[pack.id];

  const baseInput = element('input', {
    type: 'text',
    'data-testid': 'base',
    placeholder: resolved?.base ?? 'Where is this API on the site? e.g. https://api.example.com/v1',
  }) as HTMLInputElement;
  baseInput.value = manual ?? '';
  const saveBase = (base: string): void => {
    if (origin && shell) shell.request({ type: 'set-base', origin, packId: pack.id, base });
  };
  const source = manual ? 'set by hand' : resolved ? `from "${resolved.environment}"` : 'not known for this site';

  const filter = situationFilter.value.trim().toLowerCase();
  const groups = new Map<string, Situation[]>();
  for (const situation of pack.situations) {
    if (filter && !`${situation.title} ${situation.group ?? ''}`.toLowerCase().includes(filter)) continue;
    const group = situation.group ?? 'Other';
    groups.set(group, [...(groups.get(group) ?? []), situation]);
  }

  return element(
    'article',
    { 'data-pack': pack.id },
    element(
      'header',
      {},
      element('strong', {}, pack.name),
      element('span', { class: 'pill' }, `${active.size} of ${pack.situations.length} on`),
      button('Remove', 'remove-pack', () => origin && shell?.request({ type: 'remove-pack', origin, packId: pack.id })),
    ),
    pack.description ? element('p', {}, pack.description) : '',
    element(
      'div',
      { class: 'base' },
      element('span', {}, 'API at'),
      baseInput,
      button('Save', 'set-base', () => saveBase(baseInput.value)),
      element('small', { 'data-field': 'base-source' }, `${resolved?.base ?? ''} (${source})`),
      element('span', { class: 'suggestions', 'data-suggestions': pack.id }),
    ),
    ...[...groups].map(([group, situations]) => {
      const on = situations.filter((s) => active.has(s.id)).length;
      const details = element(
        'details',
        { 'data-group': group },
        element('summary', {}, `${group}${on ? ` (${on} on)` : ''}`),
        ...situations.map((situation) => renderSituation(pack, situation, active.has(situation.id))),
      ) as HTMLDetailsElement;
      details.open = on > 0 || filter !== '' || groups.size === 1;
      return details;
    }),
  );
}

function renderPacks(): void {
  packsSection.hidden = !shell || !origin || !sitePattern(origin);
  const state = packs;
  packsEmpty.hidden = !!state && state.packs.length > 0;
  problemsEl.replaceChildren(...(state?.problems ?? []).map((problem) => element('li', {}, problem)));
  packsEl.replaceChildren(...(state?.packs ?? []).map((pack) => renderPack(pack, state as PacksState)));
  renderSuggestions(client.snapshot());
}

/** Base URLs the page's own requests point to, for packs whose API location the site does not know yet. */
function renderSuggestions(snapshot: RuntimeSnapshot | undefined): void {
  for (const pack of packs?.packs ?? []) {
    const holder = packsEl.querySelector<HTMLElement>(`[data-suggestions="${CSS.escape(pack.id)}"]`);
    if (!holder) continue;
    const current = packs?.bases[pack.id]?.base;
    const suggestions = suggestBaseUrls(packOperations(pack), snapshot?.observed || []).filter((s) => s.baseUrl !== current);
    const key = suggestions.map((s) => s.baseUrl).join(' ');
    if (holder.dataset['key'] === key) continue;
    holder.dataset['key'] = key;
    holder.replaceChildren(
      ...suggestions.map((s) =>
        button(`Use ${s.baseUrl} (${s.operations} seen)`, 'use-base', () => {
          if (origin && shell) shell.request({ type: 'set-base', origin, packId: pack.id, base: s.baseUrl });
        }),
      ),
    );
  }
}

async function loadPack(read: () => Promise<string>, from: string): Promise<void> {
  if (!origin || !shell) return;
  try {
    const text = await read();
    let pack: unknown;
    try {
      pack = JSON.parse(text);
    } catch {
      throw new Error(`${from} is not a JSON file.`);
    }
    shell.request({ type: 'add-pack', origin, pack });
    showError('');
  } catch (error) {
    showError(error);
  }
}

$('pack-load').addEventListener('click', () => {
  const url = packUrl.value.trim();
  if (!url) return;
  void loadPack(async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ${url}: ${response.status}`);
    return response.text();
  }, url);
});
packFile.addEventListener('change', () => {
  const file = packFile.files?.[0];
  if (file) void loadPack(() => file.text(), file.name);
  packFile.value = '';
});
situationFilter.addEventListener('input', renderPacks);
$('all-off').addEventListener('click', () => {
  if (origin && shell) shell.request({ type: 'all-off', origin });
});

function render(): void {
  const snapshot = client.snapshot();
  statusEl.textContent = `runtime: ${client.status()}${pageAttached ? '' : ' (no page connected)'}`;
  statusEl.dataset['status'] = client.status();

  if (loopback) {
    siteEl.textContent = `loopback: ${loopback}`;
    siteButton.hidden = true;
  } else if (!origin || !sitePattern(origin)) {
    siteEl.textContent = origin ? `${origin}: the extension cannot run here` : 'site: …';
    siteButton.hidden = true;
  } else {
    siteEl.textContent = `${origin}: ${site?.enabled ? 'on' : 'off'}`;
    siteEl.dataset['enabled'] = String(!!site?.enabled);
    siteButton.hidden = !site;
    siteButton.textContent = site?.enabled ? 'Turn off on this site' : 'Allow on this site';
  }

  errorEl.textContent = lastError;
  rulesEl.replaceChildren(...(snapshot?.rules ?? []).map(renderRule));
  if (snapshot) renderObserved(snapshot);
  snapshotEl.textContent = snapshot ? JSON.stringify(snapshot, null, 2) : '';
  renderSuggestions(snapshot);
}

client.subscribe(render);

// ── Site on / off ───────────────────────────────────────────────────────────────────────────────────────────────
siteButton.addEventListener('click', async () => {
  if (!shell || !origin || !site) return;
  if (site.enabled) {
    shell.request({ type: 'disable-site', origin });
    return;
  }
  // The browser asks the user, naming the site; it needs this click (a user gesture in an extension page).
  const granted = await chrome.permissions.request({ origins: [site.pattern] }).catch(() => false);
  if (!granted) {
    showError(`Not allowed on ${site.pattern}.`);
    return;
  }
  shell.request({ type: 'enable-site', origin });
});

shell?.onNotice((notice) => {
  if (notice.type === 'site') site = notice.site;
  else if (notice.type === 'page-attached') pageAttached = true;
  else if (notice.type === 'page-detached') pageAttached = false;
  else if (notice.type === 'error') lastError = notice.message;
  else if (notice.type === 'packs') {
    packs = notice.packs;
    renderPacks();
  }
  render();
});

/** Finds the origin of the followed tab, then asks the service worker how the site stands. */
function refreshSite(): void {
  if (!shell) return;
  const ask = (found: string | undefined): void => {
    origin = found;
    if (origin && sitePattern(origin)) {
      shell.request({ type: 'get-site', origin });
      shell.request({ type: 'get-packs', origin });
    }
    renderPacks();
    render();
  };
  if (inDevTools) {
    chrome.devtools.inspectedWindow.eval<string>('location.origin', (...[result]) => ask(result));
  } else if (params.get('origin')) {
    ask(params.get('origin') ?? undefined);
  } else {
    // The URL of a tab is only visible with a host permission for it.
    chrome.tabs.get(tabId).then((tab) => ask(tab.url ? new URL(tab.url).origin : undefined), () => ask(undefined));
  }
}

if (inDevTools) chrome.devtools.network.onNavigated.addListener(refreshSite);
refreshSite();
renderPacks();
render();
