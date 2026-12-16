import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type {
  RuntimeSnapshot,
  TrafficEntry,
} from '@constantant/openapi-resource-mocks/runtime';
import { PANEL_CONTEXT } from '../panel-context';
import { SAVE_FILE } from '../save-file';
import {
  emptySnapshot,
  fakeShell,
  jsonText,
  last,
  packsState,
  site,
  type FakeShell,
} from '../../testing/fakes';
import { specToPack, type Pack } from '@angular-openapi-gen/devtools-core';
import { DevtoolsPanel } from './devtools-panel';

describe('DevtoolsPanel', () => {
  const ORIGIN = 'https://shop.test';
  let shell: FakeShell;
  let fixture: ComponentFixture<DevtoolsPanel>;
  let el: HTMLElement;
  let saved: Array<{ name: string; content: string }> = [];

  const flush = () => new Promise((resolve) => setTimeout(resolve));
  const render = async (): Promise<void> => {
    await flush();
    await fixture.whenStable();
  };
  const $ = <T extends Element = HTMLElement>(selector: string) =>
    el.querySelector<T>(selector);
  const testId = (id: string) => $(`[data-testid="${id}"]`);
  const click = async (selector: string): Promise<void> => {
    $(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await render();
  };

  const traffic = (over: Partial<TrafficEntry>): TrafficEntry => ({
    id: 't-1',
    ts: 0,
    method: 'GET',
    url: `${ORIGIN}/api/cart`,
    outcome: 'real',
    status: 200,
    durationMs: 12,
    request: { headers: { accept: 'application/json' } },
    response: { contentType: 'application/json', value: { items: [] } },
    ...over,
  });

  const open = async (
    snapshot: Partial<RuntimeSnapshot> = {},
  ): Promise<void> => {
    shell = fakeShell(`${ORIGIN}/cart`);
    saved = [];
    TestBed.configureTestingModule({
      imports: [DevtoolsPanel],
      providers: [
        ...shell.providers,
        { provide: PANEL_CONTEXT, useValue: { surface: 'devtools', tabId: 7 } },
        {
          provide: SAVE_FILE,
          useValue: (name: string, content: string) =>
            saved.push({ name, content }),
        },
      ],
    });
    fixture = TestBed.createComponent(DevtoolsPanel);
    el = fixture.nativeElement;
    await render();
    shell.notify({ type: 'site', site: site(ORIGIN, true) });
    shell.notify({ type: 'page-attached' });
    shell.setSnapshot({ ...emptySnapshot(), ...snapshot });
    await render();
  };

  it('shows the site, whether the page is connected, and the requests', async () => {
    await open({
      traffic: [
        traffic({}),
        traffic({ id: 't-2', outcome: 'mocked', key: 'CART', status: 203 }),
      ],
    });
    expect(testId('site')?.textContent?.trim()).toBe(ORIGIN);
    expect(testId('status')?.getAttribute('data-status')).toBe('connected');
    expect(testId('tab-traffic')?.textContent).toContain('2');
    shell.notify({ type: 'page-detached' });
    await render();
    expect(testId('status')?.getAttribute('data-status')).toBe('no-page');
  });

  it('asks a runtime that does not record traffic to start', async () => {
    await open({ traffic: false });
    expect(shell.commands).toEqual([{ type: 'record-traffic' }]);
  });

  it('"Mock this" adds a rule that answers like the real API did, and shows it', async () => {
    await open({ traffic: [traffic({})] });
    // The virtual list renders rows once it has measured itself; the inspector is opened through the component.
    const component = fixture.componentInstance as unknown as {
      tab: { set(t: string): void };
    };
    component.tab.set('traffic');
    await render();
    const row = $('[data-traffic-id="t-1"]');
    if (row) row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    else {
      const view = fixture.debugElement.query(
        (d) => d.name === 'app-traffic-view',
      ).componentInstance as {
        selectedId: { set(id: string): void };
      };
      view.selectedId.set('t-1');
    }
    await render();
    await click('[data-action="mock-this"]');
    expect(last(shell.commands)).toEqual({
      type: 'register',
      endpoint: {
        key: 'GET shop.test/api/cart',
        rule: { method: 'GET', baseUrl: ORIGIN, path: '/api/cart' },
        behavior: { value: { items: [] }, status: 200 },
      },
    });
    expect(testId('tab-rules')?.getAttribute('aria-selected')).toBe('true');
  });

  it('answers a request that is waiting, from the editor that opens for it', async () => {
    await open({
      traffic: [
        traffic({
          outcome: 'held',
          heldId: 'req-1',
          status: undefined,
          response: undefined,
        }),
      ],
    });
    expect(testId('held-banner')?.textContent?.trim()).toBe(
      '1 request is waiting for you',
    );
    // The editor starts as a form; JSON is a tab away.
    await click('[data-testid="held-body-json"]');
    const body = testId('held-body') as HTMLTextAreaElement;
    body.value = '{"ok":true}';
    body.dispatchEvent(new Event('input'));
    const status = testId('held-status') as HTMLInputElement;
    status.value = '202';
    status.dispatchEvent(new Event('input'));
    await click('[data-testid="held-editor"] [data-action="respond"]');
    expect(last(shell.commands)).toEqual({
      type: 'answer-held',
      requestId: 'req-1',
      behavior: { value: { ok: true }, status: 202 },
    });
    await click('[data-testid="held-editor"] [data-action="continue"]');
    expect(last(shell.commands)).toEqual({
      type: 'answer-held',
      requestId: 'req-1',
      behavior: { passthrough: true },
    });
  });

  it('changes what a rule answers, and adds a breakpoint for a URL pattern', async () => {
    await open({
      rules: [
        {
          id: 'r1',
          key: 'CART',
          source: 'app',
          rule: { method: 'get', baseUrl: `${ORIGIN}/api`, path: '/cart' },
          behavior: { value: { items: [1] } },
          overridden: false,
          dynamic: false,
          catchMode: false,
          state: {
            status: 'idle',
            value: undefined,
            error: undefined,
            progress: undefined,
            requestCount: 3,
          },
          held: [],
        },
      ],
    });
    await click('[data-testid="tab-rules"]');
    expect($('li[data-key="CART"] [data-field="behavior"]')?.textContent).toBe(
      'Responds 200',
    );
    await click('li[data-key="CART"]');
    // A form made from the data (no pack describes CART): change a number, add a row.
    const item = $<HTMLInputElement>('[data-input="items[0]"]');
    if (!item) throw new Error('no item input');
    expect(item?.value).toBe('1');
    item.value = '5';
    item.dispatchEvent(new Event('change'));
    await render();
    await click('[data-add-row="items"]');
    await click('[data-testid="rule-editor"] [data-action="respond"]');
    expect(last(shell.commands)).toEqual({
      type: 'set-behavior',
      key: 'CART',
      behavior: { value: { items: [5, 5] } },
    });
    await click('[data-testid="rule-value-json"]');
    expect(jsonText(testId('rule-value'))).toBe(
      '{\n  "items": [\n    5,\n    5\n  ]\n}',
    );
    await click('[data-testid="rule-editor"] [data-action="fail"]');
    expect(last(shell.commands)).toEqual({
      type: 'set-behavior',
      key: 'CART',
      behavior: { error: { items: [5, 5] }, status: 500 },
    });
    // One click on an edge case answers with it.
    const cases = testId('edge-cases') as HTMLDetailsElement;
    cases.open = true;
    cases.dispatchEvent(new Event('toggle'));
    await render();
    await click('[data-case="lists-empty"]');
    expect(last(shell.commands)).toEqual({
      type: 'set-behavior',
      key: 'CART',
      behavior: { value: { items: [] } },
    });
    // An app's rule cannot be removed, only given its own answer back.
    expect($('[data-testid="rule-editor"] [data-action="remove"]')).toBeNull();
    await click('[data-testid="rule-editor"] [data-action="real"]');
    expect(last(shell.commands)).toEqual({ type: 'set-behavior', key: 'CART' });

    await click('[data-testid="add-breakpoint"]');
    const url = testId('break-url') as HTMLInputElement;
    url.value = 'https://api.shop.test/v1/orders/**';
    url.dispatchEvent(new Event('input'));
    await click('[data-action="add-breakpoint"]');
    expect(last(shell.commands)).toEqual({
      type: 'register',
      endpoint: {
        key: 'ANY api.shop.test/v1/orders/**',
        rule: {
          method: '*',
          baseUrl: 'https://api.shop.test',
          path: '/v1/orders/**',
        },
        behavior: { break: true },
      },
    });
  });

  it('exports what the page is answered with as a Playwright test, a component test and a pack', async () => {
    const rule = (key: string, behavior: unknown) => ({
      id: `r-${key}`,
      key,
      source: 'tool',
      rule: {
        method: 'get',
        baseUrl: `${ORIGIN}/api`,
        path: `/${key.toLowerCase()}`,
      },
      behavior,
      overridden: false,
      dynamic: false,
      catchMode: false,
      state: { status: 'idle', requestCount: 0 },
      held: [],
    });
    await open({
      rules: [
        rule('CART', { value: { items: [] } }),
        rule('PAY', { break: true }),
        rule('REAL', undefined),
      ] as unknown as RuntimeSnapshot['rules'],
    });
    await click('[data-testid="tab-rules"]');
    await click('[data-action="export-playwright"]');
    // What an export cannot write down is listed with it.
    expect(testId('export-skipped')?.textContent).toContain(
      'PAY: holds requests for someone to answer',
    );
    await click('[data-action="export-vitest"]');
    await click('[data-action="export-pack"]');
    expect(testId('export-skipped')).toBeNull();
    expect(saved.map((f) => f.name)).toEqual([
      'cart.spec.ts',
      'cart.mocks.ts',
      'cart.pack.json',
    ]);
    expect(saved[0].content).toContain('installOpenApiMocks(page, {');
    expect(saved[0].content).toContain(`await page.goto('/cart');`);
    expect(saved[1].content).toContain('mockEndpoint(CART_MOCK, {');
    expect(JSON.parse(saved[2].content).situations[0].rules).toHaveLength(2);
  });

  it('adds a rule from a cURL command', async () => {
    await open();
    await click('[data-testid="tab-rules"]');
    await click('[data-testid="add-curl"]');
    const input = testId('curl-input') as HTMLTextAreaElement;
    input.value = `curl 'https://api.shop.test/v1/orders?page=2' -H 'accept: application/json'`;
    input.dispatchEvent(new Event('input'));
    await render();
    await click('[data-action="add-curl"]');
    expect(last(shell.commands)).toEqual({
      type: 'register',
      endpoint: {
        key: 'GET api.shop.test/v1/orders',
        rule: {
          method: 'GET',
          baseUrl: 'https://api.shop.test',
          path: '/v1/orders',
        },
      },
    });
    expect(testId('curl-form')).toBeNull();

    await click('[data-testid="add-curl"]');
    const again = testId('curl-input') as HTMLTextAreaElement;
    again.value = 'wget https://x';
    again.dispatchEvent(new Event('input'));
    await render();
    await click('[data-action="add-curl"]');
    expect(testId('error')?.textContent).toContain(
      'This is not a cURL command',
    );
  });

  it('starts an answer from an operation of a spec, filled from its schema', async () => {
    const pets = specToPack({
      openapi: '3.0.3',
      info: { title: 'Pets', version: '1' },
      servers: [{ url: 'https://api.shop.test/v1' }],
      paths: {
        '/pets/{id}': {
          get: {
            operationId: 'getPet',
            summary: 'Find a pet',
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Pet' },
                  },
                },
              },
              404: { description: 'Not found' },
            },
          },
        },
        '/orders': {
          post: {
            operationId: 'addOrder',
            responses: {
              201: { description: 'made' },
              400: { description: 'bad' },
            },
          },
        },
      },
      components: {
        schemas: {
          Pet: {
            type: 'object',
            required: ['name'],
            properties: {
              id: { type: 'integer', example: 7 },
              name: { type: 'string' },
            },
          },
        },
      },
    });
    await open();
    shell.notify({
      type: 'packs',
      packs: packsState(ORIGIN, {
        packs: [pets],
        bases: {
          pets: { base: 'https://api.shop.test/v1', environment: 'spec' },
        },
      }),
    });
    await render();
    await click('[data-testid="tab-rules"]');
    await click('[data-testid="add-from-spec"]');
    const listed = () =>
      [
        ...el.querySelectorAll(
          '[data-testid="spec-operations"] [data-operation]',
        ),
      ].map((b) => b.getAttribute('data-operation'));
    expect(listed()).toEqual(['addOrder', 'getPet']);
    expect($('[data-operation="getPet"]')?.textContent).toContain('Find a pet');
    expect($('[data-operation="addOrder"]')?.textContent).toContain(
      'no response schema',
    );
    const filter = testId('spec-filter') as HTMLInputElement;
    filter.value = 'get pets';
    filter.dispatchEvent(new Event('input'));
    await render();
    expect(listed()).toEqual(['getPet']);

    await click('[data-operation="getPet"]');
    expect(last(shell.commands)).toEqual({
      type: 'register',
      endpoint: {
        key: 'GET_PET',
        rule: {
          method: 'GET',
          baseUrl: 'https://api.shop.test/v1',
          path: '/pets/{id}',
        },
      },
    });
    shell.setSnapshot({
      ...emptySnapshot(),
      rules: [
        {
          id: 'r9',
          key: 'GET_PET',
          source: 'tool',
          rule: {
            method: 'GET',
            baseUrl: 'https://api.shop.test/v1',
            path: '/pets/{id}',
          },
          overridden: false,
          dynamic: false,
          catchMode: false,
          state: {
            status: 'idle',
            value: undefined,
            error: undefined,
            progress: undefined,
            requestCount: 0,
          },
          held: [],
        },
      ] as unknown as RuntimeSnapshot['rules'],
    });
    await render();
    expect(testId('spec-operations')).toBeNull();
    expect(testId('rule-editor')?.getAttribute('data-key')).toBe('GET_PET');
    await click('[data-testid="rule-value-json"]');
    expect(JSON.parse(jsonText(testId('rule-value')) ?? '')).toEqual({
      id: 7,
      name: 'example',
    });
    expect(
      [...el.querySelectorAll('#rule-statuses option')].map((o) =>
        o.getAttribute('value'),
      ),
    ).toEqual(['200']);

    await click('[data-testid="rule-value-required"]');
    expect(JSON.parse(jsonText(testId('rule-value')) ?? '')).toEqual({
      name: '',
    });
    await click('[data-testid="rule-value-sample"]');
    await click('[data-action="respond"]');
    expect(last(shell.commands)).toEqual({
      type: 'set-behavior',
      key: 'GET_PET',
      behavior: { value: { id: 7, name: 'example' } },
    });
  });

  it('finds the schema of a request mocked from Traffic by its address', async () => {
    const pets = specToPack({
      openapi: '3.0.3',
      info: { title: 'Pets', version: '1' },
      servers: [{ url: 'https://api.shop.test/v1' }],
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    });
    await open({
      rules: [
        {
          id: 'r1',
          key: 'GET api.shop.test/v1/pets',
          source: 'tool',
          rule: {
            method: 'GET',
            baseUrl: 'https://api.shop.test',
            path: '/v1/pets',
          },
          behavior: { value: [1] },
          overridden: false,
          dynamic: false,
          catchMode: false,
          state: {
            status: 'idle',
            value: undefined,
            error: undefined,
            progress: undefined,
            requestCount: 1,
          },
          held: [],
        },
      ] as unknown as RuntimeSnapshot['rules'],
    });
    shell.notify({
      type: 'packs',
      packs: packsState(ORIGIN, {
        packs: [pets],
        bases: {
          pets: { base: 'https://api.shop.test/v1', environment: 'spec' },
        },
      }),
    });
    await render();
    await click('[data-testid="tab-rules"]');
    await click('li[data-key="GET api.shop.test/v1/pets"]');
    // The spec says strings: the number is marked, and the spec fills a list of strings.
    expect(testId('rule-value-problems')?.textContent).toContain('[0]');
    await click('[data-testid="rule-value-sample"]');
    expect(testId('rule-value-problems')).toBeNull();
  });

  describe('contract', () => {
    const CART_PACK: Pack = {
      pack: 1,
      id: 'cart',
      name: 'Cart',
      environments: { prod: { base: '/api' } },
      situations: [
        {
          id: 'cart:full',
          title: 'Full cart',
          rules: [
            {
              key: 'GET_CART',
              match: { method: 'GET', url: '{base}/cart' },
              action: { value: { items: [{ sku: 'a', qty: 1 }] } },
              operation: { operationId: 'getCart' },
            },
          ],
        },
        {
          id: 'cart:broken',
          title: 'Broken cart',
          rules: [
            {
              key: 'GET_CART',
              match: { method: 'GET', url: '{base}/cart' },
              action: { value: { items: 'none' } },
              operation: { operationId: 'getCart' },
            },
          ],
        },
      ],
      operations: {
        getCart: {
          responses: {
            '200': {
              type: 'object',
              required: ['items'],
              properties: {
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['sku', 'qty'],
                    properties: {
                      sku: { type: 'string' },
                      qty: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    const openWithPack = async (entries: TrafficEntry[]): Promise<void> => {
      await open({ traffic: entries });
      shell.notify({
        type: 'packs',
        packs: packsState(ORIGIN, {
          packs: [CART_PACK],
          bases: { cart: { base: '/api', environment: 'prod' } },
        }),
      });
      await render();
    };

    it('marks real answers that do not fit the spec, says where, and diffs them with the mock', async () => {
      await openWithPack([
        traffic({
          id: 't-1',
          response: {
            contentType: 'application/json',
            value: { items: [{ sku: 'a', qty: 1 }] },
          },
        }),
        traffic({
          id: 't-2',
          response: {
            contentType: 'application/json',
            value: { items: [{ sku: 'b', qty: '2', note: 'x' }] },
          },
        }),
      ]);
      expect($('[data-traffic-id="t-1"] [data-field="drift"]')).toBeNull();
      expect($('[data-traffic-id="t-2"] [data-field="drift"]')).not.toBeNull();

      await click('.row[data-traffic-id="t-2"]');
      const drift = testId('drift');
      expect(drift?.getAttribute('data-fits')).toBe('false');
      expect(drift?.querySelector('[data-path="items[0].qty"]')).not.toBeNull();
      const diff = testId('mock-diff');
      expect(diff?.textContent).toContain('Full cart');
      expect(
        diff?.querySelector('[data-kind="type"][data-path="items[0].qty"]'),
      ).not.toBeNull();
      expect(
        diff?.querySelector('[data-kind="extra"][data-path="items[0].note"]'),
      ).not.toBeNull();

      await click('.row[data-traffic-id="t-1"]');
      expect(testId('drift')?.getAttribute('data-fits')).toBe('true');
    });

    it('sums it up per operation, with the situations that went stale', async () => {
      await openWithPack([
        traffic({
          id: 't-1',
          response: { contentType: 'application/json', value: { items: [] } },
        }),
        traffic({
          id: 't-2',
          response: { contentType: 'application/json', value: {} },
        }),
      ]);
      expect(testId('tab-contract')?.textContent).toContain('2'); // 1 drifted + 1 stale situation
      await click('[data-testid="tab-contract"]');
      const op = $(
        '[data-testid="contract-operation"][data-operation="getCart"]',
      );
      expect(op?.textContent).toContain('2 checked, 1 not as the spec says');
      expect(op?.querySelector('[data-path=""]')).not.toBeNull();
      expect(
        $('[data-testid="stale-answer"][data-situation="cart:broken"]'),
      ).not.toBeNull();
    });
  });
});
