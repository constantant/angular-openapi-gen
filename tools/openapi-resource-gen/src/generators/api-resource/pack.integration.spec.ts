/**
 * Integration test for api.pack.json (--emitPack): the real generator and parser run on a spec with examples,
 * schemas without examples, a circular schema, documented errors, a secured operation, a 204 and a binary download;
 * the pack's sample values are validated against the response schemas the generator also emits.
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import { Validator, type Schema } from '@cfworker/json-schema';
import { integrationWorkspace } from './integration-helpers';
import { humanize, sampleFromSchema } from './render-pack';

vi.mock('./ensure-package', () => ({ ensurePackageInstalled: vi.fn() }));

const SPEC = JSON.stringify({
  openapi: '3.0.3',
  info: { title: 'Pet Shop', version: '1' },
  servers: [{ url: 'https://{region}.shop.example/v1', variables: { region: { default: 'eu' } } }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    schemas: {
      Category: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' }, parent: { $ref: '#/components/schemas/Category' } },
      },
      Pet: {
        type: 'object',
        required: ['id', 'name', 'photoUrls', 'category'],
        properties: {
          id: { type: 'integer', format: 'int64', minimum: 10 },
          name: { type: 'string', example: 'doggie' },
          status: { type: 'string', enum: ['available', 'sold'], nullable: true },
          born: { type: 'string', format: 'date' },
          photoUrls: { type: 'array', items: { type: 'string', format: 'uri' } },
          password: { type: 'string', writeOnly: true },
          category: { $ref: '#/components/schemas/Category' },
        },
      },
      Problem: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } },
    },
  },
  paths: {
    '/pets': {
      get: {
        operationId: 'listPets',
        summary: 'List the pets for sale.',
        tags: ['pet'],
        responses: {
          '200': { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Pet' } } } } },
          '400': { description: 'Invalid status value', content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } } },
          default: { description: 'unexpected' },
        },
      },
      post: {
        operationId: 'addPet',
        tags: ['pet'],
        security: [{ bearer: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } },
        responses: {
          '201': {
            description: 'created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' }, example: { id: 7, name: 'Rex', photoUrls: [], category: { name: 'dogs' } } } },
          },
          '422': { description: 'Validation exception' },
        },
      },
    },
    '/pets/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
      delete: { operationId: 'deletePet', tags: ['pet'], responses: { '204': { description: 'gone' }, '404': { description: 'Pet not found' } } },
    },
    '/pets/{id}/photo': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
      get: {
        operationId: 'getPhoto',
        tags: ['media'],
        responses: { '200': { description: 'ok', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } } },
      },
    },
  },
});

const { generateAndCompile, cleanup } = integrationWorkspace('oas-pack-integration');
afterAll(cleanup);

interface Situation {
  id: string;
  title: string;
  description?: string;
  group: string;
  rules: Array<{ key?: string; match: { method: string; url: string }; action: Record<string, unknown>; operation?: unknown }>;
}

describe('api.pack.json (--emitPack)', () => {
  it('writes ready situations per operation and for the whole API', async () => {
    const ws = await generateAndCompile('pack', { fileName: 'shop.json', text: SPEC }, { specId: 'shop', emitPack: true, emitSchemas: true });
    const pack = JSON.parse(ws.read('api.pack.json'));

    expect(pack).toMatchObject({ pack: 1, id: 'shop', name: 'Pet Shop', specId: 'shop', environments: { spec: { base: 'https://eu.shop.example/v1' } } });
    const situations = pack.situations as Situation[];
    expect(situations.map((s) => [s.id, s.title])).toEqual([
      ['listPets:example', 'List the pets for sale: example data'],
      ['listPets:empty', 'List the pets for sale: empty list'],
      ['listPets:400', 'List the pets for sale: fails with 400 (bad request)'],
      ['listPets:slow', 'List the pets for sale: slow (3 s)'],
      ['addPet:example', 'Add pet: example data'],
      ['addPet:422', 'Add pet: fails with 422 (invalid input)'],
      ['addPet:401', 'Add pet: session expired (401)'],
      ['addPet:slow', 'Add pet: slow (3 s)'],
      ['deletePet:404', 'Delete pet: fails with 404 (not found)'],
      ['api:unreachable', 'Server unreachable'],
      ['api:500', 'Server error everywhere'],
    ]);

    const byId = new Map(situations.map((s) => [s.id, s]));
    // The rule targets the app's own mock key, so it merges with an endpoint the app registered.
    expect(byId.get('listPets:empty')?.rules).toEqual([
      {
        key: 'LIST_PETS',
        match: { method: 'GET', url: '{base}/pets' },
        action: { value: [] },
        operation: { operationId: 'listPets', tag: 'pet' },
      },
    ]);
    expect(byId.get('listPets:example')?.group).toBe('pet');
    expect(byId.get('listPets:400')).toMatchObject({ description: 'Invalid status value', rules: [{ action: { error: { title: 'example' }, status: 400 } }] });
    expect(byId.get('deletePet:404')?.rules[0].action).toEqual({ error: { message: 'Pet not found' }, status: 404 });
    // The spec's own example wins, with the documented status.
    expect(byId.get('addPet:example')?.rules[0].action).toEqual({ value: { id: 7, name: 'Rex', photoUrls: [], category: { name: 'dogs' } }, status: 201 });
    expect(byId.get('addPet:slow')?.rules[0].action).toMatchObject({ status: 201, delay: 3000 });
    expect(byId.get('api:unreachable')?.rules).toEqual([{ match: { method: '*', url: '{base}/**' }, action: { networkError: true } }]);

    // Sample values fit the response schema, circular reference included.
    const schemas = JSON.parse(ws.read('api.schemas.json'));
    const value = byId.get('listPets:example')?.rules[0].action['value'];
    expect(value).toEqual([
      { id: 10, name: 'doggie', status: 'available', born: '2025-01-01', photoUrls: ['https://example.com'], category: { name: 'example' } },
    ]);
    const pointer = '#/operations/LIST_PETS/responses/200/content/application~1json/schema';
    expect(new Validator({ ...schemas, $ref: pointer } as Schema, '2020-12', false).validate(value).valid).toBe(true);

    // The pack carries the JSON response schemas by operation and status, and the components they use, so a value
    // validates with the pack as the root.
    expect(Object.keys(pack.operations)).toEqual(['listPets', 'addPet']);
    expect(Object.keys(pack.operations.listPets.responses)).toEqual(['200', '400']);
    expect(pack.operations.listPets.responses['200']).toEqual({ type: 'array', items: { $ref: '#/components/schemas/Pet' } });
    expect(Object.keys(pack.components.schemas).sort()).toEqual(['Category', 'Pet', 'Problem']);
    expect(pack.components.schemas.Pet.properties.status.type).toEqual(['string', 'null']);
    const fromPack = { ...pack, $ref: '#/operations/listPets/responses/200' } as unknown as Schema;
    expect(new Validator(fromPack, '2020-12', false).validate(value).valid).toBe(true);
    expect(new Validator(fromPack, '2020-12', false).validate([{ id: 'x' }]).valid).toBe(false);
  }, 120_000);

  it('is removed when the option is dropped', async () => {
    const ws = await generateAndCompile('pack-off', { fileName: 'shop.json', text: SPEC }, { specId: 'shop' });
    expect(ws.exists('api.pack.json')).toBe(false);
  }, 120_000);
});

describe('sampleFromSchema', () => {
  it('prefers what the schema gives and fills the rest by type', () => {
    expect(sampleFromSchema({ type: 'string', default: 'x' })).toBe('x');
    expect(sampleFromSchema({ type: 'string', const: 'c' })).toBe('c');
    expect(sampleFromSchema({ type: ['string', 'null'], enum: [null, 'a'] })).toBe('a');
    expect(sampleFromSchema({ type: 'string', minLength: 10 })).toBe('examplexxx');
    expect(sampleFromSchema({ type: 'number', minimum: 0 })).toBe(0);
    expect(sampleFromSchema({ allOf: [{ type: 'object', properties: { a: { type: 'boolean' } } }, { properties: { b: { type: 'integer' } } }] })).toEqual({
      a: true,
      b: 1,
    });
    expect(sampleFromSchema({ oneOf: [{ type: 'null' }, { type: 'string', format: 'uuid' }] })).toBe('00000000-0000-4000-8000-000000000000');
  });

  it('stops where a schema repeats itself', () => {
    const node: Record<string, unknown> = { type: 'object', required: ['next'], properties: {} };
    (node['properties'] as Record<string, unknown>)['next'] = node;
    (node['properties'] as Record<string, unknown>)['children'] = { type: 'array', items: node };
    expect(sampleFromSchema(node)).toEqual({ next: null, children: [] });
  });
});

describe('humanize', () => {
  it('turns an operationId into words', () => {
    expect(humanize('findPetsByStatus')).toBe('Find pets by status');
    expect(humanize('get_user-by.name')).toBe('Get user by name');
  });
});
