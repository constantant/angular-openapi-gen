import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { compileSituations } from './compile';
import { parsePack, type Pack } from './pack';
import { REDACTED } from './redact';
import { RECORDED_ID, REPLAY_PACK_ID, ReplayError, buildReplay, parseReplay, replayMarkdown, replayPageUrl, replayToPack, type Replay } from './replay';

const petstore: Pack = parsePack({
  pack: 1,
  id: 'petstore',
  name: 'Petstore',
  environments: { spec: { base: '/api/v3' } },
  situations: [
    { id: 'empty', title: 'No pets', rules: [{ key: 'FIND_PETS', match: { method: 'GET', url: '{base}/pet/findByStatus' }, action: { value: [] } }] },
    { id: 'down', title: 'Orders fail', rules: [{ key: 'ORDERS', match: { method: 'GET', url: '{base}/store/order/{id}' }, action: { error: 'no', status: 503 } }] },
  ],
});
const unused: Pack = parsePack({ pack: 1, id: 'other', name: 'Other', situations: [] });
const auth: Pack = parsePack({
  pack: 1,
  id: 'auth',
  name: 'Auth',
  situations: [{ id: 'expired', title: 'Session expired', rules: [{ key: 'ME', match: { method: 'GET', url: '{base}/me' }, action: { error: {}, status: 401 } }] }],
});

const traffic = (entries: Array<Partial<TrafficEntry> & Pick<TrafficEntry, 'method' | 'url' | 'outcome'>>): TrafficEntry[] =>
  entries.map((entry, i) => ({ id: `t-${i + 1}`, ts: i, request: { headers: {} }, ...entry }));

const recorded = traffic([
  { method: 'GET', url: 'https://shop.test/api/v3/pet/findByStatus?status=available', outcome: 'mocked', key: 'FIND_PETS', status: 200, response: { value: [] } },
  { method: 'GET', url: 'https://shop.test/api/v3/store/inventory', outcome: 'real', status: 200, response: { contentType: 'application/json', value: { sold: 1 } } },
  { method: 'GET', url: 'https://shop.test/api/v3/store/inventory', outcome: 'real', status: 200, response: { contentType: 'application/json', value: { sold: 2 } } },
  { method: 'GET', url: 'https://shop.test/api/v3/user/login?username=jane&password=x', outcome: 'real', status: 400, response: { value: { message: 'Bad' } } },
  { method: 'GET', url: 'https://auth.test/me', outcome: 'network-error' },
  { method: 'GET', url: 'https://shop.test/api/v3/big', outcome: 'real', status: 200, response: { contentType: 'application/octet-stream', omitted: true } },
  { method: 'GET', url: 'https://shop.test/api/v3/slow', outcome: 'pending' },
]);

const replay = buildReplay(
  {
    title: 'Pets page empty',
    note: 'Mail me at tester@example.com',
    page: { url: 'https://shop.test/pets?tab=all&token=abc', title: 'Pets' },
    packs: [petstore, unused, auth],
    setup: { active: [{ packId: 'petstore', situationId: 'empty' }, { packId: 'auth', situationId: 'expired' }, { packId: 'petstore', situationId: 'down' }], chaos: { level: 'light', seed: 42 } },
    bases: { petstore: '/api/v3', auth: 'https://auth.test', other: '/x' },
    traffic: recorded,
    errors: [{ ts: 5, kind: 'error', message: 'TypeError for jane@example.com' }],
    createdAt: new Date('2026-12-01T10:00:00Z'),
  },
);

describe('buildReplay', () => {
  it('keeps the packs that have something on, and what the site had on', () => {
    expect(replay.packs.map((p) => p.id)).toEqual(['petstore', 'auth']);
    expect(replay.bases).toEqual({ petstore: '/api/v3', auth: 'https://auth.test' });
    expect(replay.setup.chaos).toEqual({ level: 'light', seed: 42 });
    expect(replay.createdAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('redacts the page address, traffic, errors and note; leaves requests still waiting out', () => {
    expect(replay.page.url).toBe(`https://shop.test/pets?tab=all&token=${REDACTED}`);
    expect(replay.traffic.map((t) => t.url)).not.toContain('https://shop.test/api/v3/slow');
    expect(replay.traffic[3].url).toBe(`https://shop.test/api/v3/user/login?username=jane&password=${REDACTED}`);
    expect(replay.errors[0].message).toBe(`TypeError for ${REDACTED}`);
    expect(replay.note).toBe(`Mail me at ${REDACTED}`);
    expect(replay.redactions.length).toBeGreaterThan(0);
  });

  it('survives a trip through JSON and parseReplay', () => {
    expect(parseReplay(JSON.parse(JSON.stringify(replay)))).toEqual(replay);
  });
});

describe('parseReplay', () => {
  it('says what is wrong', () => {
    expect(() => parseReplay({ pack: 1 })).toThrow(new ReplayError('This is not a replay file ("replay" is missing).'));
    expect(() => parseReplay({ ...replay, replay: 2 })).toThrow('Replay version 2 is not supported');
    expect(() => parseReplay({ ...replay, traffic: [{}] })).toThrow('traffic[0]: must have method, url, outcome and request');
    expect(() => parseReplay({ ...replay, screenshot: 'javascript:alert(1)' })).toThrow('screenshot: must be an image data URL');
    expect(() => parseReplay({ ...replay, packs: [{ pack: 1 }] })).toThrow(/^packs\[0\]: /);
  });
});

describe('replayToPack', () => {
  const { pack, setup, skipped } = replayToPack(replay);

  it('answers what the real API answered, the last answer per request, under the main pack\'s {base}', () => {
    const recordedSituation = pack.situations.find((s) => s.id === RECORDED_ID);
    expect(recordedSituation?.rules).toEqual([
      { key: 'GET {base}/store/inventory', match: { method: 'GET', url: '{base}/store/inventory' }, action: { value: { sold: 2 }, status: 200, headers: { 'content-type': 'application/json' } } },
      {
        key: 'GET {base}/user/login',
        match: { method: 'GET', url: '{base}/user/login', query: { username: 'jane', password: REDACTED } },
        action: { error: { message: 'Bad' }, status: 400 },
      },
      { key: 'GET https://auth.test/me', match: { method: 'GET', url: 'https://auth.test/me' }, action: { networkError: true } },
    ]);
    // the binary download cannot be replayed
    expect(skipped).toBe(1);
  });

  it('copies the situations that were on, in order, after the recorded answers; other packs keep their address', () => {
    expect(setup).toEqual({
      active: [
        { packId: REPLAY_PACK_ID, situationId: RECORDED_ID },
        { packId: REPLAY_PACK_ID, situationId: 'petstore:empty' },
        { packId: REPLAY_PACK_ID, situationId: 'auth:expired' },
        { packId: REPLAY_PACK_ID, situationId: 'petstore:down' },
      ],
      chaos: { level: 'light', seed: 42 },
    });
    expect(pack.environments).toEqual({ recorded: { base: '/api/v3' } });
    expect(pack.situations.find((s) => s.id === 'auth:expired')?.rules[0].match.url).toBe('https://auth.test/me');
    expect(pack.situations.find((s) => s.id === 'petstore:empty')?.rules[0].match.url).toBe('{base}/pet/findByStatus');
  });

  it('compiles: situations on later win over the recorded answers', () => {
    const compiled = compileSituations({ [REPLAY_PACK_ID]: pack }, setup, 'http://localhost:4200/pets');
    expect(compiled.problems).toEqual([]);
    const me = compiled.endpoints.find((e) => e.key === 'ME');
    expect(me?.rule).toEqual({ method: 'GET', baseUrl: 'https://auth.test', path: '/me' });
    expect(compiled.endpoints.find((e) => e.key === 'GET {base}/store/inventory')?.rule).toEqual({ method: 'GET', baseUrl: '/api/v3', path: '/store/inventory' });
  });

  it('shows the state that was shown in the gallery, last', () => {
    const shown: Replay = { ...replay, setup: { active: [], preview: { packId: 'petstore', key: 'FIND_PETS', title: 'Pets: edited', action: { value: [{ id: 1 }] } } } };
    const out = replayToPack(shown);
    expect(out.setup.active.at(-1)).toEqual({ packId: REPLAY_PACK_ID, situationId: 'shown:FIND_PETS' });
    expect(out.pack.situations.at(-1)?.rules[0]).toMatchObject({ key: 'FIND_PETS', action: { value: [{ id: 1 }] } });
  });
});

describe('replayPageUrl', () => {
  it('is the reported page on another origin', () => {
    expect(replayPageUrl(replay, 'http://localhost:4200')).toBe(`http://localhost:4200/pets?tab=all&token=${REDACTED}`);
  });
});

describe('replayMarkdown', () => {
  it('sums up what was on, what failed and what was taken out', () => {
    const text = replayMarkdown(replay);
    expect(text).toContain('# Pets page empty');
    expect(text).toContain(`Mail me at ${REDACTED}`);
    expect(text).toContain('- Mocked: No pets; Session expired; Orders fail');
    expect(text).toContain('- Chaos: light, run 42');
    expect(text).toContain('- Requests: 6, 2 failed');
    expect(text).toContain(`| GET | https://shop.test/api/v3/user/login?username=jane&password=${REDACTED} | 400 | the real API |`);
    expect(text).toContain('| GET | https://auth.test/me | network-error | the real API |');
    expect(text).toContain(`- TypeError for ${REDACTED}`);
    expect(text).toMatch(/Taken out before sharing: .*password/);
  });
});
