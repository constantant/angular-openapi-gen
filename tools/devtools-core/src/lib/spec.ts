import { PACK_FORMAT, slugify, type Pack, type PackRule, type Situation } from './pack';
import { checkValue } from './contract';
import { resolveSchema, sampleValue } from './schema';

/**
 * An OpenAPI spec used as a pack: what the extension needs from a spec when there is no pack for the API. It makes the
 * same starter situations as the generator's `--emitPack` (example data, an empty list, each documented error, a 401
 * when the operation needs a sign-in, a slow answer; "server unreachable" and "server error" for the whole API) and
 * carries each operation's JSON response schemas, so the form editor, edge cases, Contract and the AI get them too.
 *
 * Keys are the generator's (`findPetsByStatus` → `FIND_PETS_BY_STATUS`), so a spec added here lines up with the mocks
 * of a library generated from the same spec. OpenAPI 3.x and Swagger 2.0 are read; `$ref`s stay as they are and point
 * into the pack's `components.schemas` (Swagger 2.0's `#/definitions/` are moved there).
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

const SLOW_MS = 3000;

const STATUS_WORDS: Record<string, string> = {
  '400': 'bad request',
  '401': 'not signed in',
  '402': 'payment required',
  '403': 'not allowed',
  '404': 'not found',
  '405': 'not allowed',
  '409': 'conflict',
  '410': 'gone',
  '412': 'precondition failed',
  '413': 'too large',
  '415': 'unsupported type',
  '422': 'invalid input',
  '423': 'locked',
  '429': 'too many requests',
  '500': 'server error',
  '501': 'not implemented',
  '502': 'bad gateway',
  '503': 'unavailable',
  '504': 'gateway timeout',
};

/** A file that is meant as a spec but cannot be used as one; `message` says why in words a person can act on. */
export class SpecError extends Error {
  override name = 'SpecError';
}

/** Whether a parsed file is an OpenAPI (3.x) or Swagger (2.0) document rather than a pack. */
export function isOpenApiSpec(value: unknown): value is Json {
  return isObject(value) && (typeof value['openapi'] === 'string' || typeof value['swagger'] === 'string') && value['pack'] === undefined;
}

/** `findPetsByStatus` → `FIND_PETS_BY_STATUS`: the generator's token and mock key. */
export function toScreamingSnake(text: string): string {
  return text
    .replace(/\//g, '_')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s.]+/g, '_')
    .toUpperCase()
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/** `findPetsByStatus` → `Find pets by status`. */
export function humanize(operationId: string): string {
  const words = operationId
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The generator's operationId for an operation without one: `get /pets/{id}` → `get_pets_id`. */
function fallbackOperationId(method: string, path: string): string {
  return `${method}_${path.replace(/\W+/g, '_').replace(/^_|_$/g, '')}`;
}

/** Every `$ref` in `node` rewritten by `rewrite` (a copy; the input is left alone). */
function mapRefs(node: unknown, rewrite: (ref: string) => string): unknown {
  if (Array.isArray(node)) return node.map((item) => mapRefs(item, rewrite));
  if (!isObject(node)) return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = key === '$ref' && typeof value === 'string' ? rewrite(value) : mapRefs(value, rewrite);
  }
  return out;
}

/**
 * A Swagger 2.0 document as much OpenAPI 3 as a pack needs: servers from `schemes` / `host` / `basePath`, response
 * bodies under `content`, and `definitions` / `responses` / `parameters` under `components`.
 */
function fromSwagger2(spec: Json): Json {
  const moved = mapRefs(spec, (ref) =>
    ref
      .replace(/^#\/definitions\//, '#/components/schemas/')
      .replace(/^#\/responses\//, '#/components/responses/')
      .replace(/^#\/parameters\//, '#/components/parameters/'),
  ) as Json;
  const globalProduces = Array.isArray(moved['produces']) ? (moved['produces'] as string[]) : undefined;
  const toResponse = (response: unknown, produces: string[] | undefined): unknown => {
    if (!isObject(response) || typeof response['$ref'] === 'string') return response;
    const { schema, examples, ...rest } = response;
    if (schema === undefined) return rest;
    const types = produces && produces.length > 0 ? produces : ['application/json'];
    const json = types.find((t) => /json/i.test(t));
    if (!json) return rest;
    const example = isObject(examples) ? examples[json] : undefined;
    return { ...rest, content: { [json]: { schema, ...(example !== undefined ? { example } : {}) } } };
  };

  const paths: Json = {};
  for (const [path, item] of Object.entries(isObject(moved['paths']) ? moved['paths'] : {})) {
    if (!isObject(item)) continue;
    const nextItem: Json = { ...item };
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;
      const produces = Array.isArray(op['produces']) ? (op['produces'] as string[]) : globalProduces;
      const responses: Json = {};
      for (const [code, response] of Object.entries(isObject(op['responses']) ? op['responses'] : {})) {
        responses[code] = toResponse(response, produces);
      }
      nextItem[method] = { ...op, responses };
    }
    paths[path] = nextItem;
  }

  const responses: Json = {};
  for (const [name, response] of Object.entries(isObject(moved['responses']) ? moved['responses'] : {})) {
    responses[name] = toResponse(response, globalProduces);
  }

  const host = typeof moved['host'] === 'string' ? moved['host'] : undefined;
  const basePath = typeof moved['basePath'] === 'string' ? moved['basePath'] : '';
  const schemes = Array.isArray(moved['schemes']) ? (moved['schemes'] as string[]) : [];
  const scheme = schemes.includes('https') ? 'https' : (schemes[0] ?? 'https');
  const server = host ? `${scheme}://${host}${basePath}` : basePath || undefined;

  return {
    openapi: '3.0.0',
    info: moved['info'],
    ...(server ? { servers: [{ url: server }] } : {}),
    ...(moved['security'] !== undefined ? { security: moved['security'] } : {}),
    paths,
    components: {
      schemas: isObject(moved['definitions']) ? moved['definitions'] : {},
      responses,
      parameters: isObject(moved['parameters']) ? moved['parameters'] : {},
    },
  };
}

/** The JSON media of a content map: `application/json`, else any `+json` / `json` one. */
function jsonMedia(content: unknown): Json | undefined {
  if (!isObject(content)) return undefined;
  const type = Object.keys(content).find((t) => t === 'application/json') ?? Object.keys(content).find((t) => /json/i.test(t));
  const media = type ? content[type] : undefined;
  return isObject(media) ? media : undefined;
}

/**
 * An example for a response: the spec's own (`example`, first of `examples`) when it fits the response schema, else
 * a sample built from the schema. Specs' examples are often real responses that the schema no longer describes; a
 * starter situation should not start out stale.
 */
function exampleOf(media: Json | undefined, root: Json, components: Pack['components']): { value: unknown } | undefined {
  if (!media) return undefined;
  const schema = media['schema'];
  const fits = (value: unknown): boolean => schema === undefined || checkValue(schema, value, components).length === 0;
  const own: unknown[] = [];
  if (media['example'] !== undefined) own.push(media['example']);
  const first = isObject(media['examples']) ? Object.values(media['examples'])[0] : undefined;
  const resolvedFirst = resolveSchema(first, root);
  if (resolvedFirst && resolvedFirst['value'] !== undefined) own.push(resolvedFirst['value']);
  const fitting = own.find(fits);
  if (fitting !== undefined) return { value: fitting };
  if (schema !== undefined) return { value: sampleValue(schema, root) };
  return own.length > 0 ? { value: own[0] } : undefined;
}

/** The first server's URL with its variables' defaults; `undefined` without servers. */
function firstServer(spec: Json): string | undefined {
  const server = Array.isArray(spec['servers']) ? spec['servers'][0] : undefined;
  if (!isObject(server) || typeof server['url'] !== 'string' || server['url'].trim() === '') return undefined;
  const variables = isObject(server['variables']) ? server['variables'] : {};
  const url = server['url'].replace(/\{([^}]+)\}/g, (_, name: string) => {
    const variable = variables[name];
    return isObject(variable) && variable['default'] !== undefined ? String(variable['default']) : '';
  });
  return url.replace(/\/+$/, '') || undefined;
}

/** Only the component schemas `value` refers to, directly or through others. */
function usedSchemas(all: Json, value: unknown): Json {
  const used: Json = {};
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isObject(node)) return;
    const ref = node['$ref'];
    if (typeof ref === 'string' && ref.startsWith('#/components/schemas/')) {
      const name = ref.slice('#/components/schemas/'.length).replace(/~1/g, '/').replace(/~0/g, '~');
      if (!(name in used) && name in all) {
        used[name] = all[name];
        visit(all[name]);
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(value);
  return used;
}

/** Whether an operation needs a sign-in: its own `security`, else the spec's, with an alternative that is not `{}`. */
function needsSignIn(op: Json, spec: Json): boolean {
  const security = Array.isArray(op['security']) ? op['security'] : Array.isArray(spec['security']) ? spec['security'] : [];
  return security.length > 0 && security.every((alternative) => isObject(alternative) && Object.keys(alternative).length > 0);
}

export interface SpecToPackOptions {
  /** Where the spec was loaded from; kept in the pack as `spec.url`. */
  url?: string;
  /** The pack id (default: from the spec's title). Use the generated library's `specId` to line up with its packs. */
  id?: string;
}

/**
 * A pack made from an OpenAPI 3.x or Swagger 2.0 document (already parsed from JSON or YAML). Throws a
 * {@link SpecError} when the document is not a spec this can read.
 */
export function specToPack(input: unknown, options: SpecToPackOptions = {}): Pack {
  if (!isOpenApiSpec(input)) throw new SpecError('This is not an OpenAPI spec: it has no "openapi" or "swagger" field.');
  let spec: Json;
  if (typeof input['swagger'] === 'string') {
    if (!input['swagger'].startsWith('2')) throw new SpecError(`Swagger ${input['swagger']} is not supported: use OpenAPI 3 or Swagger 2.0.`);
    spec = fromSwagger2(input);
  } else {
    if (!(input['openapi'] as string).startsWith('3')) throw new SpecError(`OpenAPI ${String(input['openapi'])} is not supported: use OpenAPI 3.x.`);
    spec = input;
  }
  if (!isObject(spec['paths']) || Object.keys(spec['paths']).length === 0) throw new SpecError('The spec has no paths: there is nothing to mock.');

  const root = spec;
  // One object for every check, so the components are dereferenced once (see checkValue).
  const specComponents = isObject(spec['components']) ? spec['components'] : {};
  const components: Pack['components'] = { schemas: isObject(specComponents['schemas']) ? (specComponents['schemas'] as Record<string, unknown>) : {} };
  const info = isObject(spec['info']) ? spec['info'] : {};
  const title = typeof info['title'] === 'string' && info['title'].trim() ? info['title'].trim() : 'API';
  const id = options.id ?? slugify(title);
  const situations: Situation[] = [];
  const operations: Record<string, { responses: Record<string, unknown>; summary?: string }> = {};
  const seenIds = new Set<string>();

  for (const [path, rawItem] of Object.entries(spec['paths'] as Json)) {
    const item = resolveSchema(rawItem, root);
    if (!item) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;
      let operationId = typeof op['operationId'] === 'string' && op['operationId'].trim() ? op['operationId'].trim() : fallbackOperationId(method, path);
      if (seenIds.has(operationId)) operationId = `${operationId}_${method}`;
      seenIds.add(operationId);
      const summary = typeof op['summary'] === 'string' ? op['summary'].trim().replace(/\.$/, '') : '';
      const name = summary || humanize(operationId);
      const group = Array.isArray(op['tags']) && typeof op['tags'][0] === 'string' ? op['tags'][0] : 'default';
      const key = toScreamingSnake(operationId);
      const rule = (action: PackRule['action']): PackRule[] => [
        { key, match: { method: method.toUpperCase(), url: `{base}${path}` }, action, operation: { operationId, tag: group } },
      ];
      const add = (kind: string, what: string, description: string | undefined, action: PackRule['action']): void => {
        situations.push({ id: `${operationId}:${kind}`, title: `${name}: ${what}`, ...(description ? { description } : {}), group, rules: rule(action) });
      };

      const responses: Record<string, Json> = {};
      for (const [code, raw] of Object.entries(isObject(op['responses']) ? op['responses'] : {})) {
        const response = resolveSchema(raw, root);
        if (response) responses[code] = response;
      }
      const schemas: Record<string, unknown> = {};
      for (const [code, response] of Object.entries(responses)) {
        const media = jsonMedia(response['content']);
        if (media?.['schema'] !== undefined) schemas[code] = media['schema'];
      }
      if (Object.keys(schemas).length > 0) operations[operationId] = { responses: schemas, ...(summary ? { summary } : {}) };

      const successCode = Object.keys(responses).find((code) => /^2\d\d$/.test(code));
      const successMedia = successCode ? jsonMedia(responses[successCode]['content']) : undefined;
      const example = exampleOf(successMedia, root, components);
      const status = successCode && successCode !== '200' ? { status: Number(successCode) } : {};
      if (example) add('example', 'example data', 'Answers with example data from the spec.', { value: example.value, ...status });
      const successSchema = resolveSchema(successMedia?.['schema'], root);
      if (successSchema && (successSchema['type'] === 'array' || (Array.isArray(successSchema['type']) && successSchema['type'].includes('array')))) {
        add('empty', 'empty list', 'Answers with an empty list.', { value: [], ...status });
      }
      const errors = Object.keys(responses).filter((code) => /^[45]\d\d$/.test(code));
      for (const code of errors) {
        const response = responses[code];
        const description = typeof response['description'] === 'string' && response['description'].trim() ? response['description'].trim() : undefined;
        const body = exampleOf(jsonMedia(response['content']), root, components)?.value ?? { message: description || STATUS_WORDS[code] || `Error ${code}` };
        add(code, `fails with ${code}${STATUS_WORDS[code] ? ` (${STATUS_WORDS[code]})` : ''}`, description, { error: body, status: Number(code) });
      }
      if (needsSignIn(op, spec) && !errors.includes('401')) {
        // An error body as the spec describes errors (`4XX` or `default`), when it does.
        const fallback = responses['4XX'] ?? responses['4xx'] ?? responses['default'];
        const body = exampleOf(jsonMedia(fallback?.['content']), root, components)?.value ?? { message: 'Unauthorized' };
        add('401', 'session expired (401)', 'The sign-in is no longer valid.', { error: body, status: 401 });
      }
      if (example) add('slow', `slow (${SLOW_MS / 1000} s)`, 'Answers with the example data after a delay.', { value: example.value, ...status, delay: SLOW_MS });
    }
  }
  if (seenIds.size === 0) throw new SpecError('The spec has no operations: there is nothing to mock.');

  const all = (action: PackRule['action']): PackRule[] => [{ match: { method: '*', url: '{base}/**' }, action }];
  situations.push(
    { id: 'api:unreachable', title: 'Server unreachable', description: 'Every request to the API fails as if the network were down.', group: 'Whole API', rules: all({ networkError: true }) },
    { id: 'api:500', title: 'Server error everywhere', description: 'Every request to the API fails with 500.', group: 'Whole API', rules: all({ error: { message: 'Internal Server Error' }, status: 500 }) },
  );

  const schemas = usedSchemas(components.schemas ?? {}, operations);
  const base = firstServer(spec);
  return {
    pack: PACK_FORMAT,
    id,
    name: title,
    ...(typeof info['description'] === 'string' && info['description'].trim() ? { description: firstLine(info['description']) } : {}),
    ...(options.url ? { spec: { url: options.url } } : {}),
    ...(base ? { environments: { spec: { base } } } : {}),
    situations,
    ...(Object.keys(operations).length > 0 ? { operations } : {}),
    ...(Object.keys(schemas).length > 0 ? { components: { schemas } } : {}),
  };
}

/** The first paragraph of a (Markdown) description, cut at 200 characters. */
function firstLine(text: string): string {
  const paragraph = text.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
  return paragraph.length > 200 ? `${paragraph.slice(0, 199)}…` : paragraph;
}
