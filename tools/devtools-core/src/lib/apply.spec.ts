import { installMockInterception, uninstallMockInterception, type MockRuntime } from '@constantant/openapi-resource-mocks/runtime';
import { applyEndpoints } from './apply';
import { compileSituations } from './compile';
import { parsePack } from './pack';

const BASE = 'https://api.example.com/v3';

const pack = parsePack({
  pack: 1,
  id: 'shop',
  name: 'Shop',
  environments: { any: { base: BASE } },
  situations: [
    { id: 'empty', title: 'No pets', rules: [{ key: 'LIST_PETS', match: { method: 'GET', url: '{base}/pets' }, action: { value: [] } }] },
    { id: 'down', title: 'Orders down', rules: [{ match: { method: 'GET', url: '{base}/orders' }, action: { networkError: true } }] },
  ],
});

const compile = (...ids: string[]) =>
  compileSituations({ shop: pack }, { active: ids.map((situationId) => ({ packId: 'shop', situationId })) }, 'https://shop.example/').endpoints;

async function get(path: string, base = BASE): Promise<string> {
  try {
    const response = await fetch(`${base}${path}`);
    return `${response.status} ${await response.text()}`;
  } catch (error) {
    return `failed: ${(error as Error).message}`;
  }
}

describe('applyEndpoints on a real runtime', () => {
  let originalFetch: typeof fetch;
  let runtime: MockRuntime;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('"real"', { status: 200 })) as unknown as typeof fetch;
    runtime = installMockInterception();
  });

  afterEach(() => {
    uninstallMockInterception();
    globalThis.fetch = originalFetch;
  });

  it('mocks what the situations say and releases requests held until then', async () => {
    runtime.hold(10_000);
    const early = get('/pets');
    const keys = applyEndpoints(runtime, new Set(), compile('empty', 'down'));
    expect(await early).toBe('200 []');
    expect(await get('/orders')).toBe('failed: Failed to fetch');
    expect(await get('/users')).toBe('200 "real"');
    expect([...keys]).toEqual(['LIST_PETS', `GET ${BASE}/orders`]);
    expect(runtime.snapshot().holding).toBe(false);
  });

  it('removes the endpoints of situations switched off', async () => {
    const keys = applyEndpoints(runtime, new Set(), compile('empty', 'down'));
    const next = applyEndpoints(runtime, keys, compile('down'));
    expect([...next]).toEqual([`GET ${BASE}/orders`]);
    expect(runtime.snapshot().rules.map((r) => r.key)).toEqual([`GET ${BASE}/orders`]);
    expect(await get('/pets')).toBe('200 "real"');
  });

  it('never removes an endpoint the app registered: it gets its own behavior back', async () => {
    runtime.register('LIST_PETS', { method: 'GET', baseUrl: BASE, path: '/pets' }, { behavior: { value: ['app'] } });
    const keys = applyEndpoints(runtime, new Set(), compile('empty'));
    expect(await get('/pets')).toBe('200 []');
    applyEndpoints(runtime, keys, []);
    expect(runtime.snapshot().rules.map((r) => [r.key, r.source])).toEqual([['LIST_PETS', 'app']]);
    expect(await get('/pets')).toBe('200 ["app"]');
  });

  it('re-registers an endpoint whose rule changed, e.g. a new base URL', async () => {
    const keys = applyEndpoints(runtime, new Set(), compile('empty'));
    const moved = compileSituations(
      { shop: pack },
      { active: [{ packId: 'shop', situationId: 'empty' }], bases: { shop: 'https://other.example' } },
      'https://shop.example/',
    ).endpoints;
    applyEndpoints(runtime, keys, moved);
    expect(await get('/pets', 'https://other.example')).toBe('200 []');
    expect(await get('/pets')).toBe('200 "real"');
  });
});
