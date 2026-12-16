import { EditorView } from '@codemirror/view';
import type { Provider } from '@angular/core';
import type {
  Pack,
  PageError,
  PacksState,
  PanelConnection,
  PanelNotice,
  PanelRequest,
  SiteState,
} from '@angular-openapi-gen/devtools-core';
import type {
  RuntimeClient,
  RuntimeCommand,
} from '@angular-openapi-gen/devtools-protocol';
import type {
  ObservedRequest,
  RuntimeSnapshot,
} from '@constantant/openapi-resource-mocks/runtime';
import {
  BROWSER,
  PANEL_CONNECTION,
  PANEL_CONTEXT,
  type BrowserApi,
} from '../app/panel-context';

/** The service worker and the browser, played by the test: it sees the panel's requests and sends notices. */
export interface FakeShell {
  providers: Provider[];
  requests: PanelRequest[];
  notify(notice: PanelNotice): void;
  /** Requests for host permissions, and the answer the next one gets. */
  hostRequests: string[];
  grant: boolean;
  tabUrl: string | undefined;
  /** The tab navigated: the panel looks its address up again. */
  navigate(url: string | undefined): void;
  observe(requests: ObservedRequest[]): void;
  /** The runtime's snapshot as the client has it; `undefined` until it connects. */
  setSnapshot(snapshot: RuntimeSnapshot | undefined): void;
  /** Commands the panel ran in the page. */
  commands: RuntimeCommand[];
  tabTitle: string | undefined;
  pageErrors: PageError[];
  screenshot: string | undefined;
  /** Where the panel sent the tab. */
  navigations: string[];
}

/** `tabUrl: null`: the extension may not see the tab's address. */
export function fakeShell(
  tabUrl: string | null = 'https://shop.test/cart',
): FakeShell {
  const noticeListeners = new Set<(notice: PanelNotice) => void>();
  const clientListeners = new Set<() => void>();
  const tabListeners = new Set<() => void>();
  let snapshot: RuntimeSnapshot | undefined;

  const client: RuntimeClient = {
    status: () => (snapshot ? 'connected' : 'connecting'),
    snapshot: () => snapshot,
    runtimeVersion: () => undefined,
    subscribe: (listener) => {
      clientListeners.add(listener);
      return () => clientListeners.delete(listener);
    },
    command: (command) => {
      fake.commands.push(command);
      return Promise.resolve(undefined);
    },
    reconnect: () => undefined,
    dispose: () => undefined,
  };

  const fake: FakeShell = {
    requests: [],
    hostRequests: [],
    grant: true,
    tabUrl: tabUrl ?? undefined,
    notify: (notice) => noticeListeners.forEach((listener) => listener(notice)),
    navigate: (url) => {
      fake.tabUrl = url;
      tabListeners.forEach((listener) => listener());
    },
    observe: (requests) => {
      snapshot = { ...(snapshot ?? emptySnapshot()), observed: requests };
      clientListeners.forEach((listener) => listener());
    },
    setSnapshot: (next) => {
      snapshot = next;
      clientListeners.forEach((listener) => listener());
    },
    commands: [],
    providers: [],
    tabTitle: 'Shop',
    pageErrors: [],
    screenshot: undefined,
    navigations: [],
  };
  const connection: PanelConnection = {
    client,
    shell: {
      request: (request) => fake.requests.push(request),
      onNotice: (listener) => noticeListeners.add(listener),
    },
  };
  const browser: BrowserApi = {
    tabUrl: () => Promise.resolve(fake.tabUrl),
    onTabChanged: (_tabId, listener) => tabListeners.add(listener),
    requestHost: (pattern) => {
      fake.hostRequests.push(pattern);
      return Promise.resolve(fake.grant);
    },
    tabTitle: () => Promise.resolve(fake.tabTitle),
    pageErrors: () => Promise.resolve(fake.pageErrors),
    captureTab: () => Promise.resolve(fake.screenshot),
    navigate: (_tabId, url) => {
      fake.navigations.push(url);
      return Promise.resolve();
    },
  };
  fake.providers = [
    { provide: PANEL_CONTEXT, useValue: { surface: 'side', tabId: 7 } },
    { provide: PANEL_CONNECTION, useValue: connection },
    { provide: BROWSER, useValue: browser },
  ];
  return fake;
}

export const site = (origin: string, enabled: boolean): SiteState => ({
  origin,
  pattern: `${new URL(origin).protocol}//${new URL(origin).hostname}/*`,
  granted: enabled,
  enabled,
});

export const SHOP_PACK: Pack = {
  pack: 1,
  id: 'shop',
  name: 'Shop API',
  environments: { prod: { base: 'https://api.shop.test/v1' } },
  situations: [
    {
      id: 'cart:empty',
      title: 'Empty cart',
      description: 'The cart has nothing in it',
      group: 'Cart',
      rules: [
        {
          match: { method: 'GET', url: '{base}/cart' },
          action: { value: { items: [] } },
        },
      ],
    },
    {
      id: 'cart:500',
      title: 'Cart fails',
      group: 'Cart',
      rules: [
        {
          match: { method: 'GET', url: '{base}/cart' },
          action: { error: { message: 'boom' }, status: 500 },
        },
      ],
    },
    {
      id: 'pay:declined',
      title: 'Payment declined',
      group: 'Payment',
      rules: [
        {
          match: { method: 'POST', url: '{base}/pay' },
          action: { error: { message: 'declined' }, status: 402 },
        },
      ],
    },
  ],
};

export const packsState = (
  origin: string,
  overrides: Partial<PacksState> = {},
): PacksState => ({
  origin,
  packs: [SHOP_PACK],
  setup: { active: [] },
  bases: { shop: { base: 'https://api.shop.test/v1', environment: 'prod' } },
  problems: [],
  demo: false,
  ...overrides,
});

/** The last item of `list`. */
export const last = <T>(list: readonly T[]): T | undefined =>
  list[list.length - 1];

/** A runtime with nothing registered, recording traffic. */
export const emptySnapshot = (): RuntimeSnapshot => ({
  version: 1,
  seq: 0,
  rules: [],
  catchModes: [],
  strict: false,
  holding: false,
  observed: [],
  unmatched: [],
  traffic: [],
  chaos: false,
});

/** The text of a JSON box: the CodeMirror editor once it has loaded, the plain text area before. */
export function jsonText(el: Element | null): string | undefined {
  if (!el) return undefined;
  if (el instanceof HTMLTextAreaElement) return el.value;
  return EditorView.findFromDOM(el as HTMLElement)?.state.doc.toString();
}

/** Types into a JSON box as a person would: replaces its whole text. */
export function typeJson(el: Element | null, text: string): void {
  if (!el) throw new Error('no JSON box');
  if (el instanceof HTMLTextAreaElement) {
    el.value = text;
    el.dispatchEvent(new Event('input'));
    return;
  }
  const view = EditorView.findFromDOM(el as HTMLElement);
  if (!view) throw new Error('no editor');
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    userEvent: 'input.type',
  });
}
