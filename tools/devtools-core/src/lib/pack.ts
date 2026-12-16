import type { MockAnswer, MockRequestMatch } from '@constantant/openapi-resource-mocks/runtime';

/** The pack format this code reads and writes (`"pack": 1`). */
export const PACK_FORMAT = 1;

/**
 * Which requests a rule answers. `url` is `{base}` followed by a path template (`{base}/pet/{petId}`), resolved
 * against the pack's environment for the site, or an absolute or page-relative URL. Path templates take OpenAPI
 * parameters and the wildcards `*` (one segment) and `**` (any number). The other fields narrow the match as
 * {@link MockRequestMatch} does.
 */
export interface PackRuleMatch extends MockRequestMatch {
  /** Any casing; `*` matches every method. */
  method: string;
  url: string;
}

/** One rule of a situation: the requests it matches and what they get. */
export interface PackRule {
  id?: string;
  /**
   * The endpoint key in the page. Rules with the same key are one endpoint; a key the app registered itself (the
   * generated `XXX_MOCK` key, which the generator writes here) gets the behavior while keeping the app's own rule.
   * Default: method and URL.
   */
  key?: string;
  match: PackRuleMatch;
  /** The same answers the runtime takes: `value`, `error`, `loading`, `networkError`, `timeout`, `break`, `passthrough`, `sequence`. */
  action: MockAnswer;
  /** The operation of the spec the rule mocks, when there is one. */
  operation?: { specId?: string; operationId: string; tag?: string };
  /** `false` keeps the rule in the pack without using it. */
  enabled?: boolean;
}

/** A named state of the app in plain words ("No pets for sale"). One situation can set several endpoints. */
export interface Situation {
  id: string;
  title: string;
  description?: string;
  /** For grouping in lists (the generator uses the operation's tag). */
  group?: string;
  rules: PackRule[];
}

/**
 * Where the API is served in one environment. `match` takes URL patterns of the pages the environment applies to
 * (`https://staging.example.com/*`; `*` matches anything, a pattern without a port matches every port). An
 * environment without `match` is the fallback for sites no other one matches.
 */
export interface PackEnvironment {
  match?: string | string[];
  /** Absolute (`https://api.example.com/v2`) or relative to the page (`/api/v3`). */
  base: string;
}

/** A shareable bundle of situations for one API. */
export interface Pack {
  pack: typeof PACK_FORMAT;
  /** Stable identifier; derived from `name` when the file has none. */
  id: string;
  name: string;
  description?: string;
  /** The `specId` of the generated library, when the pack was made from a spec. */
  specId?: string;
  spec?: { url?: string };
  environments?: Record<string, PackEnvironment>;
  situations: Situation[];
  /**
   * JSON Schemas of the operations' responses, by operationId and status (`"200"`, `"404"`, `"default"`), for the
   * form editor and edge cases. `$ref`s point into {@link components}: the pack is the root they resolve against.
   */
  operations?: Record<string, { responses: Record<string, unknown>; summary?: string }>;
  components?: { schemas?: Record<string, unknown> };
  /** Set by the extension each time it stores the pack: the same revision is the same content. */
  revision?: string;
}

/** A pack file that cannot be used; `message` says where and why, in words a person can act on. */
export class PackError extends Error {
  override name = 'PackError';
}

const ANSWER_KINDS = ['value', 'error', 'loading', 'networkError', 'timeout', 'break', 'passthrough'] as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(where: string, problem: string): never {
  throw new PackError(where ? `${where}: ${problem}` : problem);
}

/** `situations[0]` + `title` → `situations[0].title`; at the top, just `title`. */
const at = (where: string, field: string): string => (where ? `${where}.${field}` : field);

function optionalString(value: Json, field: string, where: string): string | undefined {
  const found = value[field];
  if (found === undefined) return undefined;
  if (typeof found !== 'string') fail(at(where, field), 'must be text');
  return found;
}

function requiredString(value: Json, field: string, where: string): string {
  const found = optionalString(value, field, where);
  if (found === undefined || found.trim() === '') fail(at(where, field), 'is missing');
  return found;
}

/** `"Pet Store (v3)"` → `"pet-store-v3"`. */
export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'pack'
  );
}

function checkBehavior(value: unknown, where: string): void {
  if (!isObject(value)) fail(where, 'must be an object');
  const kinds = ANSWER_KINDS.filter((kind) => kind in value);
  if (kinds.length !== 1) {
    fail(where, `must have exactly one of ${ANSWER_KINDS.join(', ')} or sequence (found ${kinds.join(', ') || 'none'})`);
  }
  for (const field of ['delay', 'status'] as const) {
    if (value[field] !== undefined && (typeof value[field] !== 'number' || (value[field] as number) < 0)) {
      fail(`${where}.${field}`, 'must be a number of at least 0');
    }
  }
  if (value['headers'] !== undefined && !isObject(value['headers'])) fail(`${where}.headers`, 'must be an object');
}

function checkAnswer(value: unknown, where: string): asserts value is MockAnswer {
  if (isObject(value) && 'sequence' in value) {
    const steps = value['sequence'];
    if (!Array.isArray(steps) || steps.length === 0) fail(`${where}.sequence`, 'must be a list with at least one answer');
    steps.forEach((step, index) => checkBehavior(step, `${where}.sequence[${index}]`));
    return;
  }
  checkBehavior(value, where);
}

function checkStringRecord(value: unknown, where: string, allowLists: boolean): void {
  if (value === undefined) return;
  if (!isObject(value)) fail(where, 'must be an object');
  for (const [name, entry] of Object.entries(value)) {
    const ok = typeof entry === 'string' || (allowLists && Array.isArray(entry) && entry.every((item) => typeof item === 'string'));
    if (!ok) fail(`${where}.${name}`, allowLists ? 'must be text or a list of text' : 'must be text');
  }
}

function parseRule(value: unknown, where: string): PackRule {
  if (!isObject(value)) fail(where, 'must be an object');
  const match = value['match'];
  if (!isObject(match)) fail(`${where}.match`, 'is missing');
  requiredString(match, 'method', `${where}.match`);
  requiredString(match, 'url', `${where}.match`);
  if (match['path'] !== undefined && !(Array.isArray(match['path']) && match['path'].every((p) => typeof p === 'string'))) {
    fail(`${where}.match.path`, 'must be a list of text');
  }
  checkStringRecord(match['query'], `${where}.match.query`, true);
  checkStringRecord(match['headers'], `${where}.match.headers`, false);
  checkAnswer(value['action'], `${where}.action`);
  optionalString(value, 'id', where);
  optionalString(value, 'key', where);
  if (value['enabled'] !== undefined && typeof value['enabled'] !== 'boolean') fail(`${where}.enabled`, 'must be true or false');
  const operation = value['operation'];
  if (operation !== undefined) {
    if (!isObject(operation)) fail(`${where}.operation`, 'must be an object');
    requiredString(operation, 'operationId', `${where}.operation`);
  }
  return value as unknown as PackRule;
}

/**
 * Checks a pack file (already parsed from JSON) and returns it as a {@link Pack}, with `id` filled in. Throws a
 * {@link PackError} naming the first problem, e.g. `situations[2].rules[0].action: must have exactly one of …`.
 */
export function parsePack(input: unknown): Pack {
  if (!isObject(input)) fail('', 'A pack must be a JSON object.');
  if (input['pack'] !== PACK_FORMAT) {
    fail('pack', input['pack'] === undefined ? 'is missing: this is not a pack file' : `version ${String(input['pack'])} is not supported (expected ${PACK_FORMAT})`);
  }
  const name = requiredString(input, 'name', '');
  const id = optionalString(input, 'id', '') ?? slugify(name);
  optionalString(input, 'description', '');
  optionalString(input, 'specId', '');

  const environments = input['environments'];
  if (environments !== undefined) {
    if (!isObject(environments)) fail('environments', 'must be an object');
    for (const [envName, env] of Object.entries(environments)) {
      if (!isObject(env)) fail(`environments.${envName}`, 'must be an object');
      requiredString(env, 'base', `environments.${envName}`);
      const match = env['match'];
      const patterns = typeof match === 'string' ? [match] : match;
      if (patterns !== undefined && !(Array.isArray(patterns) && patterns.every((p) => typeof p === 'string'))) {
        fail(`environments.${envName}.match`, 'must be a URL pattern or a list of them');
      }
    }
  }

  const situations = input['situations'];
  if (!Array.isArray(situations)) fail('situations', 'must be a list');
  const seen = new Set<string>();
  situations.forEach((situation, index) => {
    const where = `situations[${index}]`;
    if (!isObject(situation)) fail(where, 'must be an object');
    const situationId = requiredString(situation, 'id', where);
    if (seen.has(situationId)) fail(`${where}.id`, `"${situationId}" is used twice`);
    seen.add(situationId);
    requiredString(situation, 'title', where);
    optionalString(situation, 'description', where);
    optionalString(situation, 'group', where);
    const rules = situation['rules'];
    if (!Array.isArray(rules)) fail(`${where}.rules`, 'must be a list');
    rules.forEach((rule, ruleIndex) => parseRule(rule, `${where}.rules[${ruleIndex}]`));
  });

  const operations = input['operations'];
  if (operations !== undefined) {
    if (!isObject(operations)) fail('operations', 'must be an object');
    for (const [operationId, operation] of Object.entries(operations)) {
      if (!isObject(operation) || !isObject(operation['responses'])) fail(`operations.${operationId}.responses`, 'must be an object');
    }
  }
  const components = input['components'];
  if (components !== undefined && (!isObject(components) || (components['schemas'] !== undefined && !isObject(components['schemas'])))) {
    fail('components.schemas', 'must be an object');
  }

  return { ...(input as unknown as Pack), id };
}
