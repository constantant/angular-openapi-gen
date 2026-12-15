import type { ClientMessage, RuntimeMessage } from '@angular-openapi-gen/devtools-protocol';

/**
 * Every message on the extension's ports is either a protocol message, relayed between the runtime in the page and
 * the panel without being read, or a shell message, which the service worker handles itself.
 */
export type Envelope<P> = { kind: 'protocol'; message: P } | { kind: 'shell'; message: ShellMessage };

/** From a panel to the service worker. */
export type PanelRequest =
  /** Whether the extension may run on the site of this origin, and runs there. */
  | { type: 'get-site'; origin: string }
  /** Run on the site from now on (the panel got the host permission first) and patch the open tab. */
  | { type: 'enable-site'; origin: string }
  /** Stop running on the site; the open page keeps the patch until it reloads. */
  | { type: 'disable-site'; origin: string };

/** From the service worker to a panel. */
export type PanelNotice =
  | { type: 'site'; site: SiteState }
  /** The tab's page connected (it loaded, or reconnected after the service worker slept): say hello again. */
  | { type: 'page-attached' }
  | { type: 'page-detached' }
  | { type: 'error'; message: string };

export type ShellMessage = PanelRequest | PanelNotice;

export interface SiteState {
  origin: string;
  /** The match pattern for the site: every port of the host (`http://localhost/*`). */
  pattern: string;
  /** The user granted the host permission for the pattern. */
  granted: boolean;
  /** The document-start scripts are registered for the pattern. */
  enabled: boolean;
}

/** What the panel's port carries towards the page, and what the page's port carries towards the panel. */
export type PanelEnvelope = Envelope<ClientMessage>;
export type PageEnvelope = Envelope<RuntimeMessage>;

/** Port names: the page's content script, and a panel following tab `tabId`. */
export const PAGE_PORT = 'oarm-v2-page';
export const PANEL_PORT_PREFIX = 'oarm-v2-panel:';

export function isEnvelope(value: unknown): value is { kind: 'protocol' | 'shell'; message: unknown } {
  if (typeof value !== 'object' || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return (kind === 'protocol' || kind === 'shell') && 'message' in value;
}

/**
 * The match pattern for a page origin: a host on every port, as `registerContentScripts` and host permissions take
 * it (patterns cannot carry a port). `undefined` for what the extension cannot run on (`chrome://`, `file://`, …).
 */
export function sitePattern(origin: string): string | undefined {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return undefined;
  return `${url.protocol}//${url.hostname}/*`;
}
