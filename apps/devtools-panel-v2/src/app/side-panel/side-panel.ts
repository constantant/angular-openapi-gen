import {
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { checkPack } from '@angular-openapi-gen/devtools-core';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';
import { AddPack } from './add-pack';
import { ApiLocation } from './api-location';
import { ChaosControl } from './chaos-control';
import { OpenReplay } from './open-replay';
import { Report } from './report';
import { SituationList } from './situation-list';
import { StateGallery } from './state-gallery';

const PICKED_KEY = 'oarm-v2:picked-pack:';
const V1_NOTICE_KEY = 'oarm-v2:v1-notice-dismissed';

/**
 * The everyday panel, opened from the toolbar icon: is API Mocks on for this site, which situations of which pack
 * are on, where the API is, and one click to turn it all off. For anyone testing the app, no DevTools needed.
 */
/** Stale situations named in the line; the others are behind "and N more". */
const STALE_LISTED = 3;

@Component({
  selector: 'app-side-panel',
  imports: [
    AddPack,
    ApiLocation,
    SituationList,
    StateGallery,
    ChaosControl,
    Report,
    OpenReplay,
  ],
  templateUrl: './side-panel.html',
  styleUrl: './side-panel.less',
})
export class SidePanel {
  protected readonly S = S;
  protected readonly store = inject(SITE_STORE);
  private readonly announcer = inject(LiveAnnouncer);

  /** Inside the DevTools panel, which shows the site itself: no header. */
  readonly embedded = input(false);
  protected readonly addingPack = signal(false);
  /** The pack the user picked, by site (kept in this extension page's local storage). */
  private readonly picked = signal<string | undefined>(undefined);

  protected readonly packs = computed(() => this.store.packs()?.packs ?? []);
  /** Situations on, plus the preview when one is shown. */
  protected readonly activeCount = computed(() => {
    const setup = this.store.packs()?.setup;
    return (setup?.active.length ?? 0) + (setup?.preview ? 1 : 0);
  });
  protected readonly anythingOn = computed(
    () => this.activeCount() > 0 || !!this.store.packs()?.setup.chaos,
  );

  /** The pack shown: the one picked, else one with something on, else the first. */
  protected readonly pack = computed(() => {
    const state = this.store.packs();
    if (!state || state.packs.length === 0) return undefined;
    return (
      state.packs.find((p) => p.id === this.picked()) ??
      state.packs.find((p) =>
        state.setup.active.some((a) => a.packId === p.id),
      ) ??
      state.packs[0]
    );
  });

  protected readonly activeInPack = computed<ReadonlySet<string>>(() => {
    const pack = this.pack();
    const active = this.store.packs()?.setup.active ?? [];
    return new Set(
      active.filter((a) => a.packId === pack?.id).map((a) => a.situationId),
    );
  });

  protected readonly activeElsewhere = computed(
    () =>
      (this.store.packs()?.setup.active.length ?? 0) - this.activeInPack().size,
  );

  /** Situations of the pack shown whose answers no longer fit the pack's schemas. */
  protected readonly stale = computed(() => {
    const pack = this.pack();
    if (!pack) return [];
    return [...new Set(checkPack(pack).map((s) => s.situationId))];
  });
  /** The titles of the stale situations: a few in the line, the rest when it is opened. */
  protected readonly staleTitles = computed(() => {
    const pack = this.pack();
    const ids = new Set(this.stale());
    const titles =
      pack?.situations.filter((s) => ids.has(s.id)).map((s) => s.title) ?? [];
    return {
      first: titles.slice(0, STALE_LISTED).join('; '),
      rest: titles.slice(STALE_LISTED),
    };
  });

  /** The one-time note that version 1's data was moved, until dismissed. */
  private readonly v1Dismissed = signal(
    Number(localStorage.getItem(V1_NOTICE_KEY) ?? 0),
  );
  protected readonly v1Notice = computed(() => {
    const migration = this.store.packs()?.v1Migration;
    return migration && migration.at !== this.v1Dismissed()
      ? migration
      : undefined;
  });

  protected dismissV1Notice(at: number): void {
    localStorage.setItem(V1_NOTICE_KEY, String(at));
    this.v1Dismissed.set(at);
  }

  constructor() {
    effect(() => {
      const origin = this.store.origin();
      this.picked.set(
        origin
          ? (localStorage.getItem(PICKED_KEY + origin) ?? undefined)
          : undefined,
      );
    });
  }

  /** Public for the template's `(openedPack)`: shows a pack, and remembers it for the site. */
  pick(packId: string): void {
    this.picked.set(packId);
    const origin = this.store.origin();
    if (origin) localStorage.setItem(PICKED_KEY + origin, packId);
  }

  protected allOff(): void {
    this.store.allOff();
    void this.announcer.announce(S.allOffDone);
  }

  protected removePack(packId: string): void {
    this.store.removePack(packId);
  }
}
