import type { MockAnswer } from '@constantant/openapi-resource-mocks/runtime';
import { splitRuleUrl } from './compile';
import { toJsonSchema } from './contract';
import { PACK_FORMAT, type Pack, type PackRule, type Situation } from './pack';

/** The v1 extension's storage keys this reads (v1 keeps them; v2 never writes them). */
export const V1_KEYS = { localMocks: 'oarm_local_mocks', scenarios: 'oarm_scenarios', specs: 'oarm_specs' } as const;

/** What v1 kept per panel-managed endpoint (`chrome.storage.local['oarm_local_mocks']`). */
interface V1LocalMock {
  meta?: { specId?: string; operationId?: string; path?: string; method?: string; tag?: string };
  catchMode?: boolean;
  baseUrl?: string;
  override?: unknown;
}

/** A v1 scenario (`oarm_scenarios[name]`, and the JSON its Scenarios dialog exported). */
export interface V1Scenario {
  name: string;
  savedAt?: number;
  mocks: Array<{ key: string; value?: unknown; catchMode?: boolean }>;
}

/** What v1 kept per imported spec (`oarm_specs[specId]`). */
interface V1Spec {
  specId?: string;
  baseUrl?: string;
  mocks?: Array<{ tokenName?: string; operationId?: string; path?: string; method?: string; tag?: string }>;
  /** By operationId; `$ref`s point to `#/definitions/…`. */
  responseSchemas?: Record<string, unknown>;
  /** `components.schemas` of the spec. */
  rawDefinitions?: Record<string, unknown>;
  responseExamples?: Record<string, unknown>;
}

/** What the migration made, and what it could not use, in words. */
export interface V1Migration {
  packs: Pack[];
  skipped: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** v1 stored `{ value }`, `{ value, delay }`, `{ error, status }` or `{ loading: true }` as an endpoint's override. */
function v1Answer(override: unknown): MockAnswer | undefined {
  if (!isObject(override)) return undefined;
  if (override['loading'] === true) return { loading: true };
  if ('error' in override) return { error: override['error'], status: typeof override['status'] === 'number' ? override['status'] : 500 };
  if ('value' in override) return { value: override['value'], ...(typeof override['delay'] === 'number' ? { delay: override['delay'] } : {}) };
  return undefined;
}

/** Where an endpoint is: v1 knew its method and path template, and a base per spec. */
interface Endpoint {
  key: string;
  specId: string;
  operationId: string;
  method: string;
  path: string;
  tag?: string;
}

function endpointsOf(specs: Record<string, V1Spec>, localMocks: Record<string, V1LocalMock>): Map<string, Endpoint> {
  const out = new Map<string, Endpoint>();
  for (const [specId, spec] of Object.entries(specs)) {
    for (const mock of spec.mocks ?? []) {
      if (!mock.tokenName || !mock.path || !mock.method) continue;
      out.set(mock.tokenName, {
        key: mock.tokenName,
        specId,
        operationId: mock.operationId ?? mock.tokenName,
        method: mock.method.toUpperCase(),
        path: mock.path,
        ...(mock.tag ? { tag: mock.tag } : {}),
      });
    }
  }
  for (const [key, mock] of Object.entries(localMocks)) {
    const meta = mock.meta;
    if (out.has(key) || !meta?.path || !meta.method || !meta.specId) continue;
    out.set(key, { key, specId: meta.specId, operationId: meta.operationId ?? key, method: meta.method.toUpperCase(), path: meta.path, ...(meta.tag ? { tag: meta.tag } : {}) });
  }
  return out;
}

const packId = (specId: string): string => `v1-${specId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'api'}`;

/**
 * The v1 extension's data as v2 packs:
 * - one pack per spec (`v1-<specId>`), whose environment is the spec's base URL, with a situation per panel-managed
 *   endpoint that had an answer set ("<operation>: as set in v1"), and one per endpoint in catch mode ("… held for
 *   you to answer", a breakpoint). The spec's response schemas come along, so forms, edge cases and drift checks
 *   work on it;
 * - one pack "Scenarios (from v1)" with a situation per saved scenario: its values, and its catch modes as
 *   breakpoints. Addresses there are absolute (a scenario can span APIs).
 * Endpoints whose method and path v1 did not know (no spec, no meta) are listed in `skipped`.
 */
export function migrateV1(stored: Record<string, unknown>): V1Migration {
  const specs = (isObject(stored[V1_KEYS.specs]) ? stored[V1_KEYS.specs] : {}) as Record<string, V1Spec>;
  const localMocks = (isObject(stored[V1_KEYS.localMocks]) ? stored[V1_KEYS.localMocks] : {}) as Record<string, V1LocalMock>;
  const scenarios = (isObject(stored[V1_KEYS.scenarios]) ? stored[V1_KEYS.scenarios] : {}) as Record<string, V1Scenario>;
  const endpoints = endpointsOf(specs, localMocks);
  const skipped: string[] = [];
  const baseOf = (specId: string): string | undefined =>
    specs[specId]?.baseUrl ?? Object.values(localMocks).find((m) => m.meta?.specId === specId && m.baseUrl)?.baseUrl;

  const bySpec = new Map<string, Situation[]>();
  for (const [key, mock] of Object.entries(localMocks)) {
    const endpoint = endpoints.get(key);
    if (!endpoint) {
      skipped.push(`${key}: v1 did not know its address`);
      continue;
    }
    const list = bySpec.get(endpoint.specId) ?? [];
    bySpec.set(endpoint.specId, list);
    const rule = (action: MockAnswer): PackRule => ({
      key,
      match: { method: endpoint.method, url: `{base}${endpoint.path}` },
      action,
      operation: { specId: endpoint.specId, operationId: endpoint.operationId, ...(endpoint.tag ? { tag: endpoint.tag } : {}) },
    });
    const answer = v1Answer(mock.override);
    if (answer) list.push({ id: `${key}:v1`, title: `${endpoint.operationId}: as set in v1`, ...(endpoint.tag ? { group: endpoint.tag } : {}), rules: [rule(answer)] });
    if (mock.catchMode) {
      list.push({ id: `${key}:held`, title: `${endpoint.operationId}: held for you to answer`, ...(endpoint.tag ? { group: endpoint.tag } : {}), rules: [rule({ break: true })] });
    }
  }

  const packs: Pack[] = [];
  const specIds = new Set([...Object.keys(specs), ...bySpec.keys()]);
  for (const specId of specIds) {
    const spec = specs[specId];
    const situations = bySpec.get(specId) ?? [];
    if (situations.length === 0 && !spec) continue;
    const base = baseOf(specId);
    const operations: NonNullable<Pack['operations']> = {};
    for (const [operationId, schema] of Object.entries(spec?.responseSchemas ?? {})) {
      operations[operationId] = { responses: { '2XX': toJsonSchema(schema) } };
    }
    packs.push({
      pack: PACK_FORMAT,
      id: packId(specId),
      name: `${specId} (from v1)`,
      description: 'Moved from version 1 of the extension: its spec and the answers set in its panel.',
      specId,
      ...(base ? { environments: { v1: { base } } } : {}),
      situations,
      ...(Object.keys(operations).length > 0 ? { operations } : {}),
      ...(spec?.rawDefinitions ? { components: { schemas: toJsonSchema(spec.rawDefinitions) as Record<string, unknown> } } : {}),
    });
  }

  const scenarioSituations: Situation[] = [];
  for (const scenario of Object.values(scenarios)) {
    if (!isObject(scenario) || !Array.isArray(scenario.mocks)) continue;
    const { situation, skipped: missing } = scenarioSituation(scenario, (key) => {
      const endpoint = endpoints.get(key);
      const base = endpoint && baseOf(endpoint.specId);
      return endpoint && base !== undefined ? { method: endpoint.method, url: `${base.replace(/\/+$/, '')}${endpoint.path}`, operationId: endpoint.operationId, specId: endpoint.specId } : undefined;
    });
    skipped.push(...missing.map((key) => `${key} in scenario "${scenario.name}": v1 did not know its address`));
    if (situation.rules.length > 0) scenarioSituations.push(situation);
  }
  if (scenarioSituations.length > 0) {
    packs.push({
      pack: PACK_FORMAT,
      id: 'v1-scenarios',
      name: 'Scenarios (from v1)',
      description: 'The scenarios saved in version 1 of the extension.',
      situations: scenarioSituations,
    });
  }
  return { packs, skipped };
}

/** Where a key's requests go: method, absolute or page-relative URL template, and its operation. */
type Locate = (key: string) => { method: string; url: string; operationId?: string; specId?: string } | undefined;

function scenarioSituation(scenario: V1Scenario, locate: Locate): { situation: Situation; skipped: string[] } {
  const rules: PackRule[] = [];
  const skipped: string[] = [];
  for (const mock of scenario.mocks) {
    if (!isObject(mock) || typeof mock.key !== 'string') continue;
    // A scenario lists every endpoint v1 had; only those with an answer or catch mode say something.
    if (!mock.catchMode && mock.value === undefined) continue;
    const where = locate(mock.key);
    if (!where) {
      skipped.push(mock.key);
      continue;
    }
    const base: Omit<PackRule, 'action'> = {
      key: mock.key,
      match: { method: where.method, url: where.url },
      ...(where.operationId ? { operation: { operationId: where.operationId, ...(where.specId ? { specId: where.specId } : {}) } } : {}),
    };
    if (mock.catchMode) rules.push({ ...base, action: { break: true } });
    else if ('value' in mock && mock.value !== undefined) rules.push({ ...base, action: { value: mock.value } });
  }
  const id = `scenario:${scenario.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unnamed'}`;
  return { situation: { id, title: scenario.name, description: 'A scenario from version 1.', rules }, skipped };
}

/** Whether a JSON file is a v1 scenario export (`{ name?, mocks: [...] }`, no `pack`). */
export function isV1Scenario(value: unknown): value is V1Scenario {
  return isObject(value) && !('pack' in value) && Array.isArray(value['mocks']);
}

/**
 * A v1 scenario file as a pack with one situation, for a site that has packs: each key is looked up in the packs'
 * rules (the generated starter pack has every operation's key) and answered at the address that pack's API has on
 * the site. Keys no pack has are listed in `skipped`: add the pack of their API first.
 */
export function v1ScenarioToPack(scenario: V1Scenario, packs: readonly Pack[], bases: Record<string, string | undefined>): { pack: Pack; skipped: string[] } {
  const locate: Locate = (key) => {
    for (const pack of packs) {
      const rule = pack.situations.flatMap((s) => s.rules).find((r) => r.key === key && !r.match.path && !r.match.query);
      if (!rule) continue;
      const split = splitRuleUrl(rule.match.url, bases[pack.id]);
      if (!split) continue;
      return {
        method: rule.match.method.toUpperCase(),
        url: split.baseUrl + split.path,
        ...(rule.operation ? { operationId: rule.operation.operationId, ...(rule.operation.specId ? { specId: rule.operation.specId } : {}) } : {}),
      };
    }
    return undefined;
  };
  const name = typeof scenario.name === 'string' && scenario.name ? scenario.name : 'Imported scenario';
  const { situation, skipped } = scenarioSituation({ ...scenario, name }, locate);
  const id = `v1-scenario-${situation.id.slice('scenario:'.length)}`;
  return {
    pack: { pack: PACK_FORMAT, id, name: `${name} (v1 scenario)`, description: 'Imported from a version 1 scenario file.', situations: [situation] },
    skipped,
  };
}
