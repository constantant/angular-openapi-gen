import { findIndexedOperation, type IndexedOperation } from './contract';
import type { Pack } from './pack';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

/** What a form shows for one value: the kind of input, and what the schema says about it. */
export interface FieldSchema {
  kind: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'any';
  /** `null` is allowed besides the kind. */
  nullable: boolean;
  enum?: unknown[];
  /** Objects: property schemas (unresolved, describe them in turn) and the required names. */
  properties?: Record<string, unknown>;
  required?: string[];
  /** Arrays: the item schema (unresolved). */
  items?: unknown;
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  title?: string;
  description?: string;
}

/** A schema and the document its `$ref`s resolve against (a pack, or the schema itself). */
export interface SchemaRef {
  schema: unknown;
  root: unknown;
}

/** Follows `$ref` (`#/components/schemas/Pet`) within `root`; `undefined` when it leads nowhere. */
export function resolveSchema(schema: unknown, root: unknown): Json | undefined {
  let current = schema;
  for (let hops = 0; hops < 32; hops++) {
    if (current === true) return {};
    if (!isObject(current)) return undefined;
    const ref = current['$ref'];
    if (typeof ref !== 'string') return current;
    if (!ref.startsWith('#')) return undefined;
    current = ref
      .slice(1)
      .split('/')
      .filter((part) => part !== '')
      .map((part) => decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce<unknown>((node, key) => (isObject(node) ? node[key] : Array.isArray(node) ? node[Number(key)] : undefined), root);
  }
  return undefined;
}

const KINDS = ['object', 'array', 'string', 'integer', 'number', 'boolean', 'null'] as const;

/**
 * Reads a (JSON Schema / OpenAPI) schema for a form: `$ref`s are followed, `allOf` parts merged, the first non-null
 * branch of `oneOf` / `anyOf` taken, and `null` in a type list (or OAS `nullable`) becomes `nullable`.
 */
export function describeSchema(schema: unknown, root: unknown): FieldSchema {
  const resolved = resolveSchema(schema, root);
  if (!resolved) return { kind: 'any', nullable: true };

  let nullable = resolved['nullable'] === true;
  let merged: Json = { ...resolved };
  if (Array.isArray(resolved['allOf'])) {
    const properties: Json = {};
    const required: string[] = [];
    for (const part of resolved['allOf']) {
      const described = resolveSchema(part, root);
      if (!described) continue;
      const inner = describeSchema(described, root);
      Object.assign(properties, inner.properties ?? {});
      required.push(...(inner.required ?? []));
      merged = { ...described, ...merged };
    }
    Object.assign(properties, isObject(resolved['properties']) ? resolved['properties'] : {});
    if (Array.isArray(resolved['required'])) required.push(...(resolved['required'] as string[]));
    merged = { ...merged, type: merged['type'] ?? (Object.keys(properties).length ? 'object' : undefined), properties, required };
    delete merged['allOf'];
  }
  for (const branch of ['oneOf', 'anyOf'] as const) {
    const options = merged[branch];
    if (!Array.isArray(options)) continue;
    const resolvedOptions = options.map((option) => resolveSchema(option, root)).filter((o): o is Json => !!o);
    const isNull = (option: Json) => option['type'] === 'null' || (Array.isArray(option['enum']) && option['enum'].length === 1 && option['enum'][0] === null);
    if (resolvedOptions.some(isNull)) nullable = true;
    const first = resolvedOptions.find((option) => !isNull(option));
    if (first) {
      const inner = describeSchema(first, root);
      return { ...inner, nullable: nullable || inner.nullable, ...(merged['title'] ? { title: String(merged['title']) } : {}) };
    }
  }

  const types = Array.isArray(merged['type']) ? (merged['type'] as unknown[]) : merged['type'] !== undefined ? [merged['type']] : [];
  if (types.includes('null')) nullable = true;
  const enumValues = Array.isArray(merged['enum']) ? (merged['enum'] as unknown[]) : 'const' in merged ? [merged['const']] : undefined;
  if (enumValues?.includes(null)) nullable = true;
  let kind: FieldSchema['kind'] = KINDS.find((k) => k !== 'null' && types.includes(k)) ?? (types.includes('null') ? 'null' : 'any');
  if (kind === 'any') {
    if (isObject(merged['properties'])) kind = 'object';
    else if (merged['items'] !== undefined) kind = 'array';
    else if (enumValues?.some((v) => v !== null)) {
      const sample = enumValues.find((v) => v !== null);
      kind = typeof sample === 'number' ? 'number' : typeof sample === 'boolean' ? 'boolean' : 'string';
    }
  }

  const field: FieldSchema = { kind, nullable };
  const nonNullEnum = enumValues?.filter((v) => v !== null);
  if (nonNullEnum && nonNullEnum.length > 0) field.enum = nonNullEnum;
  if (kind === 'object') {
    field.properties = isObject(merged['properties']) ? (merged['properties'] as Record<string, unknown>) : {};
    field.required = Array.isArray(merged['required']) ? (merged['required'] as unknown[]).filter((r): r is string => typeof r === 'string') : [];
  }
  if (kind === 'array') field.items = merged['items'] ?? {};
  for (const name of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    if (typeof merged[name] === 'number') field[name] = merged[name] as number;
  }
  if (typeof merged['format'] === 'string') field.format = merged['format'];
  if (typeof merged['title'] === 'string') field.title = merged['title'];
  if (typeof merged['description'] === 'string') field.description = merged['description'];
  return field;
}

/** A schema read off a value, for a form when there is no spec: every property required, list items like the first. */
export function inferSchema(value: unknown): Json {
  if (value === null || value === undefined) return {};
  if (Array.isArray(value)) return { type: 'array', items: value.length > 0 ? inferSchema(value[0]) : {} };
  if (isObject(value)) {
    const properties: Json = {};
    for (const [name, item] of Object.entries(value)) properties[name] = inferSchema(item);
    return { type: 'object', properties, required: Object.keys(value) };
  }
  if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number' };
  if (typeof value === 'boolean') return { type: 'boolean' };
  return { type: 'string' };
}

/** A value to start a new field or list row with: required properties filled, lists empty. */
export function defaultValue(schema: unknown, root: unknown, depth = 0): unknown {
  const field = describeSchema(schema, root);
  if (field.enum) return field.enum[0];
  switch (field.kind) {
    case 'object': {
      if (depth > 4) return {};
      const value: Json = {};
      for (const name of field.required ?? []) value[name] = defaultValue(field.properties?.[name], root, depth + 1);
      return value;
    }
    case 'array':
      return [];
    case 'string':
      return field.format === 'date' ? '2025-01-01' : field.format === 'date-time' ? '2025-01-01T00:00:00Z' : '';
    case 'integer':
    case 'number':
      return field.minimum !== undefined && field.minimum > 0 ? field.minimum : 0;
    case 'boolean':
      return false;
    default:
      return null;
  }
}

/** Where a request goes, to find its operation when its rule names none: the operation index of the site's packs. */
export interface RequestTarget {
  index: readonly IndexedOperation[];
  method: string;
  /** Absolute; a path template (`/pet/{petId}`) matches like a real path. */
  url: string;
}

/** An operation of a pack: the response schemas it documents, by status. */
export interface OperationRef {
  pack: Pack;
  operationId: string;
  /** By status (`"200"`, `"404"`, `"default"`). */
  responses: Record<string, unknown>;
  summary?: string;
}

/**
 * The operation an endpoint is: the first pack rule with its key that names an operation with schemas, else (with a
 * `request`) the operation of the site's packs its method and address match.
 */
export function operationFor(packs: readonly Pack[], key: string | undefined, request?: RequestTarget): OperationRef | undefined {
  const ref = (pack: Pack | undefined, operationId: string | undefined): OperationRef | undefined => {
    const operation = operationId ? pack?.operations?.[operationId] : undefined;
    return pack && operationId && operation ? { pack, operationId, responses: operation.responses, ...(operation.summary ? { summary: operation.summary } : {}) } : undefined;
  };
  if (key) {
    for (const pack of packs) {
      const operationId = pack.situations.flatMap((situation) => situation.rules).find((rule) => rule.key === key && rule.operation)?.operation?.operationId;
      const found = ref(pack, operationId);
      if (found) return found;
    }
  }
  if (request) {
    const found = findIndexedOperation(request.index, request.method, request.url);
    if (found) return ref(packs.find((pack) => pack.id === found.packId), found.operationId);
  }
  return undefined;
}

/**
 * The response a status gets: the exact code, else the first error (for a 4xx/5xx) or success one, else `default`. An
 * error body is never described by a success schema, nor the other way round.
 */
export function responseKeyFor(responses: Record<string, unknown>, status?: number): string | undefined {
  const wanted = status !== undefined ? String(status) : undefined;
  const codes = Object.keys(responses);
  const fallback = 'default' in responses ? 'default' : undefined;
  if (wanted && wanted in responses) return wanted;
  if (wanted && `${wanted[0]}XX` in responses) return `${wanted[0]}XX`;
  if (wanted && /^[45]/.test(wanted)) return codes.find((code) => /^[45]/.test(code)) ?? fallback;
  return codes.find((code) => /^2/.test(code)) ?? fallback;
}

/**
 * The response schema of an endpoint, from the packs: by its rule key (see {@link operationFor}), else by where its
 * requests go. `status` picks the response (`404`); without it, or when it is not documented, see
 * {@link responseKeyFor}.
 */
export function responseSchemaFor(packs: readonly Pack[], key: string | undefined, status?: number, request?: RequestTarget): SchemaRef | undefined {
  const operation = operationFor(packs, key, request);
  if (!operation) return undefined;
  const pick = responseKeyFor(operation.responses, status);
  return pick ? { schema: operation.responses[pick], root: operation.pack } : undefined;
}

/** Past this depth a sample keeps only required properties and leaves lists empty; past the hard one, `null`. */
const SAMPLE_DEPTH = 6;
const SAMPLE_HARD_DEPTH = 24;

/** Whether a value from the spec (`example`, `default`) is of a type the schema allows: specs get this wrong. */
function ofSchemaType(value: unknown, schema: Json): boolean {
  const types = Array.isArray(schema['type']) ? (schema['type'] as unknown[]) : schema['type'] !== undefined ? [schema['type']] : [];
  if (types.length === 0) {
    if (isObject(schema['properties'])) return isObject(value);
    if (schema['items'] !== undefined) return Array.isArray(value);
    return true;
  }
  if (value === null) return types.includes('null') || schema['nullable'] === true;
  if (Array.isArray(value)) return types.includes('array');
  if (typeof value === 'object') return types.includes('object');
  if (typeof value === 'number') return types.includes('number') || (types.includes('integer') && Number.isInteger(value));
  return types.includes(typeof value);
}

/**
 * A value that fits `schema`, to start an answer from: the schema's own `example` / `default` / `const` / first `enum`
 * value where it has one of the right type, else a plain placeholder per type (formats get a value of their kind).
 * Every property is filled, lists get one item; deep down only required properties are. `$ref`s are followed
 * within `root`; a circular schema stops where it repeats (an optional property is left out, a required one gets
 * `null`).
 */
export function sampleValue(schema: unknown, root: unknown, ancestors: ReadonlySet<unknown> = new Set(), depth = 0): unknown {
  const resolved = resolveSchema(schema, root);
  if (!resolved) return null;
  for (const own of [resolved['example'], Array.isArray(resolved['examples']) ? resolved['examples'][0] : undefined, resolved['const'], resolved['default']]) {
    if (own !== undefined && ofSchemaType(own, resolved)) return own;
  }
  if (Array.isArray(resolved['enum']) && resolved['enum'].length > 0) return resolved['enum'].find((v) => v !== null) ?? resolved['enum'][0];
  if (ancestors.has(resolved) || depth > SAMPLE_HARD_DEPTH) return null;
  const shallow = depth > SAMPLE_DEPTH;
  const inner = new Set(ancestors).add(resolved);
  const sample = (child: unknown): unknown => sampleValue(child, root, inner, depth + 1);
  const repeats = (child: unknown): boolean => {
    const target = resolveSchema(child, root);
    return target !== undefined && inner.has(target);
  };

  if (Array.isArray(resolved['allOf'])) {
    const parts = resolved['allOf'].map(sample);
    const own = isObject(resolved['properties']) ? sample({ ...resolved, allOf: undefined }) : undefined;
    if (parts.every((part) => isObject(part)) && (own === undefined || isObject(own))) return Object.assign({}, ...parts, own ?? {});
    return parts.find((part) => part !== null) ?? null;
  }
  for (const choice of ['oneOf', 'anyOf'] as const) {
    const options = resolved[choice];
    if (Array.isArray(options) && options.length > 0) {
      const nonNull = options.find((option) => resolveSchema(option, root)?.['type'] !== 'null');
      return sample(nonNull ?? options[0]);
    }
  }

  const types = Array.isArray(resolved['type']) ? (resolved['type'] as unknown[]) : [resolved['type']];
  const type = types.find((t) => t !== 'null' && t !== undefined) ?? (isObject(resolved['properties']) ? 'object' : resolved['items'] !== undefined ? 'array' : undefined);
  switch (type) {
    case 'object': {
      const properties = isObject(resolved['properties']) ? resolved['properties'] : {};
      const required = new Set(Array.isArray(resolved['required']) ? (resolved['required'] as string[]) : []);
      const value: Json = {};
      for (const [name, property] of Object.entries(properties)) {
        if (shallow && !required.has(name)) continue;
        if (resolveSchema(property, root)?.['writeOnly'] === true) continue;
        if (repeats(property)) {
          if (required.has(name)) value[name] = null;
          continue;
        }
        value[name] = sample(property);
      }
      return value;
    }
    case 'array': {
      const minItems = typeof resolved['minItems'] === 'number' ? resolved['minItems'] : 0;
      if (repeats(resolved['items']) || (shallow && minItems === 0)) return [];
      const item = sample(resolved['items']);
      const count = Math.min(Math.max(minItems, 1), 10);
      return item === null ? [] : Array.from({ length: count }, () => structuredClone(item));
    }
    case 'string':
      return sampleString(resolved);
    case 'integer':
      return typeof resolved['minimum'] === 'number' ? Math.ceil(resolved['minimum']) : 1;
    case 'number':
      return typeof resolved['minimum'] === 'number' ? resolved['minimum'] : 1.5;
    case 'boolean':
      return true;
    default:
      return null;
  }
}

function sampleString(schema: Json): string {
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
    case 'ipv4':
      return '192.0.2.1';
    case 'ipv6':
      return '2001:db8::1';
    case 'hostname':
      return 'example.com';
    default: {
      const minLength = typeof schema['minLength'] === 'number' ? schema['minLength'] : 0;
      const maxLength = typeof schema['maxLength'] === 'number' ? schema['maxLength'] : Infinity;
      return 'example'.padEnd(minLength, 'x').slice(0, Math.max(minLength, Math.min(7, maxLength)));
    }
  }
}
