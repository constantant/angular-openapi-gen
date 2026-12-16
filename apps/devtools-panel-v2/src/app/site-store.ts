import {
  InjectionToken,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import {
  PackReceiver,
  sitePattern,
  type ChaosSetting,
  type Preview,
  type PacksState,
  type PanelRequest,
  type SiteState,
} from '@angular-openapi-gen/devtools-core';
import type { ObservedRequest } from '@constantant/openapi-resource-mocks/runtime';
import { BROWSER, PANEL_CONNECTION, PANEL_CONTEXT } from './panel-context';
import { S } from './strings';

/**
 * Where the panel stands with its tab:
 * - `looking`: finding the tab's address;
 * - `no-access`: the extension may not see the tab's address (the panel was not opened from it, the site is not
 *   allowed);
 * - `cannot-run`: not a web page;
 * - `off` / `on`: whether API Mocks runs on the site;
 * - `loopback`: no extension, no site (the panel talks to a page over a `BroadcastChannel`).
 */
export type SitePhase =
  'looking' | 'no-access' | 'cannot-run' | 'off' | 'on' | 'loopback';

/** The tab's site, its packs and what it has on, as the service worker reports them; and what to change. */
export interface SiteStore {
  readonly phase: Signal<SitePhase>;
  readonly origin: Signal<string | undefined>;
  readonly site: Signal<SiteState | undefined>;
  readonly packs: Signal<PacksState | undefined>;
  /** The page's runtime is connected (the page loaded with API Mocks on). */
  readonly pageConnected: Signal<boolean>;
  /** The requests the page made, for base URL suggestions. */
  readonly observed: Signal<readonly ObservedRequest[]>;
  /** The last thing that went wrong, in words; `''` when nothing did. */
  readonly error: Signal<string>;
  showError(error: unknown): void;
  /** Asks the browser for the site (call it from a click), then turns API Mocks on there. */
  allowSite(): Promise<void>;
  turnOff(): void;
  addPack(pack: unknown): void;
  removePack(packId: string): void;
  setSituation(packId: string, situationId: string, enabled: boolean): void;
  /** `''` goes back to the pack's own environments. */
  setBase(packId: string, base: string): void;
  allOff(): void;
  setDemo(enabled: boolean): void;
  /** Shows one endpoint in a picked state on the site, or stops (`null`). */
  setPreview(preview: Preview | null): void;
  setChaos(chaos: ChaosSetting | null): void;
  /** Recreates a replay on the site (the service worker checks it). */
  openReplay(replay: unknown): void;
}

export const SITE_STORE = new InjectionToken<SiteStore>('SITE_STORE', {
  providedIn: 'root',
  factory: () => {
    const { tabId } = inject(PANEL_CONTEXT);
    const { client, shell } = inject(PANEL_CONNECTION);
    const browser = inject(BROWSER);

    /** `null` when the tab's address cannot be seen, `undefined` while looking. */
    const origin = signal<string | null | undefined>(undefined);
    const site = signal<SiteState | undefined>(undefined);
    const packs = signal<PacksState | undefined>(undefined);
    const pageConnected = signal(false);
    const observed = signal<readonly ObservedRequest[]>([]);
    const error = signal('');
    /** Packs the service worker sent earlier, for the ones it now sends as references (the same objects). */
    const receiver = new PackReceiver();

    const phase = computed<SitePhase>(() => {
      if (!shell) return 'loopback';
      const current = origin();
      if (current === undefined) return 'looking';
      if (current === null) return 'no-access';
      if (!sitePattern(current)) return 'cannot-run';
      const state = site();
      if (!state || state.origin !== current) return 'looking';
      return state.enabled ? 'on' : 'off';
    });

    const send = (request: PanelRequest): void => {
      error.set('');
      shell?.request(request);
    };
    /** A request about the current site; nothing happens while it is not known. */
    const forSite = (build: (origin: string) => PanelRequest): void => {
      const current = origin();
      if (current) send(build(current));
    };

    shell?.onNotice((notice) => {
      switch (notice.type) {
        case 'site':
          if (notice.site.origin === origin()) site.set(notice.site);
          break;
        case 'packs': {
          if (notice.packs.origin !== origin()) break;
          const received = receiver.receive(notice.packs);
          // A reference to a pack this panel never got: ask for every pack whole.
          if (received) packs.set(received);
          else
            send({
              type: 'get-packs',
              origin: notice.packs.origin,
              fresh: true,
            });
          break;
        }
        case 'page-attached':
          pageConnected.set(true);
          break;
        case 'page-detached':
          pageConnected.set(false);
          break;
        case 'error':
          error.set(notice.message);
          break;
      }
    });
    client.subscribe(() => observed.set(client.snapshot()?.observed || []));

    /** Finds the tab's site again (on start, and when the tab navigates) and asks how it stands. */
    const lookUp = async (): Promise<void> => {
      const url = await browser.tabUrl(tabId);
      let found: string | null = null;
      try {
        if (url) found = new URL(url).origin;
      } catch {
        found = null;
      }
      if (found === origin()) return;
      origin.set(found);
      site.set(undefined);
      packs.set(undefined);
      if (found && sitePattern(found)) {
        send({ type: 'get-site', origin: found });
        send({ type: 'get-packs', origin: found });
      }
    };
    if (shell) {
      browser.onTabChanged(tabId, () => void lookUp());
      void lookUp();
    }

    return {
      phase,
      origin: computed(() => origin() ?? undefined),
      site,
      packs,
      pageConnected,
      observed,
      error,
      showError: (reason) =>
        error.set(
          reason instanceof Error ? reason.message : String(reason ?? ''),
        ),
      async allowSite() {
        const state = site();
        if (!state) return;
        // First thing in the click: the browser only asks the user during the gesture.
        const granted = await browser.requestHost(state.pattern);
        if (!granted) {
          error.set(S.notAllowed(state.pattern));
          return;
        }
        send({ type: 'enable-site', origin: state.origin });
      },
      turnOff: () => forSite((o) => ({ type: 'disable-site', origin: o })),
      addPack: (pack) =>
        forSite((o) => ({ type: 'add-pack', origin: o, pack })),
      removePack: (packId) =>
        forSite((o) => ({ type: 'remove-pack', origin: o, packId })),
      setSituation: (packId, situationId, enabled) =>
        forSite((o) => ({
          type: 'set-situation',
          origin: o,
          packId,
          situationId,
          enabled,
        })),
      setBase: (packId, base) =>
        forSite((o) => ({ type: 'set-base', origin: o, packId, base })),
      allOff: () => forSite((o) => ({ type: 'all-off', origin: o })),
      setDemo: (enabled) =>
        forSite((o) => ({ type: 'set-demo', origin: o, enabled })),
      setPreview: (preview) =>
        forSite((o) => ({ type: 'set-preview', origin: o, preview })),
      setChaos: (chaos) =>
        forSite((o) => ({ type: 'set-chaos', origin: o, chaos })),
      openReplay: (replay) =>
        forSite((o) => ({ type: 'open-replay', origin: o, replay })),
    };
  },
});
