import type {
  RuleSnapshot,
  TrafficEntry,
} from '@constantant/openapi-resource-mocks/runtime';
import {
  answerLike,
  behaviorLabel,
  formatJson,
  keyFor,
  mockCommands,
  parseJson,
  shortUrl,
  startingValue,
} from './mocking';

const entry = (over: Partial<TrafficEntry> = {}): TrafficEntry => ({
  id: 't-1',
  ts: 0,
  method: 'GET',
  url: 'https://api.shop.test/v1/cart?full=1',
  outcome: 'real',
  status: 200,
  request: { headers: {} },
  response: { contentType: 'application/json', value: { items: [] } },
  ...over,
});

const rule = (over: Partial<RuleSnapshot> = {}): RuleSnapshot => ({
  id: 'r1',
  key: 'CART',
  source: 'tool',
  rule: { method: 'get', baseUrl: 'https://api.shop.test/v1', path: '/cart' },
  overridden: false,
  dynamic: false,
  catchMode: false,
  state: {
    status: 'idle',
    value: undefined,
    error: undefined,
    progress: undefined,
    requestCount: 0,
  },
  held: [],
  ...over,
});

describe('mocking helpers', () => {
  it('shortens URLs of the page’s own origin to the path', () => {
    expect(
      shortUrl('https://shop.test/api/cart?x=1', 'https://shop.test'),
    ).toBe('/api/cart?x=1');
    expect(shortUrl('https://api.shop.test/v1/cart', 'https://shop.test')).toBe(
      'api.shop.test/v1/cart',
    );
    expect(shortUrl('not a url')).toBe('not a url');
    // a rule's path template, not an escaped URL
    expect(
      shortUrl('https://shop.test/api/pet/{petId}', 'https://shop.test'),
    ).toBe('/api/pet/{petId}');
  });

  it('mocks a request with the rule it matched, or a new rule for its method and path', () => {
    expect(mockCommands(entry({ key: 'CART' }), { value: 1 })).toEqual({
      key: 'CART',
      command: { type: 'set-behavior', key: 'CART', behavior: { value: 1 } },
    });
    expect(keyFor(entry())).toBe('GET api.shop.test/v1/cart');
    expect(mockCommands(entry(), { break: true })).toEqual({
      key: 'GET api.shop.test/v1/cart',
      command: {
        type: 'register',
        endpoint: {
          key: 'GET api.shop.test/v1/cart',
          rule: {
            method: 'GET',
            baseUrl: 'https://api.shop.test',
            path: '/v1/cart',
          },
          behavior: { break: true },
        },
      },
    });
  });

  it('"Mock this" answers like the request was answered, errors included', () => {
    expect(answerLike(entry())).toEqual({ value: { items: [] }, status: 200 });
    expect(
      answerLike(
        entry({ status: 404, response: { value: { message: 'gone' } } }),
      ),
    ).toEqual({
      error: { message: 'gone' },
      status: 404,
    });
    expect(
      answerLike(entry({ status: undefined, response: undefined })),
    ).toEqual({ value: null, status: 200 });
  });

  it('starts editing from the response, else from what the rule last saw', () => {
    expect(startingValue(entry(), undefined)).toEqual({ items: [] });
    const seen = rule({ state: { ...rule().state, value: ['seen'] } });
    expect(startingValue(entry({ response: undefined }), seen)).toEqual([
      'seen',
    ]);
    expect(startingValue(undefined, undefined)).toBeNull();
  });

  it('says what a rule answers', () => {
    expect(behaviorLabel(rule())).toBe('Real API');
    expect(behaviorLabel(rule({ behavior: { value: [] } }))).toBe(
      'Responds 200',
    );
    expect(behaviorLabel(rule({ behavior: { error: {}, status: 503 } }))).toBe(
      'Fails 503',
    );
    expect(behaviorLabel(rule({ behavior: { break: true } }))).toBe('Breaks');
    expect(behaviorLabel(rule({ behavior: { networkError: true } }))).toBe(
      'Network error',
    );
    expect(behaviorLabel(rule({ behavior: { cases: [] } }))).toBe('Cases (0)');
    expect(behaviorLabel(rule({ dynamic: true }))).toBe('Decided per request');
  });

  it('reads and writes JSON for the editors', () => {
    expect(parseJson('')).toEqual({ ok: true, value: null });
    expect(parseJson('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJson('{').ok).toBe(false);
    expect(formatJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatJson(undefined)).toBe('');
  });
});
