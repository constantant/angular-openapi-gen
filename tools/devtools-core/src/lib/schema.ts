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

/**
 * The response schema of the endpoint a rule key belongs to, from the packs: the first rule with that key that
 * names an operation of a pack carrying schemas. `status` picks the response (`"404"`); without it, or when it is
 * not documented, the first 2xx one, then `default`.
 */
export function responseSchemaFor(packs: readonly Pack[], key: string, status?: number): SchemaRef | undefined {
  for (const pack of packs) {
    const operationId = pack.situations
      .flatMap((situation) => situation.rules)
      .find((rule) => rule.key === key && rule.operation)?.operation?.operationId;
    const responses = operationId ? pack.operations?.[operationId]?.responses : undefined;
    if (!responses) continue;
    const wanted = status !== undefined ? String(status) : undefined;
    const codes = Object.keys(responses);
    const fallback = 'default' in responses ? 'default' : undefined;
    // An error body is never described by a success schema, nor the other way round.
    const pick =
      wanted && wanted in responses
        ? wanted
        : wanted && /^[45]/.test(wanted)
          ? (codes.find((code) => /^[45]/.test(code)) ?? fallback)
          : (codes.find((code) => /^2/.test(code)) ?? fallback);
    if (pick) return { schema: responses[pick], root: pack };
  }
  return undefined;
}
