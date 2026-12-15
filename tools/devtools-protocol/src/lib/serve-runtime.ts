import type { MockRuntime } from '@constantant/openapi-resource-mocks/runtime';
import { PROTOCOL_VERSION, isClientMessage, type ClientMessage, type RuntimeCommand, type RuntimeMessage } from './messages';
import type { Transport } from './transport';

function execute(runtime: MockRuntime, command: RuntimeCommand): unknown {
  switch (command.type) {
    case 'configure':
      return runtime.configure(command.config);
    case 'register':
      return runtime.configureEndpoint(command.endpoint);
    case 'unregister':
      return runtime.unregister(command.key);
    case 'set-behavior':
      return runtime.setBehavior(command.key, command.behavior);
    case 'set-catch-mode':
      return runtime.setCatchMode(command.key, command.enabled);
    case 'answer-held':
      return runtime.answerHeld(command.requestId, command.behavior);
    case 'reload': {
      const controls = runtime.controls(command.key);
      if (!controls) throw new Error(`No mocked endpoint is registered as "${command.key}".`);
      return controls.reload();
    }
    case 'set-strict':
      return runtime.setStrict(command.prefixes);
    case 'observe-requests':
      return runtime.observeRequests();
    case 'record-traffic':
      return runtime.recordTraffic();
    case 'set-chaos':
      return runtime.setChaos(command.chaos);
  }
}

/**
 * Serves `runtime` over `transport`: announces `ready`, answers `hello` with a `welcome` snapshot and then forwards
 * every delta, and runs commands, replying with a `result` after the deltas they caused. Malformed messages are
 * ignored. One transport serves one client at a time; a second `hello` starts over. Returns a function that stops.
 */
export function serveRuntime(runtime: MockRuntime, transport: Transport<RuntimeMessage, ClientMessage>): () => void {
  let unsubscribe: (() => void) | undefined;

  const stopListening = transport.listen((message) => {
    if (!isClientMessage(message)) return;
    if (message.type === 'hello') {
      unsubscribe?.();
      unsubscribe = undefined;
      if (message.version !== PROTOCOL_VERSION) {
        transport.send({ type: 'incompatible', version: PROTOCOL_VERSION });
        return;
      }
      // Subscribe before the snapshot is taken: no change can fall between the two.
      unsubscribe = runtime.subscribe((delta) => transport.send({ type: 'delta', delta }));
      transport.send({ type: 'welcome', version: PROTOCOL_VERSION, snapshot: runtime.snapshot() });
      return;
    }
    let reply: RuntimeMessage;
    try {
      const value = execute(runtime, message.command);
      reply = value === undefined ? { type: 'result', id: message.id, ok: true } : { type: 'result', id: message.id, ok: true, value };
    } catch (error) {
      reply = { type: 'result', id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    transport.send(reply);
  });

  transport.send({ type: 'ready', version: PROTOCOL_VERSION });

  return () => {
    stopListening();
    unsubscribe?.();
  };
}
