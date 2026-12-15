import { Component, inject, input } from '@angular/core';
import type { ChaosSetting } from '@angular-openapi-gen/devtools-core';
import { SITE_STORE } from '../site-store';
import { S } from '../strings';

const newSeed = (): number => Math.floor(Math.random() * 1_000_000);

/**
 * Chaos on the site's API, for testers: some requests fail or slow down, as on a bad connection. Every run has a
 * number (the seed): the same number gives the same failures again, so a report can reproduce it.
 */
@Component({
  selector: 'app-chaos-control',
  template: `
    <section class="chaos" data-testid="chaos" [attr.aria-label]="S.chaosTitle">
      <div class="head">
        <label for="chaos-level">{{ S.chaosTitle }}</label>
        <select
          id="chaos-level"
          data-testid="chaos-level"
          [value]="setting()?.level ?? 'off'"
          (change)="setLevel($any($event.target).value)"
        >
          <option value="off" [selected]="!setting()">{{ S.chaosOff }}</option>
          <option value="light" [selected]="setting()?.level === 'light'">
            {{ S.chaosLight }}
          </option>
          <option value="heavy" [selected]="setting()?.level === 'heavy'">
            {{ S.chaosHeavy }}
          </option>
        </select>
      </div>
      <p class="muted">{{ S.chaosText }}</p>
      @if (setting(); as chaos) {
        <p class="run">
          <span data-testid="chaos-seed">{{ S.chaosRun(chaos.seed) }}</span>
          <button
            type="button"
            class="quiet"
            data-testid="chaos-new-run"
            [title]="S.chaosNewRunHint"
            (click)="store.setChaos({ level: chaos.level, seed: newSeed() })"
          >
            {{ S.chaosNewRun }}
          </button>
        </p>
      }
    </section>
  `,
  styles: `
    .chaos {
      display: grid;
      gap: 4px;
    }
    .head {
      display: flex;
      gap: 8px;
      align-items: center;
      justify-content: space-between;
      font-weight: 600;
    }
    p {
      margin: 0;
    }
    .run {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .muted {
      color: var(--muted);
    }
  `,
})
export class ChaosControl {
  protected readonly S = S;
  protected readonly store = inject(SITE_STORE);
  protected readonly newSeed = newSeed;
  readonly setting = input<ChaosSetting | undefined>();

  protected setLevel(level: string): void {
    if (level === 'light' || level === 'heavy')
      this.store.setChaos({ level, seed: this.setting()?.seed ?? newSeed() });
    else this.store.setChaos(null);
  }
}
