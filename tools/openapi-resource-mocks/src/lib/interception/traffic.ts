/**
 * What happened to one request, as {@link MockRuntime.recordTraffic} keeps it:
 * - `pending`: on its way (to the real API, or waiting for a mock's delay);
 * - `held`: held by catch mode or a `break` behavior, waiting for someone to answer it;
 * - `mocked`: answered by a mock; `refused`: answered 501 by strict mode;
 * - `real`: answered by the real API;
 * - `network-error`: failed without a response (a mocked network error, or the real API could not be reached);
 * - `aborted`: the app gave up on it.
 */
export type TrafficOutcome = 'pending' | 'held' | 'mocked' | 'refused' | 'real' | 'network-error' | 'aborted';

/** One request the page made, from the transports' point of view. Structured-cloneable. */
export interface TrafficEntry {
  /** `t-1`, `t-2`, … in the order the requests were made. */
  id: string;
  /** When the request was made (ms since epoch). */
  ts: number;
  /** Upper-case HTTP method. */
  method: string;
  /** Absolute URL, query included. */
  url: string;
  /** The endpoint it matched, if any. */
  key?: string;
  /** What chaos did to it ({@link MockRuntime.setChaos}). */
  chaos?: { kind: 'failure' | 'network-error' | 'timeout' | 'latency'; delayMs?: number };
  outcome: TrafficOutcome;
  /** While `held`: the ID to answer it with ({@link MockRuntime.answerHeld}). */
  heldId?: string;
  status?: number;
  /** From the request to its outcome. */
  durationMs?: number;
  request: {
    /** Headers the app set, lower-cased names. */
    headers: Record<string, string>;
    /** Parsed JSON, a string, or a placeholder for binary bodies (`[Blob]`, `[FormData]`, …). */
    body?: unknown;
  };
  response?: {
    contentType?: string;
    /** The JSON body (or text), when it was at most {@link MAX_TRAFFIC_BODY} long. */
    value?: unknown;
    /** The body was left out: too large, or not JSON or text. */
    omitted?: boolean;
  };
  /** Why it failed, for `network-error`. */
  error?: string;
}

/** How many requests {@link MockRuntime.recordTraffic} keeps: older ones are dropped. */
export const MAX_TRAFFIC = 500;
/** A response body longer than this is not kept in the traffic log. */
export const MAX_TRAFFIC_BODY = 256 * 1024;

/** Whether an outcome is final: nothing more will happen to the request. */
export function isSettled(outcome: TrafficOutcome): boolean {
  return outcome !== 'pending' && outcome !== 'held';
}

/** The body of a response as the traffic log keeps it. */
export function trafficBody(text: string, contentType: string | null | undefined): TrafficEntry['response'] {
  const type = contentType ?? undefined;
  const base = type ? { contentType: type } : {};
  if (text.length > MAX_TRAFFIC_BODY) return { ...base, omitted: true };
  if (!text) return base;
  const json = !!type && /[/+]json\b/i.test(type);
  if (json) {
    try {
      return { ...base, value: JSON.parse(text) };
    } catch {
      return { ...base, value: text };
    }
  }
  return /^text\//i.test(type ?? '') || !type ? { ...base, value: text } : { ...base, omitted: true };
}
