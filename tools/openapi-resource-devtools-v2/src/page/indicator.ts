import type { MockRuntime, RuleSnapshot } from '@constantant/openapi-resource-mocks/runtime';

/** Set by the build: `open` in the e2e variant, so tests can reach the indicator; `closed` otherwise. */
declare const OARM_SHADOW_MODE: ShadowRootMode;

/** Whether a rule answers requests instead of letting them through to the real API. */
export function isMocking(rule: RuleSnapshot): boolean {
  if (rule.catchMode || rule.dynamic) return true;
  const behavior = rule.behavior;
  return !!behavior && !('passthrough' in behavior);
}

export function indicatorText(situations: readonly string[], mockedEndpoints: number, chaos = false): string | undefined {
  const mocked =
    situations.length > 0
      ? `Mocked: ${situations.length} ${situations.length === 1 ? 'situation' : 'situations'}`
      : mockedEndpoints > 0
        ? `Mocked: ${mockedEndpoints} ${mockedEndpoints === 1 ? 'endpoint' : 'endpoints'}`
        : undefined;
  if (!chaos) return mocked;
  return mocked ? `${mocked} · chaos` : 'Chaos on';
}

const STYLE = `
:host { all: initial; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; }
:host([hidden]) { display: none; }
.pill { display: flex; align-items: center; gap: 8px; padding: 4px 6px 4px 10px; border-radius: 999px;
  font: 12px/1.4 system-ui, sans-serif; color: #fff; background: #b3261e; box-shadow: 0 2px 8px rgb(0 0 0 / 30%); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #fff; flex: none; }
button { all: unset; cursor: pointer; padding: 2px 8px; border-radius: 999px; background: rgb(255 255 255 / 20%); }
button:hover, button:focus-visible { background: rgb(255 255 255 / 35%); }
button:focus-visible { outline: 2px solid #fff; }
.pill.collapsed { padding: 6px; cursor: pointer; }
.pill.collapsed > :not(.dot) { display: none; }
.pill.demo.collapsed { padding: 4px; opacity: 0.6; box-shadow: none; }
.pill.demo.collapsed .dot { width: 6px; height: 6px; }
[hidden] { display: none !important; }
`;

/**
 * The "Mocked" pill on the page: what is mocked in plain words, and one click to turn it all off. It sits in a
 * shadow root so the page's styles do not reach it, and it is only there while something is mocked.
 */
export interface Indicator {
  setSituations(titles: readonly string[]): void;
  /** Demo mode: a small dot until it is clicked, for presentations. */
  setDemo(demo: boolean): void;
}

export function mountIndicator(runtime: MockRuntime, onAllOff: () => void): Indicator {
  const host = document.createElement('oarm-mocked-indicator');
  host.hidden = true;
  const root = host.attachShadow({ mode: OARM_SHADOW_MODE });
  const style = document.createElement('style');
  style.textContent = STYLE;
  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.setAttribute('role', 'status');
  const dot = document.createElement('span');
  dot.className = 'dot';
  const label = document.createElement('span');
  label.className = 'label';
  const allOff = document.createElement('button');
  allOff.type = 'button';
  allOff.textContent = 'All off';
  allOff.title = 'Stop mocking on this site; requests go to the real API again';
  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.textContent = '–';
  collapse.setAttribute('aria-label', 'Make smaller');
  pill.append(dot, label, allOff, collapse);
  root.append(style, pill);

  let situations: readonly string[] = [];
  let scheduled = false;
  let demo = false;

  const render = (): void => {
    scheduled = false;
    const snapshot = runtime.snapshot();
    const text = indicatorText(situations, snapshot.rules.filter(isMocking).length, snapshot.chaos !== false);
    host.hidden = text === undefined;
    label.textContent = text ?? '';
    pill.title = situations.length > 0 ? situations.join('\n') : '';
    // Collapsed, the pill still says what it is to screen readers and on hover.
    pill.setAttribute('aria-label', text ?? '');
  };
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(render);
  };

  allOff.addEventListener('click', (event) => {
    event.stopPropagation();
    // What was set from outside the app goes now; the situations go when the extension confirms.
    for (const rule of runtime.snapshot().rules) {
      if (rule.source === 'tool' && rule.overridden) runtime.setBehavior(rule.key, undefined);
      if (rule.catchMode) runtime.setCatchMode(rule.key, false);
    }
    onAllOff();
  });
  collapse.addEventListener('click', (event) => {
    event.stopPropagation();
    pill.classList.add('collapsed');
  });
  pill.addEventListener('click', () => pill.classList.remove('collapsed'));

  runtime.subscribe((delta) => {
    if (delta.type === 'rule-upserted' || delta.type === 'rule-removed' || delta.type === 'catch-mode' || delta.type === 'settings') schedule();
  });
  const attach = (): void => {
    document.documentElement.append(host);
  };
  // At document start there may be no <html> yet.
  if (document.documentElement) attach();
  else new MutationObserver((_, observer) => {
    if (!document.documentElement) return;
    observer.disconnect();
    attach();
  }).observe(document, { childList: true });
  render();

  return {
    setSituations(titles) {
      situations = [...titles];
      schedule();
    },
    setDemo(on) {
      if (on === demo) return;
      demo = on;
      pill.classList.toggle('demo', on);
      pill.classList.toggle('collapsed', on);
    },
  };
}
