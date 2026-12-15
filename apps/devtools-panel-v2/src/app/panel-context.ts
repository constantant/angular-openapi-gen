import { InjectionToken, inject } from '@angular/core';
import {
  extensionConnection,
  loopbackConnection,
  type PanelConnection,
} from '@angular-openapi-gen/devtools-core';

/**
 * Which panel this page is, and the tab it follows:
 * - `app.html?surface=side&tabId=N`: the side panel (opened from the toolbar icon);
 * - `app.html?surface=devtools`: the DevTools panel, following the inspected tab (`&tabId=N` outside DevTools);
 * - `app.html?surface=devtools&loopback=NAME`: no extension, a `BroadcastChannel` to a page that runs the runtime.
 */
export interface PanelContext {
  surface: 'side' | 'devtools';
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
        params.get('surface') === 'devtools' || devtools ? 'devtools' : 'side',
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
}

export const BROWSER = new InjectionToken<BrowserApi>('BROWSER', {
  providedIn: 'root',
  factory: () => {
    const devtools = devtoolsApi();
    const requestHost = (pattern: string) =>
      chrome.permissions.request({ origins: [pattern] }).catch(() => false);
    if (devtools) {
      // A DevTools panel sees its tab through the inspected window, not the tabs API.
      return {
        tabUrl: () =>
          new Promise<string | undefined>((resolve) =>
            devtools.inspectedWindow.eval<string>(
              'location.href',
              (...[result]) =>
                resolve(typeof result === 'string' ? result : undefined),
            ),
          ),
        onTabChanged: (_tabId, listener) =>
          devtools.network.onNavigated.addListener(() => listener()),
        requestHost,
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
    };
  },
});
