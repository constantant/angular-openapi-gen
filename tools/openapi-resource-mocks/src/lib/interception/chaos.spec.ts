import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installMockInterception, uninstallMockInterception } from './install';
import type { MockRuntime, RuntimeDelta } from './mock-runtime';
import { ChaosDice, checkChaos, seededRandom } from './chaos';

const BASE = 'https://api.example.com/v2';
const PETS = { method: 'get', baseUrl: BASE, path: '/pets' };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('chaos dice', () => {
  it('gives the same numbers for the same seed', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect(first.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(seededRandom(43)()).not.toBe(first[0]);
  });

  it('picks fates in the given shares, and a delay in the range', () => {
    const dice = new ChaosDice({ seed: 7, failureRate: 0.2, networkErrorRate: 0.1, timeoutRate: 0.1, latency: [100, 200] });
    const counts: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) {
      const fate = dice.roll();
      counts[fate?.kind ?? 'none'] = (counts[fate?.kind ?? 'none'] ?? 0) + 1;
      if (fate?.kind === 'latency') expect(fate.delayMs).toBeGreaterThanOrEqual(100);
      if (fate?.kind === 'latency') expect(fate.delayMs).toBeLessThanOrEqual(200);
    }
    expect(counts['failure'] / 2000).toBeCloseTo(0.2, 1);
    expect(counts['network-error'] / 2000).toBeCloseTo(0.1, 1);
    expect(counts['timeout'] / 2000).toBeCloseTo(0.1, 1);
    expect(counts['latency'] / 2000).toBeCloseTo(0.6, 1);
    expect(counts['none']).toBeUndefined();
  });

  it('covers only the given URL prefixes', () => {
    const dice = new ChaosDice({ seed: 1, urls: [`${BASE}`] });
    expect(dice.covers(`${BASE}/pets`)).toBe(true);
    expect(dice.covers(`${BASE}?x=1`)).toBe(true);
    expect(dice.covers(`${BASE}x/pets`)).toBe(false);
    expect(dice.covers('https://other.test/pets')).toBe(false);
    expect(new ChaosDice({ seed: 1 }).covers('https://any.test/')).toBe(true);
  });

  it('refuses settings it cannot use', () => {
    expect(() => checkChaos({ seed: Number.NaN })).toThrow(/seed/);
    expect(() => checkChaos({ seed: 1, failureRate: 2 })).toThrow(/between 0 and 1/);
    expect(() => checkChaos({ seed: 1, latency: [5, 1] })).toThrow(/latency/);
    expect(checkChaos({ seed: 1, latency: 10 })).toEqual({ seed: 1, latency: 10 });
  });
});

describe('MockRuntime.setChaos()', () => {
  let originalFetch: typeof fetch;
  let runtime: MockRuntime;
  let deltas: RuntimeDelta[];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('{"real":true}', { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    runtime = installMockInterception();
    runtime.recordTraffic();
    deltas = [];
    runtime.subscribe((delta) => deltas.push(delta));
  });

  afterEach(() => {
    uninstallMockInterception();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('is in the snapshot and the settings delta', () => {
    expect(runtime.snapshot().chaos).toBe(false);
    runtime.setChaos({ seed: 3, failureRate: 0.5 });
    expect(runtime.snapshot().chaos).toEqual({ seed: 3, failureRate: 0.5 });
    expect(deltas.at(-1)).toMatchObject({ type: 'settings', chaos: { seed: 3, failureRate: 0.5 } });
    runtime.setChaos(undefined);
    expect(runtime.snapshot().chaos).toBe(false);
  });

  it('fails a request with 503, before any rule, mocked or real', async () => {
    runtime.register('PETS', PETS, { behavior: { value: ['mocked'] } });
    runtime.setChaos({ seed: 1, failureRate: 1 });
    const mocked = await fetch(`${BASE}/pets`);
    expect(mocked.status).toBe(503);
    const real = await fetch('https://other.test/x');
    expect(real.status).toBe(503);
    expect(globalThis.fetch).toBeDefined();
    const traffic = runtime.trafficRecords();
    expect(traffic.map((t) => [t.outcome, t.status, t.chaos])).toEqual([
      ['mocked', 503, { kind: 'failure' }],
      ['mocked', 503, { kind: 'failure' }],
    ]);
  });

  it('drops a request as a network error', async () => {
    runtime.setChaos({ seed: 1, networkErrorRate: 1 });
    await expect(fetch(`${BASE}/pets`)).rejects.toThrow(TypeError);
    await settle();
    expect(runtime.trafficRecords()[0]).toMatchObject({ outcome: 'network-error', chaos: { kind: 'network-error' } });
  });

  it('never answers a request that times out, until the app gives up', async () => {
    runtime.setChaos({ seed: 1, timeoutRate: 1 });
    const controller = new AbortController();
    const request = fetch(`${BASE}/pets`, { signal: controller.signal });
    await settle();
    expect(runtime.trafficRecords()[0]).toMatchObject({ outcome: 'pending', chaos: { kind: 'timeout' } });
    controller.abort();
    await expect(request).rejects.toThrow();
    await settle();
    expect(runtime.trafficRecords()[0].outcome).toBe('aborted');
  });

  it('slows a request down, then answers it as usual (the rule, or the real API)', async () => {
    vi.useFakeTimers();
    runtime.register('PETS', PETS, { behavior: { value: ['mocked'] } });
    runtime.setChaos({ seed: 1, latency: 500 });
    let done = false;
    const mocked = fetch(`${BASE}/pets`).then(async (r) => {
      done = true;
      return r.json();
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await mocked).toEqual(['mocked']);
    const real = fetch('https://other.test/x');
    await vi.advanceTimersByTimeAsync(500);
    expect(await (await real).json()).toEqual({ real: true });
    expect(runtime.trafficRecords().map((t) => t.chaos)).toEqual([
      { kind: 'latency', delayMs: 500 },
      { kind: 'latency', delayMs: 500 },
    ]);
  });

  it('reaches a request held by hold(), when it is released', async () => {
    runtime.hold(1000);
    const held = fetch(`${BASE}/pets`);
    runtime.setChaos({ seed: 1, failureRate: 1 });
    runtime.configure({});
    expect((await held).status).toBe(503);
  });

    it('leaves requests outside its URLs alone, and replays the same run for the same seed', async () => {
    const run = async (): Promise<number[]> => {
      runtime.setChaos({ seed: 99, failureRate: 0.5, urls: [BASE] });
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) statuses.push((await fetch(`${BASE}/pets`)).status);
      expect((await fetch('https://other.test/x')).status).toBe(200);
      return statuses;
    };
    const first = await run();
    expect(first).toContain(503);
    expect(first).toContain(200);
    expect(await run()).toEqual(first);
  });
});
