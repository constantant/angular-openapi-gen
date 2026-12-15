import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installMockInterception, uninstallMockInterception } from './install';
import type { MockRuntime, RuntimeDelta } from './mock-runtime';
import type { MockEvent } from '../mock-events';

const BASE = 'https://api.example.com/v2';
const PETS = { method: 'get', baseUrl: BASE, path: '/pets' };

describe('network error, timeout, break and passthrough actions; header, body and wildcard matching', () => {
  let nativeFetch: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;
  let runtime: MockRuntime;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    nativeFetch = vi.fn(async () => new Response('"real"', { status: 200 }));
    globalThis.fetch = nativeFetch as unknown as typeof fetch;
    runtime = installMockInterception();
  });

  afterEach(() => {
    uninstallMockInterception();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  const controls = (key: string) => {
    const api = runtime.controls(key);
    if (!api) throw new Error(`${key} is not registered`);
    return api;
  };
  const body = async (url: string, init?: RequestInit): Promise<unknown> => (await fetch(url, init)).json();
  const eventTypes = (key: string): string[] => controls(key).getHistory().map((e) => e.type);

  /** Sends an XHR and resolves with the first of load / error / timeout / abort. */
  const xhrOutcome = (url: string, timeout = 0) =>
    new Promise<{ type: string; xhr: XMLHttpRequest }>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.timeout = timeout;
      for (const type of ['load', 'error', 'timeout', 'abort']) xhr.addEventListener(type, () => resolve({ type, xhr }));
      xhr.send();
    });

  describe('networkError', () => {
    it('makes fetch reject as an unreachable server does, and shows the endpoint in error', async () => {
      runtime.register('LIST', PETS, { behavior: { networkError: true } });
      await expect(fetch(`${BASE}/pets`)).rejects.toThrow(new TypeError('Failed to fetch'));
      expect(controls('LIST').getState()).toMatchObject({ status: 'error', error: { networkError: true } });
      expect(controls('LIST').getHistory().at(-1)).toMatchObject({ type: 'respond', status: 0 });
      expect(nativeFetch).not.toHaveBeenCalled();
    });

    it('fires error on an XMLHttpRequest, with status 0', async () => {
      runtime.register('LIST', PETS, { behavior: { networkError: true } });
      const { type, xhr } = await xhrOutcome(`${BASE}/pets`);
      expect(type).toBe('error');
      expect(xhr.status).toBe(0);
      expect(xhr.readyState).toBe(4);
    });

    it('honors a delay', async () => {
      vi.useFakeTimers();
      runtime.register('LIST', PETS, { behavior: { networkError: true, delay: 500 } });
      let settled = false;
      const request = fetch(`${BASE}/pets`).catch(() => (settled = true));
      await vi.advanceTimersByTimeAsync(499);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await request;
      expect(settled).toBe(true);
    });

    it('can be set at runtime', async () => {
      runtime.register('LIST', PETS, { behavior: { value: [] } });
      runtime.setBehavior('LIST', { networkError: true });
      expect(controls('LIST').getState().status).toBe('error');
      await expect(fetch(`${BASE}/pets`)).rejects.toThrow(TypeError);
    });
  });

  describe('timeout', () => {
    it('never answers fetch: the request ends when the app aborts it', async () => {
      runtime.register('LIST', PETS, { behavior: { timeout: true } });
      const controller = new AbortController();
      const request = fetch(`${BASE}/pets`, { signal: controller.signal });
      await new Promise((r) => setTimeout(r, 20));
      expect(controls('LIST').getState().status).toBe('loading');
      controller.abort();
      await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      expect(nativeFetch).not.toHaveBeenCalled();
    });

    it('fires timeout on an XMLHttpRequest that has one, with status 0', async () => {
      runtime.register('LIST', PETS, { behavior: { timeout: true } });
      const { type, xhr } = await xhrOutcome(`${BASE}/pets`, 20);
      expect(type).toBe('timeout');
      expect(xhr.status).toBe(0);
    });

    it('an XMLHttpRequest timeout also applies to a mocked response slower than it', async () => {
      runtime.register('LIST', PETS, { behavior: { value: [], delay: 5_000 } });
      expect((await xhrOutcome(`${BASE}/pets`, 20)).type).toBe('timeout');
      expect(controls('LIST').getState().status).not.toBe('loading');
    });

    it('a mocked response faster than the XMLHttpRequest timeout is delivered', async () => {
      runtime.register('LIST', PETS, { behavior: { value: [1], delay: 5 } });
      const { type, xhr } = await xhrOutcome(`${BASE}/pets`, 1_000);
      expect(type).toBe('load');
      expect(xhr.responseText).toBe('[1]');
    });
  });

  describe('break', () => {
    it('holds every request as caught until it is answered from outside', async () => {
      runtime.register('LIST', PETS, { behavior: { break: true } });
      const deltas: RuntimeDelta[] = [];
      runtime.subscribe((d) => deltas.push(d));
      const first = fetch(`${BASE}/pets?page=1`);

      const state = controls('LIST').getState();
      expect(state.status).toBe('loading');
      expect(state.caught).toMatchObject({ args: [{ page: '1' }] });
      expect(eventTypes('LIST')).toEqual(['request', 'caught']);
      expect(deltas.find((d) => d.type === 'event' && d.event.type === 'caught')).toMatchObject({ held: [{ args: [{ page: '1' }] }] });

      expect(runtime.answerHeld(state.caught?.requestId ?? '', { value: ['first'] })).toBe(true);
      expect(await (await first).json()).toEqual(['first']);

      // answerHeld answers one request: the endpoint still breaks.
      const second = fetch(`${BASE}/pets?page=2`);
      const caught = controls('LIST').getState().caught;
      expect(caught?.args).toEqual([{ page: '2' }]);
      runtime.answerHeld(caught?.requestId ?? '', { passthrough: true });
      expect(await (await second).json()).toBe('real');
    });

    it('answerHeld can fail a request, or report that nothing is held under the ID', async () => {
      runtime.register('LIST', PETS, { behavior: { break: true } });
      const request = fetch(`${BASE}/pets`);
      const id = controls('LIST').getState().caught?.requestId ?? '';
      expect(runtime.answerHeld('req-unknown', { value: 1 })).toBe(false);
      runtime.answerHeld(id, { error: { reason: 'nope' }, status: 409 });
      const res = await request;
      expect(res.status).toBe(409);
      expect(runtime.answerHeld(id, { value: 1 })).toBe(false); // answered already
    });

    it('answerHeld also answers a request held by catch mode, without changing the endpoint', async () => {
      runtime.register('LIST', PETS, { behavior: { value: ['configured'] } });
      runtime.setCatchMode('LIST', true);
      const held = fetch(`${BASE}/pets`);
      runtime.answerHeld(controls('LIST').getState().caught?.requestId ?? '', { value: ['once'] });
      expect(await (await held).json()).toEqual(['once']);
      runtime.setCatchMode('LIST', false);
      expect(await body(`${BASE}/pets`)).toEqual(['configured']);
    });

    it('a request already waiting is caught when the endpoint is switched to break', async () => {
      runtime.register('LIST', PETS, { behavior: { loading: true } });
      const request = fetch(`${BASE}/pets`);
      expect(controls('LIST').getState().caught).toBeUndefined();
      runtime.setBehavior('LIST', { break: true });
      const caught = controls('LIST').getState().caught;
      expect(caught).toBeDefined();
      expect(eventTypes('LIST').filter((t) => t === 'caught')).toHaveLength(1);
      runtime.answerHeld(caught?.requestId ?? '', { value: 'done' });
      expect(await (await request).json()).toBe('done');
    });

    it('can be one case of an endpoint: only the matching request is held', async () => {
      runtime.register('ONE', { ...PETS, path: '/pets/{id}' }, {
        behavior: { cases: [{ when: { path: ['13'] }, then: { break: true } }], otherwise: { value: 'ok' } },
      });
      expect(await body(`${BASE}/pets/1`)).toBe('ok');
      void fetch(`${BASE}/pets/13`);
      expect(controls('ONE').getState().caught?.args).toEqual(['13']);
    });
  });

  describe('passthrough', () => {
    it('sends a case, or a step of a sequence, to the real API', async () => {
      runtime.register('ONE', { ...PETS, path: '/pets/{id}' }, {
        behavior: { cases: [{ when: { path: ['1'] }, then: { passthrough: true } }], otherwise: { value: 'mocked' } },
      });
      expect(await body(`${BASE}/pets/1`)).toBe('real');
      expect(await body(`${BASE}/pets/2`)).toBe('mocked');

      runtime.register('LIST', PETS, { behavior: { sequence: [{ passthrough: true }, { value: ['second'] }] } });
      expect(await body(`${BASE}/pets`)).toBe('real');
      expect(await body(`${BASE}/pets`)).toEqual(['second']);
      expect(nativeFetch).toHaveBeenCalledTimes(2);
    });

    it('is let through by strict mode, being chosen on purpose', async () => {
      runtime.setStrict([BASE]);
      runtime.register('LIST', PETS, { behavior: { passthrough: true } });
      expect(await body(`${BASE}/pets`)).toBe('real');
      expect(runtime.unmatchedRequests()).toEqual([]);
    });
  });

  describe('header and body matching in cases', () => {
    it('picks a case by the headers the app set, names in any casing', async () => {
      runtime.register('LIST', PETS, {
        behavior: { cases: [{ when: { headers: { 'Accept-Language': 'nl' } }, then: { value: 'nl' } }], otherwise: { value: 'en' } },
      });
      expect(await body(`${BASE}/pets`, { headers: { 'accept-language': 'nl' } })).toBe('nl');
      expect(await body(`${BASE}/pets`, { headers: { 'Accept-Language': 'de' } })).toBe('en');
      expect(await body(`${BASE}/pets`)).toBe('en');
    });

    it('picks a case by what the JSON body contains', async () => {
      runtime.register('ADD', { method: 'post', baseUrl: BASE, path: '/pets' }, {
        behavior: {
          cases: [
            { when: { body: { owner: { vip: true } } }, then: { value: 'vip' } },
            { when: { body: { tags: ['a', 'b'] } }, then: { value: 'tagged' } },
          ],
          otherwise: { value: 'plain' },
        },
      });
      const post = (payload: unknown) => body(`${BASE}/pets`, { method: 'POST', body: JSON.stringify(payload) });
      expect(await post({ name: 'Rex', owner: { vip: true, id: 3 } })).toBe('vip'); // extra properties are fine
      expect(await post({ owner: { vip: false } })).toBe('plain');
      expect(await post({ tags: ['a', 'b'] })).toBe('tagged');
      expect(await post({ tags: ['a', 'b', 'c'] })).toBe('plain'); // arrays must be equal
      expect(await post({ tags: [{ id: 1, x: 2 }] })).toBe('plain');
    });

    it('array items are compared whole, objects included', async () => {
      runtime.register('ADD', { method: 'post', baseUrl: BASE, path: '/pets' }, {
        behavior: { cases: [{ when: { body: { items: [{ id: 1 }] } }, then: { value: 'one' } }], otherwise: { value: 'other' } },
      });
      const post = (payload: unknown) => body(`${BASE}/pets`, { method: 'POST', body: JSON.stringify(payload) });
      expect(await post({ items: [{ id: 1 }] })).toBe('one');
      expect(await post({ items: [{ id: 1, name: 'x' }] })).toBe('other');
    });
  });

  describe('wildcard rules', () => {
    it('* matches one segment, ** any number, and neither is a path parameter', async () => {
      runtime.register('ONE_LEVEL', { method: 'get', baseUrl: BASE, path: '/orders/*' }, { behavior: { value: 'one' } });
      runtime.register('ANY_DEPTH', { method: 'get', baseUrl: BASE, path: '/admin/**' }, { behavior: { value: 'any' } });

      expect(await body(`${BASE}/orders/7`)).toBe('one');
      expect(await body(`${BASE}/orders/7/lines`)).toBe('real');
      expect(await body(`${BASE}/admin`)).toBe('any');
      expect(await body(`${BASE}/admin/users/3/roles`)).toBe('any');
      const [request] = controls('ONE_LEVEL').getHistory() as Extract<MockEvent, { type: 'request' }>[];
      expect(request.args).toEqual([]);
    });

    it('method * matches every method; an exact method and literal segments win', async () => {
      runtime.register('ALL', { method: '*', baseUrl: BASE, path: '/pets/**' }, { behavior: { value: 'all' } });
      runtime.register('ANY_ONE', { method: '*', baseUrl: BASE, path: '/pets/{id}' }, { behavior: { value: 'any-method' } });
      runtime.register('GET_ONE', { method: 'get', baseUrl: BASE, path: '/pets/{id}' }, { behavior: { value: 'get' } });
      runtime.register('LITERAL', { method: '*', baseUrl: BASE, path: '/pets/mine' }, { behavior: { value: 'mine' } });

      expect(await body(`${BASE}/pets/1`)).toBe('get');
      expect(await body(`${BASE}/pets/1`, { method: 'DELETE' })).toBe('any-method');
      expect(await body(`${BASE}/pets/mine`)).toBe('mine');
      expect(await body(`${BASE}/pets/1/photos`, { method: 'POST', body: '{}' })).toBe('all');
    });
  });
});
