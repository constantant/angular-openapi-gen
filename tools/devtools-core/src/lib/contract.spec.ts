import { readFileSync } from 'node:fs';
import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { checkPack, checkValue, driftOf, findIndexedOperation, mockValueFor, operationIndex, schemaForStatus, toJsonSchema, valueDiff } from './contract';
import { parsePack, type Pack } from './pack';

const shop: Pack = parsePack({
  pack: 1,
  id: 'shop',
  name: 'Shop',
  environments: { prod: { base: '/api/v1' } },
  situations: [
    {
      id: 'pets',
      title: 'Pets',
      rules: [
        { key: 'LIST', match: { method: 'GET', url: '{base}/pets' }, action: { value: [{ id: 1, name: 'Rex' }] }, operation: { operationId: 'listPets' } },
        { key: 'GET', match: { method: 'GET', url: '{base}/pets/{id}' }, action: { value: { id: 'one', name: 'Rex' } }, operation: { operationId: 'getPet' } },
        { key: 'MINE', match: { method: 'GET', url: '{base}/pets/mine' }, action: { error: { code: 1 }, status: 404 }, operation: { operationId: 'myPets' } },
      ],
    },
  ],
  operations: {
    listPets: { responses: { '200': { type: 'array', items: { $ref: '#/components/schemas/Pet' } } } },
    getPet: { responses: { '2XX': { $ref: '#/components/schemas/Pet' }, default: { $ref: '#/components/schemas/Error' } } },
    myPets: { responses: { '404': { $ref: '#/components/schemas/Error' } } },
  },
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['id', 'name'],
        properties: { id: { type: 'integer' }, name: { type: 'string' }, tag: { type: 'string', nullable: true }, status: { type: 'string', enum: ['available', 'sold'] } },
      },
      Error: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } },
    },
  },
});

const entry = (over: Partial<TrafficEntry>): TrafficEntry => ({
  id: 't-1',
  ts: 0,
  method: 'GET',
  url: 'https://shop.test/api/v1/pets',
  outcome: 'real',
  status: 200,
  request: { headers: {} },
  response: { contentType: 'application/json', value: [] },
  ...over,
});

describe('operationIndex / findIndexedOperation', () => {
  const index = operationIndex([shop], 'https://shop.test/pets');

  it('finds a request\'s operation; a literal segment beats a parameter', () => {
    expect(findIndexedOperation(index, 'get', 'https://shop.test/api/v1/pets?status=sold')?.operationId).toBe('listPets');
    expect(findIndexedOperation(index, 'GET', 'https://shop.test/api/v1/pets/mine')?.operationId).toBe('myPets');
    expect(findIndexedOperation(index, 'GET', 'https://shop.test/api/v1/pets/7')?.operationId).toBe('getPet');
    expect(findIndexedOperation(index, 'POST', 'https://shop.test/api/v1/pets')).toBeUndefined();
    expect(findIndexedOperation(index, 'GET', 'https://other.test/api/v1/pets')).toBeUndefined();
  });

  it('follows a base set for the site', () => {
    const moved = operationIndex([shop], 'http://localhost:4200/', { shop: 'http://localhost:8080/v1' });
    expect(findIndexedOperation(moved, 'GET', 'http://localhost:8080/v1/pets')?.operationId).toBe('listPets');
  });
});

describe('schemaForStatus', () => {
  it('takes the exact code, then 2XX, then default', () => {
    expect(schemaForStatus(shop, 'getPet', 201)?.key).toBe('2XX');
    expect(schemaForStatus(shop, 'getPet', 500)?.key).toBe('default');
    expect(schemaForStatus(shop, 'myPets', 200)).toBeUndefined();
  });
});

describe('checkValue', () => {
  const pet = shop.operations?.['getPet'].responses['2XX'];

  it('says where and what does not fit, leaf problems only', () => {
    const problems = checkValue(pet, { id: 'seven', tag: null, status: 'lost' }, shop.components);
    expect(problems.map((p) => p.path)).toEqual(expect.arrayContaining(['', 'id', 'status']));
    expect(problems.find((p) => p.path === '')?.message).toMatch(/name/);
    expect(problems.some((p) => p.path === 'tag')).toBe(false); // nullable: null fits
  });

  it('is empty when the value fits', () => {
    expect(checkValue(pet, { id: 1, name: 'Rex', tag: null }, shop.components)).toEqual([]);
  });

  it('reads nullable and #/definitions refs as JSON Schema does', () => {
    expect(toJsonSchema({ type: 'string', nullable: true, enum: ['a'] })).toEqual({ type: ['string', 'null'], enum: ['a', null] });
    expect(toJsonSchema({ $ref: '#/definitions/Pet' })).toEqual({ $ref: '#/components/schemas/Pet' });
    // a property named "nullable" is a name, not the keyword
    expect(toJsonSchema({ type: 'object', properties: { nullable: { type: 'boolean' } } })).toEqual({ type: 'object', properties: { nullable: { type: 'boolean' } } });
  });
});

describe('driftOf', () => {
  const index = operationIndex([shop], 'https://shop.test/');
  const packs = { shop };

  it('checks real JSON answers against the operation\'s schema for their status', () => {
    expect(driftOf(entry({ response: { contentType: 'application/json', value: [{ id: 1, name: 'Rex' }] } }), index, packs)).toEqual({
      packId: 'shop',
      operationId: 'listPets',
      responseKey: '200',
      problems: [],
    });
    const drift = driftOf(entry({ response: { contentType: 'application/json', value: [{ id: 1 }, { id: 2, name: 3 }] } }), index, packs);
    expect(drift?.problems.map((p) => p.path)).toEqual(['[0]', '[1].name']);
  });

  it('uses the first pack that has a schema for the request', () => {
    const bare: Pack = { ...shop, id: 'bare', operations: undefined };
    const both = operationIndex([bare, shop], 'https://shop.test/');
    expect(driftOf(entry({}), both, { bare, shop })?.packId).toBe('shop');
  });

  it('leaves what it cannot check alone', () => {
    expect(driftOf(entry({ outcome: 'mocked' }), index, packs)).toBeUndefined();
    expect(driftOf(entry({ response: { contentType: 'text/html', value: '<p>' } }), index, packs)).toBeUndefined();
    expect(driftOf(entry({ response: { omitted: true } }), index, packs)).toBeUndefined();
    expect(driftOf(entry({ url: 'https://shop.test/api/v1/other' }), index, packs)).toBeUndefined();
    expect(driftOf(entry({ url: 'https://shop.test/api/v1/pets/mine', status: 200 }), index, packs)).toBeUndefined();
  });
});

describe('checkPack', () => {
  it('lists the answers that do not fit the pack\'s own schemas', () => {
    expect(checkPack(shop)).toEqual([
      { situationId: 'pets', title: 'Pets', operationId: 'getPet', status: 200, problems: [expect.objectContaining({ path: 'id' })] },
      { situationId: 'pets', title: 'Pets', operationId: 'myPets', status: 404, problems: [expect.objectContaining({ path: '' })] },
    ]);
  });

  it('finds nothing stale in the generated Petstore starter pack', () => {
    const petstore = parsePack(JSON.parse(readFileSync('libs/petstore-data-access/src/api.pack.json', 'utf8')));
    expect(checkPack(petstore)).toEqual([]);
  });
});

describe('valueDiff / mockValueFor', () => {
  it('says what the real answer lacks, adds or types differently', () => {
    expect(valueDiff([{ id: 1, name: 'Rex', extra: true }, { id: 2 }], [{ id: '1', name: 'Rex', tag: 'x' }])).toEqual([
      { path: '[0].id', kind: 'type', real: 1, mock: '1' },
      { path: '[0].tag', kind: 'missing', mock: 'x' },
      { path: '[0].extra', kind: 'extra', real: true },
      { path: '[1]', kind: 'extra', real: { id: 2 } },
    ]);
    expect(valueDiff({ a: 1 }, { a: 2 })).toEqual([]);
    expect(valueDiff({ a: 1 }, { a: 2 }, { values: true })).toEqual([{ path: 'a', kind: 'value', real: 1, mock: 2 }]);
  });

  it('finds the value a pack answers an operation with', () => {
    expect(mockValueFor([shop], 'shop', 'listPets', 200)).toEqual({ situation: 'Pets', value: [{ id: 1, name: 'Rex' }] });
    expect(mockValueFor([shop], 'shop', 'myPets', 404)?.value).toEqual({ code: 1 });
    expect(mockValueFor([shop], 'shop', 'listPets', 500)).toBeUndefined();
  });
});
