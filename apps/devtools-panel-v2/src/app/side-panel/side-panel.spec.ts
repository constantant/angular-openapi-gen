import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { SidePanel } from './side-panel';
import {
  SHOP_PACK,
  fakeShell,
  last,
  packsState,
  site,
  type FakeShell,
} from '../../testing/fakes';
import type { PacksState } from '@angular-openapi-gen/devtools-core';

describe('SidePanel', () => {
  const ORIGIN = 'https://shop.test';
  let shell: FakeShell;
  let fixture: ComponentFixture<SidePanel>;
  let el: HTMLElement;

  const flush = () => new Promise((resolve) => setTimeout(resolve));
  const $ = <T extends Element = HTMLElement>(selector: string) =>
    el.querySelector<T>(selector);
  const testId = (id: string) => $(`[data-testid="${id}"]`);
  const render = async (): Promise<void> => {
    await flush();
    await fixture.whenStable();
  };

  /** The panel for a site that is on, with `packs` from the service worker. */
  const open = async (packs?: Partial<PacksState>): Promise<void> => {
    shell = fakeShell(`${ORIGIN}/cart`);
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [SidePanel],
      providers: shell.providers,
    });
    fixture = TestBed.createComponent(SidePanel);
    el = fixture.nativeElement;
    await render();
    shell.notify({ type: 'site', site: site(ORIGIN, true) });
    shell.notify({ type: 'page-attached' });
    if (packs)
      shell.notify({ type: 'packs', packs: packsState(ORIGIN, packs) });
    await render();
  };

  it('offers the demo pack while the site has none, and adds it', async () => {
    await open({ packs: [] });
    const demo = { pack: 1, id: 'petstore', name: 'Petstore', situations: [] };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(demo)));
    try {
      testId('add-demo')?.click();
      await render();
      expect(fetchSpy).toHaveBeenCalledWith('../demo/petstore.pack.json');
      expect(last(shell.requests)).toEqual({
        type: 'add-pack',
        origin: ORIGIN,
        pack: demo,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('offers to allow a site that is off', async () => {
    shell = fakeShell(`${ORIGIN}/cart`);
    TestBed.configureTestingModule({
      imports: [SidePanel],
      providers: shell.providers,
    });
    fixture = TestBed.createComponent(SidePanel);
    el = fixture.nativeElement;
    await render();
    shell.notify({ type: 'site', site: site(ORIGIN, false) });
    await render();
    expect(testId('site-off')?.textContent).toContain(
      `Allow API Mocks on ${ORIGIN}`,
    );
    testId('allow-site')?.click();
    await render();
    expect(shell.hostRequests).toEqual(['https://shop.test/*']);
    expect(last(shell.requests)).toEqual({
      type: 'enable-site',
      origin: ORIGIN,
    });
  });

  it('asks for a pack when there is none', async () => {
    await open({ packs: [], bases: {} });
    expect(testId('packs-empty')).not.toBeNull();
    expect(testId('pack-url')).not.toBeNull();
    expect(testId('mocked')?.textContent).toBe(
      'Nothing is mocked: the site uses its real API.',
    );
    expect(testId('all-off')?.hasAttribute('disabled')).toBe(true);
  });

  it('takes an OpenAPI spec in YAML for a pack', async () => {
    await open({ packs: [], bases: {} });
    const input = testId('pack-file') as HTMLInputElement;
    const yaml = [
      'openapi: 3.0.3',
      'info: { title: Pets API, version: "1" }',
      'servers: [{ url: "https://api.shop.test/v1" }]',
      'paths:',
      '  /pets:',
      '    get:',
      '      operationId: listPets',
      '      responses:',
      '        "200":',
      '          description: ok',
      '          content:',
      '            application/json:',
      '              schema: { type: array, items: { type: string } }',
    ].join('\n');
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File([yaml], 'openapi.yaml', { type: 'application/yaml' })],
    });
    input.dispatchEvent(new Event('change'));
    await render();
    await render();
    const request = last(shell.requests) as {
      type: string;
      pack: { id: string; situations: Array<{ id: string }> };
    };
    expect(request.type).toBe('add-pack');
    expect(request.pack.id).toBe('pets-api');
    expect(request.pack.situations.map((s) => s.id)).toEqual([
      'listPets:example',
      'listPets:empty',
      'listPets:slow',
      'api:unreachable',
      'api:500',
    ]);

    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [
        new File(
          ['openapi: 3.0.3\ninfo: { title: x }\npaths: {}'],
          'empty.yaml',
        ),
      ],
    });
    input.dispatchEvent(new Event('change'));
    await render();
    await render();
    expect(testId('error')?.textContent).toContain('The spec has no paths');
  });

  it('shows the pack, where its API is, and its situations by group', async () => {
    await open({
      setup: { active: [{ packId: 'shop', situationId: 'cart:empty' }] },
    });
    expect(testId('pack-name')?.textContent).toBe('Shop API');
    expect(testId('pack-count')?.textContent?.trim()).toBe('1 of 3 on');
    expect(testId('mocked')?.textContent).toBe('Mocked: 1 situation');
    expect($('[data-field="base"] code')?.textContent).toBe(
      'https://api.shop.test/v1',
    );
    expect($('[data-field="base-source"]')?.textContent).toBe(
      'from the pack (prod)',
    );
    // The group with something on is open; the other is folded.
    expect($<HTMLDetailsElement>('details[data-group="Cart"]')?.open).toBe(
      true,
    );
    expect($<HTMLDetailsElement>('details[data-group="Payment"]')?.open).toBe(
      false,
    );
    expect($('details[data-group="Cart"] summary')?.textContent).toBe(
      'Cart (1 on)',
    );
    expect($<HTMLInputElement>('[data-situation="cart:empty"]')?.checked).toBe(
      true,
    );
    expect($<HTMLInputElement>('[data-situation="cart:500"]')?.checked).toBe(
      false,
    );
  });

  it('switches a situation, and turns everything off', async () => {
    await open({
      setup: { active: [{ packId: 'shop', situationId: 'cart:empty' }] },
    });
    $<HTMLInputElement>('[data-situation="cart:500"]')?.click();
    expect(last(shell.requests)).toEqual({
      type: 'set-situation',
      origin: ORIGIN,
      packId: 'shop',
      situationId: 'cart:500',
      enabled: true,
    });
    testId('all-off')?.click();
    expect(last(shell.requests)).toEqual({ type: 'all-off', origin: ORIGIN });
  });

  it('finds situations by words in their title or description', async () => {
    await open({});
    const search = testId('situation-filter') as HTMLInputElement;
    search.value = 'nothing in it';
    search.dispatchEvent(new Event('input'));
    await render();
    expect(el.querySelectorAll('[data-situation]')).toHaveLength(1);
    expect($('[data-situation="cart:empty"]')).not.toBeNull();
    search.value = 'zzz';
    search.dispatchEvent(new Event('input'));
    await render();
    expect(testId('no-match')).not.toBeNull();
  });

  it('says when the API address is not known, and takes one the page used', async () => {
    await open({ bases: { shop: undefined } });
    expect($('[data-field="base-unknown"]')).not.toBeNull();
    shell.observe([
      { method: 'GET', url: 'https://api.shop.test/v2/cart' },
      { method: 'POST', url: 'https://api.shop.test/v2/pay' },
    ]);
    await render();
    const suggestion = $<HTMLButtonElement>('[data-action="use-base"]');
    expect(suggestion?.textContent?.trim()).toBe(
      'Use https://api.shop.test/v2 (the page used it for 2 operations)',
    );
    suggestion?.click();
    expect(last(shell.requests)).toEqual({
      type: 'set-base',
      origin: ORIGIN,
      packId: 'shop',
      base: 'https://api.shop.test/v2',
    });
  });

  it('picks between packs, remembers the pick, and counts what is on in the others', async () => {
    const other = { ...SHOP_PACK, id: 'blog', name: 'Blog API' };
    await open({
      packs: [SHOP_PACK, other],
      setup: { active: [{ packId: 'shop', situationId: 'cart:empty' }] },
      bases: {},
    });
    const picker = testId('pack-picker') as HTMLSelectElement;
    expect(picker.value).toBe('shop'); // the one with something on
    picker.value = 'blog';
    picker.dispatchEvent(new Event('change'));
    await render();
    expect($('[data-pack]')?.getAttribute('data-pack')).toBe('blog');
    expect(testId('other-packs-on')?.textContent?.trim()).toBe(
      '1 more situation is on in another pack.',
    );
    expect(localStorage.getItem(`oarm-v2:picked-pack:${ORIGIN}`)).toBe('blog');
  });

  it('turns demo mode on', async () => {
    await open({});
    (testId('demo') as HTMLInputElement).click();
    expect(last(shell.requests)).toEqual({
      type: 'set-demo',
      origin: ORIGIN,
      enabled: true,
    });
  });

  it('lists what needs attention, and hints at a reload when the page is not connected', async () => {
    await open({
      problems: [
        '"Shop API" needs to know where the Shop API is on this site: set its base URL.',
      ],
    });
    expect(testId('problems')?.textContent).toContain('set its base URL');
    expect(testId('reload-hint')).toBeNull();
    shell.notify({ type: 'page-detached' });
    await render();
    expect(testId('reload-hint')?.textContent).toBe(
      'Reload the page to start mocking it.',
    );
  });

  it('says once that version 1 data was moved, until dismissed', async () => {
    await open({
      v1Migration: {
        at: 5,
        packs: ['v1-petstore', 'v1-scenarios'],
        skipped: ['ORPHAN: v1 did not know its address'],
      },
    });
    expect(testId('v1-migrated')?.textContent).toContain('2 packs');
    expect(testId('v1-migrated')?.textContent).toContain('ORPHAN');
    testId('v1-dismiss')?.click();
    await render();
    expect(testId('v1-migrated')).toBeNull();
    expect(localStorage.getItem('oarm-v2:v1-notice-dismissed')).toBe('5');
  });

  it('flags situations whose answers no longer fit their pack', async () => {
    await open({
      packs: [
        {
          ...SHOP_PACK,
          operations: {
            getCart: {
              responses: { '200': { type: 'object', required: ['items'] } },
            },
          },
          situations: SHOP_PACK.situations.map((s) =>
            s.id === 'cart:empty'
              ? {
                  ...s,
                  rules: s.rules.map((r) => ({
                    ...r,
                    action: { value: { lines: [] } },
                    operation: { operationId: 'getCart' },
                  })),
                }
              : s,
          ),
        },
      ],
    });
    expect(testId('stale-situations')?.textContent).toContain('1 situation');
    expect(testId('stale-situations')?.textContent).toContain('Empty cart');
    expect(testId('stale-more')).toBeNull();
  });

  it('names three stale situations and folds the rest, and keeps a long description to two lines', async () => {
    const stale = Array.from({ length: 5 }, (_, i) => ({
      id: `s${i}`,
      title: `Stale ${i}`,
      rules: [
        {
          match: { method: 'GET', url: '{base}/cart' },
          action: { value: { lines: [] } },
          operation: { operationId: 'getCart' },
        },
      ],
    }));
    await open({
      packs: [
        {
          ...SHOP_PACK,
          description: 'Long. '.repeat(200),
          operations: {
            getCart: {
              responses: { '200': { type: 'object', required: ['items'] } },
            },
          },
          situations: stale,
        },
      ],
    });
    const notice = testId('stale-situations');
    expect(notice?.querySelector('p')?.textContent).toContain(
      'Stale 0; Stale 1; Stale 2',
    );
    expect(notice?.querySelector('p')?.textContent).not.toContain('Stale 3');
    expect(testId('stale-more')?.querySelector('summary')?.textContent).toBe(
      'and 2 more',
    );
    expect(
      [...(testId('stale-more')?.querySelectorAll('li') ?? [])].map(
        (li) => li.textContent,
      ),
    ).toEqual(['Stale 3', 'Stale 4']);
    expect($('.description')?.getAttribute('title')).toContain('Long.');
  });
});
