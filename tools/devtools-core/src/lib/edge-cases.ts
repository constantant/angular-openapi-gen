import { describeSchema, inferSchema, type FieldSchema } from './schema';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

/** One variant of a response: a value the UI may not be ready for. */
export interface EdgeCase {
  id: string;
  title: string;
  value: unknown;
}

/** How many items "many items" has. */
export const MANY_ITEMS = 100;
/** Enum variants are capped, so a schema with many enums still gives a short list. */
const MAX_ENUM_CASES = 24;

export const LONG_TEXT =
  'A very long text that keeps going to see what the layout does when a value is much longer than anyone ' +
  'expected: it should wrap, be cut with an ellipsis, or scroll, but never push the rest of the screen out of ' +
  'place. Names, titles and descriptions from real users can be this long, and longer, in every language.';
export const RTL_TEXT = 'مرحبا بالعالم — שלום עולם';
export const EMOJI_TEXT = 'Zoë Åström 👩‍👩‍👧‍👦 🎉 Ñandú é ✓';

/** Formats whose strings stay as they are: changing them would break the value rather than test the layout. */
const KEEP_FORMATS = new Set(['date', 'date-time', 'time', 'uri', 'url', 'email', 'uuid', 'ipv4', 'ipv6', 'byte', 'binary', 'hostname', 'password']);

interface Visit {
  value: unknown;
  field: FieldSchema;
  /** Property names and `*` for list items: the place in the shape, the same for every item. */
  path: string[];
  /** How many lists this value is inside. */
  lists: number;
  /** For a property: whether its object requires it. */
  required: boolean;
}

/** What a change does to a node: a new value, and whether to go on inside it (`descend`). */
type Change = { value: unknown; descend?: boolean } | undefined;

/** Visits a value along its schema; `change` returns a new value for a node, or `undefined` to look inside it. */
function transform(value: unknown, schema: unknown, root: unknown, change: (visit: Visit) => Change, at: Omit<Visit, 'value' | 'field'> = { path: [], lists: 0, required: true }): unknown {
  const field = describeSchema(schema, root);
  const changed = change({ value, field, ...at });
  if (changed && !changed.descend) return changed.value;
  if (changed) value = changed.value;
  if (Array.isArray(value)) {
    return value.map((item) => transform(item, field.kind === 'array' ? field.items : {}, root, change, { path: [...at.path, '*'], lists: at.lists + 1, required: true }));
  }
  if (isObject(value)) {
    const result: Json = {};
    for (const [name, item] of Object.entries(value)) {
      const replaced = transform(item, field.properties?.[name] ?? {}, root, change, {
        path: [...at.path, name],
        lists: at.lists,
        required: field.required === undefined || field.required.includes(name),
      });
      if (replaced !== OMIT) result[name] = replaced;
    }
    return result;
  }
  return value;
}

/** Returned by a change to leave a property out. */
const OMIT = Symbol('omit');

const isText = (visit: Visit): boolean =>
  typeof visit.value === 'string' && !visit.field.enum && !KEEP_FORMATS.has(visit.field.format ?? '');

const isNumber = (visit: Visit): boolean => typeof visit.value === 'number' && !visit.field.enum;

function textOf(field: FieldSchema, text: string): string {
  if (field.maxLength !== undefined && text.length > field.maxLength) return [...text].slice(0, field.maxLength).join('');
  return text;
}

/** A copy of a list item for "many items": numbers named like an id count up, so items differ. */
function copyItem(item: unknown, index: number): unknown {
  if (!isObject(item)) return item;
  const copy: Json = { ...item };
  for (const [name, value] of Object.entries(copy)) {
    if (typeof value === 'number' && /id$/i.test(name)) copy[name] = value + index;
  }
  return copy;
}

/**
 * Variants of a response the UI should survive, from its value and, when there is one, its schema (`schema` and the
 * `root` its `$ref`s resolve against; without one the schema is read off the value):
 * - lists: every list empty, one item, {@link MANY_ITEMS} items;
 * - text: very long, right-to-left, emoji and combining characters;
 * - optional fields missing, `null` where allowed;
 * - numbers: zero, the minimum, the maximum;
 * - every other value of each enum.
 *
 * Only variants that differ from `value` are returned. They are deterministic: the same input gives the same list.
 */
export function edgeCases(value: unknown, schema?: unknown, root?: unknown): EdgeCase[] {
  const shape = schema ?? inferSchema(value);
  const base = root ?? shape;
  const cases: EdgeCase[] = [];
  const same = JSON.stringify(value);
  const add = (id: string, title: string, change: (visit: Visit) => Change): void => {
    const variant = transform(value, shape, base, change);
    if (JSON.stringify(variant) !== same) cases.push({ id, title, value: variant });
  };

  add('lists-empty', 'Every list empty', (v) => (Array.isArray(v.value) ? { value: [] } : undefined));
  add('lists-one', 'One item in every list', (v) => (Array.isArray(v.value) && v.value.length > 1 ? { value: [v.value[0]], descend: true } : undefined));
  add('lists-many', `Many items (${MANY_ITEMS})`, (v) => {
    if (!Array.isArray(v.value) || v.value.length === 0) return undefined;
    if (v.lists > 0) return { value: v.value }; // only the outer lists: 100 × 100 helps nobody
    const items = v.value;
    return { value: Array.from({ length: MANY_ITEMS }, (_, index) => copyItem(items[index % items.length], index)) };
  });
  add('text-long', 'Very long text', (v) => (isText(v) ? { value: textOf(v.field, LONG_TEXT) } : undefined));
  add('text-rtl', 'Right-to-left text', (v) => (isText(v) ? { value: textOf(v.field, RTL_TEXT) } : undefined));
  add('text-emoji', 'Emoji and accents', (v) => (isText(v) ? { value: textOf(v.field, EMOJI_TEXT) } : undefined));
  add('optional-missing', 'Optional fields missing', (v) => (v.path.length > 0 && !v.required ? { value: OMIT } : undefined));
  add('nulls', 'Empty (null) where allowed', (v) => (v.path.length > 0 && v.field.nullable && v.value !== null ? { value: null } : undefined));
  add('numbers-zero', 'Numbers at zero', (v) => (isNumber(v) ? { value: 0 } : undefined));
  add('numbers-min', 'Numbers at their minimum', (v) => {
    if (!isNumber(v)) return undefined;
    const min = v.field.minimum ?? (v.field.kind === 'integer' ? -2147483648 : -999999.99);
    return { value: min };
  });
  add('numbers-max', 'Numbers at their maximum', (v) => {
    if (!isNumber(v)) return undefined;
    const max = v.field.maximum ?? (v.field.kind === 'integer' ? 2147483647 : 999999999.99);
    return { value: max };
  });

  // Each value of each enum (by place in the shape, so every list item gets it).
  const enums = new Map<string, { path: string[]; values: unknown[] }>();
  transform(value, shape, base, (v) => {
    if (v.field.enum && v.field.enum.length > 1) enums.set(v.path.join('.'), { path: v.path, values: v.field.enum });
    return undefined;
  });
  let enumCases = 0;
  for (const [place, { values }] of enums) {
    for (const option of values) {
      if (enumCases >= MAX_ENUM_CASES) break;
      const before = cases.length;
      add(`enum:${place}=${String(option)}`, `${place || 'Value'}: ${String(option)}`, (v) =>
        v.path.join('.') === place && v.value !== option ? { value: option } : undefined,
      );
      if (cases.length > before) enumCases++;
    }
  }
  return cases;
}
