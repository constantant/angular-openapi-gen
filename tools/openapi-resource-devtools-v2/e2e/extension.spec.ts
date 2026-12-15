import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXTENSION, startServer, type TestServer } from './support';

// The unpacked v2 extension in Chromium: the minimal panel, opened as a normal tab (panel.html?tabId=N), switches a
// site on and drives the runtime in its page through content script → service worker → panel. The e2e build grants
// 127.0.0.1 up front, so "Allow on this site" does not show the browser's prompt.
let server: TestServer;
let profile: string;
let context: BrowserContext;
let worker: Worker;
let site: Page;
let panel: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'manifest.json')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  profile = mkdtempSync(join(tmpdir(), 'oarm-v2-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', // the new headless mode, which supports extensions
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));

  site = await context.newPage();
  await site.goto(`${server.origin}/site`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${server.origin}/*`);
  panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html?tabId=${tabId}`);
});

test.afterAll(async () => {
  await context?.close();
  await server?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

const load = async (): Promise<void> => {
  await site.getByRole('button', { name: 'Load pets' }).click();
};
const rule = () => panel.getByTestId('rules').locator('li[data-key="GET /api/pets"]');

test('a site is off until it is allowed: nothing is injected', async () => {
  await expect(panel.getByTestId('site')).toHaveText(`${server.origin}: off`);
  await expect(panel.getByTestId('site-toggle')).toHaveText('Allow on this site');
  await expect(panel.getByTestId('status')).toContainText('no page connected');
  expect(await site.evaluate(() => '__oarmRuntime__' in window)).toBe(false);
});

test('allowing the site patches the open page, and the panel follows its runtime', async () => {
  await panel.getByTestId('site-toggle').click();
  await expect(panel.getByTestId('site')).toHaveText(`${server.origin}: on`);
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(panel.getByTestId('status')).not.toContainText('no page connected');

  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(panel.getByTestId('observed').locator(`li[data-url="${server.origin}/api/pets"]`)).toBeVisible();
});

test('a request can be mocked, failed as a network error, and held and answered from the panel', async () => {
  await panel.getByTestId('observed').locator(`li[data-url="${server.origin}/api/pets"]`).getByRole('button', { name: 'Mock this' }).click();
  await expect(rule()).toBeVisible();

  await panel.getByTestId('value').fill('["mocked"]');
  await rule().locator('[data-action="respond"]').click();
  await expect(rule().locator('[data-field="behavior"]')).toHaveText('value');
  const hits = server.realHits();
  await load();
  await expect(site.locator('#result')).toHaveText('200 ["mocked"]');

  await rule().locator('[data-action="network-error"]').click();
  await expect(rule().locator('[data-field="behavior"]')).toHaveText('networkError');
  await load();
  await expect(site.locator('#result')).toHaveText('failed: Failed to fetch');

  await rule().locator('[data-action="break"]').click();
  await expect(rule().locator('[data-field="behavior"]')).toHaveText('break');
  await load();
  const held = rule().locator('ul.held li');
  await expect(held).toHaveCount(1);
  await expect(site.locator('#result')).toHaveText('failed: Failed to fetch'); // still waiting
  await panel.getByTestId('value').fill('["answered"]');
  await held.locator('[data-action="answer"]').click();
  await expect(site.locator('#result')).toHaveText('200 ["answered"]');
  await expect(held).toHaveCount(0);
  expect(server.realHits()).toBe(hits);
});

test('after a reload the runtime is there from document start, and the panel starts over with it', async () => {
  const hits = server.realHits();
  await site.reload();
  // The page's first request, made while it loads, is already seen by the runtime.
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(panel.getByTestId('observed').locator(`li[data-url="${server.origin}/api/pets"]`)).toBeVisible();
  // Nothing is stored yet (packs come in phase 3): the new page starts without the mock.
  await expect(panel.getByTestId('rules').locator('li')).toHaveCount(0);
  expect(server.realHits()).toBe(hits + 1);
});

test('turning the site off stops the injection from the next page load', async () => {
  await panel.getByTestId('site-toggle').click();
  await expect(panel.getByTestId('site')).toHaveText(`${server.origin}: off`);
  await site.reload();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  expect(await site.evaluate(() => '__oarmRuntime__' in window)).toBe(false);
  await expect(panel.getByTestId('status')).toContainText('no page connected');
});
