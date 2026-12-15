import type { RuntimeSnapshot } from '@constantant/openapi-resource-mocks/runtime';
import { PROTOCOL_VERSION, isRuntimeMessage, type ClientMessage, type RuntimeCommand, type RuntimeMessage } from './messages';
import { applyDelta } from './mirror';
import type { Transport } from './transport';

/**
 * `connecting`: `hello` sent, no snapshot yet (or the copy is being refreshed). `connected`: the snapshot is current.
 * `incompatible`: the runtime speaks another protocol version. `disposed`: {@link RuntimeClient.dispose} was called.
 */
export type ClientStatus = 'connecting' | 'connected' | 'incompatible' | 'disposed';

export interface RuntimeClient {
  status(): ClientStatus;
  /** The client's copy of the runtime; `undefined` until the first `welcome`. Do not mutate it. */
  snapshot(): RuntimeSnapshot | undefined;
  /** The protocol version the runtime speaks, when it answered `incompatible`. */
  runtimeVersion(): number | undefined;
  /** Called after every change of {@link status} or {@link snapshot}. Returns a function that unsubscribes. */
  subscribe(listener: () => void): () => void;
  /**
   * Runs `command` in the page. Resolves with the result's value once the runtime has answered — the snapshot then
   * already shows the command's effect — and rejects with the runtime's error, on timeout, when the runtime restarts
   * or is incompatible, and on dispose.
   */
  command(command: RuntimeCommand): Promise<unknown>;
  /**
   * Says `hello` again, for a channel that was re-established (the page's content script reconnected): the runtime
   * may be a new one that announced `ready` before anyone listened. Commands still waiting are rejected.
   */
  reconnect(): void;
  dispose(): void;
}

export interface RuntimeClientOptions {
  /** How long a command may wait for its result. Default 5000 ms. */
  commandTimeoutMs?: number;
}

/**
 * Follows a runtime over `transport`: says `hello` right away and whenever the runtime announces `ready` (a reloaded
 * page), keeps a copy of its snapshot up to date from the deltas, and starts over with `hello` if a delta is missing.
 * Messages that are not well-formed are ignored.
 */
export function createRuntimeClient(
  transport: Transport<ClientMessage, RuntimeMessage>,
  options: RuntimeClientOptions = {},
): RuntimeClient {
  const timeoutMs = options.commandTimeoutMs ?? 5000;
  const listeners = new Set<() => void>();
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let status: ClientStatus = 'connecting';
  let snapshot: RuntimeSnapshot | undefined;
  let runtimeVersion: number | undefined;
  let nextId = 0;

  const notify = (): void => listeners.forEach((listener) => listener());

  const rejectAll = (reason: string): void => {
    for (const [id, waiting] of pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(reason));
      pending.delete(id);
    }
  };

  const hello = (): void => {
    status = 'connecting';
    transport.send({ type: 'hello', version: PROTOCOL_VERSION });
  };

  const stopListening = transport.listen((message) => {
    if (status === 'disposed' || !isRuntimeMessage(message)) return;
    switch (message.type) {
      case 'ready':
        // A new runtime (the page was reloaded): what was asked of the old one will never be answered.
        rejectAll('The runtime restarted before answering.');
        hello();
        notify();
        return;
      case 'welcome':
        snapshot = message.snapshot;
        status = 'connected';
        notify();
        return;
      case 'delta': {
        if (!snapshot || status !== 'connected' || message.delta.seq <= snapshot.seq) return;
        if (message.delta.seq !== snapshot.seq + 1) {
          hello(); // a delta went missing: the copy cannot be trusted any more
          notify();
          return;
        }
        snapshot = applyDelta(snapshot, message.delta);
        notify();
        return;
      }
      case 'result': {
        const waiting = pending.get(message.id);
        if (!waiting) return;
        pending.delete(message.id);
        clearTimeout(waiting.timer);
        if (message.ok) waiting.resolve(message.value);
        else waiting.reject(new Error(message.error));
        return;
      }
      case 'incompatible':
        status = 'incompatible';
        runtimeVersion = message.version;
        rejectAll(`The runtime speaks protocol version ${message.version}, this client ${PROTOCOL_VERSION}.`);
        notify();
        return;
    }
  });

  hello();

  return {
    status: () => status,
    snapshot: () => snapshot,
    runtimeVersion: () => runtimeVersion,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    command: (command) => {
      if (status === 'disposed') return Promise.reject(new Error('The client was disposed.'));
      if (status === 'incompatible') return Promise.reject(new Error('The runtime speaks another protocol version.'));
      const id = `c${++nextId}`;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`The runtime did not answer "${command.type}" within ${timeoutMs} ms.`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        transport.send({ type: 'command', id, command });
      });
    },
    reconnect: () => {
      if (status === 'disposed') return;
      rejectAll('The connection to the runtime was re-established before it answered.');
      hello();
      notify();
    },
    dispose: () => {
      if (status === 'disposed') return;
      status = 'disposed';
      stopListening();
      rejectAll('The client was disposed.');
      listeners.clear();
    },
  };
}
