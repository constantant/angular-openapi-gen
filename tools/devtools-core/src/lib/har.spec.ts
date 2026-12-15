import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { harToReplay, toHar } from './har';
import { ReplayError, replayToPack } from './replay';

const traffic: TrafficEntry[] = [
  {
    id: 't-1',
    ts: Date.parse('2026-12-01T10:00:00Z'),
    method: 'POST',
    url: 'https://api.test/v1/pets?dry=1',
    outcome: 'mocked',
    status: 201,
    durationMs: 12,
    request: { headers: { 'content-type': 'application/json' }, body: { name: 'Rex' } },
    response: { contentType: 'application/json', value: { id: 1, name: 'Rex' } },
  },
  { id: 't-2', ts: Date.parse('2026-12-01T10:00:01Z'), method: 'GET', url: 'https://api.test/v1/down', outcome: 'network-error', chaos: { kind: 'network-error' }, request: { headers: {} } },
];

describe('toHar', () => {
  const har = toHar(traffic, { url: 'https://shop.test/pets', title: 'Pets' });

  it('writes HAR 1.2 entries with what answered each request', () => {
    expect(har.log.version).toBe('1.2');
    expect(har.log.pages?.[0].title).toBe('Pets');
    const [first, second] = har.log.entries;
    expect(first.request).toMatchObject({
      method: 'POST',
      url: 'https://api.test/v1/pets?dry=1',
      queryString: [{ name: 'dry', value: '1' }],
      postData: { mimeType: 'application/json', text: '{"name":"Rex"}' },
    });
    expect(first.response).toMatchObject({ status: 201, content: { mimeType: 'application/json', text: '{"id":1,"name":"Rex"}' } });
    expect(first.comment).toBe('mocked');
    expect(second.response.status).toBe(0);
    expect(second.comment).toBe('network-error (chaos: network-error)');
  });

  it('reads back as a replay that answers the same', () => {
    const replay = harToReplay(JSON.parse(JSON.stringify(har)), 'Round trip');
    expect(replay.traffic.map((t) => [t.method, t.url, t.outcome, t.status, t.response?.value])).toEqual([
      ['POST', 'https://api.test/v1/pets?dry=1', 'real', 201, { id: 1, name: 'Rex' }],
      ['GET', 'https://api.test/v1/down', 'network-error', undefined, undefined],
    ]);
    expect(replay.traffic[0].request.body).toEqual({ name: 'Rex' });
    expect(replayToPack(replay).pack.situations[0].rules.map((r) => r.action)).toEqual([
      { value: { id: 1, name: 'Rex' }, status: 201, headers: { 'content-type': 'application/json' } },
      { networkError: true },
    ]);
  });
});

describe('harToReplay', () => {
  it('keeps API calls of a browser HAR and leaves the page, scripts and images out', () => {
    const replay = harToReplay({
      log: {
        entries: [
          {
            _resourceType: 'document',
            request: { method: 'GET', url: 'https://shop.test/pets', headers: [] },
            response: { status: 200, content: { mimeType: 'text/html', text: '<html>' } },
          },
          { _resourceType: 'script', request: { method: 'GET', url: 'https://shop.test/main.js', headers: [] }, response: { status: 200, content: { mimeType: 'text/javascript' } } },
          {
            _resourceType: 'fetch',
            startedDateTime: '2026-12-01T10:00:00.000Z',
            time: 33.4,
            request: { method: 'get', url: 'https://api.test/v1/pets', headers: [{ name: ':authority', value: 'api.test' }, { name: 'Accept', value: 'application/json' }] },
            response: { status: 200, content: { mimeType: 'application/json; charset=utf-8', text: '[{"id":1}]' } },
          },
          { _resourceType: 'xhr', request: { method: 'GET', url: 'https://api.test/v1/logo', headers: [] }, response: { status: 200, content: { mimeType: 'image/png', text: 'iVBO', encoding: 'base64' } } },
        ],
      },
    });
    expect(replay.page.url).toBe('https://shop.test/pets');
    expect(replay.traffic).toEqual([
      {
        id: 't-3',
        ts: Date.parse('2026-12-01T10:00:00.000Z'),
        method: 'GET',
        url: 'https://api.test/v1/pets',
        outcome: 'real',
        status: 200,
        durationMs: 33,
        request: { headers: { accept: 'application/json' } },
        response: { value: [{ id: 1 }], contentType: 'application/json; charset=utf-8' },
      },
      expect.objectContaining({ url: 'https://api.test/v1/logo', response: { contentType: 'image/png', omitted: true } }),
    ]);
  });

  it('says when a file is not a HAR', () => {
    expect(() => harToReplay({ replay: 1 })).toThrow(new ReplayError('This is not a HAR file (log.entries is missing).'));
  });
});
