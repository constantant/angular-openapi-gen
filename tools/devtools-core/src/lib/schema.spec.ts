import { parsePack, PackError } from './pack';
import { defaultValue, describeSchema, inferSchema, resolveSchema, responseSchemaFor } from './schema';

const root = {
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'integer', minimum: 1 },
          name: { type: 'string', maxLength: 40 },
          status: { type: ['string', 'null'], enum: ['available', 'sold', null] },
          tags: { type: 'array', items: { $ref: '#/components/schemas/Tag' } },
          parent: { $ref: '#/components/schemas/Pet' },
        },
      },
      Tag: { type: 'object', properties: { name: { type: 'string' } } },
      Named: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
    },
  },
};

describe('reading schemas for a form', () => {
  it('follows $refs, cycles included', () => {
    expect(resolveSchema({ $ref: '#/components/schemas/Tag' }, root)).toEqual(root.components.schemas.Tag);
    expect(resolveSchema({ $ref: '#/nowhere' }, root)).toBeUndefined();
    const pet = describeSchema({ $ref: '#/components/schemas/Pet' }, root);
    expect(pet.kind).toBe('object');
    expect(describeSchema(pet.properties?.['parent'], root).kind).toBe('object');
  });

  it('says what kind of input each value needs', () => {
    const pet = describeSchema({ $ref: '#/components/schemas/Pet' }, root);
    expect(pet.required).toEqual(['id', 'name']);
    expect(describeSchema(pet.properties?.['id'], root)).toMatchObject({ kind: 'integer', minimum: 1, nullable: false });
    expect(describeSchema(pet.properties?.['status'], root)).toEqual({ kind: 'string', nullable: true, enum: ['available', 'sold'] });
    expect(describeSchema(pet.properties?.['tags'], root)).toMatchObject({ kind: 'array', items: { $ref: '#/components/schemas/Tag' } });
    expect(describeSchema({ nullable: true, type: 'number' }, root)).toMatchObject({ kind: 'number', nullable: true });
    expect(describeSchema(undefined, root)).toEqual({ kind: 'any', nullable: true });
  });

  it('merges allOf and takes the first non-null branch of oneOf / anyOf', () => {
    const merged = describeSchema({ allOf: [{ $ref: '#/components/schemas/Named' }, { properties: { age: { type: 'integer' } }, required: ['age'] }] }, root);
    expect(merged).toMatchObject({ kind: 'object', required: ['name', 'age'] });
    expect(Object.keys(merged.properties ?? {})).toEqual(['name', 'age']);
    expect(describeSchema({ oneOf: [{ type: 'null' }, { $ref: '#/components/schemas/Tag' }] }, root)).toMatchObject({ kind: 'object', nullable: true });
    expect(describeSchema({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, root).kind).toBe('string');
  });

  it('reads a schema off a value when there is no spec', () => {
    expect(inferSchema({ id: 1, price: 1.5, name: 'x', tags: [{ a: true }], none: null })).toEqual({
      type: 'object',
      properties: {
        id: { type: 'integer' },
        price: { type: 'number' },
        name: { type: 'string' },
        tags: { type: 'array', items: { type: 'object', properties: { a: { type: 'boolean' } }, required: ['a'] } },
        none: {},
      },
      required: ['id', 'price', 'name', 'tags', 'none'],
    });
    expect(inferSchema([])).toEqual({ type: 'array', items: {} });
  });

  it('starts new rows with the required fields', () => {
    expect(defaultValue({ $ref: '#/components/schemas/Pet' }, root)).toEqual({ id: 1, name: '' });
    expect(defaultValue({ enum: ['b', 'c'] }, root)).toBe('b');
    expect(defaultValue({ type: 'string', format: 'date' }, root)).toBe('2025-01-01');
    expect(defaultValue({ type: 'array' }, root)).toEqual([]);
  });
});

describe('response schemas in packs', () => {
  const pack = parsePack({
    pack: 1,
    name: 'Shop',
    situations: [
      { id: 'a', title: 'A', rules: [{ key: 'LIST', match: { method: 'GET', url: '{base}/pets' }, action: { value: [] }, operation: { operationId: 'listPets' } }] },
    ],
    operations: { listPets: { responses: { '200': { type: 'array', items: { $ref: '#/components/schemas/Pet' } }, '404': { $ref: '#/components/schemas/Tag' } } } },
    components: root.components,
  });

  it('are found by endpoint key and status, never mixing success and error bodies', () => {
    expect(responseSchemaFor([pack], 'LIST')).toEqual({ schema: pack.operations?.['listPets'].responses['200'], root: pack });
    expect(responseSchemaFor([pack], 'LIST', 404)?.schema).toEqual({ $ref: '#/components/schemas/Tag' });
    expect(responseSchemaFor([pack], 'LIST', 500)?.schema).toEqual({ $ref: '#/components/schemas/Tag' });
    expect(responseSchemaFor([pack], 'LIST', 201)?.schema).toEqual(pack.operations?.['listPets'].responses['200']);
    expect(responseSchemaFor([pack], 'OTHER')).toBeUndefined();
  });

  it('are checked when a pack is read', () => {
    const base = { pack: 1, name: 'x', situations: [] };
    expect(() => parsePack({ ...base, operations: { a: { responses: 1 } } })).toThrow(PackError);
    expect(() => parsePack({ ...base, operations: { a: { responses: 1 } } })).toThrow('operations.a.responses: must be an object');
    expect(() => parsePack({ ...base, components: { schemas: [] } })).toThrow('components.schemas: must be an object');
  });
});
