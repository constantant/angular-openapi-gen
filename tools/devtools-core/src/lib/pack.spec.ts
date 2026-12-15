import { PackError, parsePack, slugify } from './pack';

const valid = () => ({
  pack: 1,
  name: 'Pet Store (v3)',
  environments: {
    local: { match: 'http://localhost/*', base: '/api/v3' },
    other: { base: 'https://petstore.example/api/v3' },
  },
  situations: [
    {
      id: 'no-pets',
      title: 'No pets for sale',
      group: 'pet',
      rules: [{ match: { method: 'GET', url: '{base}/pet/findByStatus', query: { status: 'available' } }, action: { value: [] } }],
    },
    {
      id: 'login-fails',
      title: 'Login fails, then works',
      rules: [
        {
          match: { method: 'get', url: '{base}/user/login' },
          action: { sequence: [{ error: { message: 'locked' }, status: 423 }, { value: 'token' }] },
        },
      ],
    },
  ],
});

describe('parsePack', () => {
  it('accepts a valid pack and derives its id from the name', () => {
    const pack = parsePack(valid());
    expect(pack.id).toBe('pet-store-v3');
    expect(pack.situations.map((s) => s.id)).toEqual(['no-pets', 'login-fails']);
  });

  it('keeps an id the file gives', () => {
    expect(parsePack({ ...valid(), id: 'petstore' }).id).toBe('petstore');
  });

  it.each<[string, (pack: ReturnType<typeof valid>) => unknown, string]>([
    ['a non-object', () => [], 'A pack must be a JSON object.'],
    ['a file that is not a pack', (p) => ({ ...p, pack: undefined }), 'pack: is missing: this is not a pack file'],
    ['another format version', (p) => ({ ...p, pack: 2 }), 'pack: version 2 is not supported (expected 1)'],
    ['no name', (p) => ({ ...p, name: ' ' }), 'name: is missing'],
    ['an environment without a base', (p) => ({ ...p, environments: { dev: { match: 'x' } } }), 'environments.dev.base: is missing'],
    ['a bad environment match', (p) => ({ ...p, environments: { dev: { base: '/', match: 3 } } }), 'environments.dev.match: must be a URL pattern or a list of them'],
    ['situations that are not a list', (p) => ({ ...p, situations: {} }), 'situations: must be a list'],
    ['a situation id used twice', (p) => ({ ...p, situations: [p.situations[0], p.situations[0]] }), 'situations[1].id: "no-pets" is used twice'],
    ['a situation without a title', (p) => ({ ...p, situations: [{ id: 'a', rules: [] }] }), 'situations[0].title: is missing'],
    [
      'a rule without a URL',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET' }, action: { value: 1 } }] }] }),
      'situations[0].rules[0].match.url: is missing',
    ],
    [
      'an action with two answers',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x' }, action: { value: 1, error: 2 } }] }] }),
      'situations[0].rules[0].action: must have exactly one of value, error, loading, networkError, timeout, break, passthrough or sequence (found value, error)',
    ],
    [
      'an action with no answer',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x' }, action: { status: 200 } }] }] }),
      'situations[0].rules[0].action: must have exactly one of value, error, loading, networkError, timeout, break, passthrough or sequence (found none)',
    ],
    [
      'a negative delay',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x' }, action: { value: 1, delay: -1 } }] }] }),
      'situations[0].rules[0].action.delay: must be a number of at least 0',
    ],
    [
      'an empty sequence',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x' }, action: { sequence: [] } }] }] }),
      'situations[0].rules[0].action.sequence: must be a list with at least one answer',
    ],
    [
      'a bad step in a sequence',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x' }, action: { sequence: [{ value: 1 }, 'x'] } }] }] }),
      'situations[0].rules[0].action.sequence[1]: must be an object',
    ],
    [
      'a query value that is not text',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x', query: { a: 1 } }, action: { value: 1 } }] }] }),
      'situations[0].rules[0].match.query.a: must be text or a list of text',
    ],
    [
      'an operation without an operationId',
      (p) => ({ ...p, situations: [{ id: 'a', title: 'A', rules: [{ match: { method: 'GET', url: '/x' }, action: { value: 1 }, operation: {} }] }] }),
      'situations[0].rules[0].operation.operationId: is missing',
    ],
  ])('rejects %s, saying where', (_name, change, message) => {
    expect(() => parsePack(change(valid()))).toThrow(new PackError(message));
  });
});

describe('slugify', () => {
  it('makes an id from a name', () => {
    expect(slugify('  Pet Store (v3)! ')).toBe('pet-store-v3');
    expect(slugify('—')).toBe('pack');
  });
});
