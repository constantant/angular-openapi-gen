// The service worker relays the protocol between a tab's page and the panels following that tab, and switches
// sites on and off. It keeps no mock state: the runtime in the page is the only owner of it, so the worker can sleep
// and wake at any time (ports reconnect, the panel says hello again and gets a fresh snapshot).
import {
  PAGE_PORT,
  PANEL_PORT_PREFIX,
  isEnvelope,
  type PanelNotice,
  type PanelRequest,
  type ShellMessage,
} from '../shared/shell-messages';
import { disableSite, enableSite, siteState } from './sites';

const pages = new Map<number, chrome.runtime.Port>();
const panels = new Map<number, Set<chrome.runtime.Port>>();

function notifyPanels(tabId: number, notice: PanelNotice): void {
  for (const panel of panels.get(tabId) ?? []) panel.postMessage({ kind: 'shell', message: notice });
}

function isPanelRequest(message: unknown): message is PanelRequest {
  if (typeof message !== 'object' || message === null) return false;
  const { type, origin } = message as { type?: unknown; origin?: unknown };
  return (type === 'get-site' || type === 'enable-site' || type === 'disable-site') && typeof origin === 'string';
}

async function handle(request: PanelRequest, tabId: number): Promise<ShellMessage> {
  switch (request.type) {
    case 'get-site':
      return { type: 'site', site: await siteState(request.origin) };
    case 'enable-site':
      return { type: 'site', site: await enableSite(request.origin, tabId) };
    case 'disable-site':
      return { type: 'site', site: await disableSite(request.origin) };
  }
}

function connectPage(port: chrome.runtime.Port): void {
  const tabId = port.sender?.tab?.id;
  // Only the top frame of a tab is followed.
  if (tabId === undefined || port.sender?.frameId !== 0) return;
  pages.set(tabId, port);
  port.onMessage.addListener((raw: unknown) => {
    if (!isEnvelope(raw) || raw.kind !== 'protocol') return;
    for (const panel of panels.get(tabId) ?? []) panel.postMessage(raw);
  });
  port.onDisconnect.addListener(() => {
    if (pages.get(tabId) !== port) return; // a newer page of the tab took over
    pages.delete(tabId);
    notifyPanels(tabId, { type: 'page-detached' });
  });
  notifyPanels(tabId, { type: 'page-attached' });
}

function connectPanel(port: chrome.runtime.Port, tabId: number): void {
  // Only the extension's own pages may follow a tab.
  if (!port.sender?.url?.startsWith(chrome.runtime.getURL(''))) {
    port.disconnect();
    return;
  }
  let followers = panels.get(tabId);
  if (!followers) panels.set(tabId, (followers = new Set()));
  followers.add(port);
  port.onMessage.addListener((raw: unknown) => {
    if (!isEnvelope(raw)) return;
    if (raw.kind === 'protocol') {
      pages.get(tabId)?.postMessage(raw);
      return;
    }
    if (!isPanelRequest(raw.message)) return;
    handle(raw.message, tabId).then(
      (reply) => port.postMessage({ kind: 'shell', message: reply }),
      (error: unknown) =>
        port.postMessage({ kind: 'shell', message: { type: 'error', message: error instanceof Error ? error.message : String(error) } }),
    );
  });
  port.onDisconnect.addListener(() => {
    followers?.delete(port);
    if (followers?.size === 0) panels.delete(tabId);
  });
  if (pages.has(tabId)) port.postMessage({ kind: 'shell', message: { type: 'page-attached' } });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === PAGE_PORT) {
    connectPage(port);
    return;
  }
  if (port.name.startsWith(PANEL_PORT_PREFIX)) {
    const tabId = Number(port.name.slice(PANEL_PORT_PREFIX.length));
    if (Number.isInteger(tabId)) connectPanel(port, tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  pages.delete(tabId);
});
