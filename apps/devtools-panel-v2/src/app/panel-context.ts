import { InjectionToken, inject } from '@angular/core';
import {
  extensionConnection,
  loopbackConnection,
  type PageError,
  type PanelConnection,
} from '@angular-openapi-gen/devtools-core';

/**
 * Which panel this page is, and the tab it follows:
 * - `app.html?surface=side&tabId=N`: the side panel (opened from the toolbar icon);
 * - `app.html?surface=devtools`: the DevTools panel, following the inspected tab (`&tabId=N` outside DevTools);
 * - `app.html?surface=welcome`: the first-run page;
 * - `app.html?surface=devtools&loopback=NAME`: no extension, a `BroadcastChannel` to a page that runs the runtime.
 */
export interface PanelContext {
  /** `welcome`: the page opened on install (`app.html?surface=welcome`); it uses no connection. */
  surface: 'side' | 'devtools' | 'welcome';
  tabId: number;
  loopback?: string;
}

/** The DevTools API, when this page is a DevTools panel. */
export function devtoolsApi(): typeof chrome.devtools | undefined {
  return typeof chrome !== 'undefined' && chrome.devtools?.inspectedWindow
    ? chrome.devtools
    : undefined;
}

export const PANEL_CONTEXT = new InjectionToken<PanelContext>('PANEL_CONTEXT', {
  providedIn: 'root',
  factory: () => {
    const params = new URLSearchParams(location.search);
    const devtools = devtoolsApi();
    const loopback = params.get('loopback') ?? undefined;
    return {
      surface:
        params.get('surface') === 'devtools' || devtools
          ? 'devtools'
          : params.get('surface') === 'welcome'
            ? 'welcome'
            : 'side',
      tabId: devtools
        ? devtools.inspectedWindow.tabId
        : Number(params.get('tabId')),
      ...(loopback ? { loopback } : {}),
    };
  },
});

/** The port to the service worker, carrying the protocol to the tab's page and the shell's requests. */
export const PANEL_CONNECTION = new InjectionToken<PanelConnection>(
  'PANEL_CONNECTION',
  {
    providedIn: 'root',
    factory: () => {
      const { tabId, loopback } = inject(PANEL_CONTEXT);
      return loopback
        ? loopbackConnection(loopback)
        : extensionConnection(tabId);
    },
  },
);

/** What the panels need from the browser itself, behind a token so tests can stand in for it. */
export interface BrowserApi {
  /** The tab's URL, when the extension may see it (a host permission for the site, or the toolbar click). */
  tabUrl(tabId: number): Promise<string | undefined>;
  /** Called when the tab navigated or finished loading. */
  onTabChanged(tabId: number, listener: () => void): void;
  /** Asks the user for the host permission. Call it straight from a click: the browser needs the gesture. */
  requestHost(pattern: string): Promise<boolean>;
  /** The tab's title, when the extension may see it. */
  tabTitle(tabId: number): Promise<string | undefined>;
  /** The errors the page kept for a report (`inject.js`); empty when there are none or they cannot be read. */
  pageErrors(tabId: number): Promise<PageError[]>;
  /** A PNG of the tab while it is the one shown in its window; `undefined` otherwise or when not allowed. */
  captureTab(tabId: number): Promise<string | undefined>;
  /** Opens `url` in the tab. */
  navigate(tabId: number, url: string): Promise<void>;
}

/** Where `inject.js` keeps the page's errors. */
const PAGE_ERRORS_KEY = '__oarmPageErrors__';

const asErrors = (value: unknown): PageError[] =>
  Array.isArray(value)
    ? value.filter(
        (e): e is PageError =>
          !!e &&
          typeof e === 'object' &&
          typeof (e as PageError).message === 'string' &&
          typeof (e as PageError).kind === 'string',
      )
    : [];

/** A screenshot of the tab, only while it is the active tab of its window (else it would show another tab). */
async function captureActiveTab(tabId: number): Promise<string | undefined> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) return undefined;
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  } catch {
    return undefined;
  }
}

export const BROWSER = new InjectionToken<BrowserApi>('BROWSER', {
  providedIn: 'root',
  factory: () => {
    const devtools = devtoolsApi();
    const requestHost = (pattern: string) =>
      chrome.permissions.request({ origins: [pattern] }).catch(() => false);
    if (devtools) {
      // A DevTools panel sees its tab through the inspected window, not the tabs API.
      const evaluate = <T>(expression: string): Promise<T | undefined> =>
        new Promise((resolve) =>
          devtools.inspectedWindow.eval<T>(expression, (...[result, error]) =>
            resolve(error ? undefined : result),
          ),
        );
      return {
        tabUrl: async () => {
          const href = await evaluate<string>('location.href');
          return typeof href === 'string' ? href : undefined;
        },
        onTabChanged: (_tabId, listener) =>
          devtools.network.onNavigated.addListener(() => listener()),
        requestHost,
        tabTitle: async () => {
          const title = await evaluate<string>('document.title');
          return typeof title === 'string' ? title : undefined;
        },
        pageErrors: async () =>
          asErrors(await evaluate<unknown>(`window.${PAGE_ERRORS_KEY} || []`)),
        captureTab: captureActiveTab,
        navigate: async (_tabId, url) => {
          await evaluate(`location.href = ${JSON.stringify(url)}`);
        },
      };
    }
    return {
      tabUrl: (tabId) =>
        chrome.tabs.get(tabId).then(
          (tab) => tab.url,
          () => undefined,
        ),
      onTabChanged: (tabId, listener) =>
        chrome.tabs.onUpdated.addListener((id, change) => {
          if (
            id === tabId &&
            (change.url !== undefined || change.status === 'complete')
          )
            listener();
        }),
      requestHost,
      tabTitle: (tabId) =>
        chrome.tabs.get(tabId).then(
          (tab) => tab.title,
          () => undefined,
        ),
      pageErrors: (tabId) =>
        chrome.scripting
          .executeScript({
            target: { tabId },
            world: 'MAIN',
            func: (key: string) =>
              (window as unknown as Record<string, unknown>)[key] ?? [],
            args: [PAGE_ERRORS_KEY],
          })
          .then(
            ([result]) => asErrors(result?.result),
            () => [],
          ),
      captureTab: captureActiveTab,
      navigate: async (tabId, url) => {
        await chrome.tabs.update(tabId, { url });
      },
    };
  },
});
