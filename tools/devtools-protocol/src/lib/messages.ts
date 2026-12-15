import type {
  ConfiguredEndpoint,
  MockBehavior,
  MockBehaviorOrCases,
  MockChaos,
  MockRuntimeConfig,
  RuntimeDelta,
  RuntimeSnapshot,
} from '@constantant/openapi-resource-mocks/runtime';

/**
 * The version of the messages below. A client says which one it speaks in `hello`; a runtime that speaks another
 * answers `incompatible`. Bumped on any change a peer of the previous version would misread.
 */
export const PROTOCOL_VERSION = 1;

/** Something a client asks the runtime to do. The answer is a `result` message with the same `id`. */
export type RuntimeCommand =
  /** Endpoints, catch modes and strict mode at once; releases a hold. */
  | { type: 'configure'; config: MockRuntimeConfig }
  /** One endpoint of the tool; an endpoint the app registered keeps its rule. */
  | { type: 'register'; endpoint: ConfiguredEndpoint }
  | { type: 'unregister'; key: string }
  /** What the endpoint answers from now on; `undefined` resets it to what it was registered with. */
  | { type: 'set-behavior'; key: string; behavior?: MockBehaviorOrCases }
  | { type: 'set-catch-mode'; key: string; enabled: boolean }
  /** Answers one held request; the result's `value` is whether it was still held. */
  | { type: 'answer-held'; requestId: string; behavior: MockBehavior }
  /** Re-runs the live resources of the endpoint; the result's `value` is whether any did. */
  | { type: 'reload'; key: string }
  | { type: 'set-strict'; prefixes: string[] | false }
  | { type: 'observe-requests' }
  /** Starts the traffic log (`MockRuntime.recordTraffic`). */
  | { type: 'record-traffic' }
  /** Chaos from now on, or off without `chaos` (`MockRuntime.setChaos`). */
  | { type: 'set-chaos'; chaos?: MockChaos };

/** From a client (the DevTools panel, a test) to the runtime in the page. */
export type ClientMessage =
  /** Start, or start again: the runtime answers `welcome` with a snapshot, then sends every delta. */
  | { type: 'hello'; version: number }
  | { type: 'command'; id: string; command: RuntimeCommand };

/** From the runtime in the page to a client. */
export type RuntimeMessage =
  /** The runtime is up (it was installed, or the page was reloaded): a client says `hello` to follow it. */
  | { type: 'ready'; version: number }
  /** The answer to `hello`. Deltas whose `seq` is not above `snapshot.seq` are already in it. */
  | { type: 'welcome'; version: number; snapshot: RuntimeSnapshot }
  | { type: 'delta'; delta: RuntimeDelta }
  /** Sent after the deltas the command caused, so a client's copy already shows its effect. */
  | { type: 'result'; id: string; ok: true; value?: unknown }
  | { type: 'result'; id: string; ok: false; error: string }
  /** The client's `hello` named a version this runtime does not speak; `version` is the one it does. */
  | { type: 'incompatible'; version: number };

const DELTA_TYPES = new Set<string>([
  'traffic',
  'rule-upserted',
  'rule-removed',
  'event',
  'state',
  'catch-mode',
  'settings',
  'observed',
  'unmatched',
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isString = (value: unknown): value is string => typeof value === 'string';

function isRule(value: unknown): boolean {
  return isObject(value) && isString(value['method']) && isString(value['baseUrl']) && isString(value['path']);
}

function isEndpoint(value: unknown): boolean {
  return (
    isObject(value) &&
    isString(value['key']) &&
    isRule(value['rule']) &&
    (value['id'] === undefined || isString(value['id'])) &&
    (value['behavior'] === undefined || isObject(value['behavior']))
  );
}

/** Whether `value` is a command this protocol version knows, with fields of the right types. */
export function isRuntimeCommand(value: unknown): value is RuntimeCommand {
  if (!isObject(value)) return false;
  switch (value['type']) {
    case 'configure': {
      const config = value['config'];
      return isObject(config) && (config['endpoints'] === undefined || (Array.isArray(config['endpoints']) && config['endpoints'].every(isEndpoint)));
    }
    case 'register':
      return isEndpoint(value['endpoint']);
    case 'unregister':
    case 'reload':
      return isString(value['key']);
    case 'set-behavior':
      return isString(value['key']) && (value['behavior'] === undefined || isObject(value['behavior']));
    case 'set-catch-mode':
      return isString(value['key']) && typeof value['enabled'] === 'boolean';
    case 'answer-held':
      return isString(value['requestId']) && isObject(value['behavior']);
    case 'set-strict':
      return value['prefixes'] === false || (Array.isArray(value['prefixes']) && value['prefixes'].every(isString));
    case 'observe-requests':
    case 'record-traffic':
      return true;
    case 'set-chaos':
      return value['chaos'] === undefined || (isObject(value['chaos']) && typeof value['chaos']['seed'] === 'number');
    default:
      return false;
  }
}

/** Whether `value` is a well-formed {@link ClientMessage}. */
export function isClientMessage(value: unknown): value is ClientMessage {
  if (!isObject(value)) return false;
  if (value['type'] === 'hello') return typeof value['version'] === 'number';
  if (value['type'] === 'command') return isString(value['id']) && isRuntimeCommand(value['command']);
  return false;
}

/**
 * Whether `value` is a well-formed {@link RuntimeMessage}. Checks the envelope and the shape a client relies on (a
 * snapshot's `seq` and `rules`, a delta's `seq` and type), not every field: what a page sends is not trusted.
 */
export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  if (!isObject(value)) return false;
  switch (value['type']) {
    case 'ready':
    case 'incompatible':
      return typeof value['version'] === 'number';
    case 'welcome': {
      const snapshot = value['snapshot'];
      return (
        typeof value['version'] === 'number' &&
        isObject(snapshot) &&
        typeof snapshot['seq'] === 'number' &&
        Array.isArray(snapshot['rules']) &&
        Array.isArray(snapshot['catchModes'])
      );
    }
    case 'delta': {
      const delta = value['delta'];
      return isObject(delta) && typeof delta['seq'] === 'number' && isString(delta['type']) && DELTA_TYPES.has(delta['type']);
    }
    case 'result':
      return isString(value['id']) && (value['ok'] === true || (value['ok'] === false && isString(value['error'])));
    default:
      return false;
  }
}
