import type { RuleSnapshot } from '@constantant/openapi-resource-mocks/runtime';
import { compileSituations } from './compile';
import { endpointsFromRules, playwrightPlan, toPack, toPlaywrightSpec, toVitestSnippet, type ExportEndpoint } from './export';
import { parsePack } from './pack';

const rule = (key: string, behavior: RuleSnapshot['behavior'], extra: Partial<RuleSnapshot> = {}): RuleSnapshot =>
  ({
    id: `rule-${key}`,
    key,
    source: 'tool',
    rule: { method: 'get', baseUrl: 'https://api.test/v2', path: '/pets' },
    ...(behavior ? { behavior } : {}),
    overridden: false,
    catchMode: false,
    state: { status: 'idle' },
    held: [],
    ...extra,
  }) as unknown as RuleSnapshot;

const endpoints: ExportEndpoint[] = [
  {
    key: 'FIND_PETS_BY_STATUS',
    method: 'GET',
    baseUrl: 'https://api.test/v2',
    path: '/pet/findByStatus',
    behavior: { cases: [{ when: { query: { status: 'sold' } }, then: { error: { message: 'gone' }, status: 410 } }], otherwise: { value: [] } },
    operation: { specId: 'petstore', operationId: 'findPetsByStatus' },
  },
  { key: 'GET_PET_BY_ID', method: 'GET', baseUrl: 'https://api.test/v2', path: '/pet/{petId}', behavior: { sequence: [{ error: {}, status: 401 }, { value: { id: 1 } }] }, operation: { specId: 'petstore', operationId: 'getPetById' } },
  { key: 'GET auth.test/me', method: 'GET', baseUrl: 'https://auth.test', path: '/me', behavior: { networkError: true } },
  { key: 'POST api.test/v2/hold', method: 'POST', baseUrl: 'https://api.test/v2', path: '/hold', behavior: { break: true } },
];

describe('endpointsFromRules', () => {
  it('keeps what can be written down', () => {
    const { output, skipped } = endpointsFromRules([
      rule('A', { value: 1 }, { meta: { specId: 'petstore', operationId: 'a', path: '/pets', method: 'get' } }),
      rule('REAL', undefined),
      rule('PASS', { passthrough: true }),
      rule('FN', undefined, { dynamic: true }),
    ]);
    expect(output).toEqual([{ key: 'A', method: 'GET', baseUrl: 'https://api.test/v2', path: '/pets', behavior: { value: 1 }, operation: { operationId: 'a', specId: 'petstore' } }]);
    expect(skipped).toEqual(["FN: decided per request by the app's code"]);
  });
});

describe('playwrightPlan', () => {
  it('turns answers into defaults, and cases and answers in turn into calls; other APIs keep their address', () => {
    const { output, skipped } = playwrightPlan(endpoints);
    expect(output.options.baseUrl).toBe('https://api.test/v2');
    expect(output.options.endpoints).toEqual([
      { key: 'FIND_PETS_BY_STATUS', method: 'GET', path: '/pet/findByStatus', specId: 'petstore', operationId: 'findPetsByStatus' },
      { key: 'GET_PET_BY_ID', method: 'GET', path: '/pet/{petId}', specId: 'petstore', operationId: 'getPetById' },
      { key: 'GET auth.test/me', method: 'GET', path: '/me', baseUrl: 'https://auth.test' },
      { key: 'POST api.test/v2/hold', method: 'POST', path: '/hold' },
    ]);
    expect(output.options.defaults).toEqual({ FIND_PETS_BY_STATUS: { value: [] }, 'GET auth.test/me': { networkError: true } });
    expect(output.steps).toEqual([
      { key: 'FIND_PETS_BY_STATUS', when: { query: { status: 'sold' } }, call: 'set', arg: { error: { message: 'gone' }, status: 410 } },
      { key: 'GET_PET_BY_ID', call: 'sequence', arg: [{ error: {}, status: 401 }, { value: { id: 1 } }] },
    ]);
    expect(skipped).toEqual(['POST api.test/v2/hold: holds requests for someone to answer']);
  });
});

describe('toPlaywrightSpec', () => {
  it('writes a test that installs the plan and opens the page', () => {
    const { output } = toPlaywrightSpec(endpoints, { title: "Pets page 'empty'", pageUrl: 'https://shop.test/pets?tab=1', createdAt: new Date('2026-12-01T00:00:00Z') });
    expect(output).toContain(`import { installOpenApiMocks } from '@constantant/openapi-resource-mocks/playwright';`);
    expect(output).toContain(`// Exported from the OpenAPI Resource Mocks DevTools panel on 2026-12-01:`);
    expect(output).toContain(`// Left out: POST api.test/v2/hold: holds requests for someone to answer.`);
    expect(output).toContain(`test('Pets page \\'empty\\'', async ({ page }) => {`);
    expect(output).toContain(`  await api.endpoint('GET_PET_BY_ID').sequence([`);
    expect(output).toContain(`  await api.endpoint('FIND_PETS_BY_STATUS').when({\n    "query": {\n      "status": "sold"\n    }\n  }).set({`);
    expect(output).toContain(`  await page.goto('/pets?tab=1');`);
  });
});

describe('toVitestSnippet', () => {
  it('provides mockEndpoint for endpoints of generated libs', () => {
    const { output, skipped } = toVitestSnippet(endpoints);
    expect(output).toContain(`import { GET_PET_BY_ID_MOCK } from '@your-scope/petstore-data-access/mock';`);
    expect(output).toContain(`    mockEndpoint(GET_PET_BY_ID_MOCK, {\n      "sequence": [`);
    expect(skipped).toEqual([
      'FIND_PETS_BY_STATUS: answers per request (mockEndpoint takes one answer, or answers in turn)',
      'GET auth.test/me: not an endpoint of a generated lib',
      'POST api.test/v2/hold: not an endpoint of a generated lib',
    ]);
  });
});

describe('toPack', () => {
  it('writes a pack whose situation compiles back to the same endpoints', () => {
    const { output } = toPack(endpoints, { name: 'Pets page' });
    const pack = parsePack(JSON.parse(JSON.stringify(output)));
    expect(pack.id).toBe('pets-page');
    expect(pack.environments).toEqual({ exported: { base: 'https://api.test/v2' } });
    const compiled = compileSituations({ [pack.id]: pack }, { active: [{ packId: pack.id, situationId: 'exported' }] }, 'https://shop.test/');
    expect(compiled.endpoints.map((e) => [e.key, e.rule, e.behavior])).toEqual(
      endpoints.map((e) => [e.key, { method: e.method, baseUrl: e.baseUrl, path: e.path }, e.behavior]),
    );
  });
});
