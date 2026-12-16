import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { checkPack, checkValue, operationIndex } from './contract';
import { parsePack } from './pack';
import { operationFor, responseSchemaFor, sampleValue } from './schema';
import { SpecError, isOpenApiSpec, specToPack, toScreamingSnake } from './spec';

const workspace = resolve(__dirname, '../../../..');
const petstoreSpec = load(readFileSync(resolve(workspace, 'specs/petstore.yaml'), 'utf8'));
const generatedPack = JSON.parse(readFileSync(resolve(workspace, 'libs/petstore-data-access/src/api.pack.json'), 'utf8'));

describe('an OpenAPI spec as a pack', () => {
  const pack = specToPack(petstoreSpec, { id: 'petstore', url: 'https://example.com/petstore.yaml' });

  it('is a valid pack', () => {
    expect(() => parsePack(pack)).not.toThrow();
    expect(pack.name).toBe('Swagger Petstore - OpenAPI 3.0');
    expect(pack.spec).toEqual({ url: 'https://example.com/petstore.yaml' });
    expect(pack.environments).toEqual({ spec: { base: '/api/v3' } });
  });

  it('has the situations, keys and schemas of the generator’s --emitPack', () => {
    const shape = (p: typeof pack) =>
      p.situations
        .map((s) => ({ id: s.id, group: s.group, rules: s.rules.map((r) => ({ key: r.key, match: r.match, operation: r.operation })) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    expect(shape(pack)).toEqual(shape(generatedPack));
    expect(Object.keys(pack.operations ?? {}).sort()).toEqual(Object.keys(generatedPack.operations).sort());
    for (const [id, operation] of Object.entries(generatedPack.operations as Record<string, { responses: object }>)) {
      expect(Object.keys(pack.operations?.[id]?.responses ?? {}), id).toEqual(Object.keys(operation.responses));
    }
    expect(Object.keys(pack.components?.schemas ?? {}).sort()).toEqual(Object.keys(generatedPack.components.schemas).sort());
  });

  it('answers each example with a value its schema accepts', () => {
    for (const situation of pack.situations) {
      const rule = situation.rules[0];
      if (!rule.operation || !('value' in rule.action)) continue;
      const schema = responseSchemaFor([pack], rule.key, rule.action.status);
      expect(schema, situation.id).toBeDefined();
      expect(checkValue(schema?.schema, rule.action.value, pack.components), situation.id).toEqual([]);
    }
  });

  it('keeps summaries for lists of operations', () => {
    expect(pack.operations?.['findPetsByStatus']?.summary).toBe('Finds Pets by status');
  });

  it('reads Swagger 2.0', () => {
    const swagger = {
      swagger: '2.0',
      info: { title: 'Old shop', version: '1' },
      host: 'shop.example.com',
      basePath: '/v1',
      schemes: ['http', 'https'],
      produces: ['application/json'],
      securityDefinitions: { key: { type: 'apiKey', in: 'header', name: 'X-Key' } },
      security: [{ key: [] }],
      paths: {
        '/items': {
          get: {
            operationId: 'listItems',
            responses: {
              200: { description: 'ok', schema: { type: 'array', items: { $ref: '#/definitions/Item' } } },
              404: { $ref: '#/responses/NotFound' },
            },
          },
        },
        '/items/{id}/photo': {
          get: { produces: ['image/png'], responses: { 200: { description: 'png', schema: { type: 'file' } } } },
        },
      },
      definitions: { Item: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, owner: { $ref: '#/definitions/Owner' } } }, Owner: { type: 'object', properties: { name: { type: 'string' } } } },
      responses: { NotFound: { description: 'Not found', schema: { $ref: '#/definitions/Error' } } },
    };
    (swagger.definitions as Record<string, unknown>)['Error'] = { type: 'object', properties: { message: { type: 'string', example: 'No such item' } } };
    const old = specToPack(swagger);
    expect(() => parsePack(old)).not.toThrow();
    expect(old.id).toBe('old-shop');
    expect(old.environments).toEqual({ spec: { base: 'https://shop.example.com/v1' } });
    expect(old.situations.map((s) => s.id)).toEqual([
      'listItems:example',
      'listItems:empty',
      'listItems:404',
      'listItems:401',
      'listItems:slow',
      'get_items_id_photo:401',
      'api:unreachable',
      'api:500',
    ]);
    expect(old.situations[0].rules[0]).toMatchObject({ key: 'LIST_ITEMS', match: { method: 'GET', url: '{base}/items' }, action: { value: [{ id: 1, owner: { name: 'example' } }] } });
    expect(old.situations[2].rules[0].action).toEqual({ error: { message: 'No such item' }, status: 404 });
    expect(old.operations?.['listItems']?.responses['200']).toEqual({ type: 'array', items: { $ref: '#/components/schemas/Item' } });
    expect(Object.keys(old.components?.schemas ?? {}).sort()).toEqual(['Error', 'Item', 'Owner']);
  });

  it('says why a file cannot be used', () => {
    expect(isOpenApiSpec({ pack: 1, name: 'x', situations: [] })).toBe(false);
    expect(() => specToPack({ name: 'x' })).toThrow(SpecError);
    expect(() => specToPack({ swagger: '1.2', paths: {} })).toThrow(/Swagger 1.2 is not supported/);
    expect(() => specToPack({ openapi: '3.1.0', info: { title: 'x' }, paths: {} })).toThrow(/no paths/);
  });

  it('names keys as the generator does', () => {
    expect(toScreamingSnake('findPetsByStatus')).toBe('FIND_PETS_BY_STATUS');
    expect(toScreamingSnake('get_items_id_photo')).toBe('GET_ITEMS_ID_PHOTO');
    expect(toScreamingSnake('repos/list-for-user')).toBe('REPOS_LIST_FOR_USER');
  });
});

describe('a sample value from a schema', () => {
  const root = {
    components: {
      schemas: {
        Node: { type: 'object', required: ['id', 'next'], properties: { id: { type: 'string', format: 'uuid' }, next: { $ref: '#/components/schemas/Node' }, prev: { $ref: '#/components/schemas/Node' } } },
        Base: { type: 'object', properties: { id: { type: 'integer', minimum: 10 } } },
      },
    },
  };

  it('follows $refs and stops where a schema repeats', () => {
    expect(sampleValue({ $ref: '#/components/schemas/Node' }, root)).toEqual({ id: '00000000-0000-4000-8000-000000000000', next: null });
  });

  it('merges allOf, honours examples, enums, limits and nullable types', () => {
    expect(sampleValue({ allOf: [{ $ref: '#/components/schemas/Base' }, { type: 'object', properties: { name: { type: 'string', example: 'Rex' } } }] }, root)).toEqual({ id: 10, name: 'Rex' });
    expect(sampleValue({ type: ['string', 'null'], enum: [null, 'b'] }, root)).toBe('b');
    expect(sampleValue({ type: 'array', minItems: 3, items: { type: 'boolean' } }, root)).toEqual([true, true, true]);
    expect(sampleValue({ type: 'string', minLength: 10 }, root)).toBe('examplexxx');
    expect(sampleValue({ type: 'string', maxLength: 3 }, root)).toBe('exa');
    expect(sampleValue({ type: 'object', properties: { secret: { type: 'string', writeOnly: true } } }, root)).toEqual({});
    expect(sampleValue({ oneOf: [{ type: 'null' }, { type: 'number' }] }, root)).toBe(1.5);
  });
});

describe('finding the schema of a request no pack rule names', () => {
  const pack = specToPack(petstoreSpec, { id: 'petstore' });
  const index = operationIndex([pack], 'https://shop.example.com/', {});

  it('matches the request’s method and address against the packs’ operations', () => {
    const request = { index, method: 'GET', url: 'https://shop.example.com/api/v3/pet/42' };
    expect(operationFor([pack], 'GET shop.example.com/api/v3/pet/42', request)?.operationId).toBe('getPetById');
    expect(responseSchemaFor([pack], 'GET shop.example.com/api/v3/pet/42', undefined, request)?.schema).toEqual({ $ref: '#/components/schemas/Pet' });
    expect(responseSchemaFor([pack], undefined, undefined, { ...request, url: 'https://shop.example.com/api/v3/pet/{petId}' })).toBeDefined();
    expect(responseSchemaFor([pack], 'x', undefined, { ...request, url: 'https://elsewhere.test/api/v3/pet/42' })).toBeUndefined();
  });

  it('gives the index the pack’s keys and groups', () => {
    expect(index.find((op) => op.operationId === 'getPetById')).toMatchObject({ key: 'GET_PET_BY_ID', tag: 'pet', path: '/pet/{petId}' });
  });
});

describe('a big spec', () => {
  it('is made into a pack and checked in seconds (GitHub: 3,900 situations, 550 schemas)', () => {
    const github = load(readFileSync(resolve(workspace, 'specs/github.yaml'), 'utf8'));
    const started = performance.now();
    const pack = specToPack(github);
    const stale = checkPack(pack);
    const elapsed = performance.now() - started;
    expect(pack.situations.length).toBeGreaterThan(3000);
    // Before the shared lookup this took 15 s; examples that do not fit their schema are replaced with samples.
    expect(elapsed).toBeLessThan(5000);
    expect(stale.length).toBeLessThan(pack.situations.length / 50);
    expect(checkPack(pack)).toBe(stale); // the same pack is checked once
  }, 30000);
});
