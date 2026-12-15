import { compileSituations } from './compile';
import { checkValue } from './contract';
import { V1_KEYS, isV1Scenario, migrateV1, v1ScenarioToPack } from './migrate-v1';
import { parsePack, type Pack } from './pack';

const stored = {
  [V1_KEYS.specs]: {
    petstore: {
      specId: 'petstore',
      baseUrl: 'https://petstore3.swagger.io/api/v3',
      mocks: [
        { tokenName: 'FIND_PETS_BY_STATUS', operationId: 'findPetsByStatus', path: '/pet/findByStatus', method: 'get', tag: 'pet' },
        { tokenName: 'GET_PET_BY_ID', operationId: 'getPetById', path: '/pet/{petId}', method: 'get', tag: 'pet' },
      ],
      responseSchemas: { findPetsByStatus: { type: 'array', items: { $ref: '#/definitions/Pet' } } },
      rawDefinitions: { Pet: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, tag: { type: 'string', nullable: true } } } },
    },
  },
  [V1_KEYS.localMocks]: {
    FIND_PETS_BY_STATUS: { meta: { specId: 'petstore', operationId: 'findPetsByStatus', path: '/pet/findByStatus', method: 'get', tag: 'pet' }, catchMode: false, override: { value: [] } },
    GET_PET_BY_ID: { meta: { specId: 'petstore', operationId: 'getPetById', path: '/pet/{petId}', method: 'get' }, catchMode: true, override: { error: { message: 'gone' }, status: 404 } },
    ORPHAN: { catchMode: true },
  },
  [V1_KEYS.scenarios]: {
    'Sold out': {
      name: 'Sold out',
      savedAt: 1,
      mocks: [
        { key: 'FIND_PETS_BY_STATUS', value: [], catchMode: false },
        { key: 'GET_PET_BY_ID', catchMode: true },
        { key: 'UNUSED', catchMode: false },
        { key: 'UNKNOWN', value: 1, catchMode: false },
      ],
    },
  },
};

describe('migrateV1', () => {
  const { packs, skipped } = migrateV1(stored);
  const [petstore, scenarios] = packs;

  it('makes a pack per spec, with a situation per answer set in v1 and per catch mode', () => {
    expect(packs.map((p) => p.id)).toEqual(['v1-petstore', 'v1-scenarios']);
    expect(petstore.environments).toEqual({ v1: { base: 'https://petstore3.swagger.io/api/v3' } });
    expect(petstore.situations.map((s) => [s.id, s.title, s.rules[0].action])).toEqual([
      ['FIND_PETS_BY_STATUS:v1', 'findPetsByStatus: as set in v1', { value: [] }],
      ['GET_PET_BY_ID:v1', 'getPetById: as set in v1', { error: { message: 'gone' }, status: 404 }],
      ['GET_PET_BY_ID:held', 'getPetById: held for you to answer', { break: true }],
    ]);
    expect(petstore.situations[0].rules[0]).toMatchObject({ key: 'FIND_PETS_BY_STATUS', match: { method: 'GET', url: '{base}/pet/findByStatus' } });
    expect(skipped).toEqual(['ORPHAN: v1 did not know its address', 'UNKNOWN in scenario "Sold out": v1 did not know its address']);
  });

  it('brings the spec\'s schemas, refs and nullable rewritten, so checks work', () => {
    const schema = petstore.operations?.['findPetsByStatus'].responses['2XX'];
    expect(schema).toEqual({ type: 'array', items: { $ref: '#/components/schemas/Pet' } });
    expect(checkValue(schema, [{ name: 'Rex', tag: null }], petstore.components)).toEqual([]);
    expect(checkValue(schema, [{ tag: 'x' }], petstore.components)).toHaveLength(1);
  });

  it('keeps each scenario as a situation, catch modes as breakpoints', () => {
    expect(scenarios.situations).toEqual([
      {
        id: 'scenario:sold-out',
        title: 'Sold out',
        description: 'A scenario from version 1.',
        rules: [
          { key: 'FIND_PETS_BY_STATUS', match: { method: 'GET', url: 'https://petstore3.swagger.io/api/v3/pet/findByStatus' }, operation: { operationId: 'findPetsByStatus', specId: 'petstore' }, action: { value: [] } },
          { key: 'GET_PET_BY_ID', match: { method: 'GET', url: 'https://petstore3.swagger.io/api/v3/pet/{petId}' }, operation: { operationId: 'getPetById', specId: 'petstore' }, action: { break: true } },
        ],
      },
    ]);
  });

  it('makes valid packs that compile', () => {
    for (const pack of packs) parsePack(JSON.parse(JSON.stringify(pack)));
    const compiled = compileSituations(
      { [petstore.id]: petstore },
      { active: [{ packId: petstore.id, situationId: 'FIND_PETS_BY_STATUS:v1' }] },
      'https://shop.test/',
    );
    expect(compiled.endpoints[0].rule).toEqual({ method: 'GET', baseUrl: 'https://petstore3.swagger.io/api/v3', path: '/pet/findByStatus' });
  });

  it('makes nothing from nothing', () => {
    expect(migrateV1({})).toEqual({ packs: [], skipped: [] });
  });
});

describe('v1ScenarioToPack', () => {
  const site: Pack = parsePack({
    pack: 1,
    id: 'petstore',
    name: 'Petstore',
    environments: { spec: { base: '/api/v3' } },
    situations: [{ id: 'x', title: 'x', rules: [{ key: 'FIND_PETS_BY_STATUS', match: { method: 'GET', url: '{base}/pet/findByStatus' }, action: { value: [] }, operation: { operationId: 'findPetsByStatus' } }] }],
  });

  it('looks the keys up in the site\'s packs and answers at their address there', () => {
    const scenario = stored[V1_KEYS.scenarios]['Sold out'];
    expect(isV1Scenario(scenario)).toBe(true);
    expect(isV1Scenario(site)).toBe(false);
    const { pack, skipped } = v1ScenarioToPack(scenario, [site], { petstore: '/api/v3' });
    expect(pack.id).toBe('v1-scenario-sold-out');
    expect(pack.situations[0].rules).toEqual([
      { key: 'FIND_PETS_BY_STATUS', match: { method: 'GET', url: '/api/v3/pet/findByStatus' }, operation: { operationId: 'findPetsByStatus' }, action: { value: [] } },
    ]);
    expect(skipped).toEqual(['GET_PET_BY_ID', 'UNKNOWN']);
  });
});
