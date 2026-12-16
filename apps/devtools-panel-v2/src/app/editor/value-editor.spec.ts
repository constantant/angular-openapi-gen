import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { SchemaRef } from '@angular-openapi-gen/devtools-core';
import { forEachDiagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { jsonText, typeJson } from '../../testing/fakes';
import { EDITOR_MODE, ValueEditor } from './value-editor';

const root = {
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['name', 'status'],
        properties: {
          name: { type: 'string' },
          status: { type: 'string', enum: ['available', 'sold'] },
          born: { type: 'string', format: 'date' },
          price: { type: ['number', 'null'] },
          vaccinated: { type: 'boolean' },
          tags: {
            type: 'array',
            items: {
              type: 'object',
              required: ['label'],
              properties: { label: { type: 'string' } },
            },
          },
        },
      },
    },
  },
};

@Component({
  imports: [ValueEditor],
  template: `<app-value-editor
    testId="body"
    [(value)]="value"
    [(error)]="error"
    [schema]="schema()"
  />`,
})
class Host {
  readonly value = signal<unknown>({
    name: 'Rex',
    status: 'available',
    price: 10,
    tags: [{ label: 'a' }],
  });
  readonly error = signal('');
  readonly schema = signal<SchemaRef | undefined>({
    schema: { $ref: '#/components/schemas/Pet' },
    root,
  });
}

describe('ValueEditor', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let el: HTMLElement;
  const render = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const $ = <T extends Element = HTMLElement>(selector: string) =>
    el.querySelector<T>(selector);
  const click = async (selector: string) => {
    $(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await render();
  };
  const set = async (selector: string, value: string, event = 'input') => {
    const input = $<HTMLInputElement>(selector);
    if (!input) throw new Error(`no ${selector}`);
    input.value = value;
    input.dispatchEvent(new Event(event));
    await render();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [Host] });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    el = fixture.nativeElement;
    await render();
  });

  it('builds a form from the schema: text, enum select, required and optional fields', async () => {
    expect($<HTMLInputElement>('[data-input="name"]')?.value).toBe('Rex');
    const status = $<HTMLSelectElement>('[data-input="status"]');
    expect([...(status?.options ?? [])].map((o) => o.text)).toEqual([
      'available',
      'sold',
    ]);
    await set('[data-input="status"]', '1', 'change');
    expect(host.value()).toMatchObject({ status: 'sold' });

    // Optional fields can be added (with a default) and removed; required ones cannot be removed.
    expect($('[data-field="name"] button')).toBeNull();
    await click('[data-add-field="born"]');
    expect(host.value()).toMatchObject({ born: '2025-01-01' });
    expect($<HTMLInputElement>('[data-input="born"]')?.type).toBe('date');
    await click('[data-field="born"] button');
    expect(host.value()).not.toHaveProperty('born');
    await click('[data-add-field="vaccinated"]');
    expect(host.value()).toMatchObject({ vaccinated: false });
  });

  it('edits numbers, null and lists of objects', async () => {
    await set('[data-input="price"]', '12.5', 'change');
    expect(host.value()).toMatchObject({ price: 12.5 });
    const empty = $<HTMLInputElement>('[data-field-null="price"]');
    if (!empty) throw new Error('no empty input');
    empty.checked = true;
    empty.dispatchEvent(new Event('change'));
    await render();
    expect(host.value()).toMatchObject({ price: null });
    expect($('[data-input="price"]')).toBeNull();

    await set('[data-input="tags[0].label"]', 'b');
    await click('[data-add-row="tags"]');
    expect(host.value()).toMatchObject({
      tags: [{ label: 'b' }, { label: '' }],
    });
    await click('[data-row="tags[0]"] button[aria-label="Duplicate row"]');
    expect((host.value() as { tags: unknown[] }).tags).toEqual([
      { label: 'b' },
      { label: 'b' },
      { label: '' },
    ]);
    await click('[data-row="tags[2]"] button[aria-label="Remove row"]');
    expect((host.value() as { tags: unknown[] }).tags).toHaveLength(2);
  });

  /** Waits until CodeMirror has replaced the plain text area. */
  const editorReady = async () => {
    for (let i = 0; i < 100 && !$('.cm-content'); i++) await render();
    const content = $('[data-testid="body"]');
    if (!content?.classList.contains('cm-content'))
      throw new Error('no editor');
    return content;
  };
  const marked = (content: Element) => {
    const view = EditorView.findFromDOM(content as HTMLElement);
    const found: Array<{ text: string; message: string }> = [];
    if (view)
      forEachDiagnostic(view.state, (d, from, to) =>
        found.push({ text: view.state.sliceDoc(from, to), message: d.message }),
      );
    return found;
  };

  it('edits the JSON in a code editor, and says when it is not JSON', async () => {
    await click('[data-testid="body-json"]');
    expect(TestBed.inject(EDITOR_MODE)()).toBe('json');
    const content = await editorReady();
    expect(content.getAttribute('aria-label')).toBe('Body (JSON)');
    expect(content.id).toBe('body-text');
    expect(JSON.parse(jsonText(content) ?? '')).toEqual(host.value());

    typeJson(content, '{"name":"Tom","status":"sold"}');
    await render();
    expect(host.value()).toEqual({ name: 'Tom', status: 'sold' });
    expect(host.error()).toBe('');
    expect(marked(content)).toEqual([]);

    typeJson(content, '{ nope');
    await render();
    expect(host.error()).toContain('That is not JSON');
    expect(host.value()).toEqual({ name: 'Tom', status: 'sold' });
    expect($('[role="alert"]')?.textContent).toContain('That is not JSON');
    // Marked where the text stops being JSON.
    expect(marked(content)).toEqual([
      { text: 'n', message: expect.stringContaining('That is not JSON') },
    ]);
    expect($<HTMLButtonElement>('[data-testid="body-format"]')?.disabled).toBe(
      true,
    );

    // A value set from outside replaces the text.
    host.value.set([1]);
    await render();
    expect(jsonText(content)).toBe('[\n  1\n]');
    expect(host.error()).toBe('');
  });

  it('marks what the spec does not allow, where it is', async () => {
    await click('[data-testid="body-json"]');
    const content = await editorReady();
    typeJson(content, '{"name": 7, "status": "lost", "tags": [{}]}');
    await render();
    const list = $('[data-testid="body-problems"]');
    expect(list?.textContent).toContain(
      'The spec does not allow this (3 problems)',
    );
    expect(list?.textContent).toContain('name');
    expect(marked(content).map((m) => m.text)).toEqual(['7', '"lost"', '{']);
    expect(marked(content)[2].message).toContain('tags[0]');

    // Format indents the text; it is off when the text already is.
    await click('[data-testid="body-format"]');
    expect(jsonText(content)).toBe(
      JSON.stringify({ name: 7, status: 'lost', tags: [{}] }, null, 2),
    );
    expect($<HTMLButtonElement>('[data-testid="body-format"]')?.disabled).toBe(
      true,
    );
    expect(marked(content).map((m) => m.text)).toEqual(['7', '"lost"', '{']);

    // A value the spec allows has no problems.
    typeJson(content, '{"name": "Rex", "status": "sold"}');
    await render();
    expect($('[data-testid="body-problems"]')).toBeNull();
    expect(marked(content)).toEqual([]);
  });

  it('reads the form off the data when there is no schema', async () => {
    TestBed.inject(EDITOR_MODE).set('form');
    host.schema.set(undefined);
    host.value.set({ count: 2, items: [{ id: 1 }] });
    await render();
    expect($('.tabs .muted')?.textContent).toContain('Form from the data');
    expect($<HTMLInputElement>('[data-input="count"]')?.type).toBe('number');
    await click('[data-add-row="items"]');
    expect(host.value()).toEqual({ count: 2, items: [{ id: 1 }, { id: 1 }] });
  });

  it('fills the answer from the schema: an example, or only what is required', async () => {
    await click('[data-testid="body-sample"]');
    expect(host.value()).toEqual({
      name: 'example',
      status: 'available',
      born: '2025-01-01',
      price: 1.5,
      vaccinated: true,
      tags: [{ label: 'example' }],
    });
    await click('[data-testid="body-required"]');
    expect(host.value()).toEqual({ name: '', status: 'available' });
    host.schema.set(undefined);
    await render();
    expect($('[data-testid="body-sample"]')).toBeNull();
  });
});
