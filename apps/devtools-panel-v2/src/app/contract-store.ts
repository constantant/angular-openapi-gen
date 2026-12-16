import { InjectionToken, computed, inject, type Signal } from '@angular/core';
import {
  checkPack,
  driftOf,
  operationIndex,
  type DriftResult,
  type IndexedOperation,
  type Pack,
  type StaleAnswer,
} from '@angular-openapi-gen/devtools-core';
import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { RUNTIME_STORE } from './runtime-store';
import { SITE_STORE } from './site-store';

/** What the real API answered, per operation of the site's packs, against their response schemas. */
export interface OperationContract {
  packId: string;
  operationId: string;
  checked: number;
  drifted: number;
  /** The last answer that did not fit, and why. */
  last?: { entry: TrafficEntry; drift: DriftResult };
}

/** Real answers checked against the packs' response schemas (drift), and packs whose own answers are stale. */
export interface ContractStore {
  /** By traffic entry id: every real JSON answer that could be checked. */
  readonly drifts: Signal<ReadonlyMap<string, DriftResult>>;
  readonly operations: Signal<readonly OperationContract[]>;
  readonly stale: Signal<ReadonlyArray<StaleAnswer & { packId: string }>>;
  /** The operations of the site's packs, located for the site: which operation a request is. */
  readonly index: Signal<readonly IndexedOperation[]>;
}

export const CONTRACT_STORE = new InjectionToken<ContractStore>(
  'CONTRACT_STORE',
  {
    providedIn: 'root',
    factory: () => {
      const site = inject(SITE_STORE);
      const runtime = inject(RUNTIME_STORE);
      const packs = computed<readonly Pack[]>(() => site.packs()?.packs ?? []);
      const byId = computed(() =>
        Object.fromEntries(packs().map((pack) => [pack.id, pack])),
      );
      const index = computed(() => {
        const state = site.packs();
        const origin = site.origin();
        if (!state || !origin) return [];
        const bases: Record<string, string | undefined> = {};
        for (const [id, resolved] of Object.entries(state.bases))
          bases[id] = resolved?.base;
        return operationIndex(state.packs, `${origin}/`, bases);
      });

      // An entry is sent again each time it changes; a finished one is checked once per index.
      let memoFor: unknown;
      const memo = new Map<string, DriftResult | null>();
      const drifts = computed(() => {
        const current = index();
        const packsById = byId();
        if (memoFor !== current) {
          memo.clear();
          memoFor = current;
        }
        const out = new Map<string, DriftResult>();
        if (current.length === 0) return out;
        for (const entry of runtime.traffic()) {
          if (entry.outcome !== 'real') continue;
          const id = `${entry.id}\n${entry.status}`;
          let result = memo.get(id);
          if (result === undefined) {
            result = driftOf(entry, current, packsById) ?? null;
            memo.set(id, result);
          }
          if (result) out.set(entry.id, result);
        }
        return out;
      });

      const operations = computed(() => {
        const groups = new Map<string, OperationContract>();
        const traffic = new Map(runtime.traffic().map((e) => [e.id, e]));
        for (const [id, drift] of drifts()) {
          const key = `${drift.packId}\n${drift.operationId}`;
          let group = groups.get(key);
          if (!group)
            groups.set(
              key,
              (group = {
                packId: drift.packId,
                operationId: drift.operationId,
                checked: 0,
                drifted: 0,
              }),
            );
          group.checked++;
          const entry = traffic.get(id);
          if (drift.problems.length > 0) {
            group.drifted++;
            if (entry) group.last = { entry, drift };
          }
        }
        return [...groups.values()].sort(
          (a, b) =>
            b.drifted - a.drifted || a.operationId.localeCompare(b.operationId),
        );
      });

      const stale = computed(() =>
        packs().flatMap((pack) =>
          checkPack(pack).map((answer) => ({ ...answer, packId: pack.id })),
        ),
      );

      return { drifts, operations, stale, index };
    },
  },
);
