import type { MockEvent, MockProgress, MockRequestInfo } from '../mock-events';
import type { MockResourceMeta } from '../mock-resource-meta';
import type { WindowMockEntry } from '../window-mock-entry';
import { isJsonContentType, pageHref } from './transport-utils';
import { compileEndpointRule, isUnderPrefix, type EndpointMatcher, type EndpointRule } from './url-matcher';
import { MAX_TRAFFIC, isSettled, trafficBody, type TrafficEntry } from './traffic';
import { ChaosDice, checkChaos, type ChaosFate, type MockChaos } from './chaos';

/**
 * How a mocked endpoint answers. `value` is sent as the response body (JSON unless it is a string,
 * `Blob` or `ArrayBuffer`); `error` is sent as the body of a failing response (`status` defaults to
 * 500), so the app sees a real `HttpErrorResponse`. `loading` holds every request open until the
 * endpoint is resolved or failed. `T` is the type of `value`: generated mock files pass the
 * endpoint's response type, the runtime itself works with `unknown`.
 */
export type MockBehavior<T = unknown> = (
  | { value: T; delay?: number; status?: number; headers?: Record<string, string> }
  | { loading: true }
  | { error: unknown; delay?: number; status?: number; headers?: Record<string, string> }
  /** The request fails without a response, as when the server is unreachable: `fetch` rejects, XHR fires `error`. */
  | { networkError: true; delay?: number }
  /**
   * The request is never answered, as when the server hangs. It ends only when the app gives up: it aborts (an RxJS
   * `timeout()`, `AbortSignal.timeout()`), or an `XMLHttpRequest` with a `timeout` fires `timeout`.
   */
  | { timeout: true }
  /** The request is held, like catch mode, until it is answered from outside (DevTools, `resolve`, …). */
  | { break: true }
  /** The request goes to the real API; useful as one case of {@link MockCases} or one step of a sequence. */
  | { passthrough: true }
) & {
  /** Transfer progress reported to the request before it is answered (or while it is held). */
  progress?: MockProgress[];
};

/** What a request must carry for a case to apply. Values are compared as the wire has them: strings. */
export interface MockRequestMatch {
  /** The path parameters, in template order (`/bonds/{isin}` → `['XS0000000001']`). */
  path?: string[];
  /** Query parameters that must be present with these values; others may be there too. */
  query?: Record<string, string | string[]>;
  /** Headers the app set that must have these values (names in any casing); others may be there too. */
  headers?: Record<string, string>;
  /**
   * What the JSON body must contain: objects match when every property given matches (others may be there too),
   * arrays and other values must be equal.
   */
  body?: unknown;
}

/**
 * Different answers for different requests of one endpoint, e.g. one bond found and another refused: the first case
 * whose `when` matches answers, else `otherwise` (no answer at all when it is absent: the request goes on as if the
 * endpoint had no behavior). Serializable, so a tool outside the page (Playwright, DevTools) can send it.
 */
export interface MockCases {
  cases: Array<{ when: MockRequestMatch; then: MockAnswer }>;
  otherwise?: MockAnswer;
}

/**
 * Answers in turn: each request takes the next entry, and the last one repeats (a 401 and then the data, a slow
 * first page and a quick second). The count starts again whenever the endpoint is given a new behavior.
 */
export interface MockSequence {
  sequence: MockBehavior[];
}

/** One answer, or answers in turn. */
export type MockAnswer = MockBehavior | MockSequence;

/** A behavior, answers in turn, or cases that pick one per request. */
export type MockBehaviorOrCases = MockAnswer | MockCases;

/** What a request matched: its path parameters and query, read from the wire, and what it carried. */
interface RequestParts {
  pathParams: string[];
  query: Record<string, string | string[]>;
  /** Lower-cased names. */
  headers?: Record<string, string>;
  body?: unknown;
}

function sameValue(expected: string | string[], actual: string | string[] | undefined): boolean {
  if (actual === undefined) return false;
  const a = Array.isArray(expected) ? expected : [expected];
  const b = Array.isArray(actual) ? actual : [actual];
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Objects match on the properties `expected` names; arrays and other values must be equal. */
function containsBody(expected: unknown, actual: unknown): boolean {
  if (isPlainObject(expected)) {
    return isPlainObject(actual) && Object.entries(expected).every(([name, value]) => containsBody(value, actual[name]));
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => equalBody(v, actual[i]));
  }
  return Object.is(expected, actual);
}

function equalBody(expected: unknown, actual: unknown): boolean {
  if (isPlainObject(expected)) {
    return isPlainObject(actual) && Object.keys(expected).length === Object.keys(actual).length && containsBody(expected, actual);
  }
  return containsBody(expected, actual);
}

function matches(when: MockRequestMatch, parts: RequestParts): boolean {
  if (when.path && !when.path.every((v, i) => parts.pathParams[i] === v)) return false;
  if (!Object.entries(when.query ?? {}).every(([name, value]) => sameValue(value, parts.query[name]))) return false;
  const headers = parts.headers ?? {};
  if (!Object.entries(when.headers ?? {}).every(([name, value]) => headers[name.toLowerCase()] === value)) return false;
  return when.body === undefined || containsBody(when.body, parts.body);
}

/**
 * The behavior that answers a request: the behavior itself, the matching case of cases, and of a sequence the entry
 * `next` gives (it counts the requests that sequence has answered).
 */
export function pickBehavior(
  behavior: MockBehaviorOrCases | undefined,
  parts: RequestParts | undefined,
  next: (sequence: MockSequence) => number = () => 0,
): MockBehavior | undefined {
  let answer: MockAnswer | undefined = behavior as MockAnswer | undefined;
  if (behavior && 'cases' in behavior) {
    const hit = parts ? behavior.cases.find((c) => matches(c.when, parts)) : undefined;
    answer = hit ? hit.then : behavior.otherwise;
  }
  if (!answer || !('sequence' in answer)) return answer;
  if (answer.sequence.length === 0) return undefined;
  return answer.sequence[Math.min(next(answer), answer.sequence.length - 1)];
}

export interface MockResponse {
  status: number;
  /** Lower-cased header names; includes the `content-type` of `body`. */
  headers: Record<string, string>;
  /** The body as sent on the wire. */
  body: string | Blob | ArrayBuffer | undefined;
  /** The value the body was encoded from. */
  value: unknown;
}

/**
 * `'passthrough'` tells the patched `fetch` / `XMLHttpRequest` to perform the real request; `'network-error'` to fail
 * it without a response.
 */
export type MockResult = MockResponse | 'passthrough' | 'network-error';

export interface InterceptedRequest {
  method: string;
  url: string;
  /** Request body, already parsed when it was JSON. */
  body?: unknown;
  /** Headers the app set, lower-cased names. */
  headers?: Record<string, string>;
  /** The body as sent, when it was a string. */
  raw?: string;
}

/** A request strict mode refused: it matched no endpoint, or one without a behavior. */
export interface UnmatchedRequest {
  /** Upper-case HTTP method. */
  method: string;
  url: string;
  reason: 'no-endpoint' | 'no-behavior';
  /** The endpoint, for `no-behavior`. */
  key?: string;
  ts: number;
}

/** What the state of an endpoint shows as its error after a `networkError` answer. */
const NETWORK_ERROR = { networkError: true };

/** The status strict mode answers a refused request with. */
export const UNMATCHED_STATUS = 501;

export interface Interception {
  result: Promise<MockResult>;
  /** Transfer progress reported for this request while it is held (`setProgress` / `simulateProgress`). */
  onProgress(cb: (progress: MockProgress) => void): void;
  /** The caller aborted: stop any pending delay and forget the request. */
  cancel(): void;
}

/** One endpoint handed to {@link MockRuntime.configure} by a tool outside the app (the DevTools extension). */
export interface ConfiguredEndpoint {
  key: string;
  /**
   * The rule ID the tool knows the endpoint by; generated when absent or already taken. Ignored for a
   * key that is registered already: a rule keeps its ID for as long as the runtime has it.
   */
  id?: string;
  rule: EndpointRule;
  meta?: MockResourceMeta;
  /** What the tool last set (`resolve` / `fail` / `setLoading` / cases); `reset()` drops it. */
  behavior?: MockBehaviorOrCases;
}

export interface MockRuntimeConfig {
  endpoints?: ConfiguredEndpoint[];
  catchModes?: Record<string, boolean>;
  /** URL prefixes strict mode covers, or `false` to turn it off; see {@link MockRuntime.setStrict}. */
  strict?: string[] | false;
}

/** A request the page made, as kept by {@link MockRuntime.observeRequests}: no query, no body. */
export interface ObservedRequest {
  /** Upper-case HTTP method. */
  method: string;
  /** Absolute URL without query and fragment. */
  url: string;
}

/** How many distinct requests {@link MockRuntime.observeRequests} keeps. */
const MAX_OBSERVED = 300;

/** A real response larger than this is not kept as an example. */
const MAX_REAL_BODY = 512 * 1024;
/** Total size of the real responses kept for requests no endpoint is registered for yet. */
const MAX_UNCLAIMED_BODIES = 4 * 1024 * 1024;

/** What a transport hands to {@link MockRuntime.realResponse} after a request reached the real API. */
export interface RealResponse {
  method: string;
  url: string;
  status: number;
  contentType: string | null;
  /** Reads the body as text; only called when the runtime wants it, and at most once. */
  text(): Promise<string> | string;
  /** The object the transport handed to {@link MockRuntime.intercept}, so the traffic log finds the request. */
  request?: InterceptedRequest;
}

interface UnclaimedResponse {
  method: string;
  url: string;
  status: number;
  value: unknown;
  size: number;
}

export interface MockRegistration {
  meta?: MockResourceMeta;
  /** A fixed behavior, cases per request, or a function asked once per request (e.g. to step through a sequence). */
  behavior?: MockBehaviorOrCases | (() => MockBehavior | undefined);
}

/**
 * Who registered an endpoint: the app (`provideMockEndpoint`, `/testing`, {@link MockRuntime.register}) or a tool
 * from outside it ({@link MockRuntime.configure}, the `register` control event). An app that registers a key a tool
 * created takes it over: the source becomes `'app'`.
 */
export type RuleSource = 'app' | 'tool';

/** What an endpoint shows right now, as `getState()` reports it. */
export interface RuleState {
  status: string;
  value: unknown;
  error: unknown;
  progress: MockProgress | undefined;
  requestCount: number;
}

/** A request held open by catch mode. Binary args are replaced by placeholders (`[Blob]`, `[FormData]`, …). */
export interface HeldRequest {
  requestId: string;
  args: unknown[];
  ts: number;
}

/** One registered endpoint, as {@link MockRuntime.snapshot} and its deltas describe it. */
export interface RuleSnapshot {
  /** Stable for as long as the runtime has the endpoint, re-registration included. */
  id: string;
  key: string;
  source: RuleSource;
  rule: EndpointRule;
  meta?: MockResourceMeta;
  /**
   * What answers the next request: what was set from outside, else what the endpoint was registered with. Absent when
   * nothing is set, or when a function decides per request (`dynamic`). Shared with the runtime: do not mutate it.
   */
  behavior?: MockBehaviorOrCases;
  /** `behavior` was set at runtime (`resolve`, `fail`, `setBehavior`, the DevTools panel) and wins until `reset()`. */
  overridden: boolean;
  /** The endpoint was registered with a function that picks a behavior per request. */
  dynamic: boolean;
  catchMode: boolean;
  state: RuleState;
  /** Requests catch mode is holding open, oldest first. */
  held: HeldRequest[];
}

/** The version of {@link RuntimeSnapshot} and {@link RuntimeDelta}; bumped on any incompatible change. */
export const RUNTIME_SNAPSHOT_VERSION = 1;

/** Everything a tool needs to show the runtime, read at once with {@link MockRuntime.snapshot}. */
export interface RuntimeSnapshot {
  version: typeof RUNTIME_SNAPSHOT_VERSION;
  /** The `seq` of the last delta sent before the snapshot was taken: later deltas are newer than it. */
  seq: number;
  /** In registration order. */
  rules: RuleSnapshot[];
  /** Keys with catch mode on, registered or not. */
  catchModes: string[];
  strict: string[] | false;
  /** Requests are parked until `configure()`; see {@link MockRuntime.hold}. */
  holding: boolean;
  /** The distinct requests seen, or `false` when {@link MockRuntime.observeRequests} was never called. */
  observed: ObservedRequest[] | false;
  unmatched: UnmatchedRequest[];
  /** The requests recorded, oldest first, or `false` when {@link MockRuntime.recordTraffic} was never called. */
  traffic: TrafficEntry[] | false;
  /** Chaos settings, or `false` when off; see {@link MockRuntime.setChaos}. */
  chaos: MockChaos | false;
}

/**
 * A change, delivered to {@link MockRuntime.subscribe} listeners synchronously as it happens. `seq` increases by one
 * per delta. Every delta is structured-cloneable, so a tool can forward it as is (DOM event, `postMessage`).
 */
export type RuntimeDelta = { seq: number } & (
  /**
   * Registered, or its configuration changed: rule, meta, behavior, catch mode or source. `registered` is true when it
   * was (re-)registered: it moved to the end of {@link RuntimeSnapshot.rules}, where it wins ties when matching.
   */
  | { type: 'rule-upserted'; rule: RuleSnapshot; registered: boolean }
  | { type: 'rule-removed'; id: string; key: string }
  /** Something happened to an endpoint (a request, a response, …); `state` and `held` are as it left them. */
  | { type: 'event'; id: string; key: string; event: MockEvent; state: RuleState; held: HeldRequest[] }
  /** The state or held requests of an endpoint changed without an event (a request began, passed through, was aborted). */
  | { type: 'state'; id: string; key: string; state: RuleState; held: HeldRequest[] }
  /** Catch mode of a key changed, registered or not. */
  | { type: 'catch-mode'; key: string; enabled: boolean }
  /**
   * `observing`: {@link MockRuntime.observeRequests} was called, so {@link RuntimeSnapshot.observed} is a list;
   * `recording`: {@link MockRuntime.recordTraffic} was, so {@link RuntimeSnapshot.traffic} is.
   */
  | {
      type: 'settings';
      strict: string[] | false;
      holding: boolean;
      observing: boolean;
      recording: boolean;
      chaos: MockChaos | false;
    }
  | { type: 'observed'; request: ObservedRequest }
  | { type: 'unmatched'; request: UnmatchedRequest }
  /** A request was recorded, or what happened to it changed: the entry replaces the one with its `id`. */
  | { type: 'traffic'; entry: TrafficEntry }
);

/** Distributes `Omit` over a union, so each delta keeps its own fields. */
type DeltaInput = RuntimeDelta extends infer D ? (D extends RuntimeDelta ? Omit<D, 'seq'> : never) : never;

interface Pending {
  settle(result: MockResult): void;
  /** Set while the request is held by catch mode or a `break` behavior. */
  caught?: { requestId: string; args: unknown[]; ts: number };
  /** The request's args and what it carried, for the `caught` event of a `break` applied later. */
  request: { args: unknown[]; info: MockRequestInfo };
  timer?: ReturnType<typeof setTimeout>;
  progress?: (progress: MockProgress) => void;
  /** What the request matched, to pick a case for it whenever a behavior is applied. */
  parts?: RequestParts;
  /** Its entry in the traffic log, while {@link MockRuntime.recordTraffic} is on. */
  traffic?: TrafficEntry;
}

/** What a generated `httpResource` token hands to `globalThis.__oarmTrack__`. */
interface Reloadable {
  reload(): boolean;
}

/** `WeakRef`, typed locally so the package compiles for consumers whose `lib` predates ES2021. */
interface WeakHandle<T> {
  deref(): T | undefined;
}
const WeakRefCtor = (globalThis as { WeakRef?: new <T extends object>(target: T) => WeakHandle<T> }).WeakRef;

/** How long a reload started by a mock edit may take to reach the transport. */
const PUSH_WINDOW_MS = 2000;

interface Entry {
  id: string;
  key: string;
  source: RuleSource;
  rule: EndpointRule;
  matcher: EndpointMatcher;
  order: number;
  meta?: MockResourceMeta;
  initial?: MockBehaviorOrCases | (() => MockBehavior | undefined);
  /** Set from the window API / DevTools panel; wins over `initial` until `reset()`. */
  override?: MockBehaviorOrCases;
  pending: Set<Pending>;
  history: MockEvent[];
  listeners: Set<(event: MockEvent) => void>;
  state: RuleState;
  /** Requests expected from resources reloaded by a mock edit: they are answered, never caught. */
  pushed: { count: number; until: number };
  /** How many requests each sequence of the endpoint has answered (a new behavior is a new object, a new count). */
  steps: WeakMap<MockSequence, number>;
  /** The controls of the endpoint, also published as `window.__openApiMocks__[key]`. */
  api?: WindowMockEntry;
}

interface ControlDetail {
  key: string;
  action: string;
  value?: unknown;
  status?: number;
  delayMs?: number;
  progressType?: 'upload' | 'download';
  loaded?: number;
  total?: number;
  steps?: number;
  rule?: EndpointRule;
  meta?: MockResourceMeta;
  behavior?: MockBehaviorOrCases;
  config?: MockRuntimeConfig;
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

function isBinary(value: unknown): value is Blob | ArrayBuffer {
  return (
    (typeof Blob !== 'undefined' && value instanceof Blob) ||
    (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer)
  );
}

/**
 * Everything is sent as JSON — a string value too, because a JSON endpoint parses its body — except
 * binary values and the string of an endpoint whose response is declared as text.
 */
/** A behavior that answers with a response. */
type AnsweringBehavior = Extract<MockBehavior, { value: unknown } | { error: unknown }>;

function answers(behavior: MockBehavior): behavior is AnsweringBehavior {
  return 'value' in behavior || 'error' in behavior;
}

function toResponse(behavior: AnsweringBehavior, meta?: MockResourceMeta): MockResponse {
  const failed = 'error' in behavior;
  const value = failed ? behavior.error : behavior.value;
  const headers: Record<string, string> = {};
  let body: MockResponse['body'];
  if (isBinary(value)) {
    body = value;
  } else if (value !== undefined) {
    const asText = !failed && meta?.responseType === 'text' && typeof value === 'string';
    body = asText ? value : JSON.stringify(value);
    headers['content-type'] = asText ? 'text/plain' : 'application/json';
  }
  for (const [name, header] of Object.entries(behavior.headers ?? {})) headers[name.toLowerCase()] = header;
  return { status: behavior.status ?? (failed ? 500 : value === undefined ? 204 : 200), headers, body, value };
}

function sanitizeArg(arg: unknown): unknown {
  if (typeof FormData !== 'undefined' && arg instanceof FormData) return '[FormData]';
  if (typeof File !== 'undefined' && arg instanceof File) return `[File: ${arg.name}]`;
  if (typeof Blob !== 'undefined' && arg instanceof Blob) return '[Blob]';
  if (typeof ArrayBuffer !== 'undefined' && arg instanceof ArrayBuffer) return '[ArrayBuffer]';
  return arg;
}

/**
 * Framework-free mock registry behind the patched `fetch` / `XMLHttpRequest`.
 *
 * Endpoints are registered as method + base URL + path template. A request that matches a
 * registered endpoint is answered here without touching the network; anything else — and any
 * registered endpoint that has no behavior yet — passes through to the real API.
 */
export class MockRuntime {
  private readonly entries = new Map<string, Entry>();
  private readonly catchModeKeys = new Set<string>();
  private readonly resources = new Map<string, Set<WeakHandle<Reloadable>>>();
  /** Requests made while the configuration is still on its way; see {@link hold}. */
  private held: Array<() => void> | undefined;
  /** Distinct requests seen by the transports, keyed by method + URL; see {@link observeRequests}. */
  private observed: Map<string, ObservedRequest> | undefined;
  /** Real responses to requests that matched no endpoint, kept while observing; see {@link realResponse}. */
  private readonly unclaimed = new Map<string, UnclaimedResponse>();
  private unclaimedSize = 0;
  /** URL prefixes under which nothing may reach the network; see {@link setStrict}. */
  private strictPrefixes: string[] | undefined;
  private readonly unmatched: UnmatchedRequest[] = [];
  /** Every request, while recording; see {@link recordTraffic}. */
  private traffic: TrafficEntry[] | undefined;
  private trafficCount = 0;
  private dice: ChaosDice | undefined;
  private readonly trafficOf = new WeakMap<InterceptedRequest, TrafficEntry>();
  private order = 0;
  private reqCount = 0;
  private idCount = 0;
  private readonly subscribers = new Set<(delta: RuntimeDelta) => void>();
  private seq = 0;
  private readonly onControl = (e: Event): void => this.control((e as CustomEvent<ControlDetail>).detail);

  constructor() {
    if (typeof document === 'undefined') return;

    // Catch modes injected by the DevTools extension at navigation start, so the very first
    // request of the page is already held.
    const globals = window as unknown as Record<string, unknown>;
    const pending = globals['__oarmPendingCatch__'];
    if (pending && typeof pending === 'object') {
      for (const [key, enabled] of Object.entries(pending as Record<string, boolean>)) {
        if (enabled) this.catchModeKeys.add(key);
      }
      delete globals['__oarmPendingCatch__'];
    }

    document.addEventListener('openapi-mock-control', this.onControl);
  }

  /**
   * Remembers a live `httpResource` created by a generated token, so that editing the mock of
   * `key` can re-run it. Held weakly: a destroyed component's resources just drop out.
   */
  track(key: string, ref: Reloadable): void {
    if (!WeakRefCtor) return;
    let refs = this.resources.get(key);
    if (!refs) this.resources.set(key, (refs = new Set()));
    for (const known of refs) if (!known.deref()) refs.delete(known);
    refs.add(new WeakRefCtor(ref));
  }

  /** Re-runs the live resources of `entry`. Returns how many started a new request. */
  private reloadLive(entry: Entry): number {
    let reloaded = 0;
    for (const known of this.resources.get(entry.key) ?? []) {
      if (known.deref()?.reload()) reloaded++;
    }
    if (reloaded > 0) entry.pushed = { count: reloaded, until: Date.now() + PUSH_WINDOW_MS };
    return reloaded;
  }

  /** Removes every endpoint and stops listening for control events. */
  dispose(): void {
    this.resources.clear();
    for (const key of [...this.entries.keys()]) this.unregister(key);
    this.subscribers.clear();
    if (typeof document !== 'undefined') document.removeEventListener('openapi-mock-control', this.onControl);
  }

  /**
   * Registers (or re-registers) an endpoint. Re-registering a key keeps its ID, override, catch mode
   * and history, so an endpoint created from the DevTools panel is taken over in place when the
   * app registers the same key. Returns a function that removes the endpoint.
   */
  register(key: string, rule: EndpointRule, registration: MockRegistration = {}): () => void {
    this.add(key, rule, registration, 'app');
    return () => this.unregister(key);
  }

  /** The ID of the endpoint registered as `key`; see {@link RuleSnapshot.id}. */
  ruleId(key: string): string | undefined {
    return this.entries.get(key)?.id;
  }

  private newId(wanted: string | undefined): string {
    const taken = (id: string): boolean => [...this.entries.values()].some((e) => e.id === id);
    if (wanted && !taken(wanted)) return wanted;
    let id: string;
    do id = `rule-${++this.idCount}`; while (taken(id));
    return id;
  }

  private add(
    key: string,
    rule: EndpointRule,
    registration: MockRegistration & { id?: string; override?: MockBehaviorOrCases },
    source: RuleSource,
  ): void {
    const existing = this.entries.get(key);
    const entry: Entry = existing ?? {
      id: this.newId(registration.id),
      key,
      source,
      rule,
      matcher: compileEndpointRule(rule),
      order: 0,
      pending: new Set(),
      history: [],
      listeners: new Set(),
      state: { status: 'idle', value: undefined, error: undefined, progress: undefined, requestCount: 0 },
      pushed: { count: 0, until: 0 },
      steps: new WeakMap(),
    };
    entry.rule = rule;
    entry.matcher = compileEndpointRule(rule);
    entry.source = source;
    entry.order = ++this.order;
    if (registration.meta) entry.meta = registration.meta;
    if (registration.behavior) entry.initial = registration.behavior;
    if (registration.override) entry.override = registration.override;
    this.entries.set(key, entry);
    this.ruleChanged(entry, true);
    if (!existing) {
      this.exposeToWindow(entry);
      this.claimRealResponse(entry);
    }
  }

  unregister(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    for (const pending of [...entry.pending]) this.finish(entry, pending, 'passthrough');
    this.entries.delete(key);
    if (typeof window !== 'undefined') delete window.__openApiMocks__?.[key];
    this.publish({ type: 'rule-removed', id: entry.id, key });
    // Live resources of the endpoint ask again: the real API answers them now.
    if (entry.override !== undefined || entry.initial !== undefined) {
      for (const known of this.resources.get(key) ?? []) known.deref()?.reload();
    }
  }

  /**
   * Everything a tool needs to show the runtime: the endpoints with their rule, behavior, state and held requests,
   * plus catch modes, strict mode, hold and the requests seen. Structured-cloneable. To follow changes without a
   * gap, {@link subscribe} first, then take the snapshot and drop deltas whose `seq` is not above its `seq`.
   */
  snapshot(): RuntimeSnapshot {
    return {
      version: RUNTIME_SNAPSHOT_VERSION,
      seq: this.seq,
      rules: [...this.entries.values()].sort((a, b) => a.order - b.order).map((entry) => this.describe(entry)),
      catchModes: [...this.catchModeKeys],
      strict: this.strictPrefixes ? [...this.strictPrefixes] : false,
      holding: this.held !== undefined,
      observed: this.observed ? this.observedRequests() : false,
      unmatched: this.unmatchedRequests(),
      traffic: this.traffic ? this.trafficRecords() : false,
      chaos: this.dice ? { ...this.dice.chaos } : false,
    };
  }

  /**
   * Calls `listener` with every change from now on, synchronously, in order (see {@link RuntimeDelta}). A listener
   * that throws does not stop the others or the request; its error is reported asynchronously. Returns a function
   * that unsubscribes.
   */
  subscribe(listener: (delta: RuntimeDelta) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private publish(delta: DeltaInput): void {
    if (this.subscribers.size === 0) return;
    const sent = { ...delta, seq: ++this.seq } as RuntimeDelta;
    for (const listener of [...this.subscribers]) {
      try {
        listener(sent);
      } catch (error) {
        setTimeout(() => {
          throw error;
        });
      }
    }
  }

  private describe(entry: Entry): RuleSnapshot {
    const dynamic = typeof entry.initial === 'function';
    const behavior = entry.override ?? (dynamic ? undefined : (entry.initial as MockBehaviorOrCases | undefined));
    return {
      id: entry.id,
      key: entry.key,
      source: entry.source,
      rule: { ...entry.rule },
      ...(entry.meta ? { meta: entry.meta } : {}),
      ...(behavior !== undefined ? { behavior } : {}),
      overridden: entry.override !== undefined,
      dynamic,
      catchMode: this.catchModeKeys.has(entry.key),
      state: { ...entry.state },
      held: this.heldOf(entry),
    };
  }

  private heldOf(entry: Entry): HeldRequest[] {
    const held: HeldRequest[] = [];
    for (const pending of entry.pending) {
      if (pending.caught) held.push({ ...pending.caught, args: pending.caught.args.map(sanitizeArg) });
    }
    return held;
  }

  /** Reports a change of state or held requests that came with no event. */
  private stateChanged(entry: Entry): void {
    if (this.subscribers.size === 0 || this.entries.get(entry.key) !== entry) return;
    this.publish({ type: 'state', id: entry.id, key: entry.key, state: { ...entry.state }, held: this.heldOf(entry) });
  }

  private ruleChanged(entry: Entry, registered = false): void {
    if (this.subscribers.size === 0 || this.entries.get(entry.key) !== entry) return;
    this.publish({ type: 'rule-upserted', rule: this.describe(entry), registered });
  }

  private settingsChanged(): void {
    this.publish({
      type: 'settings',
      strict: this.strictPrefixes ? [...this.strictPrefixes] : false,
      holding: this.held !== undefined,
      observing: this.observed !== undefined,
      recording: this.traffic !== undefined,
      chaos: this.dice ? { ...this.dice.chaos } : false,
    });
  }

  /** The controls of a registered endpoint — the same object as `window.__openApiMocks__[key]`. */
  controls(key: string): WindowMockEntry | undefined {
    return this.entries.get(key)?.api;
  }

  isCatchMode(key: string): boolean {
    return this.catchModeKeys.has(key);
  }

  setCatchMode(key: string, enabled: boolean): void {
    if (this.catchModeKeys.has(key) === enabled) return;
    const entry = this.entries.get(key);
    if (enabled) {
      this.catchModeKeys.add(key);
    } else {
      this.catchModeKeys.delete(key);
      // Requests that catch mode is holding would otherwise hang: let them continue as if they had
      // never been caught — the endpoint's behavior, or the real API when it has none.
      if (entry) this.releaseCaught(entry);
    }
    this.publish({ type: 'catch-mode', key, enabled });
    if (entry) this.ruleChanged(entry);
  }

  private releaseCaught(entry: Entry): void {
    for (const pending of [...entry.pending]) {
      if (!pending.caught) continue;
      pending.caught = undefined;
      this.heldChanged(pending);
      this.apply(entry, pending, entry.override ?? this.initialOf(entry));
    }
  }

  /**
   * Parks every request until {@link configure} (or `timeoutMs`) releases them. A tool that learns
   * its endpoints asynchronously — the DevTools extension asks its service worker at document
   * start — calls this first, so that not even the app's very first request slips past the mocks.
   */
  hold(timeoutMs: number): void {
    if (this.held) return;
    this.held = [];
    setTimeout(() => this.release(), timeoutMs);
    this.settingsChanged();
  }

  private release(): void {
    const held = this.held;
    if (!held) return;
    this.held = undefined;
    this.settingsChanged();
    held.forEach((resume) => resume());
  }

  /**
   * Strict mode: a request under one of `prefixes` (absolute, or relative to the page; `''` is the
   * page's whole origin) that matches no endpoint, or an endpoint without a behavior, never reaches
   * the network. It is answered with {@link UNMATCHED_STATUS} and recorded (see
   * {@link unmatchedRequests}, and the `openapi-mock-unmatched` DOM event), so a test fails loudly
   * instead of quietly talking to a real API. `false` turns it off.
   */
  setStrict(prefixes: string[] | false): void {
    this.strictPrefixes = prefixes === false ? undefined : [...prefixes];
    this.settingsChanged();
  }

  /** The requests strict mode refused since the runtime was installed. */
  unmatchedRequests(): UnmatchedRequest[] {
    return [...this.unmatched];
  }

  /**
   * Sets what an endpoint answers from now on, as `resolve` / `fail` / `setLoading` on its controls
   * do but with every field of a behavior (`status`, `headers`, `delay`, `progress`). `undefined`
   * resets it to the behavior it was registered with.
   */
  setBehavior(key: string, behavior: MockBehaviorOrCases | undefined): void {
    const entry = this.entries.get(key);
    if (!entry) throw new Error(`No mocked endpoint is registered as "${key}".`);
    if (behavior === undefined) {
      this.reset(entry);
      this.emit(entry, { type: 'reset', ts: Date.now() });
      return;
    }
    this.setOverride(entry, behavior);
    if ('cases' in behavior || 'sequence' in behavior) return; // each request reports what it got with its respond event
    if ('loading' in behavior || 'timeout' in behavior) this.emit(entry, { type: 'loading', ts: Date.now() });
    else if ('error' in behavior) this.emit(entry, { type: 'error', error: behavior.error, ts: Date.now() });
    else if ('value' in behavior) this.emit(entry, { type: 'resolve', value: behavior.value, ts: Date.now() });
    // networkError / break / passthrough: each request reports what it got
  }

  /** Registers the endpoints of an outside tool with what it last set on them, then releases {@link hold}. */
  configure(config: MockRuntimeConfig): void {
    if (config.strict !== undefined) this.setStrict(config.strict);
    for (const [key, enabled] of Object.entries(config.catchModes ?? {})) this.setCatchMode(key, enabled);
    for (const endpoint of config.endpoints ?? []) this.registerConfigured(endpoint);
    this.release();
  }

  /**
   * Registers one endpoint of an outside tool, as {@link configure} does for many, but leaves {@link hold} as it is.
   * An endpoint the app registered keeps its rule; only `behavior` is applied to it.
   */
  configureEndpoint(endpoint: ConfiguredEndpoint): void {
    this.registerConfigured(endpoint);
  }

  private registerConfigured({ key, id, rule, meta, behavior }: ConfiguredEndpoint): void {
    const entry = this.entries.get(key);
    if (!entry) {
      this.add(key, rule, { id, meta, override: behavior }, 'tool');
      return;
    }
    // An endpoint the app registered itself keeps its rule: the app knows its real base URL. A new answer reaches
    // the page live (held requests get it, live resources reload), like setBehavior; the same one again does nothing.
    if (behavior && JSON.stringify(behavior) !== JSON.stringify(entry.override)) this.setOverride(entry, behavior);
  }

  /**
   * Starts remembering which requests the page makes — mocked or not — so a tool can work out
   * where an API is served and which of its operations the page uses (the DevTools panel suggests
   * base URLs and lists the endpoints from it). Each new one is also announced with an
   * `openapi-mock-observed` DOM event. Only the method and
   * the URL without its query are kept, once per distinct request, in memory.
   */
  observeRequests(): void {
    if (this.observed) return;
    this.observed = new Map();
    this.settingsChanged();
  }

  /** The distinct requests seen since {@link observeRequests}; empty when it was never called. */
  observedRequests(): ObservedRequest[] {
    return [...(this.observed?.values() ?? [])];
  }

  /**
   * Keeps a log of every request the transports see from now on — matched or not, mocked or real — with what
   * happened to it, its status and its body (see {@link TrafficEntry}). In page memory only, the last
   * {@link MAX_TRAFFIC}. Off by default: it reads the body of every real JSON or text response.
   */
  recordTraffic(): void {
    if (this.traffic) return;
    this.traffic = [];
    this.settingsChanged();
  }

  /**
   * Chaos from now on, or off (`undefined`): requests fail, hang or slow down at random, from `chaos.seed` (see
   * {@link MockChaos}). It applies before any rule, to mocked and real requests alike. Setting it again restarts the
   * dice, so the same settings replay the same run from the next request.
   */
  setChaos(chaos: MockChaos | undefined): void {
    this.dice = chaos ? new ChaosDice(checkChaos({ ...chaos })) : undefined;
    this.settingsChanged();
  }

  /** The requests recorded since {@link recordTraffic}, oldest first. */
  trafficRecords(): TrafficEntry[] {
    return (this.traffic ?? []).map((entry) => ({ ...entry }));
  }

  /**
   * Called by the patched transports when a request that went to the real API failed without a response (it could
   * not be reached, or the app aborted it). Only the traffic log uses it.
   */
  realFailed(request: InterceptedRequest, error: unknown): void {
    const traffic = this.trafficOf.get(request);
    if (!traffic || isSettled(traffic.outcome)) return;
    const aborted = (error as { name?: unknown } | null)?.name === 'AbortError';
    this.settleTraffic(traffic, {
      outcome: aborted ? 'aborted' : 'network-error',
      ...(aborted ? {} : { error: error instanceof Error ? error.message : String(error) }),
    });
  }

  private startTraffic(request: InterceptedRequest): TrafficEntry | undefined {
    if (!this.traffic) return undefined;
    let url = request.url;
    try {
      url = new URL(request.url, pageHref()).href;
    } catch {
      // kept as given
    }
    const entry: TrafficEntry = {
      id: `t-${++this.trafficCount}`,
      ts: Date.now(),
      method: request.method.toUpperCase(),
      url,
      outcome: 'pending',
      request: {
        headers: { ...(request.headers ?? {}) },
        ...(request.body !== undefined ? { body: sanitizeArg(request.body) } : {}),
      },
    };
    this.trafficOf.set(request, entry);
    this.traffic.push(entry);
    if (this.traffic.length > MAX_TRAFFIC) this.traffic.splice(0, this.traffic.length - MAX_TRAFFIC);
    this.publish({ type: 'traffic', entry: { ...entry } });
    return entry;
  }

  /** Changes a request of the traffic log and tells subscribers. */
  private updateTraffic(entry: TrafficEntry, change: Partial<TrafficEntry>): void {
    Object.assign(entry, change);
    for (const [name, value] of Object.entries(change)) {
      if (value === undefined) delete (entry as unknown as Record<string, unknown>)[name];
    }
    this.publish({ type: 'traffic', entry: { ...entry } });
  }

  private settleTraffic(entry: TrafficEntry, change: Partial<TrafficEntry>): void {
    this.updateTraffic(entry, { heldId: undefined, ...change, durationMs: Date.now() - entry.ts });
  }

  /** Follows a mocked (or held) request of the traffic log to its outcome. */
  private followTraffic(traffic: TrafficEntry, interception: Interception): Interception {
    void interception.result.then((result) => {
      if (isSettled(traffic.outcome)) return;
      if (result === 'passthrough') {
        // On to the real API: the transport reports what it answers.
        if (traffic.outcome !== 'pending') this.updateTraffic(traffic, { outcome: 'pending', heldId: undefined });
      } else if (result === 'network-error') {
        this.settleTraffic(traffic, { outcome: 'network-error', error: 'Mocked network error' });
      } else {
        const contentType = result.headers['content-type'];
        const binary = isBinary(result.body);
        this.settleTraffic(traffic, {
          outcome: 'mocked',
          status: result.status,
          response: {
            ...(contentType ? { contentType } : {}),
            ...(binary ? { omitted: true } : result.value !== undefined ? { value: result.value } : {}),
          },
        });
      }
    });
    return {
      result: interception.result,
      onProgress: (cb) => interception.onProgress(cb),
      cancel: () => {
        interception.cancel();
        if (!isSettled(traffic.outcome)) this.settleTraffic(traffic, { outcome: 'aborted' });
      },
    };
  }

  /** A request of the traffic log is held now (`heldId`), or no longer (`undefined`). */
  private heldChanged(pending: Pending): void {
    const traffic = pending.traffic;
    if (!traffic || isSettled(traffic.outcome)) return;
    if (pending.caught) this.updateTraffic(traffic, { outcome: 'held', heldId: pending.caught.requestId });
    else if (traffic.outcome === 'held') this.updateTraffic(traffic, { outcome: 'pending', heldId: undefined });
  }

  private observe(request: InterceptedRequest): void {
    if (!this.observed || this.observed.size >= MAX_OBSERVED) return;
    try {
      const target = new URL(request.url, pageHref());
      if (target.protocol !== 'http:' && target.protocol !== 'https:') return;
      const observed = { method: request.method.toUpperCase(), url: target.origin + target.pathname };
      const id = `${observed.method} ${observed.url}`;
      if (this.observed.has(id)) return;
      this.observed.set(id, observed);
      this.publish({ type: 'observed', request: { ...observed } });
      // Tools that are already listening learn about it right away; others read observedRequests().
      if (typeof document !== 'undefined') {
        document.dispatchEvent(new CustomEvent('openapi-mock-observed', { detail: observed }));
      }
    } catch {
      // not a URL the page could have requested
    }
  }

  /** Whether a transport should report the real response of this request to {@link realResponse}. */
  wantsRealResponse(method: string, url: string): boolean {
    return this.traffic !== undefined || this.observed !== undefined || this.bestMatch(method.toUpperCase(), url) !== undefined;
  }

  /**
   * Called by the patched transports when a request was answered by the real API. A JSON body is
   * kept as the endpoint's last known real response — shown by the DevTools panel as the starting
   * point for a mock — and reported with a `real` event. It does not change how requests are
   * answered. While {@link observeRequests} is on, responses to requests no endpoint is registered
   * for are kept too (bounded), so an endpoint registered afterwards starts with one.
   */
  async realResponse(response: RealResponse): Promise<void> {
    let read: Promise<string> | undefined;
    const readText = (): Promise<string> => (read ??= Promise.resolve().then(() => response.text()));
    const traffic = response.request ? this.trafficOf.get(response.request) : undefined;
    if (traffic && !isSettled(traffic.outcome)) {
      const readable = isJsonContentType(response.contentType) || /^text\//i.test(response.contentType ?? '');
      let body: TrafficEntry['response'] = response.contentType ? { contentType: response.contentType, omitted: true } : {};
      if (readable) {
        try {
          body = trafficBody(await readText(), response.contentType);
        } catch {
          // the body could not be read: kept as omitted
        }
      }
      if (!isSettled(traffic.outcome)) this.settleTraffic(traffic, { outcome: 'real', status: response.status, response: body });
    }

    if (!isJsonContentType(response.contentType)) return;
    const method = response.method.toUpperCase();
    const entry = this.bestMatch(method, response.url)?.entry;
    if (!entry && !this.observed) return;
    let text: string;
    let value: unknown;
    try {
      text = await readText();
      if (text.length > MAX_REAL_BODY) return;
      value = JSON.parse(text);
    } catch {
      return;
    }
    if (entry) {
      // The entry may have been unregistered while the body was read.
      if (this.entries.get(entry.key) === entry) this.applyReal(entry, response.status, value);
      return;
    }
    let id: string;
    try {
      const target = new URL(response.url, pageHref());
      id = `${method} ${target.origin}${target.pathname}`;
    } catch {
      return;
    }
    this.unclaimedSize -= this.unclaimed.get(id)?.size ?? 0;
    this.unclaimed.delete(id);
    this.unclaimed.set(id, { method, url: response.url, status: response.status, value, size: text.length });
    this.unclaimedSize += text.length;
    for (const [oldest, kept] of this.unclaimed) {
      if (this.unclaimedSize <= MAX_UNCLAIMED_BODIES) break;
      this.unclaimed.delete(oldest);
      this.unclaimedSize -= kept.size;
    }
  }

  private applyReal(entry: Entry, status: number, value: unknown): void {
    // Only an endpoint that is not answering by itself shows the real response as its state.
    if (!entry.override && entry.pending.size === 0) {
      entry.state.status = status >= 400 ? 'error' : 'resolved';
      if (status >= 400) entry.state.error = value;
      else {
        entry.state.value = value;
        entry.state.error = undefined;
      }
    }
    this.emit(entry, { type: 'real', status, value, ts: Date.now() });
  }

  /** Gives a newly registered endpoint the latest real response already seen for it. */
  private claimRealResponse(entry: Entry): void {
    let latest: UnclaimedResponse | undefined;
    for (const kept of this.unclaimed.values()) {
      if (kept.status < 400 && entry.matcher.match(kept.method, kept.url)) latest = kept;
    }
    if (latest) this.applyReal(entry, latest.status, latest.value);
  }

  private bestMatch(
    method: string,
    url: string,
  ): { entry: Entry; pathParams: string[]; query: Record<string, string | string[]> } | undefined {
    let best: { entry: Entry; pathParams: string[]; query: Record<string, string | string[]> } | undefined;
    for (const entry of this.entries.values()) {
      const match = entry.matcher.match(method, url);
      if (!match) continue;
      const wins = !best || MockRuntime.outranks(entry, best.entry);
      if (wins) best = { entry, ...match };
    }
    return best;
  }

  /** More literal path segments win, then a rule for the exact method over a `*` one, then the later registration. */
  private static outranks(a: Entry, b: Entry): boolean {
    if (a.matcher.specificity !== b.matcher.specificity) return a.matcher.specificity > b.matcher.specificity;
    if (a.matcher.anyMethod !== b.matcher.anyMethod) return !a.matcher.anyMethod;
    return a.order > b.order;
  }

  /** Called by the patched transports. `undefined` means: not mocked, perform the real request. */
  intercept(request: InterceptedRequest): Interception | undefined {
    this.observe(request);
    const traffic = this.startTraffic(request);
    const interception = this.held ? this.interceptLater(request, this.held) : this.interceptChaos(request);
    return traffic && interception ? this.followTraffic(traffic, interception) : interception;
  }

  /** Chaos first (a request held by `hold()` rolls when it is released, so it gets the chaos applied with it). */
  private interceptChaos(request: InterceptedRequest): Interception | undefined {
    const fate = this.chaosFor(request);
    if (!fate) return this.interceptNow(request);
    const traffic = this.trafficOf.get(request);
    if (traffic) this.updateTraffic(traffic, { chaos: fate.kind === 'latency' ? { kind: 'latency', delayMs: fate.delayMs } : { kind: fate.kind } });
    return this.chaosInterception(request, fate);
  }

  private chaosFor(request: InterceptedRequest): ChaosFate | undefined {
    if (!this.dice) return undefined;
    let url = request.url;
    try {
      url = new URL(request.url, pageHref()).href;
    } catch {
      // kept as given
    }
    return this.dice.covers(url) ? this.dice.roll() : undefined;
  }

  /** A request chaos picked: it fails or hangs, or goes on as usual after a delay. */
  private chaosInterception(request: InterceptedRequest, fate: ChaosFate): Interception {
    let inner: Interception | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let onProgress: ((progress: MockProgress) => void) | undefined;
    const result = new Promise<MockResult>((resolve) => {
      if (fate.kind === 'timeout') return; // never answered: the app gives up and cancels
      if (fate.kind === 'network-error') return resolve('network-error');
      if (fate.kind === 'failure') {
        return resolve(toResponse({ error: { message: 'Service unavailable (chaos)' }, status: 503 }));
      }
      timer = setTimeout(() => {
        if (cancelled) return;
        inner = this.interceptNow(request);
        if (!inner) return resolve('passthrough');
        if (onProgress) inner.onProgress(onProgress);
        void inner.result.then(resolve);
      }, fate.delayMs);
    });
    return {
      result,
      onProgress: (cb) => {
        onProgress = cb;
        inner?.onProgress(cb);
      },
      cancel: () => {
        cancelled = true;
        if (timer !== undefined) clearTimeout(timer);
        inner?.cancel();
      },
    };
  }

  private interceptLater(request: InterceptedRequest, held: Array<() => void>): Interception {
    let inner: Interception | undefined;
    let cancelled = false;
    let onProgress: ((progress: MockProgress) => void) | undefined;
    const result = new Promise<MockResult>((resolve) => {
      held.push(() => {
        if (cancelled) return;
        inner = this.interceptChaos(request);
        if (!inner) return resolve('passthrough');
        if (onProgress) inner.onProgress(onProgress);
        void inner.result.then(resolve);
      });
    });
    return {
      result,
      onProgress: (cb) => {
        onProgress = cb;
        inner?.onProgress(cb);
      },
      cancel: () => {
        cancelled = true;
        inner?.cancel();
      },
    };
  }

  private interceptNow(request: InterceptedRequest): Interception | undefined {
    const method = request.method.toUpperCase();
    const best = this.bestMatch(method, request.url);
    if (!best) return this.refuse(request, 'no-endpoint');

    const { entry } = best;
    const traffic = this.trafficOf.get(request);
    if (traffic) this.updateTraffic(traffic, { key: entry.key });
    const args: unknown[] = [...best.pathParams];
    if (BODY_METHODS.has(method) && request.body !== undefined) args.push(request.body);
    if (Object.keys(best.query).length > 0) args.push(best.query);
    const info = {
      method,
      url: request.url,
      headers: request.headers ?? {},
      ...(request.raw !== undefined ? { raw: request.raw } : {}),
    };

    entry.state.requestCount++;
    this.emit(entry, { type: 'request', args, ...info, ts: Date.now() });

    // A request caused by a mock edit (see `reloadLive`) delivers that edit; catching it again would
    // leave the resource loading forever.
    const pushed = entry.pushed.count > 0 && Date.now() <= entry.pushed.until;
    if (pushed) entry.pushed.count--;
    const parts: RequestParts = {
      pathParams: best.pathParams,
      query: best.query,
      headers: request.headers ?? {},
      body: request.body,
    };
    const catchMode = !pushed && this.catchModeKeys.has(entry.key);
    const picked = catchMode ? undefined : pickBehavior(entry.override ?? this.initialOf(entry), parts, this.stepper(entry));
    if (!catchMode && !picked) return this.refuse(request, 'no-behavior', entry);
    // Chosen on purpose, so strict mode lets it through.
    if (picked && 'passthrough' in picked) return undefined;
    const caught = catchMode || (picked && 'break' in picked) ? this.newCaught(args) : undefined;
    const behavior: MockBehavior = caught || !picked ? { loading: true } : picked;

    let settle!: (result: MockResult) => void;
    const result = new Promise<MockResult>((resolve) => (settle = resolve));
    const pending: Pending = { settle, caught, parts, request: { args, info }, ...(traffic ? { traffic } : {}) };
    entry.pending.add(pending);
    entry.state.status = 'loading';
    if (caught) this.heldChanged(pending);
    // Emitted once the request is held, so the event reports it among the held requests.
    if (caught) this.emit(entry, { type: 'caught', ...caught, ...info });
    else this.stateChanged(entry);
    this.apply(entry, pending, behavior);

    return {
      result,
      onProgress: (cb) => {
        pending.progress = cb;
      },
      cancel: () => {
        if (pending.timer !== undefined) clearTimeout(pending.timer);
        if (!entry.pending.delete(pending)) return;
        // The app gave up (aborted, timed out): nothing is loading any more, unless the endpoint loads by itself.
        if (entry.pending.size === 0 && entry.state.status === 'loading' && !this.loadsByItself(entry)) {
          entry.state.status = 'idle';
        }
        this.stateChanged(entry);
      },
    };
  }

  /**
   * A request no behavior answers: outside strict mode it goes to the network (`undefined`); under
   * a strict prefix it is answered with {@link UNMATCHED_STATUS} and recorded.
   */
  private refuse(request: InterceptedRequest, reason: UnmatchedRequest['reason'], entry?: Entry): Interception | undefined {
    if (!this.strictPrefixes?.some((prefix) => isUnderPrefix(prefix, request.url))) return undefined;
    const method = request.method.toUpperCase();
    const refused: UnmatchedRequest = { method, url: request.url, reason, ...(entry ? { key: entry.key } : {}), ts: Date.now() };
    this.unmatched.push(refused);
    this.publish({ type: 'unmatched', request: { ...refused } });
    if (typeof document !== 'undefined') {
      document.dispatchEvent(new CustomEvent('openapi-mock-unmatched', { detail: refused }));
    }
    const message =
      reason === 'no-endpoint'
        ? `openapi-resource-mocks (strict): no endpoint is mocked for ${method} ${request.url}`
        : `openapi-resource-mocks (strict): ${entry?.key} has no behavior for ${method} ${request.url}`;
    const response = toResponse({ error: { message }, status: UNMATCHED_STATUS });
    if (entry) this.emit(entry, { type: 'respond', status: response.status, ts: Date.now() });
    const traffic = this.trafficOf.get(request);
    if (traffic) {
      this.settleTraffic(traffic, {
        outcome: 'refused',
        status: response.status,
        response: { contentType: 'application/json', value: { message } },
      });
    }
    return { result: Promise.resolve(response), onProgress: () => undefined, cancel: () => undefined };
  }

  /** Its behavior holds every request (`loading` / `timeout`), so the endpoint shows as loading even with none. */
  private loadsByItself(entry: Entry): boolean {
    const effective = entry.override ?? (typeof entry.initial === 'function' ? undefined : entry.initial);
    return !!effective && ('loading' in effective || 'timeout' in effective);
  }

  private newCaught(args: unknown[]): HeldRequest {
    return { requestId: `req-${++this.reqCount}`, args, ts: Date.now() };
  }

  /**
   * Answers one held request — caught by catch mode or a `break` behavior — with `behavior`, leaving the endpoint's
   * behavior as it is (`resolve`, `fail`, … change it for every request). `{ passthrough: true }` sends it on to the
   * real API. Returns whether a request with that ID was held.
   */
  answerHeld(requestId: string, behavior: MockBehavior): boolean {
    for (const entry of this.entries.values()) {
      for (const pending of entry.pending) {
        if (pending.caught?.requestId !== requestId) continue;
        pending.caught = undefined;
        this.heldChanged(pending);
        this.apply(entry, pending, behavior);
        // Still waiting (it was answered with `loading` or `timeout`): no longer held, but its state may show it.
        if (entry.pending.has(pending) && !pending.caught) this.stateChanged(entry);
        return true;
      }
    }
    return false;
  }

  private initialOf(entry: Entry): MockBehaviorOrCases | undefined {
    return typeof entry.initial === 'function' ? entry.initial() : entry.initial;
  }

  /** Counts, per sequence, the requests it answered: each call is one request. */
  private stepper(entry: Entry): (sequence: MockSequence) => number {
    return (sequence) => {
      const step = entry.steps.get(sequence) ?? 0;
      entry.steps.set(sequence, step + 1);
      return step;
    };
  }

  private apply(entry: Entry, pending: Pending, given: MockBehaviorOrCases | undefined): void {
    const behavior = pickBehavior(given, pending.parts, this.stepper(entry));
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    pending.timer = undefined;
    if (behavior?.progress?.length) {
      // The transport subscribes to progress only after `intercept()` returns, hence the microtask.
      const { progress, ...rest } = behavior;
      queueMicrotask(() => {
        if (!entry.pending.has(pending)) return;
        for (const step of progress) {
          entry.state.progress = step;
          pending.progress?.(step);
        }
        this.stateChanged(entry);
        this.apply(entry, pending, rest as MockBehavior);
      });
      return;
    }
    if (!behavior || 'passthrough' in behavior) {
      this.finish(entry, pending, 'passthrough');
    } else if ('loading' in behavior || 'timeout' in behavior) {
      // stays pending until the endpoint is resolved, failed or reset (or the app gives up)
    } else if ('break' in behavior) {
      if (pending.caught) return;
      pending.caught = this.newCaught(pending.request.args);
      this.heldChanged(pending);
      this.emit(entry, { type: 'caught', ...pending.caught, ...pending.request.info });
    } else if ('networkError' in behavior) {
      if (behavior.delay) pending.timer = setTimeout(() => this.finish(entry, pending, 'network-error'), behavior.delay);
      else this.finish(entry, pending, 'network-error');
    } else if (behavior.delay) {
      pending.timer = setTimeout(() => this.finish(entry, pending, toResponse(behavior, entry.meta)), behavior.delay);
    } else {
      this.finish(entry, pending, toResponse(behavior, entry.meta));
    }
  }

  private finish(entry: Entry, pending: Pending, result: MockResult): void {
    if (!entry.pending.delete(pending)) return;
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    if (result === 'passthrough') {
      entry.state.status = 'idle';
    } else if (result === 'network-error') {
      entry.state.status = 'error';
      entry.state.error = NETWORK_ERROR;
    } else if (result.status >= 400) {
      // progress intentionally kept — shows where the transfer was when it failed
      entry.state.status = 'error';
      entry.state.error = result.value;
    } else {
      entry.state.status = 'resolved';
      entry.state.value = result.value;
      entry.state.error = undefined;
      entry.state.progress = undefined;
    }
    if (result === 'passthrough') this.stateChanged(entry);
    else this.emit(entry, { type: 'respond', status: result === 'network-error' ? 0 : result.status, ts: Date.now() });
    pending.settle(result);
  }

  /**
   * Stores `behavior` for future requests and delivers it now: to the requests currently held
   * open, or — when none is waiting — by re-running the live resources of the endpoint, so an
   * already loaded page shows the edit without a reload. Resources are only re-run while the
   * endpoint has a behavior: with none the request would go to the real API.
   */
  private setOverride(entry: Entry, behavior: MockBehaviorOrCases | undefined): void {
    this.storeOverride(entry, behavior);
    this.ruleChanged(entry);
  }

  private storeOverride(entry: Entry, behavior: MockBehaviorOrCases | undefined): void {
    entry.override = behavior;
    if (entry.pending.size > 0) {
      for (const pending of [...entry.pending]) this.apply(entry, pending, behavior ?? this.initialOf(entry));
      if (behavior && ('loading' in behavior || 'timeout' in behavior)) entry.state.status = 'loading';
      return;
    }
    if (behavior !== undefined || entry.initial !== undefined) this.reloadLive(entry);
    // Nothing is waiting: the state shows what the next request will get (unknown for a function).
    const effective = behavior ?? (typeof entry.initial === 'function' ? undefined : entry.initial);
    if (effective && ('cases' in effective || 'sequence' in effective)) {
      // depends on the request: nothing to show before one comes
    } else if (effective && ('loading' in effective || 'timeout' in effective)) {
      entry.state.status = 'loading';
    } else if (effective && 'networkError' in effective) {
      entry.state.status = 'error';
      entry.state.error = NETWORK_ERROR;
    } else if (effective && answers(effective)) {
      const response = toResponse(effective, entry.meta);
      entry.state.status = response.status >= 400 ? 'error' : 'resolved';
      if (response.status >= 400) entry.state.error = response.value;
      else {
        entry.state.value = response.value;
        entry.state.error = undefined;
      }
    }
  }

  private control(detail: ControlDetail): void {
    switch (detail.action) {
      case 'setCatchMode':   this.setCatchMode(detail.key, true);  return;
      case 'clearCatchMode': this.setCatchMode(detail.key, false); return;
      case 'unregister':     this.unregister(detail.key);          return;
      case 'register':
        if (detail.rule) this.registerConfigured({ key: detail.key, rule: detail.rule, meta: detail.meta, behavior: detail.behavior });
        return;
      case 'configure':
        this.configure(detail.config ?? {});
        return;
    }
    const entry = this.entries.get(detail.key);
    if (!entry) return;
    switch (detail.action) {
      case 'resolve':      this.setOverride(entry, { value: detail.value });                         break;
      case 'resolveAfter':
        this.setOverride(entry, { value: detail.value, delay: detail.delayMs ?? 0 });
        break;
      case 'reload':       this.reloadLive(entry);                                                   break;
      case 'setProgress':
        this.setProgress(entry, { type: detail.progressType ?? 'download', loaded: detail.loaded ?? 0, total: detail.total });
        break;
      case 'simulateProgress':
        this.simulateProgress(entry, detail.progressType ?? 'download', detail.total ?? 0, detail.delayMs ?? 1000, detail.value, detail.steps);
        break;
      case 'setLoading':   this.setOverride(entry, { loading: true });                               break;
      case 'fail':         this.setOverride(entry, { error: detail.value, status: detail.status });                         break;
      case 'reset':        this.reset(entry);                                                        break;
      case 'clearHistory': entry.history.length = 0;                                                 break;
    }
  }

  /** Reports transfer progress to the requests currently held open. */
  private setProgress(entry: Entry, progress: MockProgress): void {
    entry.state.progress = progress;
    entry.state.status = 'loading';
    for (const pending of entry.pending) pending.progress?.(progress);
    this.emit(entry, { type: 'progress', progressType: progress.type, loaded: progress.loaded, total: progress.total, ts: Date.now() });
  }

  private simulateProgress(
    entry: Entry,
    type: 'upload' | 'download',
    total: number,
    durationMs: number,
    value: unknown,
    steps = 10,
  ): void {
    const stepDelay = durationMs / steps;
    for (let i = 1; i <= steps; i++) {
      setTimeout(() => this.setProgress(entry, { type, loaded: Math.round((total / steps) * i), total }), stepDelay * i);
    }
    setTimeout(() => {
      this.setOverride(entry, { value });
      this.emit(entry, { type: 'resolve', value, ts: Date.now() });
    }, durationMs + stepDelay);
  }

  private reset(entry: Entry): void {
    entry.state.value = undefined;
    entry.state.error = undefined;
    entry.state.progress = undefined;
    entry.state.status = 'idle';
    this.setOverride(entry, undefined);
  }

  private emit(entry: Entry, event: MockEvent): void {
    entry.history.push(event);
    entry.listeners.forEach((cb) => cb(event));
    const safe =
      event.type === 'request' || event.type === 'caught'
        ? { ...event, args: event.args.map(sanitizeArg) }
        : event;
    if (this.subscribers.size > 0 && this.entries.get(entry.key) === entry) {
      this.publish({ type: 'event', id: entry.id, key: entry.key, event: safe, state: { ...entry.state }, held: this.heldOf(entry) });
    }
    if (typeof document === 'undefined') return;
    document.dispatchEvent(new CustomEvent('openapi-mock-event', { detail: { key: entry.key, event: safe } }));
  }

  private exposeToWindow(entry: Entry): void {
    entry.api = {
      resolve: (v) => {
        this.setOverride(entry, { value: v });
        this.emit(entry, { type: 'resolve', value: v, ts: Date.now() });
      },
      resolveAfter: (ms, v) => {
        this.setOverride(entry, { value: v, delay: ms });
        this.emit(entry, { type: 'loading', ts: Date.now() });
      },
      setLoading: () => {
        this.setOverride(entry, { loading: true });
        this.emit(entry, { type: 'loading', ts: Date.now() });
      },
      fail: (e, status) => {
        this.setOverride(entry, { error: e, status });
        this.emit(entry, { type: 'error', error: e, ts: Date.now() });
      },
      reset: () => {
        this.reset(entry);
        this.emit(entry, { type: 'reset', ts: Date.now() });
      },
      reload: () => {
        const reloaded = this.reloadLive(entry) > 0;
        if (reloaded) this.emit(entry, { type: 'reloading', ts: Date.now() });
        return reloaded;
      },
      setProgress: (type, loaded, total) => this.setProgress(entry, { type, loaded, total }),
      simulateProgress: (type, total, durationMs, v, steps) => {
        this.emit(entry, { type: 'loading', ts: Date.now() });
        this.simulateProgress(entry, type, total, durationMs, v, steps);
      },
      setCatchMode: (enabled) => this.setCatchMode(entry.key, enabled),
      getMeta: () => entry.meta,
      getState: () => {
        // The request catch mode is holding right now, for a tool that was not listening when it
        // was caught (the DevTools panel opened later).
        const held = [...entry.pending].reverse().find((pending) => pending.caught)?.caught;
        return held
          ? { ...entry.state, caught: { ...held, args: held.args.map(sanitizeArg) } }
          : { ...entry.state };
      },
      getHistory: () => [...entry.history],
      clearHistory: () => {
        entry.history.length = 0;
      },
      onEvent: (cb) => {
        entry.listeners.add(cb);
        return () => entry.listeners.delete(cb);
      },
    };
    if (typeof window === 'undefined') return;
    window.__openApiMocks__ ??= {};
    window.openApiMock ??= (k: string) => window.__openApiMocks__![k];
    window.__openApiMocks__[entry.key] = entry.api;
  }
}
