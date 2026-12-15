import { TestBed } from '@angular/core/testing';
import { SITE_STORE } from './site-store';
import {
  fakeShell,
  last,
  packsState,
  site,
  type FakeShell,
} from '../testing/fakes';

describe('SITE_STORE', () => {
  let shell: FakeShell;
  const flush = () => new Promise((resolve) => setTimeout(resolve));

  const setUp = async (tabUrl?: string | null) => {
    shell = fakeShell(tabUrl);
    TestBed.configureTestingModule({ providers: shell.providers });
    const store = TestBed.inject(SITE_STORE);
    await flush();
    return store;
  };

  it('finds the tab’s site and asks how it stands', async () => {
    const store = await setUp('https://shop.test/cart?id=1');
    expect(store.origin()).toBe('https://shop.test');
    expect(store.phase()).toBe('looking');
    expect(shell.requests).toEqual([
      { type: 'get-site', origin: 'https://shop.test' },
      { type: 'get-packs', origin: 'https://shop.test' },
    ]);
    shell.notify({ type: 'site', site: site('https://shop.test', false) });
    expect(store.phase()).toBe('off');
    shell.notify({ type: 'site', site: site('https://shop.test', true) });
    expect(store.phase()).toBe('on');
  });

  it('says when it cannot see the tab, or cannot run on it', async () => {
    expect((await setUp(null)).phase()).toBe('no-access');
    TestBed.resetTestingModule();
    expect((await setUp('chrome://settings')).phase()).toBe('cannot-run');
    expect(shell.requests).toEqual([]);
  });

  it('ignores what the service worker says about other sites', async () => {
    const store = await setUp();
    shell.notify({ type: 'site', site: site('https://other.test', true) });
    shell.notify({ type: 'packs', packs: packsState('https://other.test') });
    expect(store.site()).toBeUndefined();
    expect(store.packs()).toBeUndefined();
  });

  it('starts over when the tab goes to another site, and not for a page of the same one', async () => {
    const store = await setUp();
    shell.notify({ type: 'packs', packs: packsState('https://shop.test') });
    shell.navigate('https://shop.test/checkout');
    await flush();
    expect(store.packs()).toBeDefined();
    expect(shell.requests).toHaveLength(2);

    shell.navigate('https://blog.test/');
    await flush();
    expect(store.origin()).toBe('https://blog.test');
    expect(store.packs()).toBeUndefined();
    expect(shell.requests.slice(2)).toEqual([
      { type: 'get-site', origin: 'https://blog.test' },
      { type: 'get-packs', origin: 'https://blog.test' },
    ]);
  });

  it('asks the browser for the site before turning it on', async () => {
    const store = await setUp();
    shell.notify({ type: 'site', site: site('https://shop.test', false) });
    await store.allowSite();
    expect(shell.hostRequests).toEqual(['https://shop.test/*']);
    expect(last(shell.requests)).toEqual({
      type: 'enable-site',
      origin: 'https://shop.test',
    });
  });

  it('says so when the browser does not allow the site', async () => {
    const store = await setUp();
    shell.notify({ type: 'site', site: site('https://shop.test', false) });
    shell.grant = false;
    await store.allowSite();
    expect(store.error()).toBe(
      'The browser did not allow https://shop.test/*.',
    );
    expect(shell.requests.some((r) => r.type === 'enable-site')).toBe(false);
  });

  it('sends changes for the current site, and clears the last error', async () => {
    const store = await setUp();
    shell.notify({ type: 'error', message: 'nope' });
    expect(store.error()).toBe('nope');
    store.setSituation('shop', 'cart:empty', true);
    store.setBase('shop', 'https://staging.shop.test/v1');
    store.setDemo(true);
    store.allOff();
    expect(store.error()).toBe('');
    expect(shell.requests.slice(2)).toEqual([
      {
        type: 'set-situation',
        origin: 'https://shop.test',
        packId: 'shop',
        situationId: 'cart:empty',
        enabled: true,
      },
      {
        type: 'set-base',
        origin: 'https://shop.test',
        packId: 'shop',
        base: 'https://staging.shop.test/v1',
      },
      { type: 'set-demo', origin: 'https://shop.test', enabled: true },
      { type: 'all-off', origin: 'https://shop.test' },
    ]);
  });

  it('follows the page connection and the requests it makes', async () => {
    const store = await setUp();
    expect(store.pageConnected()).toBe(false);
    shell.notify({ type: 'page-attached' });
    expect(store.pageConnected()).toBe(true);
    shell.observe([{ method: 'GET', url: 'https://api.shop.test/v1/cart' }]);
    expect(store.observed()).toEqual([
      { method: 'GET', url: 'https://api.shop.test/v1/cart' },
    ]);
    shell.notify({ type: 'page-detached' });
    expect(store.pageConnected()).toBe(false);
  });
});
