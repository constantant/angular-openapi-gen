import { EMOJI_TEXT, LONG_TEXT, MANY_ITEMS, RTL_TEXT, edgeCases } from './edge-cases';

const root = {
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'integer', minimum: 1, maximum: 999 },
          name: { type: 'string', maxLength: 20 },
          born: { type: 'string', format: 'date' },
          status: { type: ['string', 'null'], enum: ['available', 'pending', 'sold'] },
          tags: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};
const schema = { type: 'array', items: { $ref: '#/components/schemas/Pet' } };
const pets = [
  { id: 1, name: 'Rex', born: '2020-01-01', status: 'available', tags: ['a', 'b'] },
  { id: 2, name: 'Tom', born: '2021-01-01', status: 'sold', tags: [] },
];
const byId = (cases: ReturnType<typeof edgeCases>) => new Map(cases.map((c) => [c.id, c.value]));

describe('edgeCases', () => {
  it('varies lists: empty, one item, many items (only the outer list)', () => {
    const cases = byId(edgeCases(pets, schema, root));
    expect(cases.get('lists-empty')).toEqual([]);
    expect(cases.get('lists-one')).toEqual([{ ...pets[0], tags: ['a'] }]);
    const many = cases.get('lists-many') as Array<{ id: number; tags: string[] }>;
    expect(many).toHaveLength(MANY_ITEMS);
    expect(many.map((p) => p.id).slice(0, 4)).toEqual([1, 3, 3, 5]);
    expect(many[0].tags).toEqual(['a', 'b']);
  });

  it('varies free text, within maxLength, and leaves formatted strings and enums alone', () => {
    const cases = byId(edgeCases(pets, schema, root));
    const long = cases.get('text-long') as typeof pets;
    expect(long[0].name).toBe(LONG_TEXT.slice(0, 20));
    expect(long[0].born).toBe('2020-01-01');
    expect(long[0].status).toBe('available');
    expect(long[0].tags).toEqual([LONG_TEXT, LONG_TEXT]);
    expect((cases.get('text-rtl') as typeof pets)[0].name).toBe([...RTL_TEXT].slice(0, 20).join(''));
    expect((cases.get('text-emoji') as typeof pets)[1].tags).toEqual([]);
    expect([...EMOJI_TEXT].length).toBeGreaterThan(0);
  });

  it('drops optional fields, and sets null where it is allowed', () => {
    const cases = byId(edgeCases(pets, schema, root));
    expect(cases.get('optional-missing')).toEqual([
      { id: 1, name: 'Rex' },
      { id: 2, name: 'Tom' },
    ]);
    expect((cases.get('nulls') as typeof pets).map((p) => p.status)).toEqual([null, null]);
    expect((cases.get('nulls') as typeof pets)[0].name).toBe('Rex');
  });

  it('puts numbers at zero, their minimum and their maximum', () => {
    const cases = byId(edgeCases(pets, schema, root));
    expect((cases.get('numbers-zero') as typeof pets).map((p) => p.id)).toEqual([0, 0]);
    expect((cases.get('numbers-min') as typeof pets).map((p) => p.id)).toEqual([1, 1]);
    expect((cases.get('numbers-max') as typeof pets).map((p) => p.id)).toEqual([999, 999]);
  });

  it('gives every value of each enum to every item, skipping what changes nothing', () => {
    const cases = edgeCases(pets, schema, root).filter((c) => c.id.startsWith('enum:'));
    expect(cases.map((c) => [c.id, c.title])).toEqual([
      ['enum:*.status=available', '*.status: available'],
      ['enum:*.status=pending', '*.status: pending'],
      ['enum:*.status=sold', '*.status: sold'],
    ]);
    expect((cases[1].value as typeof pets).map((p) => p.status)).toEqual(['pending', 'pending']);
  });

  it('works without a schema, from the value alone, and is deterministic', () => {
    const value = { items: [{ id: 5, title: 'x' }], total: 1 };
    const cases = edgeCases(value);
    expect(cases.map((c) => c.id)).toEqual(['lists-empty', 'lists-many', 'text-long', 'text-rtl', 'text-emoji', 'numbers-zero', 'numbers-min', 'numbers-max']);
    expect(cases[0].value).toEqual({ items: [], total: 1 });
    expect(edgeCases(value)).toEqual(cases);
    expect(edgeCases(null)).toEqual([]);
  });
});
