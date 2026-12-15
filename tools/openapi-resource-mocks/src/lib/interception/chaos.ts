/**
 * Chaos: requests fail, hang or slow down at random, from a seed, so the same seed gives the same run again (a
 * report records it). Set with {@link MockRuntime.setChaos}; it applies before rules, to mocked and real requests.
 */
export interface MockChaos {
  /** Any integer. The n-th request of a page gets the same fate for the same seed and settings. */
  seed: number;
  /** Share of requests (0–1) answered with an error 503. */
  failureRate?: number;
  /** Share of requests (0–1) that fail without a response, as when the network is down. */
  networkErrorRate?: number;
  /** Share of requests (0–1) that are never answered, until the app gives up. */
  timeoutRate?: number;
  /** Added before every other request: a fixed delay, or a random one in `[min, max]` (ms). */
  latency?: number | [number, number];
  /** URL prefixes chaos applies to (`https://api.shop.test/v1`); every request when absent. */
  urls?: string[];
}

/** What chaos did to one request. */
export type ChaosFate =
  | { kind: 'failure' }
  | { kind: 'network-error' }
  | { kind: 'timeout' }
  | { kind: 'latency'; delayMs: number };

/** mulberry32: small, fast, and the same in every browser. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rate = (value: number | undefined): number => (typeof value === 'number' && value > 0 ? Math.min(value, 1) : 0);

/** Checks chaos settings from outside the page; throws a readable error. */
export function checkChaos(chaos: MockChaos): MockChaos {
  if (!Number.isFinite(chaos.seed)) throw new Error('Chaos needs a numeric seed.');
  for (const name of ['failureRate', 'networkErrorRate', 'timeoutRate'] as const) {
    const value = chaos[name];
    if (value !== undefined && (typeof value !== 'number' || value < 0 || value > 1)) throw new Error(`Chaos ${name} must be between 0 and 1.`);
  }
  const latency = chaos.latency;
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (latency !== undefined && !(ok(latency) || (Array.isArray(latency) && latency.length === 2 && latency.every(ok) && latency[0] <= latency[1]))) {
    throw new Error('Chaos latency must be a delay in ms, or [min, max].');
  }
  if (chaos.urls !== undefined && !(Array.isArray(chaos.urls) && chaos.urls.every((url) => typeof url === 'string'))) {
    throw new Error('Chaos urls must be a list of URL prefixes.');
  }
  return chaos;
}

/** Decides each request's fate in turn, from the seed. */
export class ChaosDice {
  private readonly random: () => number;

  constructor(readonly chaos: MockChaos) {
    this.random = seededRandom(chaos.seed);
  }

  /** Whether chaos applies to a request to `url` (absolute). */
  covers(url: string): boolean {
    return !this.chaos.urls || this.chaos.urls.some((prefix) => url === prefix || url.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) || url.startsWith(`${prefix}?`));
  }

  /** The next request's fate; `undefined` when chaos leaves it alone. Two draws per request, always. */
  roll(): ChaosFate | undefined {
    const fate = this.random();
    const delay = this.random();
    const network = rate(this.chaos.networkErrorRate);
    const timeout = rate(this.chaos.timeoutRate);
    const failure = rate(this.chaos.failureRate);
    if (fate < network) return { kind: 'network-error' };
    if (fate < network + timeout) return { kind: 'timeout' };
    if (fate < network + timeout + failure) return { kind: 'failure' };
    const latency = this.chaos.latency;
    if (latency === undefined) return undefined;
    const delayMs = typeof latency === 'number' ? latency : Math.round(latency[0] + delay * (latency[1] - latency[0]));
    return delayMs > 0 ? { kind: 'latency', delayMs } : undefined;
  }
}
