import { describe, it, expect } from 'vitest';
import type { RuntimeSnapshot } from '@constantant/openapi-resource-mocks/runtime';
import { applyDelta } from './mirror';
import { isClientMessage, isRuntimeCommand, isRuntimeMessage } from './messages';

const rule = { method: 'get', baseUrl: '/api', path: '/pets' };

describe('message guards', () => {
  it('accept every command with fields of the right types', () => {
    const valid = [
      { type: 'configure', config: {} },
      { type: 'configure', config: { endpoints: [{ key: 'A', rule }] } },
      { type: 'register', endpoint: { key: 'A', id: 'x', rule, behavior: { value: 1 } } },
      { type: 'unregister', key: 'A' },
      { type: 'set-behavior', key: 'A' },
      { type: 'set-behavior', key: 'A', behavior: { networkError: true } },
      { type: 'set-catch-mode', key: 'A', enabled: false },
      { type: 'answer-held', requestId: 'req-1', behavior: { passthrough: true } },
      { type: 'reload', key: 'A' },
      { type: 'set-strict', prefixes: false },
      { type: 'set-strict', prefixes: ['/api'] },
      { type: 'observe-requests' },
    ];
    for (const command of valid) expect(isRuntimeCommand(command), JSON.stringify(command)).toBe(true);
  });

  it('reject unknown commands and wrong field types', () => {
    const invalid = [
      null,
      'unregister',
      { type: 'eval', code: '1' },
      { type: 'unregister' },
      { type: 'unregister', key: 1 },
      { type: 'register', endpoint: { key: 'A', rule: { method: 'get' } } },
      { type: 'register', endpoint: { key: 'A', rule, id: 7 } },
      { type: 'configure', config: { endpoints: [{ key: 'A' }] } },
      { type: 'set-behavior', key: 'A', behavior: 'value' },
      { type: 'set-catch-mode', key: 'A', enabled: 'yes' },
      { type: 'answer-held', requestId: 'req-1' },
      { type: 'set-strict', prefixes: [1] },
      { type: 'set-strict', prefixes: true },
    ];
    for (const command of invalid) expect(isRuntimeCommand(command), JSON.stringify(command)).toBe(false);
  });

  it('check client messages', () => {
    expect(isClientMessage({ type: 'hello', version: 1 })).toBe(true);
    expect(isClientMessage({ type: 'command', id: 'c1', command: { type: 'observe-requests' } })).toBe(true);
    expect(isClientMessage({ type: 'hello' })).toBe(false);
    expect(isClientMessage({ type: 'command', command: { type: 'observe-requests' } })).toBe(false);
    expect(isClientMessage({ type: 'welcome', version: 1 })).toBe(false);
  });

  it('check runtime messages', () => {
    const snapshot = { seq: 0, rules: [], catchModes: [] };
    expect(isRuntimeMessage({ type: 'ready', version: 1 })).toBe(true);
    expect(isRuntimeMessage({ type: 'welcome', version: 1, snapshot })).toBe(true);
    expect(isRuntimeMessage({ type: 'delta', delta: { seq: 1, type: 'catch-mode', key: 'A', enabled: true } })).toBe(true);
    expect(isRuntimeMessage({ type: 'result', id: 'c1', ok: true })).toBe(true);
    expect(isRuntimeMessage({ type: 'result', id: 'c1', ok: false, error: 'no' })).toBe(true);
    expect(isRuntimeMessage({ type: 'incompatible', version: 2 })).toBe(true);

    expect(isRuntimeMessage({ type: 'welcome', version: 1, snapshot: { seq: 0 } })).toBe(false);
    expect(isRuntimeMessage({ type: 'delta', delta: { seq: 1, type: 'explode' } })).toBe(false);
    expect(isRuntimeMessage({ type: 'delta', delta: { type: 'state' } })).toBe(false);
    expect(isRuntimeMessage({ type: 'result', id: 'c1', ok: false })).toBe(false);
    expect(isRuntimeMessage({ type: 'hello', version: 1 })).toBe(false);
  });
});

describe('applyDelta', () => {
  const ruleSnapshot = (id: string, key: string) => ({
    id,
    key,
    source: 'app' as const,
    rule,
    overridden: false,
    dynamic: false,
    catchMode: false,
    state: { status: 'idle', value: undefined, error: undefined, progress: undefined, requestCount: 0 },
    held: [],
  });
  const empty: RuntimeSnapshot = {
    version: 1,
    seq: 0,
    rules: [ruleSnapshot('r1', 'A'), ruleSnapshot('r2', 'B')],
    catchModes: [],
    strict: false,
    holding: false,
    observed: false,
    unmatched: [],
    traffic: false,
    chaos: false,
  };

  it('replaces a changed rule in place, and moves a re-registered one to the end', () => {
    const changed = { ...ruleSnapshot('r1', 'A'), overridden: true };
    expect(applyDelta(empty, { seq: 1, type: 'rule-upserted', rule: changed, registered: false }).rules.map((r) => [r.key, r.overridden])).toEqual([
      ['A', true],
      ['B', false],
    ]);
    expect(applyDelta(empty, { seq: 1, type: 'rule-upserted', rule: changed, registered: true }).rules.map((r) => r.key)).toEqual(['B', 'A']);
  });

  it('keeps catch modes in the order the runtime does', () => {
    let snap = applyDelta(empty, { seq: 1, type: 'catch-mode', key: 'X', enabled: true });
    snap = applyDelta(snap, { seq: 2, type: 'catch-mode', key: 'Y', enabled: true });
    snap = applyDelta(snap, { seq: 3, type: 'catch-mode', key: 'X', enabled: false });
    snap = applyDelta(snap, { seq: 4, type: 'catch-mode', key: 'X', enabled: true });
    expect(snap.catchModes).toEqual(['Y', 'X']);
    expect(snap.seq).toBe(4);
  });

  it('starts the observed list when observing starts, and never changes its input', () => {
    const frozen = Object.freeze({ ...empty });
    const snap = applyDelta(frozen, { seq: 1, type: 'settings', strict: false, holding: false, observing: true, recording: false, chaos: false });
    expect(snap.observed).toEqual([]);
    expect(frozen.observed).toBe(false);
  });
});
