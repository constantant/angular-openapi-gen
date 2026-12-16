import { dereference, initialBaseURI, validate, type Schema } from '@cfworker/json-schema';
import type { MockAnswer, MockBehavior, TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { resolveBase, splitRuleUrl } from './compile';
import type { Pack } from './pack';

/** One thing a response does not do as the spec says: where in the body, and what. */
export interface ContractProblem {
  /** `[0].name`, `items[2].price`; `''` for the body itself. */
  path: string;
  message: string;
}

/** An operation of a pack, located for a page: where its requests go. */
export interface IndexedOperation {
  packId: string;
  operationId: string;
  /** The endpoint key the pack's rules give it, and its group (tag). */
  key?: string;
  tag?: string;
  method: string;
  /** Absolute base (made absolute against the page) and the path template under it. */
  base: string;
  path: string;
  /** Literal segments, to prefer `/pets/mine` over `/pets/{id}`. */
  literals: number;
  pattern: RegExp;
}

/** What a real response was checked against, and what did not fit. */
export interface DriftResult {
  packId: string;
  operationId: string;
  /** The response key whose schema was used (`200`, `2XX`, `default`). */
  responseKey: string;
  problems: ContractProblem[];
}

/** At most this many problems are reported per body: the first ones are what to fix. */
export const MAX_PROBLEMS = 20;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every operation the packs' rules address, located for a page (the packs' environments, or the bases set for the
 * site), so a request can be told which operation it is.
 */
export function operationIndex(packs: readonly Pack[], pageUrl: string, bases: Record<string, string | undefined> = {}): IndexedOperation[] {
  const out = new Map<string, IndexedOperation>();
  for (const pack of packs) {
    const base = resolveBase(pack, pageUrl, bases[pack.id])?.base;
    for (const situation of pack.situations) {
      for (const rule of situation.rules) {
        const operationId = rule.operation?.operationId;
        if (!operationId || rule.match.method === '*') continue;
        const split = splitRuleUrl(rule.match.url, base);
        if (!split || split.path.includes('*')) continue;
        let absolute: string;
        try {
          absolute = new URL(split.baseUrl || '/', pageUrl).href.replace(/\/+$/, '');
        } catch {
          continue;
        }
        const method = rule.match.method.toUpperCase();
        const id = `${pack.id}\n${method}\n${absolute}${split.path}`;
        if (out.has(id)) continue;
        const segments = split.path.split('/').filter(Boolean);
        const source = segments.map((s) => (/^\{[^}]+\}$/.test(s) ? '[^/]+' : escapeRegExp(s))).join('/');
        out.set(id, {
          packId: pack.id,
          operationId,
          ...(rule.key ? { key: rule.key } : {}),
          ...(rule.operation?.tag ? { tag: rule.operation.tag } : {}),
          method,
          base: absolute,
          path: split.path,
          literals: segments.filter((s) => !s.startsWith('{')).length,
          pattern: new RegExp(`^${escapeRegExp(absolute)}/${source}/?$`),
        });
      }
    }
  }
  return [...out.values()].sort((a, b) => b.literals - a.literals);
}

/** The operations a request can be, by method and address (without its query), most literal first. */
function matchingOperations(index: readonly IndexedOperation[], method: string, url: string): IndexedOperation[] {
  let target: string;
  try {
    const parsed = new URL(url);
    target = parsed.origin + parsed.pathname;
  } catch {
    return [];
  }
  const upper = method.toUpperCase();
  return index.filter((op) => op.method === upper && op.pattern.test(target));
}

/** The operation a request is, by method and address (without its query); the most literal match wins. */
export function findIndexedOperation(index: readonly IndexedOperation[], method: string, url: string): IndexedOperation | undefined {
  return matchingOperations(index, method, url)[0];
}

/** The response schema a pack has for a status: the exact code, else `2XX`-style, else `default`. */
export function schemaForStatus(pack: Pack, operationId: string, status: number): { key: string; schema: unknown } | undefined {
  const responses = pack.operations?.[operationId]?.responses;
  if (!responses) return undefined;
  const code = String(status);
  const keys = [code, `${code[0]}XX`, `${code[0]}xx`, 'default'];
  for (const key of keys) if (key in responses) return { key, schema: responses[key] };
  return undefined;
}

/** Keywords whose value is a map of names to schemas. */
const MAP_KEYWORDS = new Set(['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas', 'schemas']);
/** Keywords whose value is data. */
const DATA_KEYWORDS = new Set(['enum', 'const', 'default', 'example', 'examples']);

/** OpenAPI 3.0's `nullable: true` as JSON Schema says it (a `type` list with `null`); `#/definitions/` refs too. */
export function toJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(schema)) {
    if (name === 'nullable') continue;
    if (name === '$ref' && typeof value === 'string' && value.startsWith('#/definitions/')) {
      out[name] = `#/components/schemas/${value.slice('#/definitions/'.length)}`;
      continue;
    }
    if (DATA_KEYWORDS.has(name)) {
      out[name] = value; // data, not schemas
    } else if (MAP_KEYWORDS.has(name) && value && typeof value === 'object' && !Array.isArray(value)) {
      // Keys here are names (a property called "nullable" stays), the values are schemas.
      out[name] = Object.fromEntries(Object.entries(value).map(([key, sub]) => [key, toJsonSchema(sub)]));
    } else {
      out[name] = toJsonSchema(value);
    }
  }
  if ((schema as { nullable?: unknown }).nullable === true) {
    const type = out['type'];
    if (typeof type === 'string') out['type'] = [type, 'null'];
    else if (Array.isArray(type) && !type.includes('null')) out['type'] = [...type, 'null'];
    if (Array.isArray(out['enum']) && !out['enum'].includes(null)) out['enum'] = [...out['enum'], null];
    if (type === undefined && !out['$ref'] && !out['allOf'] && !out['oneOf'] && !out['anyOf']) {
      // nullable on an untyped schema allows anything already
    } else if (type === undefined) {
      return { anyOf: [out, { type: 'null' }] };
    }
  }
  return out;
}

/** `#/0/name` → `[0].name`; `#/items/2/price` → `items[2].price`. */
function readablePath(location: string): string {
  const parts = location.replace(/^#\/?/, '').split('/').filter((p) => p !== '');
  let out = '';
  for (const raw of parts) {
    const part = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    out += /^\d+$/.test(part) ? `[${part}]` : /^[A-Za-z_$][\w$]*$/.test(part) ? (out ? `.${part}` : part) : `[${JSON.stringify(part)}]`;
  }
  return out;
}

/** Keywords that only say "something below failed": dropped when a problem below them is reported. */
const WRAPPERS = new Set(['properties', 'items', 'prefixItems', 'additionalItems', '$ref', 'allOf', 'if', 'then', 'else', 'dependentSchemas', 'patternProperties', 'unevaluatedItems', 'unevaluatedProperties', 'contains', 'propertyNames']);

/** A schema checked against: its JSON Schema form, and the lookup of the components its `$ref`s point into. */
interface Checker {
  schema: Schema;
  lookup: Record<string, Schema | boolean>;
}

/**
 * The components of a pack, dereferenced once: every response schema of the pack is checked against the same lookup
 * (dereferencing them again per schema made a big spec take seconds). Keyed by the components object, and by its
 * text for a copy of the same pack (each update from the service worker brings new objects).
 */
const componentLookups = new WeakMap<object, Record<string, Schema | boolean>>();
const lookupsByText = new Map<string, Record<string, Schema | boolean>>();
const LOOKUPS_KEPT = 8;
const NO_COMPONENTS = {};
function lookupFor(components: object | undefined): Record<string, Schema | boolean> {
  const key = components ?? NO_COMPONENTS;
  let lookup = componentLookups.get(key);
  if (lookup) return lookup;
  const text = components ? JSON.stringify(components) : '';
  lookup = lookupsByText.get(text);
  if (!lookup) {
    lookup = dereference({ components: components ? toJsonSchema(components) : {} } as Schema);
    lookupsByText.set(text, lookup);
    if (lookupsByText.size > LOOKUPS_KEPT) lookupsByText.delete(lookupsByText.keys().next().value as string);
  }
  componentLookups.set(key, lookup);
  return lookup;
}

/** Each schema in its JSON Schema form, registered in a lookup under a pointer of its own, by lookup. */
const converted = new WeakMap<object, WeakMap<object, Schema>>();
let registered = 0;

function checkerFor(schema: object, components: object | undefined): Checker {
  const lookup = lookupFor(components);
  let bySchema = converted.get(lookup);
  if (!bySchema) converted.set(lookup, (bySchema = new WeakMap()));
  let jsonSchema = bySchema.get(schema);
  if (!jsonSchema) {
    jsonSchema = toJsonSchema(schema) as Schema;
    // Its `$ref`s (`#/components/…`) resolve against the components document the lookup was made from.
    dereference(jsonSchema, lookup, initialBaseURI, `/__checked/${registered++}`);
    bySchema.set(schema, jsonSchema);
  }
  return { schema: jsonSchema, lookup };
}

/**
 * What in `value` does not fit `schema` (a pack's response schema; its `$ref`s point into the pack's
 * `components`). Empty when it fits, or when the schema cannot be used (it is reported as one problem then).
 */
export function checkValue(schema: unknown, value: unknown, components?: Pack['components']): ContractProblem[] {
  if (!schema || typeof schema !== 'object') return [];
  let errors: Array<{ instanceLocation: string; keyword: string; error: string }>;
  try {
    const checker = checkerFor(schema, components);
    // Stopping at the first problem is much faster on big schemas; most values fit.
    if (validate(value, checker.schema, '2019-09', checker.lookup, true).valid) return [];
    // Not shortcut: every problem is wanted. The low-level validate takes the shared lookup (see lookupFor).
    errors = validate(value, checker.schema, '2019-09', checker.lookup, false).errors;
  } catch (error) {
    return [{ path: '', message: `The spec's schema cannot be checked: ${error instanceof Error ? error.message : String(error)}` }];
  }
  const kept = errors.filter(
    (e) => !WRAPPERS.has(e.keyword) || !errors.some((other) => other !== e && other.instanceLocation.startsWith(`${e.instanceLocation}/`)),
  );
  const seen = new Set<string>();
  const problems: ContractProblem[] = [];
  for (const e of kept) {
    // A wrapper and its leaf at the same place say the same: keep the leaf.
    if (WRAPPERS.has(e.keyword) && kept.some((other) => other !== e && other.instanceLocation === e.instanceLocation && !WRAPPERS.has(other.keyword))) continue;
    const problem = { path: readablePath(e.instanceLocation), message: e.error };
    const id = `${problem.path}\n${problem.message}`;
    if (seen.has(id)) continue;
    seen.add(id);
    problems.push(problem);
    if (problems.length >= MAX_PROBLEMS) break;
  }
  return problems;
}

/**
 * Whether a real response fits what its operation's spec says. `undefined` when it cannot be checked: not answered
 * by the real API, no JSON body kept, no operation or no schema for its status.
 */
export function driftOf(entry: TrafficEntry, index: readonly IndexedOperation[], packs: Readonly<Record<string, Pack>>): DriftResult | undefined {
  if (entry.outcome !== 'real' || entry.status === undefined || !entry.response || entry.response.omitted || !('value' in entry.response)) return undefined;
  const type = entry.response.contentType;
  if (type && !/json/i.test(type)) return undefined;
  // Several packs can describe the same request (a replay, a v1 scenario): the first one with a schema decides.
  const tried = new Set<string>();
  for (const operation of matchingOperations(index, entry.method, entry.url)) {
    // Within a pack, only its most literal match is the operation (`/pets/mine`, not `/pets/{id}`).
    if (tried.has(operation.packId)) continue;
    tried.add(operation.packId);
    const pack = packs[operation.packId];
    const found = pack && schemaForStatus(pack, operation.operationId, entry.status);
    if (!found) continue;
    return {
    packId: operation.packId,
    operationId: operation.operationId,
    responseKey: found.key,
      problems: checkValue(found.schema, entry.response.value, pack.components),
    };
  }
  return undefined;
}

/** One answer of a pack that does not fit the pack's own schema for it: the situation is stale. */
export interface StaleAnswer {
  situationId: string;
  title: string;
  operationId: string;
  status: number;
  problems: ContractProblem[];
}

const packChecks = new WeakMap<Pack, StaleAnswer[]>();

/** Each answer of a behavior that has a body, with its status. */
function bodies(action: MockAnswer): Array<{ status: number; value: unknown }> {
  if ('sequence' in action) return action.sequence.flatMap((step) => bodies(step));
  const behavior = action as MockBehavior;
  if ('value' in behavior) return [{ status: behavior.status ?? 200, value: behavior.value }];
  if ('error' in behavior) return [{ status: behavior.status ?? 500, value: behavior.error }];
  return [];
}

/**
 * The answers of a pack's situations that do not fit the response schemas the pack carries (the spec changed
 * since the pack was written, or a value was edited by hand). Rules without an operation or schema are not checked.
 */
export function checkPack(pack: Pack): StaleAnswer[] {
  // Panels ask on every update; a pack that did not change is the same object (see PackReceiver).
  const known = packChecks.get(pack);
  if (known) return known;
  const out: StaleAnswer[] = [];
  for (const situation of pack.situations) {
    for (const rule of situation.rules) {
      const operationId = rule.operation?.operationId;
      if (!operationId || rule.enabled === false) continue;
      for (const { status, value } of bodies(rule.action)) {
        const found = schemaForStatus(pack, operationId, status);
        if (!found) continue;
        const problems = checkValue(found.schema, value, pack.components);
        if (problems.length > 0) out.push({ situationId: situation.id, title: situation.title, operationId, status, problems });
      }
    }
  }
  packChecks.set(pack, out);
  return out;
}

/** One place where two JSON values differ. */
export interface ValueDifference {
  path: string;
  /** `missing`: only in the mock; `extra`: only in the real answer; `type` / `value`: in both, different. */
  kind: 'missing' | 'extra' | 'type' | 'value';
  real?: unknown;
  mock?: unknown;
}

const kindOf = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

/**
 * Where a real answer differs from a mock of the same operation, by shape first: a field the mock has and the
 * real answer does not, the other way round, a different type. With `values`, also different scalar values.
 * Array items are compared by position, up to the shorter length plus one each side (lengths differ often).
 */
export function valueDiff(real: unknown, mock: unknown, options: { values?: boolean; max?: number } = {}): ValueDifference[] {
  const max = options.max ?? 50;
  const out: ValueDifference[] = [];
  const at = (path: string, key: string | number): string =>
    typeof key === 'number' ? `${path}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? (path ? `${path}.${key}` : key) : `${path}[${JSON.stringify(key)}]`;
  const walk = (a: unknown, b: unknown, path: string): void => {
    if (out.length >= max) return;
    const ka = kindOf(a);
    const kb = kindOf(b);
    if (ka !== kb) {
      out.push({ path, kind: 'type', real: a, mock: b });
      return;
    }
    if (ka === 'array') {
      const ra = a as unknown[];
      const rb = b as unknown[];
      const n = Math.min(ra.length, rb.length);
      for (let i = 0; i < n && out.length < max; i++) walk(ra[i], rb[i], at(path, i));
      if (ra.length > n) out.push({ path: at(path, n), kind: 'extra', real: ra[n] });
      else if (rb.length > n) out.push({ path: at(path, n), kind: 'missing', mock: rb[n] });
      return;
    }
    if (ka === 'object') {
      const oa = a as Record<string, unknown>;
      const ob = b as Record<string, unknown>;
      for (const key of Object.keys(ob)) {
        if (out.length >= max) return;
        if (!(key in oa)) out.push({ path: at(path, key), kind: 'missing', mock: ob[key] });
        else walk(oa[key], ob[key], at(path, key));
      }
      for (const key of Object.keys(oa)) {
        if (out.length >= max) return;
        if (!(key in ob)) out.push({ path: at(path, key), kind: 'extra', real: oa[key] });
      }
      return;
    }
    if (options.values && a !== b) out.push({ path, kind: 'value', real: a, mock: b });
  };
  walk(real, mock, '');
  return out;
}

/**
 * The value a pack would answer an operation with for a status: the first enabled rule of a situation for that
 * operation whose action is a `value` (or an `error` for a failure status) with that status. Lets a real answer be
 * compared with what testers see mocked.
 */
export function mockValueFor(packs: readonly Pack[], packId: string, operationId: string, status: number): { situation: string; value: unknown } | undefined {
  const pack = packs.find((p) => p.id === packId);
  for (const situation of pack?.situations ?? []) {
    for (const rule of situation.rules) {
      if (rule.operation?.operationId !== operationId || rule.enabled === false || rule.match.path || rule.match.query) continue;
      for (const body of bodies(rule.action)) if (body.status === status) return { situation: situation.title, value: body.value };
    }
  }
  return undefined;
}
