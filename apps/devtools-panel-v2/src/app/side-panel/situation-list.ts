import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import type { Pack, Situation } from '@angular-openapi-gen/devtools-core';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

interface Group {
  name: string;
  situations: Situation[];
  on: number;
}

/** A pack's situations as switches, grouped as the pack groups them, with a search box. */
@Component({
  selector: 'app-situation-list',
  template: `
    <label class="visually-hidden" for="situation-filter">{{
      S.searchLabel
    }}</label>
    <input
      id="situation-filter"
      type="search"
      data-testid="situation-filter"
      [placeholder]="S.searchPlaceholder"
      [value]="filter()"
      (input)="filter.set($any($event.target).value)"
    />
    @for (group of groups(); track group.name) {
      <details
        [attr.data-group]="group.name"
        [open]="isOpen(group)"
        (toggle)="remember(group, $event)"
      >
        <summary>{{ S.groupOn(group.name, group.on) }}</summary>
        <!-- Only open groups are drawn: a pack made from a big spec has thousands of situations. -->
        @if (isOpen(group)) {
          <ul>
            @for (situation of group.situations; track situation.id) {
              <li>
                <label class="situation">
                  <input
                    type="checkbox"
                    role="switch"
                    [attr.data-situation]="situation.id"
                    [checked]="active().has(situation.id)"
                    (change)="toggle(situation, $any($event.target).checked)"
                  />
                  <span class="text">
                    <span class="title">{{ situation.title }}</span>
                    @if (situation.description) {
                      <small>{{ situation.description }}</small>
                    }
                  </span>
                </label>
              </li>
            }
          </ul>
        }
      </details>
    } @empty {
      <p class="muted" data-testid="no-match">{{ S.noMatch }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 8px;
    }
    details {
      border-top: 1px solid var(--line);
      padding-top: 6px;
    }
    summary {
      cursor: pointer;
      font-weight: 600;
      padding: 4px 0;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 2px;
    }
    .situation {
      display: flex;
      gap: 10px;
      align-items: flex-start;
      padding: 6px 4px;
      border-radius: 6px;
      cursor: pointer;
    }
    .situation:hover {
      background: var(--hover);
    }
    .text {
      display: grid;
      gap: 2px;
    }
    small {
      color: var(--muted);
    }
    .muted {
      color: var(--muted);
    }
  `,
})
export class SituationList {
  protected readonly S = S;
  private readonly store = inject(SITE_STORE);
  private readonly announcer = inject(LiveAnnouncer);
  readonly pack = input.required<Pack>();
  /** The ids of the pack's situations that are on. */
  readonly active = input.required<ReadonlySet<string>>();

  /** The search, cleared when another pack is shown. */
  protected readonly filter = linkedSignal<string, string>({
    source: () => this.pack().id,
    // It runs on every new pack object (each update from the service worker): keep the value for the same pack.
    computation: (id, previous) =>
      previous?.source === id ? previous.value : '',
  });
  /** Groups the user opened or closed in this pack; the others follow {@link isOpen}'s default. */
  private readonly opened = linkedSignal<string, ReadonlyMap<string, boolean>>({
    source: () => this.pack().id,
    computation: (id, previous) =>
      previous?.source === id ? previous.value : new Map(),
  });

  protected readonly groups = computed<Group[]>(() => {
    const filter = this.filter().trim().toLowerCase();
    const active = this.active();
    const groups = new Map<string, Group>();
    for (const situation of this.pack().situations) {
      const name = situation.group ?? S.otherGroup;
      if (
        filter &&
        !`${situation.title} ${situation.description ?? ''} ${name}`
          .toLowerCase()
          .includes(filter)
      )
        continue;
      let group = groups.get(name);
      if (!group) groups.set(name, (group = { name, situations: [], on: 0 }));
      group.situations.push(situation);
      if (active.has(situation.id)) group.on++;
    }
    return [...groups.values()];
  });

  /** Open when the user opened it; otherwise when something in it is on, a search is typed, or it is the only one. */
  protected isOpen(group: Group): boolean {
    return (
      this.opened().get(group.name) ??
      (group.on > 0 ||
        this.filter().trim() !== '' ||
        this.groups().length === 1)
    );
  }

  protected remember(group: Group, event: Event): void {
    const open = (event.target as HTMLDetailsElement).open;
    if (open === this.isOpen(group)) return;
    this.opened.update((map) => new Map(map).set(group.name, open));
  }

  protected toggle(situation: Situation, enabled: boolean): void {
    this.store.setSituation(this.pack().id, situation.id, enabled);
    void this.announcer.announce(
      enabled
        ? S.situationOn(situation.title)
        : S.situationOff(situation.title),
    );
  }
}
