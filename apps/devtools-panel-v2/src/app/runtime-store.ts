import {
  InjectionToken,
  computed,
  inject,
  signal,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import type {
  ClientStatus,
  RuntimeCommand,
} from '@angular-openapi-gen/devtools-protocol';
import type {
  RuleSnapshot,
  RuntimeSnapshot,
  TrafficEntry,
} from '@constantant/openapi-resource-mocks/runtime';
import { PANEL_CONNECTION } from './panel-context';

/** The page's runtime as the protocol client copies it, and the commands the DevTools panel sends it. */
export interface RuntimeStore {
  readonly status: Signal<ClientStatus>;
  readonly snapshot: Signal<RuntimeSnapshot | undefined>;
  readonly rules: Signal<readonly RuleSnapshot[]>;
  /** The traffic log, oldest first; empty when the runtime does not record it. */
  readonly traffic: Signal<readonly TrafficEntry[]>;
  /** Requests waiting for someone to answer them. */
  readonly held: Signal<readonly TrafficEntry[]>;
  /** The last command that failed, in words; `''` when the last one worked. */
  readonly error: WritableSignal<string>;
  /** Runs a command in the page; a failure shows in {@link error} (and rejects). */
  run(command: RuntimeCommand): Promise<unknown>;
}

export const RUNTIME_STORE = new InjectionToken<RuntimeStore>('RUNTIME_STORE', {
  providedIn: 'root',
  factory: () => {
    const { client } = inject(PANEL_CONNECTION);
    const status = signal<ClientStatus>(client.status());
    const snapshot = signal<RuntimeSnapshot | undefined>(client.snapshot());
    const error = signal('');
    let asked = false;
    client.subscribe(() => {
      status.set(client.status());
      const current = client.snapshot();
      snapshot.set(current);
      // A runtime that does not record traffic yet (one an app installed itself): ask it to.
      if (current && current.traffic === false && !asked) {
        asked = true;
        void client.command({ type: 'record-traffic' }).catch(() => undefined);
      }
      if (!current) asked = false;
    });
    const traffic = computed(() => snapshot()?.traffic || []);
    return {
      status,
      snapshot,
      rules: computed(() => snapshot()?.rules ?? []),
      traffic,
      held: computed(() =>
        traffic().filter((entry) => entry.outcome === 'held'),
      ),
      error,
      async run(command) {
        try {
          const value = await client.command(command);
          error.set('');
          return value;
        } catch (reason) {
          error.set(reason instanceof Error ? reason.message : String(reason));
          throw reason;
        }
      },
    };
  },
});
