// The service worker relays the protocol between a tab's page and the panels following that tab, switches sites on
// and off, keeps the packs, and tells each page which situations to apply. It keeps no mock state: the runtime in
// the page owns that, and the worker can sleep and wake at any time (ports reconnect, the panel says hello again and
// gets a fresh snapshot, the page gets its situations again).
import {
  PAGE_PORT,
  PANEL_PORT_PREFIX,
  PackSender,
  isEnvelope,
  type PageShellMessage,
  type PanelNotice,
  type PanelRequest,
  type ShellMessage,
} from '@angular-openapi-gen/devtools-core';
import { addPack, allOff, compileFor, openReplay, packsState, readSettings, removePack, setBase, setChaos, setDemo, setPreview, setSituation } from './packs';
import { disableSite, enableSite, siteState } from './sites';

interface Page {
  port: chrome.runtime.Port;
  url: string;
  origin: string;
}

const pages = new Map<number, Page>();
const panels = new Map<number, Set<chrome.runtime.Port>>();
/** The site each panel last asked about packs for: it hears when they change. */
const panelOrigins = new Map<chrome.runtime.Port, string>();

/** Per panel: which packs it has, so each is sent whole once per revision. */
const senders = new WeakMap<chrome.runtime.Port, PackSender>();
function senderFor(port: chrome.runtime.Port): PackSender {
  let sender = senders.get(port);
  if (!sender) senders.set(port, (sender = new PackSender()));
  return sender;
}

function notifyPanels(tabId: number, notice: PanelNotice): void {
  for (const panel of panels.get(tabId) ?? []) panel.postMessage({ kind: 'shell', message: notice });
}

const REQUEST_FIELDS: Record<PanelRequest['type'], Record<string, 'string' | 'boolean' | 'any'>> = {
  'get-site': { origin: 'string' },
  'enable-site': { origin: 'string' },
  'disable-site': { origin: 'string' },
  'get-packs': { origin: 'string' },
  'add-pack': { origin: 'string', pack: 'any' },
  'remove-pack': { origin: 'string', packId: 'string' },
  'set-situation': { origin: 'string', packId: 'string', situationId: 'string', enabled: 'boolean' },
  'set-base': { origin: 'string', packId: 'string', base: 'string' },
  'all-off': { origin: 'string' },
  'set-demo': { origin: 'string', enabled: 'boolean' },
  'set-preview': { origin: 'string', preview: 'any' },
  'set-chaos': { origin: 'string', chaos: 'any' },
  'open-replay': { origin: 'string', replay: 'any' },
};

function isPanelRequest(message: unknown): message is PanelRequest {
  if (typeof message !== 'object' || message === null) return false;
  const fields = REQUEST_FIELDS[(message as { type?: string }).type as PanelRequest['type']];
  if (!fields) return false;
  const value = message as Record<string, unknown>;
  if (!Object.entries(fields).every(([name, type]) => (type === 'any' ? name in value : typeof value[name] === type))) return false;
  const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  if (value['type'] === 'set-preview' && value['preview'] !== null) {
    const preview = value['preview'];
    return isObject(preview) && ['packId', 'key', 'title'].every((name) => typeof preview[name] === 'string') && isObject(preview['action']);
  }
  if (value['type'] === 'set-chaos' && value['chaos'] !== null) {
    const chaos = value['chaos'];
    return isObject(chaos) && (chaos['level'] === 'light' || chaos['level'] === 'heavy') && Number.isFinite(chaos['seed']);
  }
  return true;
}

/** Sends a page what to mock, and shows on the toolbar icon how many situations are on for its tab. */
async function applyTo(tabId: number): Promise<void> {
  const page = pages.get(tabId);
  if (!page) return;
  const [compiled, settings] = await Promise.all([compileFor(page.url), readSettings()]);
  const message: PageShellMessage = {
    type: 'apply',
    endpoints: compiled.endpoints,
    situations: compiled.situations,
    demo: settings.demo === true,
    ...(compiled.chaos ? { chaos: compiled.chaos } : {}),
  };
  try {
    page.port.postMessage({ kind: 'shell', message });
  } catch {
    return; // the page went away meanwhile
  }
  const count = compiled.situations.length;
  await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' }).catch(() => undefined);
}

/** After a change to the packs or to a site's situations: its open pages apply it, its panels show it. */
async function refresh(origin?: string): Promise<void> {
  const tabs = [...pages].filter(([, page]) => origin === undefined || page.origin === origin).map(([tabId]) => tabId);
  await Promise.all(tabs.map(applyTo));
  for (const [panel, panelOrigin] of panelOrigins) {
    if (origin !== undefined && panelOrigin !== origin) continue;
    const state = await packsState(panelOrigin, pageUrlOf(panelOrigin));
    panel.postMessage({ kind: 'shell', message: { type: 'packs', packs: senderFor(panel).send(state) } satisfies PanelNotice });
  }
}

function pageUrlOf(origin: string): string | undefined {
  return [...pages.values()].find((page) => page.origin === origin)?.url;
}

async function handle(request: PanelRequest, tabId: number, port: chrome.runtime.Port): Promise<ShellMessage> {
  switch (request.type) {
    case 'get-site':
      return { type: 'site', site: await siteState(request.origin) };
    case 'enable-site':
      return { type: 'site', site: await enableSite(request.origin, tabId) };
    case 'disable-site':
      return { type: 'site', site: await disableSite(request.origin) };
    case 'get-packs':
      if (request.fresh) senders.set(port, new PackSender()); // the panel lost track: send every pack whole
      break;
    case 'add-pack':
      await addPack(request.pack);
      await refresh();
      break;
    case 'remove-pack':
      await removePack(request.packId);
      await refresh();
      break;
    case 'set-situation':
      await setSituation(request.origin, request.packId, request.situationId, request.enabled);
      await refresh(request.origin);
      break;
    case 'set-base':
      await setBase(request.origin, request.packId, request.base);
      await refresh(request.origin);
      break;
    case 'all-off':
      await allOff(request.origin);
      await refresh(request.origin);
      break;
    case 'set-demo':
      await setDemo(request.enabled);
      await refresh();
      break;
    case 'set-preview':
      await setPreview(request.origin, request.preview);
      await refresh(request.origin);
      break;
    case 'set-chaos':
      await setChaos(request.origin, request.chaos);
      await refresh(request.origin);
      break;
    case 'open-replay':
      await openReplay(request.origin, request.replay);
      await refresh();
      break;
  }
  panelOrigins.set(port, request.origin);
  return { type: 'packs', packs: senderFor(port).send(await packsState(request.origin, pageUrlOf(request.origin))) };
}

function connectPage(port: chrome.runtime.Port): void {
  const tabId = port.sender?.tab?.id;
  const url = port.sender?.url;
  // Only the top frame of a tab is followed.
  if (tabId === undefined || port.sender?.frameId !== 0 || !url) return;
  const origin = new URL(url).origin;
  pages.set(tabId, { port, url, origin });
  port.onMessage.addListener((raw: unknown) => {
    if (!isEnvelope(raw)) return;
    if (raw.kind === 'protocol') {
      for (const panel of panels.get(tabId) ?? []) panel.postMessage(raw);
      return;
    }
    if ((raw.message as { type?: unknown }).type === 'all-off') {
      void allOff(origin).then(() => refresh(origin));
    }
  });
  port.onDisconnect.addListener(() => {
    if (pages.get(tabId)?.port !== port) return; // a newer page of the tab took over
    pages.delete(tabId);
    notifyPanels(tabId, { type: 'page-detached' });
    void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
  });
  void applyTo(tabId);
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
      pages.get(tabId)?.port.postMessage(raw);
      return;
    }
    if (!isPanelRequest(raw.message)) return;
    handle(raw.message, tabId, port).then(
      (reply) => port.postMessage({ kind: 'shell', message: reply }),
      (error: unknown) =>
        port.postMessage({ kind: 'shell', message: { type: 'error', message: error instanceof Error ? error.message : String(error) } }),
    );
  });
  port.onDisconnect.addListener(() => {
    followers?.delete(port);
    panelOrigins.delete(port);
    if (followers?.size === 0) panels.delete(tabId);
  });
  if (pages.has(tabId)) port.postMessage({ kind: 'shell', message: { type: 'page-attached' } });
}

// First install: a tab that says where the extension is and how to start (updates open nothing).
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === chrome.runtime.OnInstalledReason.INSTALL)
    void chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html?surface=welcome') });
});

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

void chrome.action.setBadgeBackgroundColor({ color: '#b3261e' }).catch(() => undefined);

/** The side panel, for the tab it follows. */
const sidePanelPath = (tabId: number): string => `app/app.html?surface=side&tabId=${tabId}`;

// The toolbar icon opens the side panel for that tab only: it follows the tab and hides while another tab is in
// front. The click also grants activeTab, which lets the panel read the tab's address before the site is allowed
// (activeTab shows no install warning, unlike the tabs permission).
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // Both calls inside the click: open() needs the gesture, so setOptions() is not awaited first.
  void chrome.sidePanel.setOptions({ tabId: tab.id, path: sidePanelPath(tab.id), enabled: true });
  void chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
});
