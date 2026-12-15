import { Component, computed, input, output } from '@angular/core';
import {
  defaultValue,
  describeSchema,
  inferSchema,
  type FieldSchema,
} from '@angular-openapi-gen/devtools-core';
import { S } from '../strings';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Text longer than this is edited in a text area. */
const LONG = 60;

/**
 * One value of the form, and everything inside it: fields for an object (optional ones can be added and removed),
 * rows for a list (add, duplicate, remove), and an input that fits the type (a select for an enum, a date picker, a
 * checkbox, a number). The value is never changed in place: every edit emits a new value up the tree.
 */
@Component({
  selector: 'app-form-node',
  templateUrl: './form-node.html',
  styleUrl: './form-node.less',
})
export class FormNode {
  protected readonly S = S;
  readonly value = input<unknown>();
  /** Its schema, unresolved; `undefined` reads one off the value. */
  readonly schema = input<unknown>();
  /** What `$ref`s resolve against. */
  readonly root = input<unknown>();
  /** For labels and test ids: `name`, `items[2].name`. */
  readonly path = input('');
  readonly label = input('');
  /** The schema was read off the data (no spec): a new row copies the last one. */
  readonly inferred = input(false);
  protected readonly fromData = computed(
    () => this.inferred() || this.schema() === undefined,
  );
  readonly changed = output<unknown>();

  protected readonly field = computed<FieldSchema>(() => {
    const schema = this.schema();
    if (schema === undefined)
      return describeSchema(inferSchema(this.value()), undefined);
    const field = describeSchema(schema, this.root());
    // A schema that says nothing (`{}`) about a value that has a shape: read it off the value.
    return field.kind === 'any' &&
      this.value() !== null &&
      typeof this.value() === 'object'
      ? describeSchema(inferSchema(this.value()), undefined)
      : field;
  });

  /** Objects: the schema's properties, then any others the value has. */
  protected readonly fields = computed(() => {
    const field = this.field();
    const value = isObject(this.value()) ? (this.value() as Json) : {};
    const names = [
      ...Object.keys(field.properties ?? {}),
      ...Object.keys(value).filter(
        (name) => !(name in (field.properties ?? {})),
      ),
    ];
    return names.map((name) => ({
      name,
      schema:
        field.properties?.[name] ??
        (name in value ? inferSchema(value[name]) : {}),
      required: field.required?.includes(name) ?? false,
      present: name in value,
    }));
  });

  protected readonly items = computed(() =>
    Array.isArray(this.value()) ? (this.value() as unknown[]) : [],
  );
  protected readonly itemSchema = computed(() => {
    const field = this.field();
    if (
      field.kind === 'array' &&
      field.items !== undefined &&
      Object.keys(field.items as object).length > 0
    )
      return field.items;
    return this.items().length > 0 ? inferSchema(this.items()[0]) : {};
  });

  protected readonly isNull = computed(() => this.value() === null);
  protected readonly text = computed(() =>
    this.value() === null || this.value() === undefined
      ? ''
      : String(this.value()),
  );
  protected readonly long = computed(
    () =>
      typeof this.value() === 'string' &&
      (this.value() as string).length > LONG,
  );
  protected readonly id = computed(() =>
    `f-${this.path() || 'root'}`.replace(/[^\w-]/g, '_'),
  );

  protected childPath(name: string | number): string {
    const base = this.path();
    return typeof name === 'number'
      ? `${base}[${name}]`
      : base
        ? `${base}.${name}`
        : name;
  }

  // Objects
  protected setField(name: string, next: unknown): void {
    this.changed.emit({ ...(this.value() as Json), [name]: next });
  }
  protected addField(name: string, schema: unknown): void {
    this.setField(name, defaultValue(schema, this.root()));
  }
  protected removeField(name: string): void {
    const next = { ...(this.value() as Json) };
    delete next[name];
    this.changed.emit(next);
  }

  // Lists
  protected setItem(index: number, next: unknown): void {
    const items = [...this.items()];
    items[index] = next;
    this.changed.emit(items);
  }
  protected addItem(): void {
    const items = this.items();
    const copy = this.fromData() && items.length > 0;
    this.changed.emit([
      ...items,
      copy
        ? structuredClone(items[items.length - 1])
        : defaultValue(this.itemSchema(), this.root()),
    ]);
  }
  protected duplicateItem(index: number): void {
    const items = [...this.items()];
    items.splice(index + 1, 0, structuredClone(items[index]));
    this.changed.emit(items);
  }
  protected removeItem(index: number): void {
    this.changed.emit(this.items().filter((_, i) => i !== index));
  }

  // Leaves
  protected setText(text: string): void {
    this.changed.emit(text);
  }
  protected setNumber(raw: string): void {
    if (raw.trim() === '') return;
    const number = Number(raw);
    if (Number.isFinite(number))
      this.changed.emit(
        this.field().kind === 'integer' ? Math.trunc(number) : number,
      );
  }
  protected setEnum(index: string): void {
    this.changed.emit(this.field().enum?.[Number(index)]);
  }
  protected enumIndex(): number {
    return (
      this.field().enum?.findIndex((option) => option === this.value()) ?? -1
    );
  }
  protected setNull(empty: boolean): void {
    if (empty) return this.changed.emit(null);
    const field = this.field();
    this.changed.emit(
      defaultValue(
        field.kind === 'any'
          ? {}
          : {
              type: field.kind,
              ...(field.enum ? { enum: field.enum } : {}),
              ...(field.properties
                ? { properties: field.properties, required: field.required }
                : {}),
            },
        this.root(),
      ),
    );
  }
  /** A value of no known type is typed as JSON. */
  protected setAny(text: string): void {
    try {
      this.changed.emit(JSON.parse(text));
    } catch {
      this.changed.emit(text);
    }
  }
  protected readonly anyText = computed(() =>
    typeof this.value() === 'string'
      ? (this.value() as string)
      : JSON.stringify(this.value() ?? null),
  );
}
