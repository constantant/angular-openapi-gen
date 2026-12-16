import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// The DevTools panel of the unpacked v2 extension (the panels app at app/app.html?surface=devtools, opened as a
// normal tab with &tabId=N, as DevTools shows it for the inspected tab): allow the site, see every request in Traffic,
// "Mock this", change the answer in Rules, break on a request and answer it, add a breakpoint for a URL pattern. The
// e2e build grants 127.0.0.1 up front, so "Allow on this site" does not show the browser's prompt.
let server: TestServer;
let ext: LoadedExtension;
let site: Page;
let panel: Page;
let host: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'app/app.html')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  host = new URL(server.origin).host;
  ext = await launchExtension();
  site = await ext.context.newPage();
  await site.goto(`${server.origin}/site`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  const tabId = await tabIdOf(ext.worker, `${server.origin}/*`);
  panel = await ext.context.newPage();
  await panel.goto(`${ext.base}/app/app.html?surface=devtools&tabId=${tabId}`);
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

const load = async (): Promise<void> => {
  await site.locator('#result').evaluate((el) => (el.textContent = ''));
  await site.getByRole('button', { name: 'Load pets' }).click();
};
const rows = () => panel.getByTestId('traffic').locator('[data-traffic-id]');
const lastRow = () => rows().last();
const inspector = () => panel.getByTestId('inspector');
const rule = (key: string) => panel.getByTestId('rules').locator(`li[data-key="${key}"]`);
const editor = () => panel.getByTestId('rule-editor');
const petsKey = () => `GET ${host}/api/pets`;

test('a site is off until it is allowed: nothing is injected', async () => {
  await expect(panel.getByTestId('site')).toHaveAttribute('data-enabled', 'false');
  await expect(panel.getByTestId('site-toggle')).toHaveText('Allow on this site');
  await expect(panel.getByTestId('status')).toHaveText('No page connected');
  expect(await site.evaluate(() => '__oarmRuntime__' in window)).toBe(false);
});

test('allowing the site patches the open page; Traffic shows what the real API answered', async () => {
  await panel.getByTestId('site-toggle').click();
  await expect(panel.getByTestId('site')).toHaveAttribute('data-enabled', 'true');
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(panel.getByTestId('status')).toHaveText('Connected to the page');

  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(lastRow()).toHaveAttribute('data-outcome', 'real');
  await expect(lastRow()).toContainText('/api/pets');
  await lastRow().click();
  await expect(inspector().locator('[data-field="status"]')).toHaveText('Status 200');
  await expect(inspector().locator('[data-field="response-body"]')).toHaveText('[\n  "real"\n]');

  // Sized like a DevTools pane docked to the side: the list takes the height left, the URL keeps room next to the
  // inspector, and nothing makes the whole panel scroll.
  const size = panel.viewportSize();
  await panel.setViewportSize({ width: 560, height: 700 });
  const box = await panel.getByTestId('traffic').boundingBox();
  expect(box?.height).toBeGreaterThan(450);
  expect((await lastRow().locator('.url').boundingBox())?.width).toBeGreaterThan(80);
  expect(await panel.evaluate(() => (document.scrollingElement?.scrollHeight ?? 0) - innerHeight)).toBe(0);
  if (size) await panel.setViewportSize(size);
});

test('"Mock this" answers like the real API did, from now on; Rules changes the answer', async () => {
  const hits = server.realHits();
  await inspector().locator('[data-action="mock-this"]').click();
  // The panel shows the new rule.
  await expect(panel.getByTestId('tab-rules')).toHaveAttribute('aria-selected', 'true');
  await expect(editor()).toHaveAttribute('data-key', petsKey());
  await expect(rule(petsKey()).locator('[data-field="behavior"]')).toHaveText('Responds 200');
  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  expect(server.realHits()).toBe(hits); // the same answer, from the mock

  // The editor starts as a form made from the data; switch to JSON (the panel remembers it).
  await expect(panel.getByTestId('rule-value-fields')).toBeVisible();
  await panel.getByTestId('rule-value-json').click();
  // JSON is edited in CodeMirror, loaded on first use.
  await expect(panel.getByTestId('rule-value')).toHaveClass(/cm-content/);
  await panel.getByTestId('rule-value').fill('["mocked"]');
  await panel.getByTestId('rule-status').fill('203');
  await editor().locator('[data-action="respond"]').click();
  await expect(rule(petsKey()).locator('[data-field="behavior"]')).toHaveText('Responds 203');
  await load();
  await expect(site.locator('#result')).toHaveText('203 ["mocked"]');

  await panel.getByTestId('rule-value').fill('{ nope');
  await editor().locator('[data-action="respond"]').click();
  await expect(editor().getByRole('alert')).toContainText('That is not JSON');
  // Marked where the text stops being JSON; Format waits until it is JSON again.
  await expect(editor().locator('.cm-lintRange-error')).toHaveText('n');
  await expect(editor().getByTestId('rule-value-format')).toBeDisabled();
  await panel.getByTestId('rule-value').fill('[1,2]');
  await editor().getByTestId('rule-value-format').click();
  await expect(editor().locator('.cm-line')).toHaveText(['[', '  1,', '  2', ']']);

  await editor().locator('[data-action="network-error"]').click();
  await expect(rule(petsKey()).locator('[data-field="behavior"]')).toHaveText('Network error');
  await load();
  await expect(site.locator('#result')).toHaveText('failed: Failed to fetch');

  await panel.getByTestId('tab-traffic').click();
  await expect(lastRow()).toHaveAttribute('data-outcome', 'network-error');
  expect(server.realHits()).toBe(hits);
});

test('"Break" holds the next request until it is answered: respond, continue to the server, or drop', async () => {
  await lastRow().click();
  await inspector().locator('[data-action="break"]').click();
  await expect(rule(petsKey()).locator('[data-field="behavior"]')).toHaveText('Breaks');
  await panel.getByTestId('tab-traffic').click();

  await load();
  await expect(panel.getByTestId('held-banner')).toHaveText('1 request is waiting for you');
  await expect(lastRow()).toHaveAttribute('data-outcome', 'held');
  await lastRow().click();
  await expect(panel.getByTestId('held-editor')).toBeVisible();
  await expect(site.locator('#result')).toHaveText(''); // still waiting
  await panel.getByTestId('held-body').fill('["answered"]');
  await panel.getByTestId('held-status').fill('201');
  await panel.getByTestId('held-editor').locator('[data-action="respond"]').click();
  await expect(site.locator('#result')).toHaveText('201 ["answered"]');
  await expect(panel.getByTestId('held-banner')).toBeHidden();
  await expect(inspector()).toHaveAttribute('data-traffic-id', /t-\d+/);
  await expect(inspector().locator('.badge')).toHaveText('Mocked');

  const hits = server.realHits();
  await load();
  await expect(lastRow()).toHaveAttribute('data-outcome', 'held');
  await lastRow().click();
  await panel.getByTestId('held-editor').locator('[data-action="continue"]').click();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(lastRow()).toHaveAttribute('data-outcome', 'real');
  expect(server.realHits()).toBe(hits + 1);

  await load();
  await lastRow().click();
  await panel.getByTestId('held-editor').locator('[data-action="drop"]').click();
  await expect(site.locator('#result')).toHaveText('failed: Failed to fetch');
});

test('a breakpoint for a URL pattern holds every matching request', async () => {
  await panel.getByTestId('tab-rules').click();
  // The pets rule goes back to the real API, and is removed.
  await rule(petsKey()).click();
  await editor().locator('[data-action="remove"]').click();
  await expect(rule(petsKey())).toHaveCount(0);

  await panel.getByTestId('add-breakpoint').click();
  await panel.getByTestId('break-url').fill(`${server.origin}/api/*`);
  await panel.getByTestId('breakpoint-form').locator('[data-action="add-breakpoint"]').click();
  const key = `ANY ${host}/api/*`;
  await expect(rule(key).locator('[data-field="behavior"]')).toHaveText('Breaks');

  await load();
  await expect(rule(key).locator('[data-field="held"]')).toHaveText('1 waiting');
  await panel.getByTestId('held-banner').click();
  await expect(panel.getByTestId('tab-traffic')).toHaveAttribute('aria-selected', 'true');
  await lastRow().click();
  await panel.getByTestId('held-body').fill('{"message":"down"}');
  await panel.getByTestId('held-status').fill('503');
  await panel.getByTestId('held-editor').locator('[data-action="fail-held"]').click();
  await expect(site.locator('#result')).toHaveText('503 {"message":"down"}');

  await panel.getByTestId('tab-rules').click();
  await rule(key).click();
  await editor().locator('[data-action="remove"]').click();
  await expect(panel.getByTestId('rules-empty')).toBeVisible();
});

test('the Situations tab is the side panel', async () => {
  await panel.getByTestId('tab-situations').click();
  await expect(panel.getByTestId('packs-empty')).toBeVisible();
  await expect(panel.getByTestId('origin')).toHaveCount(0); // its header is the DevTools panel's

  // A long pack scrolls inside the tab: the page itself never scrolls, so the tabs stay at the top and the tab
  // fills the panel to the bottom (its hidden labels used to make the page taller than the panel).
  await panel.getByTestId('pack-url').fill(`${server.origin}/packs/petstore.json`);
  await panel.getByTestId('pack-load').click();
  const pack = panel.locator('section[data-pack="petstore"]');
  await expect(pack).toBeVisible();
  for (const group of await pack.locator('details[data-group]').all())
    await group.evaluate((details) => ((details as HTMLDetailsElement).open = true));
  await panel.getByTestId('gallery-next').click();
  await panel.getByTestId('gallery-next').click();
  expect(await panel.evaluate(() => (document.scrollingElement?.scrollHeight ?? 0) - innerHeight)).toBe(0);
  expect((await panel.getByTestId('tab-situations').boundingBox())?.y).toBeLessThan(80);
  const tab = await panel.locator('main[role="tabpanel"]').boundingBox();
  expect((tab?.y ?? 0) + (tab?.height ?? 0)).toBeGreaterThan((panel.viewportSize()?.height ?? 0) - 20);
  await panel.getByTestId('gallery-stop').click();
  await pack.locator('[data-action="remove-pack"]').click();
  await expect(panel.getByTestId('packs-empty')).toBeVisible();
});

test('after a reload the runtime is there from document start, and the panel starts over with it', async () => {
  await panel.getByTestId('tab-traffic').click();
  const hits = server.realHits();
  await site.reload();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  // The new page's own first request, made while it loaded.
  await expect(rows()).toHaveCount(1);
  await expect(lastRow()).toHaveAttribute('data-outcome', 'real');
  await expect(panel.getByTestId('tab-rules')).toContainText('0');
  expect(server.realHits()).toBe(hits + 1);
});

test('the filter and Clear', async () => {
  await load();
  await expect(rows()).toHaveCount(2);
  await panel.getByTestId('traffic-outcome').selectOption('mocked');
  await expect(panel.getByTestId('traffic-empty')).toHaveText('No request matches.');
  await panel.getByTestId('traffic-outcome').selectOption('all');
  await panel.getByTestId('traffic-clear').click();
  await expect(panel.getByTestId('traffic-empty')).toBeVisible();
  await load();
  await expect(rows()).toHaveCount(1);
});

test('turning the site off stops the injection from the next page load', async () => {
  await panel.getByTestId('site-toggle').click();
  await expect(panel.getByTestId('site')).toHaveAttribute('data-enabled', 'false');
  await site.reload();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  expect(await site.evaluate(() => '__oarmRuntime__' in window)).toBe(false);
  await expect(panel.getByTestId('status')).toHaveText('No page connected');
});
