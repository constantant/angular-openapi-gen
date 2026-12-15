import { CHAOS_LEVELS, compileSituations, packOperations, resolveBase, splitRuleUrl, urlMatchesPattern } from './compile';
import { parsePack, type Pack } from './pack';

const petstore: Pack = parsePack({
  pack: 1,
  id: 'petstore',
  name: 'Petstore',
  specId: 'petstore',
  environments: {
    staging: { match: 'https://staging.shop.example/*', base: 'https://staging-api.shop.example/v3' },
    local: { match: ['http://localhost/*', 'http://127.0.0.1/*'], base: '/api/v3' },
  },
  situations: [
    {
      id: 'no-pets',
      title: 'No pets for sale',
      rules: [
        {
          key: 'FIND_PETS_BY_STATUS',
          match: { method: 'GET', url: '{base}/pet/findByStatus' },
          action: { value: [] },
          operation: { operationId: 'findPetsByStatus', tag: 'pet' },
        },
      ],
    },
    {
      id: 'sold-out',
      title: 'Sold pets fail',
      rules: [{ key: 'FIND_PETS_BY_STATUS', match: { method: 'GET', url: '{base}/pet/findByStatus', query: { status: 'sold' } }, action: { error: 'gone', status: 410 } }],
    },
    {
      id: 'one-pet',
      title: 'One pet for sale',
      rules: [{ key: 'FIND_PETS_BY_STATUS', match: { method: 'GET', url: '{base}/pet/findByStatus' }, action: { value: [{ id: 1 }] } }],
    },
    {
      id: 'offline',
      title: 'Server unreachable',
      rules: [{ match: { method: '*', url: '{base}/**' }, action: { networkError: true } }],
    },
    {
      id: 'pet-missing',
      title: 'Pet 7 is missing',
      rules: [
        { match: { method: 'GET', url: '{base}/pet/{petId}', path: ['7'] }, action: { error: 'not found', status: 404 } },
        { match: { method: 'GET', url: '{base}/pet/{petId}' }, action: { passthrough: true }, enabled: false },
      ],
    },
    {
      id: 'cdn',
      title: 'Images fail',
      rules: [{ match: { method: 'GET', url: 'https://cdn.example/img/*' }, action: { networkError: true } }],
    },
  ],
});

const LOCAL = 'http://localhost:4200/pets';

describe('urlMatchesPattern', () => {
  it('matches with * and ignores the port of a pattern without one', () => {
    expect(urlMatchesPattern('http://localhost/*', 'http://localhost:4200/pets')).toBe(true);
    expect(urlMatchesPattern('http://localhost:4200/*', 'http://localhost:4200/pets')).toBe(true);
    expect(urlMatchesPattern('http://localhost:4300/*', 'http://localhost:4200/pets')).toBe(false);
    expect(urlMatchesPattern('https://*.shop.example/*', 'https://staging.shop.example/a')).toBe(true);
    expect(urlMatchesPattern('https://shop.example/*', 'https://evil.example/?https://shop.example/')).toBe(false);
  });
});

describe('resolveBase', () => {
  it('takes a base set by hand first, then the environment matching the page', () => {
    expect(resolveBase(petstore, LOCAL)).toEqual({ base: '/api/v3', environment: 'local' });
    expect(resolveBase(petstore, 'https://staging.shop.example/cart')).toEqual({
      base: 'https://staging-api.shop.example/v3',
      environment: 'staging',
    });
    expect(resolveBase(petstore, LOCAL, 'https://petstore.swagger.io/v2')).toEqual({ base: 'https://petstore.swagger.io/v2' });
  });

  it('falls back to an environment without match, else knows none', () => {
    expect(resolveBase(petstore, 'https://shop.example/')).toBeUndefined();
    const withFallback = { ...petstore, environments: { ...petstore.environments, spec: { base: 'https://api.example/v3' } } };
    expect(resolveBase(withFallback, 'https://shop.example/')).toEqual({ base: 'https://api.example/v3', environment: 'spec' });
  });
});

describe('splitRuleUrl', () => {
  it('splits {base} URLs, absolute URLs and page-relative ones', () => {
    expect(splitRuleUrl('{base}/pet/{petId}', 'https://api.test/v2/')).toEqual({ baseUrl: 'https://api.test/v2', path: '/pet/{petId}' });
    expect(splitRuleUrl('{base}pet', '/api')).toEqual({ baseUrl: '/api', path: '/pet' });
    expect(splitRuleUrl('{base}/pet', undefined)).toBeUndefined();
    expect(splitRuleUrl('https://cdn.example/img/*', undefined)).toEqual({ baseUrl: 'https://cdn.example', path: '/img/*' });
    expect(splitRuleUrl('https://cdn.example', undefined)).toEqual({ baseUrl: 'https://cdn.example', path: '/' });
    expect(splitRuleUrl('/health', undefined)).toEqual({ baseUrl: '', path: '/health' });
  });
});

describe('compileSituations', () => {
  const on = (...ids: string[]) => ({ active: ids.map((situationId) => ({ packId: 'petstore', situationId })) });

  it('turns a situation into an endpoint with the pack base and the operation as meta', () => {
    const { endpoints, situations, problems } = compileSituations({ petstore }, on('no-pets'), LOCAL);
    expect(problems).toEqual([]);
    expect(situations).toEqual([{ packId: 'petstore', situationId: 'no-pets', title: 'No pets for sale' }]);
    expect(endpoints).toEqual([
      {
        key: 'FIND_PETS_BY_STATUS',
        rule: { method: 'GET', baseUrl: '/api/v3', path: '/pet/findByStatus' },
        meta: { specId: 'petstore', operationId: 'findPetsByStatus', path: '/pet/findByStatus', method: 'get', tag: 'pet' },
        behavior: { value: [] },
      },
    ]);
  });

  it('merges situations on one endpoint: conditions become cases, the last one switched on wins', () => {
    const { endpoints } = compileSituations({ petstore }, on('no-pets', 'sold-out', 'one-pet'), LOCAL);
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0].behavior).toEqual({
      cases: [{ when: { query: { status: 'sold' } }, then: { error: 'gone', status: 410 } }],
      otherwise: { value: [{ id: 1 }] },
    });
    // The other order: "No pets" was switched on last.
    expect(compileSituations({ petstore }, on('one-pet', 'sold-out', 'no-pets'), LOCAL).endpoints[0].behavior).toEqual({
      cases: [{ when: { query: { status: 'sold' } }, then: { error: 'gone', status: 410 } }],
      otherwise: { value: [] },
    });
  });

  it('gives a condition without an unconditional rule no otherwise, and leaves out disabled rules', () => {
    const { endpoints } = compileSituations({ petstore }, on('pet-missing'), LOCAL);
    expect(endpoints).toEqual([
      {
        key: 'GET /api/v3/pet/{petId}',
        rule: { method: 'GET', baseUrl: '/api/v3', path: '/pet/{petId}' },
        behavior: { cases: [{ when: { path: ['7'] }, then: { error: 'not found', status: 404 } }] },
      },
    ]);
  });

  it('keeps wildcards and absolute URLs as they are', () => {
    const { endpoints } = compileSituations({ petstore }, on('offline', 'cdn'), LOCAL);
    expect(endpoints.map((e) => [e.key, e.rule])).toEqual([
      ['* /api/v3/**', { method: '*', baseUrl: '/api/v3', path: '/**' }],
      ['GET https://cdn.example/img/*', { method: 'GET', baseUrl: 'https://cdn.example', path: '/img/*' }],
    ]);
  });

  it('uses a base set by hand for the site', () => {
    const { endpoints } = compileSituations(
      { petstore },
      { ...on('no-pets'), bases: { petstore: 'https://petstore.swagger.io/v2' } },
      'https://shop.example/',
    );
    expect(endpoints[0].rule.baseUrl).toBe('https://petstore.swagger.io/v2');
  });

  it('leaves out, and reports, situations without a base for the site and ones no longer in a pack', () => {
    const { endpoints, situations, problems } = compileSituations(
      { petstore },
      { active: [...on('no-pets', 'cdn', 'gone').active, { packId: 'removed', situationId: 'x' }] },
      'https://shop.example/',
    );
    expect(situations.map((s) => s.situationId)).toEqual(['cdn']);
    expect(endpoints.map((e) => e.key)).toEqual(['GET https://cdn.example/img/*']);
    expect(problems).toEqual([
      '"No pets for sale" needs to know where the Petstore API is on this site: set its base URL.',
      'The situation "gone" is no longer in the pack "Petstore".',
      'The situation "x" is no longer in the pack "removed".',
    ]);
  });
});

describe('packOperations', () => {
  it('lists the method and path templates under {base}, without wildcards', () => {
    expect(packOperations(petstore)).toEqual([
      { method: 'GET', path: '/pet/findByStatus' },
      { method: 'GET', path: '/pet/{petId}' },
    ]);
  });
});

describe('the generated Petstore starter pack (libs/petstore-data-access/src/api.pack.json)', () => {
  it('is a valid pack whose situations compile against a site base', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const file = join(__dirname, '../../../../libs/petstore-data-access/src/api.pack.json');
    const pack = parsePack(JSON.parse(readFileSync(file, 'utf8')));
    expect(pack.id).toBe('petstore');
    const all = { active: pack.situations.map((s) => ({ packId: pack.id, situationId: s.id })), bases: { petstore: 'https://petstore.swagger.io/v2' } };
    const { problems, situations, endpoints } = compileSituations({ petstore: pack }, all, 'https://shop.example/');
    expect(problems).toEqual([]);
    expect(situations).toHaveLength(pack.situations.length);
    // One endpoint per operation (keyed as the app's own mocks are), plus the whole-API wildcard.
    expect(endpoints.find((e) => e.key === 'FIND_PETS_BY_STATUS')?.rule).toEqual({
      method: 'GET',
      baseUrl: 'https://petstore.swagger.io/v2',
      path: '/pet/findByStatus',
    });
    expect(endpoints.some((e) => e.rule.path === '/**')).toBe(true);
  });
});

describe('preview and chaos', () => {
  const packs = { petstore };
  const page = 'http://localhost:4200/pets';

  it('shows one endpoint in a picked state, over the situations, until it is cleared', () => {
    const compiled = compileSituations(
      packs,
      { active: [{ packId: 'petstore', situationId: 'one-pet' }], preview: { packId: 'petstore', key: 'FIND_PETS_BY_STATUS', title: 'Pets: loading', action: { loading: true } } },
      page,
    );
    expect(compiled.problems).toEqual([]);
    expect(compiled.endpoints).toEqual([
      expect.objectContaining({
        key: 'FIND_PETS_BY_STATUS',
        rule: { method: 'GET', baseUrl: '/api/v3', path: '/pet/findByStatus' },
        behavior: { loading: true },
      }),
    ]);
    expect(compiled.situations.map((s) => s.title)).toEqual(['One pet for sale', 'Pets: loading']);
    const missing = compileSituations(packs, { active: [], preview: { packId: 'petstore', key: 'NOPE', title: 'x', action: { loading: true } } }, page);
    expect(missing.problems).toEqual(['The pack "petstore" has no endpoint "NOPE" to show.']);
    expect(missing.endpoints).toEqual([]);
  });

  it('shakes the API of every pack with a base, from the seed', () => {
    const compiled = compileSituations(packs, { active: [], chaos: { level: 'light', seed: 42 } }, page);
    expect(compiled.chaos).toEqual({ seed: 42, ...CHAOS_LEVELS.light, urls: ['http://localhost:4200/api/v3'] });
    const nowhere = compileSituations(packs, { active: [], chaos: { level: 'heavy', seed: 1 } }, 'https://elsewhere.example/');
    expect(nowhere.chaos).toEqual({ seed: 1, ...CHAOS_LEVELS.heavy });
    expect(compileSituations(packs, { active: [] }, page).chaos).toBeUndefined();
  });
});
