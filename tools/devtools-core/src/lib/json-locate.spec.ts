import { checkValue } from './contract';
import { locateJson, parseReadablePath } from './json-locate';

describe('parseReadablePath', () => {
  it('reads the paths checkValue writes', () => {
    expect(parseReadablePath('')).toEqual([]);
    expect(parseReadablePath('name')).toEqual(['name']);
    expect(parseReadablePath('items[0].name')).toEqual(['items', 0, 'name']);
    expect(parseReadablePath('[2]["a b"].c')).toEqual([2, 'a b', 'c']);
    expect(parseReadablePath('tags["say \\"hi\\""]')).toEqual(['tags', 'say "hi"']);
  });

  it('rejects what is not a path', () => {
    expect(parseReadablePath('.name')).toBeUndefined();
    expect(parseReadablePath('a[x]')).toBeUndefined();
    expect(parseReadablePath('a..b')).toBeUndefined();
  });
});

describe('locateJson', () => {
  const text = JSON.stringify({ id: 1, name: 'Rex', tags: [{ name: 'a' }, { name: 'b,]}' }], 'odd key': null }, null, 2);
  const at = (path: string) => {
    const place = locateJson(text, path);
    return place && text.slice(place.from, place.to);
  };

  it('finds values by path', () => {
    expect(at('')).toBe(text);
    expect(at('id')).toBe('1');
    expect(at('name')).toBe('"Rex"');
    expect(at('tags[1].name')).toBe('"b,]}"');
    expect(at('["odd key"]')).toBe('null');
    expect(locateJson(text, 'tags')?.container).toBe(true);
    expect(locateJson(text, 'id')?.container).toBe(false);
  });

  it('says when the text has no such value', () => {
    expect(locateJson(text, 'missing')).toBeUndefined();
    expect(locateJson(text, 'tags[5]')).toBeUndefined();
    expect(locateJson(text, 'id.x')).toBeUndefined();
    expect(locateJson('{ "a": ', 'a')).toBeUndefined();
    expect(locateJson('', '')).toBeUndefined();
  });

  it('takes the last of duplicate keys, as JSON.parse does', () => {
    const dup = '{"a": 1, "a": 2}';
    const place = locateJson(dup, 'a');
    expect(place && dup.slice(place.from, place.to)).toBe('2');
  });

  it('places every problem checkValue reports', () => {
    const schema = {
      type: 'object',
      required: ['name'],
      properties: { id: { type: 'integer' }, tags: { type: 'array', items: { type: 'object', properties: { name: { type: 'string', maxLength: 2 } } } } },
    };
    const value = { id: 'x', tags: [{ name: 'ok' }, { name: 'too long' }] };
    const body = JSON.stringify(value, null, 2);
    const problems = checkValue(schema, value);
    expect(problems.length).toBeGreaterThanOrEqual(3);
    for (const problem of problems) expect(locateJson(body, problem.path)).toBeDefined();
  });
});
