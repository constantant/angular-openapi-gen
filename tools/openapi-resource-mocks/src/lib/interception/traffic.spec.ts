import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installMockInterception, uninstallMockInterception } from './install';
import type { MockRuntime, RuntimeDelta } from './mock-runtime';
import { MAX_TRAFFIC, MAX_TRAFFIC_BODY, trafficBody } from './traffic';

const BASE = 'https://api.example.com/v2';
const PETS = { method: 'get', baseUrl: BASE, path: '/pets' };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('recordTraffic()', () => {
  let originalFetch: typeof fetch;
  let realFetch: ReturnType<typeof vi.fn>;
  let runtime: MockRuntime;
  let deltas: RuntimeDelta[];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    realFetch = vi.fn(async () => new Response('{"real":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
    globalThis.fetch = realFetch as unknown as typeof fetch;
    runtime = installMockInterception();
    deltas = [];
    runtime.subscribe((delta) => deltas.push(delta));
  });

  afterEach(() => {
    uninstallMockInterception();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  const traffic = () => runtime.trafficRecords();
  const last = () => traffic()[traffic().length - 1];

  it('is off until asked for', async () => {
    await fetch(`${BASE}/pets`);
    expect(runtime.snapshot().traffic).toBe(false);
    runtime.recordTraffic();
    expect(runtime.snapshot().traffic).toEqual([]);
    expect(deltas.at(-1)).toMatchObject({ type: 'settings', recording: true });
  });

  it('records a request that went to the real API, with its status and JSON body', async () => {
    runtime.recordTraffic();
    await (await fetch(`${BASE}/pets?limit=2`, { headers: { 'X-Trace': 'abc' } })).json();
    await settle();
    expect(last()).toMatchObject({
      id: 't-1',
      method: 'GET',
      url: `${BASE}/pets?limit=2`,
      outcome: 'real',
      status: 200,
      request: { headers: { 'x-trace': 'abc' } },
      response: { contentType: 'application/json', value: { real: true } },
    });
    expect(last().key).toBeUndefined();
    expect(last().durationMs).toBeGreaterThanOrEqual(0);
    // The app still gets the whole body.
    expect(realFetch).toHaveBeenCalledTimes(1);
  });

  it('records a mocked answer, with the endpoint it matched', async () => {
    runtime.recordTraffic();
    runtime.register('LIST', PETS, { behavior: { value: [{ id: 1 }], status: 203 } });
    const response = await fetch(`${BASE}/pets`, { method: 'GET' });
    expect(await response.json()).toEqual([{ id: 1 }]);
    await settle();
    expect(last()).toMatchObject({ key: 'LIST', outcome: 'mocked', status: 203, response: { value: [{ id: 1 }] } });
    expect(realFetch).not.toHaveBeenCalled();
  });

  it('records the request body, with a placeholder for binary bodies', async () => {
    runtime.recordTraffic();
    runtime.register('ADD', { ...PETS, method: 'post' }, { behavior: { value: { ok: true }, status: 201 } });
    await fetch(`${BASE}/pets`, { method: 'POST', body: JSON.stringify({ name: 'Rex' }), headers: { 'content-type': 'application/json' } });
    await fetch(`${BASE}/pets`, { method: 'POST', body: new Blob(['x']) });
    await settle();
    expect(traffic().map((t) => t.request.body)).toEqual([{ name: 'Rex' }, '[Blob]']);
  });

  it('follows a held request until it is answered, and one sent on to the real API', async () => {
    runtime.recordTraffic();
    runtime.register('LIST', PETS, { behavior: { break: true } });
    const answered = fetch(`${BASE}/pets`);
    await settle();
    const held = last();
    expect(held).toMatchObject({ outcome: 'held', key: 'LIST' });
    expect(held.heldId).toMatch(/^req-/);
    runtime.answerHeld(held.heldId ?? '', { value: ['answered'] });
    await answered;
    await settle();
    expect(last()).toMatchObject({ outcome: 'mocked', status: 200, response: { value: ['answered'] } });
    expect(last().heldId).toBeUndefined();

    const continued = fetch(`${BASE}/pets`);
    await settle();
    runtime.answerHeld(last().heldId ?? '', { passthrough: true });
    await (await continued).json();
    await settle();
    expect(last()).toMatchObject({ outcome: 'real', status: 200, response: { value: { real: true } } });
  });

  it('records network errors, mocked and real, and requests the app aborted', async () => {
    runtime.recordTraffic();
    runtime.register('DOWN', { ...PETS, path: '/down' }, { behavior: { networkError: true } });
    await fetch(`${BASE}/down`).catch(() => undefined);
    realFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await fetch(`${BASE}/unreachable`).catch(() => undefined);
    runtime.register('SLOW', { ...PETS, path: '/slow' }, { behavior: { loading: true } });
    const controller = new AbortController();
    const aborted = fetch(`${BASE}/slow`, { signal: controller.signal }).catch(() => undefined);
    controller.abort();
    await aborted;
    await settle();
    expect(traffic().map((t) => [t.url.replace(BASE, ''), t.outcome, t.error])).toEqual([
      ['/down', 'network-error', 'Mocked network error'],
      ['/unreachable', 'network-error', 'Failed to fetch'],
      ['/slow', 'aborted', undefined],
    ]);
  });

  it('records what strict mode refused', async () => {
    runtime.recordTraffic();
    runtime.setStrict([BASE]);
    await fetch(`${BASE}/nothing`);
    await settle();
    expect(last()).toMatchObject({ outcome: 'refused', status: 501 });
  });

  it('records requests made while the runtime holds them', async () => {
    runtime.recordTraffic();
    runtime.hold(60_000);
    const request = fetch(`${BASE}/pets`);
    await settle();
    expect(last()).toMatchObject({ outcome: 'pending' });
    runtime.configure({ endpoints: [{ key: 'LIST', rule: PETS, behavior: { value: ['configured'] } }] });
    await request;
    await settle();
    expect(last()).toMatchObject({ outcome: 'mocked', key: 'LIST', response: { value: ['configured'] } });
  });

  it('records XMLHttpRequest answers too', async () => {
    runtime.recordTraffic();
    runtime.register('LIST', PETS, { behavior: { value: ['xhr'] } });
    await new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', `${BASE}/pets`);
      xhr.addEventListener('loadend', () => resolve());
      xhr.send();
    });
    await settle();
    expect(last()).toMatchObject({ method: 'GET', outcome: 'mocked', response: { value: ['xhr'] } });
  });

  it('sends every change as a traffic delta, and keeps the last MAX_TRAFFIC', async () => {
    runtime.recordTraffic();
    runtime.register('LIST', PETS, { behavior: { value: [] } });
    deltas = [];
    await fetch(`${BASE}/pets`);
    await settle();
    const changes = deltas.filter((d) => d.type === 'traffic').map((d) => (d.type === 'traffic' ? d.entry.outcome : ''));
    expect(changes).toEqual(['pending', 'pending', 'mocked']); // recorded, matched LIST, answered

    for (let i = 0; i < MAX_TRAFFIC + 5; i++) await fetch(`${BASE}/pets`);
    await settle();
    expect(traffic()).toHaveLength(MAX_TRAFFIC);
    expect(traffic()[0].id).toBe('t-7');
  });
});

describe('trafficBody()', () => {
  it('parses JSON, keeps text, and leaves out what is large or binary', () => {
    expect(trafficBody('{"a":1}', 'application/problem+json')).toEqual({ contentType: 'application/problem+json', value: { a: 1 } });
    expect(trafficBody('hi', 'text/plain')).toEqual({ contentType: 'text/plain', value: 'hi' });
    expect(trafficBody('x'.repeat(MAX_TRAFFIC_BODY + 1), 'text/plain')).toEqual({ contentType: 'text/plain', omitted: true });
    expect(trafficBody('\u0000', 'image/png')).toEqual({ contentType: 'image/png', omitted: true });
    expect(trafficBody('', 'application/json')).toEqual({ contentType: 'application/json' });
  });
});
