import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  REDACTED,
  REPLAY_PACK_ID,
  parseReplay,
  type Replay,
} from '@angular-openapi-gen/devtools-core';
import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { SAVE_FILE } from '../save-file';
import { SidePanel } from './side-panel';
import {
  SHOP_PACK,
  emptySnapshot,
  fakeShell,
  last,
  packsState,
  site,
  type FakeShell,
} from '../../testing/fakes';

describe('report and replay (side panel)', () => {
  const ORIGIN = 'https://shop.test';
  let shell: FakeShell;
  let fixture: ComponentFixture<SidePanel>;
  let el: HTMLElement;
  let saved: Array<{ name: string; content: string; type: string }>;

  const render = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    }
  };
  const testId = <T extends Element = HTMLElement>(id: string) =>
    el.querySelector<T>(`[data-testid="${id}"]`);
  const click = async (id: string): Promise<void> => {
    testId(id)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await render();
  };
  const type = async (id: string, value: string): Promise<void> => {
    const field = testId<HTMLInputElement>(id);
    if (!field) throw new Error(`no ${id}`);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await render();
  };

  const login: TrafficEntry = {
    id: 't-1',
    ts: 1,
    method: 'POST',
    url: 'https://api.shop.test/v1/login',
    outcome: 'real',
    status: 200,
    request: {
      headers: {
        authorization: 'Bearer abc.def.ghi',
        'content-type': 'application/json',
      },
      body: { email: 'jane@example.com', password: 'hunter2' },
    },
    response: {
      contentType: 'application/json',
      value: { token: 'secret-token' },
    },
  };
  const cart: TrafficEntry = {
    id: 't-2',
    ts: 2,
    method: 'GET',
    url: 'https://api.shop.test/v1/cart',
    outcome: 'mocked',
    status: 200,
    request: { headers: {} },
    response: { value: { items: [] } },
  };

  beforeEach(async () => {
    shell = fakeShell(`${ORIGIN}/cart?x=1`);
    saved = [];
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [SidePanel],
      providers: [
        ...shell.providers,
        {
          provide: SAVE_FILE,
          useValue: (name: string, content: string, type: string) =>
            saved.push({ name, content, type }),
        },
      ],
    });
    fixture = TestBed.createComponent(SidePanel);
    el = fixture.nativeElement;
    await render();
    shell.notify({ type: 'site', site: site(ORIGIN, true) });
    shell.notify({ type: 'page-attached' });
    shell.notify({
      type: 'packs',
      packs: packsState(ORIGIN, {
        setup: { active: [{ packId: 'shop', situationId: 'cart:empty' }] },
      }),
    });
    shell.setSnapshot({ ...emptySnapshot(), traffic: [login, cart] });
    shell.pageErrors = [
      {
        ts: 3,
        kind: 'console.error',
        message: 'Checkout failed for jane@example.com',
      },
    ];
    shell.tabTitle = 'Cart · Shop';
    await render();
  });

  it('shows what a report holds and what is taken out, and saves a replay without secrets', async () => {
    await click('report-open');
    expect(testId<HTMLInputElement>('report-title')?.value).toBe('Cart · Shop');
    expect(testId('report-summary')?.textContent?.trim()).toBe(
      '2 requests, 1 page error, 1 situation on',
    );
    const redacted = [
      ...(testId('report-redactions')?.querySelectorAll('li') ?? []),
    ].map((li) => li.getAttribute('data-redacted'));
    expect(redacted).toEqual(
      expect.arrayContaining(['authorization', 'email', 'password', 'token']),
    );
    // No screenshot: the panel was not opened from the page's tab.
    expect(testId('report-no-screenshot')).not.toBeNull();

    await type('report-title', 'Empty cart after login');
    await type('report-note', 'Logged in, the cart is empty');
    await click('report-save');
    expect(saved.map((f) => f.name)).toEqual([
      'empty-cart-after-login.oarm-replay.json',
    ]);
    expect(testId('report-saved')?.textContent).toContain(
      'Saved empty-cart-after-login.oarm-replay.json.',
    );
    const replay = parseReplay(JSON.parse(saved[0].content));
    expect(replay).toMatchObject({
      title: 'Empty cart after login',
      note: 'Logged in, the cart is empty',
      page: { url: `${ORIGIN}/cart?x=1`, title: 'Cart · Shop' },
      setup: { active: [{ packId: 'shop', situationId: 'cart:empty' }] },
      bases: { shop: 'https://api.shop.test/v1' },
    });
    expect(replay.packs.map((p) => p.id)).toEqual(['shop']);
    expect(replay.traffic[0].request.headers['authorization']).toBe(REDACTED);
    expect(saved[0].content).not.toMatch(/hunter2|secret-token|jane@example/);
  });

  it('saves a HAR file and a Markdown summary too, and includes a screenshot only when asked', async () => {
    shell.screenshot = 'data:image/png;base64,AAAA';
    await click('report-open');
    await click('report-har');
    await click('report-markdown');
    expect(saved.map((f) => f.name)).toEqual(['cart-shop.har', 'cart-shop.md']);
    expect(JSON.parse(saved[0].content).log.entries).toHaveLength(2);
    expect(saved[1].content).toContain('- Mocked: Empty cart');
    expect(el.querySelector('img.shot')).not.toBeNull();
    const box = testId<HTMLInputElement>('report-screenshot');
    if (!box) throw new Error('no screenshot box');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    await render();
    await click('report-save');
    expect(
      (JSON.parse(last(saved)?.content ?? '{}') as Replay).screenshot,
    ).toBeUndefined();
  });

  it('opens a replay file on the site, shows the replay pack and offers the reported page', async () => {
    await click('report-open');
    await click('report-save');
    const file = new File([saved[0].content], 'cart.oarm-replay.json', {
      type: 'application/json',
    });
    shell.navigate(`${ORIGIN}/`);
    const input = testId<HTMLInputElement>('replay-file');
    if (!input) throw new Error('no replay input');
    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });
    input.dispatchEvent(new Event('change'));
    await render();
    expect(last(shell.requests)).toMatchObject({
      type: 'open-replay',
      origin: ORIGIN,
      replay: { replay: 1, title: 'Cart · Shop' },
    });
    expect(testId('replay-opened')?.textContent).toContain(
      'Showing the replay “Cart · Shop”.',
    );
    expect(localStorage.getItem(`oarm-v2:picked-pack:${ORIGIN}`)).toBe(
      REPLAY_PACK_ID,
    );
    await click('replay-goto');
    expect(shell.navigations).toEqual([`${ORIGIN}/cart?x=1`]);
  });

  it('opens a HAR file, and says why a file cannot be opened', async () => {
    const input = testId<HTMLInputElement>('replay-file');
    if (!input) throw new Error('no replay input');
    const load = async (name: string, content: string): Promise<void> => {
      Object.defineProperty(input, 'files', {
        value: [new File([content], name)],
        configurable: true,
      });
      input.dispatchEvent(new Event('change'));
      await render();
    };
    await load(
      'checkout.har',
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                method: 'GET',
                url: 'https://api.shop.test/v1/cart',
                headers: [],
              },
              response: {
                status: 200,
                content: {
                  mimeType: 'application/json',
                  text: '{"items":[1]}',
                },
              },
            },
          ],
        },
      }),
    );
    expect(last(shell.requests)).toMatchObject({
      type: 'open-replay',
      replay: {
        title: 'checkout',
        traffic: [
          {
            url: 'https://api.shop.test/v1/cart',
            response: { value: { items: [1] } },
          },
        ],
      },
    });
    await load('pack.json', JSON.stringify(SHOP_PACK));
    expect(testId('error')?.textContent).toContain(
      'This file cannot be opened: This is not a replay file ("replay" is missing).',
    );
  });
});
