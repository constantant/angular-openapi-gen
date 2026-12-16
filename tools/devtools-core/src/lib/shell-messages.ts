import type { ClientMessage, RuntimeMessage } from '@angular-openapi-gen/devtools-protocol';
import type { ChaosSetting, CompiledSituations, Preview, ResolvedBase, SiteSetup } from './compile';
import type { Pack } from './pack';
import type { ConfiguredEndpoint, MockChaos } from '@constantant/openapi-resource-mocks/runtime';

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
  | { type: 'disable-site'; origin: string }
  /** The packs, and what the site has set from them. */
  | { type: 'get-packs'; origin: string; fresh?: boolean }
  /** Keep a pack (checked by the service worker); one with the same id is replaced. */
  | { type: 'add-pack'; origin: string; pack: unknown }
  | { type: 'remove-pack'; origin: string; packId: string }
  | { type: 'set-situation'; origin: string; packId: string; situationId: string; enabled: boolean }
  /** Where a pack's API is on the site, set by hand; `''` goes back to the pack's environments. */
  | { type: 'set-base'; origin: string; packId: string; base: string }
  /** Every situation of the site off. */
  | { type: 'all-off'; origin: string }
  /** Demo mode, for every site: the page indicator shrinks to a dot (the toolbar count stays). */
  | { type: 'set-demo'; origin: string; enabled: boolean }
  /** Show one endpoint in a picked state (the state gallery, an edited value), or stop (`null`). */
  | { type: 'set-preview'; origin: string; preview: Preview | null }
  /** Chaos on the site's API, or off (`null`). */
  | { type: 'set-chaos'; origin: string; chaos: ChaosSetting | null }
  /**
   * Recreate a replay on the site (checked by the service worker): it becomes the replay pack, whose situations
   * replace what the site had on, with the replay's chaos.
   */
  | { type: 'open-replay'; origin: string; replay: unknown };

/** From the service worker to a panel. */
export type PanelNotice =
  | { type: 'site'; site: SiteState }
  /** The tab's page connected (it loaded, or reconnected after the service worker slept): say hello again. */
  | { type: 'page-attached' }
  | { type: 'page-detached' }
  /** A pack the panel already has at that revision is sent as a {@link PackRef} (see {@link PackSender}). */
  | { type: 'packs'; packs: SentPacksState }
  | { type: 'error'; message: string };

/** A pack a panel was already sent at this revision: it keeps its copy (packs from big specs are megabytes). */
export interface PackRef {
  id: string;
  revision: string;
  same: true;
}

/** {@link PacksState} as sent: packs the panel has are references. */
export type SentPacksState = Omit<PacksState, 'packs'> & { packs: Array<Pack | PackRef> };

const isRef = (pack: Pack | PackRef): pack is PackRef => (pack as PackRef).same === true;

/** The service worker's side, one per panel: each pack is sent whole once per revision, then as a reference. */
export class PackSender {
  private readonly sent = new Map<string, string>();

  send(state: PacksState): SentPacksState {
    return {
      ...state,
      packs: state.packs.map((pack) => {
        if (!pack.revision) return pack;
        if (this.sent.get(pack.id) === pack.revision) return { id: pack.id, revision: pack.revision, same: true };
        this.sent.set(pack.id, pack.revision);
        return pack;
      }),
    };
  }
}

/**
 * The panel's side: references are replaced with the packs received earlier (the same objects, so what is worked
 * out from a pack can be kept while it does not change). `undefined` when a reference is to a pack never received.
 */
export class PackReceiver {
  private known = new Map<string, Pack>();

  receive(state: SentPacksState): PacksState | undefined {
    const packs: Pack[] = [];
    for (const pack of state.packs) {
      const found = isRef(pack) ? this.known.get(pack.id) : pack;
      if (!found || (isRef(pack) && found.revision !== pack.revision)) return undefined;
      packs.push(found);
    }
    this.known = new Map(packs.map((pack) => [pack.id, pack]));
    return { ...state, packs };
  }
}

/** What the panel shows about packs for one site. */
export interface PacksState {
  origin: string;
  packs: Pack[];
  setup: SiteSetup;
  /** Where each pack's API is for the site, by pack id; absent when it is not known. */
  bases: Record<string, ResolvedBase | undefined>;
  problems: string[];
  /** Demo mode is on (see `set-demo`). */
  demo: boolean;
  /** Version 1's data was moved into packs (when this extension replaced it): when, which packs, what not. */
  v1Migration?: { at: number; packs: string[]; skipped: string[] };
}

/** From the service worker to a page (through its content script), and back. */
export type PageShellMessage =
  /** What the page's runtime should mock now: on connect, and whenever the site's situations change. */
  | {
      type: 'apply';
      endpoints: ConfiguredEndpoint[];
      situations: CompiledSituations['situations'];
      /** Demo mode: the indicator is a dot. */
      demo: boolean;
      chaos?: MockChaos;
    }
  /** "All off" on the page's indicator. */
  | { type: 'all-off' };

export type ShellMessage = PanelRequest | PanelNotice | PageShellMessage;

/**
 * The DOM events between the content script and the page's own script (inject.js), beside the protocol's: the
 * content script hands over what to apply, the page asks for "All off".
 */
export const PAGE_EVENTS = {
  apply: 'oarm-v2:apply',
  allOff: 'oarm-v2:all-off',
} as const;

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
