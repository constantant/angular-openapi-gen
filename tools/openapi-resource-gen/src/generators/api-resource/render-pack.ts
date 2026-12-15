import type { OpenAPIV3 } from 'openapi-types';
import type { EndpointModel } from './endpoint-model';
import { componentSchemas, jsonResponseSchemas, usedComponentSchemas } from './render-schemas';

/**
 * `api.pack.json` (`--emitPack`): a starter pack for the DevTools extension. Every operation gets situations a
 * tester can switch on without writing anything: example data, an empty list, each documented error, a 401 when the
 * operation needs a sign-in, and a slow answer; the whole API gets "server unreachable" and "server error". Values
 * come from the spec's own examples, else from a sample built from the response schema.
 *
 * The format is the extension's pack format (`"pack": 1`); `{base}` in a URL is where the API is on a site: the
 * spec's first server, or what is set in the extension.
 *
 * With the raw spec, the pack also carries each operation's JSON response schemas (`operations`, by operationId and
 * status) and the component schemas they refer to (`components.schemas`), for the extension's form editor and edge
 * cases. `$ref`s keep pointing at `#/components/schemas/…`, so the pack is the root they resolve against.
 */

type Json = Record<string, unknown>;

interface PackRule {
  key?: string;
  match: { method: string; url: string };
  action: Json;
  operation?: { operationId: string; tag?: string };
}

interface PackSituation {
  id: string;
  title: string;
  description?: string;
  group: string;
  rules: PackRule[];
}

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

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

/** `findPetsByStatus` → `Find pets by status`. */
export function humanize(operationId: string): string {
  const words = operationId
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const MAX_DEPTH = 6;

/**
 * A value that fits `schema`, for a fixture: the schema's own `example` / `default` / `const` / first `enum` value
 * where it has one, else a plain placeholder per type. Every property is filled; a circular schema stops where it
 * repeats (an optional property is left out, a required one gets `null`).
 */
export function sampleFromSchema(schema: unknown, ancestors: Set<unknown> = new Set(), depth = 0): unknown {
  if (!isObject(schema)) return null;
  if (schema['example'] !== undefined) return schema['example'];
  if (Array.isArray(schema['examples']) && schema['examples'].length > 0) return schema['examples'][0];
  if (schema['const'] !== undefined) return schema['const'];
  if (schema['default'] !== undefined) return schema['default'];
  if (Array.isArray(schema['enum']) && schema['enum'].length > 0) return schema['enum'].find((v) => v !== null) ?? schema['enum'][0];
  if (ancestors.has(schema) || depth > MAX_DEPTH) return null;
  const inner = new Set(ancestors).add(schema);
  const sample = (child: unknown): unknown => sampleFromSchema(child, inner, depth + 1);

  if (Array.isArray(schema['allOf'])) {
    const parts = schema['allOf'].map(sample);
    if (parts.every((part) => isObject(part))) return Object.assign({}, ...parts);
    return parts.find((part) => part !== null) ?? null;
  }
  for (const choice of ['oneOf', 'anyOf'] as const) {
    const options = schema[choice];
    if (Array.isArray(options) && options.length > 0) {
      return sample(options.find((option) => !(isObject(option) && option['type'] === 'null')) ?? options[0]);
    }
  }

  const types = Array.isArray(schema['type']) ? (schema['type'] as string[]) : [schema['type']];
  const type = types.find((t) => t !== 'null') ?? (schema['properties'] ? 'object' : types[0]);
  switch (type) {
    case 'object':
    case undefined: {
      const properties = isObject(schema['properties']) ? schema['properties'] : {};
      if (type === undefined && Object.keys(properties).length === 0) return schema['items'] ? [sample(schema['items'])] : null;
      const required = new Set(Array.isArray(schema['required']) ? (schema['required'] as string[]) : []);
      const value: Json = {};
      for (const [name, property] of Object.entries(properties)) {
        if (isObject(property) && property['writeOnly'] === true) continue;
        const repeats = ancestors.has(property) || inner.has(property);
        if (repeats && !required.has(name)) continue;
        value[name] = repeats ? null : sample(property);
      }
      return value;
    }
    case 'array': {
      if (ancestors.has(schema['items'])) return [];
      const item = sample(schema['items']);
      return item === null ? [] : [item];
    }
    case 'string':
      switch (schema['format']) {
        case 'date-time':
          return '2025-01-01T12:00:00Z';
        case 'date':
          return '2025-01-01';
        case 'time':
          return '12:00:00';
        case 'email':
          return 'user@example.com';
        case 'uri':
        case 'url':
          return 'https://example.com';
        case 'uuid':
          return '00000000-0000-4000-8000-000000000000';
        case 'byte':
          return 'ZXhhbXBsZQ==';
        default: {
          const minLength = typeof schema['minLength'] === 'number' ? schema['minLength'] : 0;
          return 'example'.padEnd(minLength, 'x');
        }
      }
    case 'integer':
      return typeof schema['minimum'] === 'number' ? Math.ceil(schema['minimum']) : 1;
    case 'number':
      return typeof schema['minimum'] === 'number' ? schema['minimum'] : 1.5;
    case 'boolean':
      return true;
    default:
      return null;
  }
}

/** The JSON media type of a content map: `application/json`, else any `+json` / `json` one. */
function jsonMedia(content: unknown): OpenAPIV3.MediaTypeObject | undefined {
  if (!isObject(content)) return undefined;
  const type = Object.keys(content).find((t) => t === 'application/json') ?? Object.keys(content).find((t) => /json/i.test(t));
  return type ? (content[type] as OpenAPIV3.MediaTypeObject) : undefined;
}

/** An example for a response: the spec's own (`example`, first of `examples`), else a sample from its schema. */
function exampleOf(media: OpenAPIV3.MediaTypeObject | undefined): { value: unknown } | undefined {
  if (!media) return undefined;
  if (media.example !== undefined) return { value: media.example };
  const first = Object.values(media.examples ?? {})[0] as OpenAPIV3.ExampleObject | undefined;
  if (first && 'value' in first && first.value !== undefined) return { value: first.value };
  // The dereferenced schema, cycles included: the sampler stops where one repeats. (OAS `nullable` needs no
  // rewriting here: a sample is never null where a type is given.)
  return media.schema ? { value: sampleFromSchema(media.schema) } : undefined;
}

function firstServer(api: OpenAPIV3.Document): string | undefined {
  const server = api.servers?.[0];
  if (!server?.url) return undefined;
  // Server variables take their defaults.
  return server.url.replace(/\{([^}]+)\}/g, (_, name: string) => String(server.variables?.[name]?.default ?? ''));
}

export function renderPackDocument(api: OpenAPIV3.Document, endpoints: EndpointModel[], specId: string, rawSpec?: Json): string {
  const situations: PackSituation[] = [];
  const operations: Record<string, { responses: Record<string, unknown> }> = {};

  for (const ep of endpoints) {
    if (ep.navigation) continue;
    const operation = (api.paths?.[ep.apiPath] as Json | undefined)?.[ep.method.toLowerCase()] as OpenAPIV3.OperationObject | undefined;
    if (!operation) continue;
    const name = operation.summary?.trim().replace(/\.$/, '') || humanize(ep.operationId);
    const group = operation.tags?.[0] ?? 'default';
    const rule = (action: Json): PackRule[] => [
      {
        key: ep.tokenName,
        match: { method: ep.method.toUpperCase(), url: `{base}${ep.apiPath}` },
        action,
        operation: { operationId: ep.operationId, tag: group },
      },
    ];
    const add = (kind: string, title: string, description: string | undefined, action: Json): void => {
      situations.push({ id: `${ep.operationId}:${kind}`, title: `${name}: ${title}`, ...(description ? { description } : {}), group, rules: rule(action) });
    };

    if (rawSpec) {
      const schemas = jsonResponseSchemas(rawSpec, ep);
      if (Object.keys(schemas).length > 0) operations[ep.operationId] = { responses: schemas };
    }
    const responses = (operation.responses ?? {}) as Record<string, OpenAPIV3.ResponseObject>;
    const successStatus = ep.responseStatuses.find((s) => /^2\d\d$/.test(s));
    const success = successStatus ? jsonMedia(responses[successStatus]?.content) : undefined;
    const example = ep.responseVariant === 'json' ? exampleOf(success) : undefined;
    const status = successStatus && successStatus !== '200' ? { status: Number(successStatus) } : {};

    if (example) {
      add('example', 'example data', 'Answers with example data from the spec.', { value: example.value, ...status });
    }
    if (ep.responseIsArray && ep.responseVariant === 'json') {
      add('empty', 'empty list', 'Answers with an empty list.', { value: [], ...status });
    }
    const errors = Object.keys(responses).filter((code) => /^[45]\d\d$/.test(code));
    for (const code of errors) {
      const response = responses[code];
      const body = exampleOf(jsonMedia(response?.content))?.value ?? { message: response?.description || STATUS_WORDS[code] || `Error ${code}` };
      add(code, `fails with ${code}${STATUS_WORDS[code] ? ` (${STATUS_WORDS[code]})` : ''}`, response?.description, {
        error: body,
        status: Number(code),
      });
    }
    if (ep.securityAlternatives.length > 0 && !errors.includes('401')) {
      add('401', 'session expired (401)', 'The sign-in is no longer valid.', { error: { message: 'Unauthorized' }, status: 401 });
    }
    if (example) {
      add('slow', `slow (${SLOW_MS / 1000} s)`, 'Answers with the example data after a delay.', { value: example.value, ...status, delay: SLOW_MS });
    }
  }

  const all = (action: Json): PackRule[] => [{ match: { method: '*', url: '{base}/**' }, action }];
  situations.push(
    {
      id: 'api:unreachable',
      title: 'Server unreachable',
      description: 'Every request to the API fails as if the network were down.',
      group: 'Whole API',
      rules: all({ networkError: true }),
    },
    {
      id: 'api:500',
      title: 'Server error everywhere',
      description: 'Every request to the API fails with 500.',
      group: 'Whole API',
      rules: all({ error: { message: 'Internal Server Error' }, status: 500 }),
    },
  );

  const schemas = rawSpec && Object.keys(operations).length > 0 ? usedComponentSchemas(componentSchemas(rawSpec), operations) : {};
  const base = firstServer(api);
  const pack = {
    $comment: 'Generated by openapi-resource-gen --emitPack: load it in the OpenAPI Resource Mocks extension.',
    pack: 1,
    id: specId,
    name: api.info?.title || specId,
    specId,
    ...(base ? { environments: { spec: { base } } } : {}),
    situations,
    ...(Object.keys(operations).length > 0 ? { operations } : {}),
    ...(Object.keys(schemas).length > 0 ? { components: { schemas } } : {}),
  };
  return JSON.stringify(pack, null, 2) + '\n';
}
