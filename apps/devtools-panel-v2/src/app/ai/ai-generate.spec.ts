import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { AiCall, AiRequest } from '@angular-openapi-gen/devtools-core';
import { AI_CALL } from './ai-generator';
import { AI_SETTINGS_KEY } from './ai-settings';
import { AiGenerate } from './ai-generate';

describe('AiGenerate', () => {
  let fixture: ComponentFixture<AiGenerate>;
  let el: HTMLElement;
  let requests: AiRequest[];
  let replies: string[];
  let generated: unknown[];

  const flush = () => new Promise((resolve) => setTimeout(resolve));
  const render = async () => {
    await flush();
    await fixture.whenStable();
  };
  const testId = (id: string) =>
    el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const pack = {
    pack: 1 as const,
    id: 'p',
    name: 'P',
    situations: [],
    components: {
      schemas: {
        Pet: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
      },
    },
  };

  const open = async (example?: unknown) => {
    localStorage.removeItem(AI_SETTINGS_KEY);
    requests = [];
    generated = [];
    const call: AiCall = async (request) => {
      requests.push(request);
      return replies.shift() ?? '[]';
    };
    TestBed.configureTestingModule({
      imports: [AiGenerate],
      providers: [{ provide: AI_CALL, useValue: () => call }],
    });
    fixture = TestBed.createComponent(AiGenerate);
    fixture.componentRef.setInput('schema', {
      schema: { type: 'array', items: { $ref: '#/components/schemas/Pet' } },
      root: pack,
    });
    fixture.componentRef.setInput('operation', 'GET /pets');
    fixture.componentRef.setInput('example', example);
    fixture.componentInstance.generated.subscribe((v) => generated.push(v));
    el = fixture.nativeElement;
    await render();
  };

  const generate = async (prompt: string) => {
    const input = testId('ai-prompt') as HTMLInputElement;
    input.value = prompt;
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-action="ai-generate"]')?.click();
    await render();
    await render();
  };

  it('asks with the schema and the words, repairs, and hands the value to the editor', async () => {
    replies = ['[{"name":1}]', '[{"name":"Rex"},{"name":"Fido"}]'];
    await open([{ name: 'Current' }]);
    await generate('two dogs');
    expect(generated).toEqual([[{ name: 'Rex' }, { name: 'Fido' }]]);
    expect(requests).toHaveLength(2);
    const first = requests[0].messages[0].content;
    expect(first).toContain('two dogs');
    expect(first).toContain('GET /pets');
    expect(first).toContain('"Pet"');
    expect(first).not.toContain('Current'); // the current answer is not sent unless ticked
    expect(testId('ai-problems')).toBeNull();
  });

  it('sends the current answer only when ticked, and says what still does not fit', async () => {
    replies = ['[{"x":1}]', '[{"x":1}]', '[{"x":1}]'];
    await open([{ name: 'Current' }]);
    const box = testId('ai-use-example') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await generate('');
    expect(requests[0].messages[0].content).toContain('Current');
    expect(generated).toEqual([[{ x: 1 }]]);
    expect(testId('ai-problems')?.textContent).toContain('[0]');
  });

  it('shows a provider error, and keeps the settings', async () => {
    await open();
    replies = [];
    fixture.componentRef.setInput('schema', { schema: { type: 'object' } });
    await render();
    const select = testId('ai-provider') as HTMLSelectElement;
    select.value = 'ollama';
    select.dispatchEvent(new Event('change'));
    await render();
    expect(
      JSON.parse(localStorage.getItem(AI_SETTINGS_KEY) ?? '{}').provider,
    ).toBe('ollama');
    replies = ['not json', 'not json', 'not json'];
    await generate('');
    expect(testId('ai-error')?.textContent).toContain('not valid JSON');
  });
});
