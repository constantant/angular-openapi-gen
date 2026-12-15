import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installMockInterception, uninstallMockInterception } from './install';
import { RUNTIME_SNAPSHOT_VERSION, type MockRuntime, type RuntimeDelta } from './mock-runtime';

const BASE = 'https://api.example.com/v2';
const PETS = { method: 'get', baseUrl: BASE, path: '/pets' };

describe('rule IDs, snapshot() and subscribe()', () => {
  let originalFetch: typeof fetch;
  let runtime: MockRuntime;
  let deltas: RuntimeDelta[];
  let unsubscribe: () => void;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('"real"', { status: 200 })) as unknown as typeof fetch;
    runtime = installMockInterception();
    deltas = [];
    unsubscribe = runtime.subscribe((delta) => deltas.push(delta));
  });

  afterEach(() => {
    unsubscribe();
    uninstallMockInterception();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  const controls = (key: string) => {
    const api = runtime.controls(key);
    if (!api) throw new Error(`${key} is not registered`);
    return api;
  };

  const types = (): string[] =>
    deltas.map((d) => (d.type === 'event' ? `event:${d.event.type}` : d.type));

  describe('rule IDs', () => {
    it('gives every endpoint an ID that survives re-registration', () => {
      runtime.register('LIST', PETS);
      runtime.register('ONE', { ...PETS, path: '/pets/{id}' });
      const id = runtime.ruleId('LIST');
      expect(id).toMatch(/^rule-\d+$/);
      expect(runtime.ruleId('ONE')).not.toBe(id);

      runtime.register('LIST', PETS, { behavior: { value: [] } });
      expect(runtime.ruleId('LIST')).toBe(id);
      expect(runtime.ruleId('MISSING')).toBeUndefined();
    });

    it('keeps the ID a tool gives, unless another endpoint has it', () => {
      runtime.configure({
        endpoints: [
          { key: 'A', id: 'mine', rule: PETS },
          { key: 'B', id: 'mine', rule: { ...PETS, path: '/owners' } },
        ],
      });
      expect(runtime.ruleId('A')).toBe('mine');
      expect(runtime.ruleId('B')).toMatch(/^rule-\d+$/);
    });

    it('marks the source, and an app that registers a tool endpoint takes it over with its ID', () => {
      runtime.configure({ endpoints: [{ key: 'LIST', id: 'panel-1', rule: PETS, behavior: { value: ['tool'] } }] });
      expect(runtime.snapshot().rules[0]).toMatchObject({ id: 'panel-1', source: 'tool', overridden: true });

      runtime.register('LIST', { ...PETS, baseUrl: '/api' }, { behavior: { value: ['app'] } });
      expect(runtime.snapshot().rules[0]).toMatchObject({
        id: 'panel-1',
        source: 'app',
        rule: { baseUrl: '/api' },
        behavior: { value: ['tool'] }, // what the tool set still wins until reset()
      });
    });
  });

  describe('snapshot()', () => {
    it('describes an empty runtime', () => {
      expect(runtime.snapshot()).toEqual({
        version: RUNTIME_SNAPSHOT_VERSION,
        seq: 0,
        rules: [],
        catchModes: [],
        strict: false,
        holding: false,
        observed: false,
        unmatched: [],
        traffic: false,
        chaos: false,
      });
    });

    it('lists rules in registration order with their behavior, catch mode and state', async () => {
      const meta = { specId: 'pets', operationId: 'listPets', path: '/pets', method: 'get' };
      runtime.register('LIST', PETS, { meta, behavior: { value: ['a'] } });
      runtime.register('DYN', { ...PETS, path: '/dyn' }, { behavior: () => ({ value: 1 }) });
      runtime.register('NONE', { ...PETS, path: '/none' });
      runtime.setCatchMode('NONE', true);
      runtime.setCatchMode('NOT_YET', true);
      await fetch(`${BASE}/pets`);

      const snap = runtime.snapshot();
      expect(snap.rules.map((r) => r.key)).toEqual(['LIST', 'DYN', 'NONE']);
      expect(snap.rules[0]).toEqual({
        id: runtime.ruleId('LIST'),
        key: 'LIST',
        source: 'app',
        rule: PETS,
        meta,
        behavior: { value: ['a'] },
        overridden: false,
        dynamic: false,
        catchMode: false,
        state: { status: 'resolved', value: ['a'], error: undefined, progress: undefined, requestCount: 1 },
        held: [],
      });
      expect(snap.rules[1]).toMatchObject({ dynamic: true });
      expect(snap.rules[1].behavior).toBeUndefined();
      expect(snap.rules[2]).toMatchObject({ catchMode: true, overridden: false });
      expect(snap.rules[2].behavior).toBeUndefined();
      expect(snap.catchModes).toEqual(['NONE', 'NOT_YET']);
    });

    it('reports held requests, strict mode, hold and observed / unmatched requests', async () => {
      runtime.register('ADD', { method: 'post', baseUrl: BASE, path: '/pets' }, { behavior: { value: {} } });
      runtime.setCatchMode('ADD', true);
      runtime.observeRequests();
      runtime.setStrict([`${BASE}/strict`]);
      const form = new FormData();
      form.append('name', 'Rex');
      void fetch(`${BASE}/pets`, { method: 'POST', body: form });
      await fetch(`${BASE}/strict/x`);
      runtime.hold(10_000);

      const snap = runtime.snapshot();
      expect(snap.rules[0].held).toEqual([{ requestId: expect.any(String), args: ['[FormData]'], ts: expect.any(Number) }]);
      expect(snap.rules[0].state.status).toBe('loading');
      expect(snap.strict).toEqual([`${BASE}/strict`]);
      expect(snap.holding).toBe(true);
      expect(snap.observed).toEqual([
        { method: 'POST', url: `${BASE}/pets` },
        { method: 'GET', url: `${BASE}/strict/x` },
      ]);
      expect(snap.unmatched).toMatchObject([{ method: 'GET', reason: 'no-endpoint' }]);
      expect(() => structuredClone(snap)).not.toThrow();
      runtime.configure({});
    });

    it('is a copy: changing it does not change the runtime', () => {
      runtime.register('LIST', PETS);
      const snap = runtime.snapshot();
      snap.rules[0].rule.path = '/changed';
      snap.rules[0].state.status = 'changed';
      expect(runtime.snapshot().rules[0]).toMatchObject({ rule: { path: '/pets' }, state: { status: 'idle' } });
    });
  });

  describe('subscribe()', () => {
    it('numbers deltas from 1 and snapshot().seq is the last one sent', () => {
      runtime.register('LIST', PETS);
      runtime.register('ONE', { ...PETS, path: '/pets/{id}' });
      expect(deltas.map((d) => d.seq)).toEqual([1, 2]);
      expect(runtime.snapshot().seq).toBe(2);
    });

    it('reports registration, configuration changes and removal as rule deltas', () => {
      runtime.register('LIST', PETS);
      const id = runtime.ruleId('LIST');
      controls('LIST').resolve(['x']);
      runtime.unregister('LIST');

      expect(types()).toEqual(['rule-upserted', 'rule-upserted', 'event:resolve', 'rule-removed']);
      const [added, changed, , removed] = deltas;
      expect(added).toMatchObject({ type: 'rule-upserted', registered: true, rule: { id, key: 'LIST', overridden: false } });
      expect(changed).toMatchObject({ type: 'rule-upserted', registered: false, rule: { behavior: { value: ['x'] }, overridden: true } });
      expect(removed).toEqual({ type: 'rule-removed', id, key: 'LIST', seq: 4 });
    });

    it('follows a mocked request: request, loading state, response', async () => {
      runtime.register('LIST', PETS, { behavior: { value: ['a'] } });
      deltas.length = 0;
      await fetch(`${BASE}/pets?limit=2`);

      expect(types()).toEqual(['event:request', 'state', 'event:respond']);
      expect(deltas[0]).toMatchObject({ event: { args: [{ limit: '2' }] }, state: { requestCount: 1 } });
      expect(deltas[1]).toMatchObject({ state: { status: 'loading' } });
      expect(deltas[2]).toMatchObject({ event: { status: 200 }, state: { status: 'resolved', value: ['a'] }, held: [] });
    });

    it('reports a caught request as held, and its release', async () => {
      runtime.register('LIST', PETS, { behavior: { value: ['a'] } });
      runtime.setCatchMode('LIST', true);
      deltas.length = 0;
      const answer = fetch(`${BASE}/pets`);

      const caught = deltas.find((d) => d.type === 'event' && d.event.type === 'caught');
      expect(caught).toMatchObject({ state: { status: 'loading' }, held: [{ args: [] }] });

      controls('LIST').resolve(['b']);
      await answer;
      const respond = deltas.find((d) => d.type === 'event' && d.event.type === 'respond');
      expect(respond).toMatchObject({ held: [], state: { status: 'resolved', value: ['b'] } });
    });

    it('a held request released to the real API, or aborted, is reported with a state delta', async () => {
      runtime.register('LIST', PETS);
      runtime.setCatchMode('LIST', true);
      const released = fetch(`${BASE}/pets`);
      deltas.length = 0;
      runtime.setCatchMode('LIST', false);
      expect(await (await released).json()).toBe('real');
      expect(types()).toEqual(['state', 'catch-mode', 'rule-upserted']);
      expect(deltas[0]).toMatchObject({ state: { status: 'idle' }, held: [] });

      runtime.setCatchMode('LIST', true);
      const controller = new AbortController();
      const aborted = fetch(`${BASE}/pets`, { signal: controller.signal });
      deltas.length = 0;
      controller.abort();
      await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
      expect(types()).toEqual(['state']);
      expect(deltas[0]).toMatchObject({ held: [] });
    });

    it('reports catch mode of keys that are not registered, once per change', () => {
      runtime.setCatchMode('LATER', true);
      runtime.setCatchMode('LATER', true);
      runtime.setCatchMode('LATER', false);
      expect(deltas).toEqual([
        { type: 'catch-mode', key: 'LATER', enabled: true, seq: 1 },
        { type: 'catch-mode', key: 'LATER', enabled: false, seq: 2 },
      ]);
    });

    it('reports hold, strict mode, observed and unmatched requests', async () => {
      runtime.hold(10_000);
      runtime.observeRequests();
      runtime.setStrict(['']);
      runtime.configure({});
      await fetch('/nothing');

      runtime.observeRequests(); // already on: nothing to report
      expect(types()).toEqual(['settings', 'settings', 'settings', 'settings', 'observed', 'unmatched']);
      expect(deltas.slice(0, 4)).toMatchObject([
        { strict: false, holding: true, observing: false, recording: false, chaos: false },
        { strict: false, holding: true, observing: true, recording: false, chaos: false },
        { strict: [''], holding: true, observing: true, recording: false, chaos: false },
        { strict: [''], holding: false, observing: true, recording: false, chaos: false }, // configure({}) leaves strict mode alone and releases the hold
      ]);
      expect(deltas[4]).toMatchObject({ request: { method: 'GET', url: `${location.origin}/nothing` } });
      expect(deltas[5]).toMatchObject({ request: { method: 'GET', reason: 'no-endpoint' } });
    });

    it('sends structured-cloneable deltas, binary request bodies included', async () => {
      runtime.register('ADD', { method: 'post', baseUrl: BASE, path: '/pets' }, { behavior: { value: { id: 1 } } });
      const form = new FormData();
      form.append('photo', new Blob(['x']));
      await fetch(`${BASE}/pets`, { method: 'POST', body: form });
      const request = deltas.find((d) => d.type === 'event' && d.event.type === 'request');
      expect(request).toMatchObject({ event: { args: ['[FormData]'] } });
      for (const delta of deltas) expect(() => structuredClone(delta)).not.toThrow();
    });

    it('stops after unsubscribing, and sends nothing to nobody', () => {
      unsubscribe();
      runtime.register('LIST', PETS);
      expect(deltas).toEqual([]);
      expect(runtime.snapshot().seq).toBe(0);
    });

    it('a listener that throws does not stop the others or the request', async () => {
      vi.useFakeTimers();
      runtime.subscribe(() => {
        throw new Error('listener bug');
      });
      runtime.register('LIST', PETS, { behavior: { value: ['a'] } });
      const res = await fetch(`${BASE}/pets`);
      expect(await res.json()).toEqual(['a']);
      expect(types()).toContain('event:respond');
      expect(vi.getTimerCount()).toBeGreaterThan(0); // the errors are rethrown from a timer
      vi.clearAllTimers();
    });

    it('a snapshot taken after subscribing, together with later deltas, misses nothing', async () => {
      runtime.register('LIST', PETS, { behavior: { value: ['a'] } });
      const seen: RuntimeDelta[] = [];
      runtime.subscribe((d) => seen.push(d));
      const snap = runtime.snapshot();
      await fetch(`${BASE}/pets`);
      expect(seen.every((d) => d.seq > snap.seq)).toBe(true);
      expect(seen[0].seq).toBe(snap.seq + 1);
    });
  });
});

describe("live resources and a tool's configured endpoints", () => {
  afterEach(() => uninstallMockInterception());

  it('reload when the answer changes, not when the same one is applied again, and when the rule goes', () => {
    const runtime = installMockInterception();
    const reload = vi.fn(() => true);
    runtime.track('PETS', { reload });
    const rule = { method: 'get', baseUrl: 'https://api.example.com', path: '/pets' };
    runtime.configureEndpoint({ key: 'PETS', rule, behavior: { value: [] } });
    expect(reload).toHaveBeenCalledTimes(0); // new: nothing on the page showed it yet
    runtime.configureEndpoint({ key: 'PETS', rule, behavior: { value: [] } });
    expect(reload).toHaveBeenCalledTimes(0);
    runtime.configureEndpoint({ key: 'PETS', rule, behavior: { value: [1] } });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(runtime.snapshot().rules[0].behavior).toEqual({ value: [1] });
    runtime.unregister('PETS');
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
