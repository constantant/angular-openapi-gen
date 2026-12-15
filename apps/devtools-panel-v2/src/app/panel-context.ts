import { InjectionToken, inject } from '@angular/core';
import {
  extensionConnection,
  type PanelConnection,
} from '@angular-openapi-gen/devtools-core';

/** Which panel this page is, and the tab it follows: `app.html?surface=side&tabId=N`. */
export interface PanelContext {
  surface: 'side';
  tabId: number;
}

export const PANEL_CONTEXT = new InjectionToken<PanelContext>('PANEL_CONTEXT', {
  providedIn: 'root',
  factory: () => {
    const params = new URLSearchParams(location.search);
    return { surface: 'side', tabId: Number(params.get('tabId')) };
  },
});

/** The port to the service worker, carrying the protocol to the tab's page and the shell's requests. */
export const PANEL_CONNECTION = new InjectionToken<PanelConnection>(
  'PANEL_CONNECTION',
  {
    providedIn: 'root',
    factory: () => extensionConnection(inject(PANEL_CONTEXT).tabId),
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
  factory: () => ({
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
    requestHost: (pattern) =>
      chrome.permissions.request({ origins: [pattern] }).catch(() => false),
  }),
});
