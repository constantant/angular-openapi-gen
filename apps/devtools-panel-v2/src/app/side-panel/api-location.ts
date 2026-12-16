import { Component, computed, inject, input, signal } from '@angular/core';
import {
  packOperations,
  suggestBaseUrls,
  type Pack,
  type ResolvedBase,
} from '@angular-openapi-gen/devtools-core';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

/**
 * Where a pack's API is on this site: what the pack's environments say, or what was set by hand, with suggestions
 * from the page's own requests. A pack whose API is not known cannot answer anything, so this says so plainly.
 */
@Component({
  selector: 'app-api-location',
  template: `
    <div class="head">
      <span class="label">{{ S.apiLocation }}</span>
      @if (!editing()) {
        <button
          type="button"
          class="quiet"
          data-action="change-base"
          (click)="startEditing()"
        >
          {{ S.change }}
        </button>
      }
    </div>
    @if (resolved(); as base) {
      <p data-field="base">
        <code>{{ base.base }}</code>
        <small data-field="base-source">{{
          manual() ? S.apiByHand : S.apiFromPack(base.environment ?? '')
        }}</small>
      </p>
    } @else {
      <p class="warning" data-field="base-unknown">{{ S.apiUnknown }}</p>
    }
    @if (editing()) {
      <form class="row" (submit)="$event.preventDefault(); save(draft())">
        <label class="visually-hidden" for="base-input">{{
          S.apiInputLabel
        }}</label>
        <input
          id="base-input"
          type="text"
          data-testid="base"
          [placeholder]="S.apiPlaceholder"
          [value]="draft()"
          (input)="draft.set($any($event.target).value)"
        />
        <button type="submit" data-action="set-base">{{ S.save }}</button>
        <button type="button" class="quiet" (click)="editing.set(false)">
          {{ S.cancel }}
        </button>
      </form>
      @if (manual()) {
        <button
          type="button"
          class="quiet"
          data-action="reset-base"
          (click)="save('')"
        >
          {{ S.usePacks }}
        </button>
      }
    }
    @for (suggestion of suggestions(); track suggestion.baseUrl) {
      <button
        type="button"
        class="suggestion"
        data-action="use-base"
        (click)="save(suggestion.baseUrl)"
      >
        {{ S.suggestion(suggestion.baseUrl, suggestion.operations) }}
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 6px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .label {
      font-weight: 600;
    }
    p {
      margin: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 4px 8px;
      align-items: baseline;
    }
    code {
      overflow-wrap: anywhere;
    }
    small {
      color: var(--muted);
    }
    .row {
      display: flex;
      gap: 8px;
    }
    .row input {
      flex: 1;
      min-width: 0;
    }
    .suggestion {
      justify-self: start;
      text-align: left;
    }
  `,
})
export class ApiLocation {
  protected readonly S = S;
  private readonly store = inject(SITE_STORE);
  readonly pack = input.required<Pack>();
  readonly resolved = input<ResolvedBase | undefined>();
  /** The address set by hand for the site, if any. */
  readonly manual = input<string | undefined>();

  protected readonly editing = signal(false);
  protected readonly draft = signal('');

  /** Addresses the page's own requests point to, other than the one in use. */
  protected readonly suggestions = computed(() => {
    const current = this.resolved()?.base;
    // A relative address (a spec's `/api/v3`) is the same as the suggestion on this site's origin.
    const origin = this.store.origin();
    const absolute =
      current && origin
        ? new URL(current, `${origin}/`).href.replace(/\/+$/, '')
        : current;
    return suggestBaseUrls(
      packOperations(this.pack()),
      this.store.observed(),
    ).filter((s) => s.baseUrl !== current && s.baseUrl !== absolute);
  });

  protected startEditing(): void {
    this.draft.set(this.manual() ?? this.resolved()?.base ?? '');
    this.editing.set(true);
  }

  protected save(base: string): void {
    this.store.setBase(this.pack().id, base);
    this.editing.set(false);
  }
}
