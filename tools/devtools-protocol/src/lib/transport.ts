import type { ClientMessage, RuntimeMessage } from './messages';

/**
 * One side of a two-way channel: `send` delivers to the other side, `listen` receives what it sends. Messages must be
 * structured-cloneable; a transport may deliver them synchronously or later, but always in order.
 */
export interface Transport<Out, In> {
  send(message: Out): void;
  /** Returns a function that stops listening. Received messages are unchecked: validate them before use. */
  listen(handler: (message: In) => void): () => void;
}

/** The DOM events the page-side transports use: the runtime and a content script meet on `document`. */
export const PROTOCOL_EVENTS = {
  toRuntime: 'oarm-protocol:to-runtime',
  toClient: 'oarm-protocol:to-client',
} as const;

/** A transport over DOM `CustomEvent`s on `target`: sends as `events.send`, receives `events.receive`. */
export function domTransport<Out, In>(target: EventTarget, events: { send: string; receive: string }): Transport<Out, In> {
  return {
    send: (message) => {
      target.dispatchEvent(new CustomEvent(events.send, { detail: message }));
    },
    listen: (handler) => {
      const listener = (event: Event): void => handler((event as CustomEvent<In>).detail);
      target.addEventListener(events.receive, listener);
      return () => target.removeEventListener(events.receive, listener);
    },
  };
}

/** The runtime's end of the page channel (for `serveRuntime` in the page). */
export function runtimeDomTransport(target: EventTarget = document): Transport<RuntimeMessage, ClientMessage> {
  return domTransport(target, { send: PROTOCOL_EVENTS.toClient, receive: PROTOCOL_EVENTS.toRuntime });
}

/** The client's end of the page channel (a content script, or a client in the page itself). */
export function clientDomTransport(target: EventTarget = document): Transport<ClientMessage, RuntimeMessage> {
  return domTransport(target, { send: PROTOCOL_EVENTS.toRuntime, receive: PROTOCOL_EVENTS.toClient });
}

/**
 * Two connected in-memory transports, for tests and for running a client beside a runtime without a browser
 * boundary. Each message is structured-cloned and delivered in a microtask, as across a real boundary, so a message
 * that would not survive `postMessage` fails here too.
 */
export function memoryChannel<A, B>(): [Transport<A, B>, Transport<B, A>] {
  const toA = new Set<(message: B) => void>();
  const toB = new Set<(message: A) => void>();
  const deliver = <T>(handlers: Set<(message: T) => void>, message: T): void => {
    const copy = structuredClone(message);
    queueMicrotask(() => handlers.forEach((handler) => handler(copy)));
  };
  const end = <Out, In>(out: Set<(message: Out) => void>, own: Set<(message: In) => void>): Transport<Out, In> => ({
    send: (message) => deliver(out, message),
    listen: (handler) => {
      own.add(handler);
      return () => own.delete(handler);
    },
  });
  return [end<A, B>(toB, toA), end<B, A>(toA, toB)];
}
