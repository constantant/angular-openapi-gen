import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, PETSTORE_PACK, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// Packs and situations in the unpacked extension: the generated Petstore starter pack is loaded into the panel, a
// tester switches situations on, the page shows "Mocked", the toolbar icon counts them, they apply from the first
// request of every load, and "All off" on the page ends it. The fixture page talks to /api/v3 like the spec says.
let server: TestServer;
let ext: LoadedExtension;
let site: Page;
let panel: Page;
let tabId: number;
const packSituations = (): number => JSON.parse(readFileSync(PETSTORE_PACK, 'utf8')).situations.length;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'manifest.json')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  ext = await launchExtension();
  site = await ext.context.newPage();
  await site.goto(`${server.origin}/petstore`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  tabId = await tabIdOf(ext.worker, `${server.origin}/*`);
  panel = await ext.context.newPage();
  await panel.goto(`${ext.base}/panel.html?tabId=${tabId}`);
  await panel.getByTestId('site-toggle').click();
  await expect(panel.getByTestId('site')).toHaveText(`${server.origin}: on`);
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

const pack = () => panel.locator('article[data-pack="petstore"]');
const situation = (id: string) => pack().locator(`input[data-situation="${id}"]`);
const indicator = () => site.locator('oarm-mocked-indicator');
const badge = () => ext.worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
const load = async (): Promise<void> => {
  await site.locator('#result').evaluate((el) => (el.textContent = ''));
  await site.getByRole('button', { name: 'Load pets' }).click();
};

test('a pack loads from a URL and finds the API from its environment', async () => {
  await expect(panel.getByTestId('packs-empty')).toBeVisible();
  await panel.getByTestId('pack-url').fill(`${server.origin}/packs/petstore.json`);
  await panel.getByTestId('pack-load').click();
  await expect(pack()).toBeVisible();
  await expect(panel.getByTestId('packs-empty')).toBeHidden();
  await expect(pack().locator('header .pill')).toHaveText(`0 of ${packSituations()} on`);
  // The spec's server, /api/v3, is the pack's fallback environment.
  await expect(pack().locator('[data-field="base-source"]')).toHaveText('/api/v3 (from "spec")');
  await expect(indicator()).toBeHidden();
});

test('a situation answers the page, shows on the page and on the toolbar icon', async () => {
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await situation('findPetsByStatus:empty').check();
  await expect(pack().locator('header .pill')).toHaveText(`1 of ${packSituations()} on`);
  await expect(indicator().locator('.label')).toHaveText('Mocked: 1 situation');
  await expect.poll(badge).toBe('1');

  const hits = server.realHits();
  await load();
  await expect(site.locator('#result')).toHaveText('200 []');
  // Another situation on the same endpoint: the one switched on last wins.
  await situation('findPetsByStatus:400').check();
  await expect(indicator().locator('.label')).toHaveText('Mocked: 2 situations');
  await load();
  await expect(site.locator('#result')).toHaveText('400 {"message":"Invalid status value"}');
  expect(server.realHits()).toBe(hits);
});

test('situations apply from the first request of the next load', async () => {
  const hits = server.realHits();
  await site.reload();
  // The page requests on load; the runtime held it until the situations arrived.
  await expect(site.locator('#result')).toHaveText('400 {"message":"Invalid status value"}');
  await expect(indicator().locator('.label')).toHaveText('Mocked: 2 situations');
  await expect.poll(badge).toBe('2');
  expect(server.realHits()).toBe(hits);
  // Other endpoints of the API still reach it.
  await site.getByRole('button', { name: 'Load inventory' }).click();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
});

test('a base URL set by hand moves the situations; a suggestion from the traffic moves them back', async () => {
  await pack().getByTestId('base').fill(`${server.origin}/elsewhere/v3`);
  await pack().locator('[data-action="set-base"]').click();
  await expect(pack().locator('[data-field="base-source"]')).toHaveText(`${server.origin}/elsewhere/v3 (set by hand)`);
  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]'); // the page's API is not there

  // The page's own requests point at /api/v3: offered as a suggestion.
  const suggestion = pack().locator('[data-action="use-base"]', { hasText: `${server.origin}/api/v3` });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  await expect(pack().locator('[data-field="base-source"]')).toHaveText(`${server.origin}/api/v3 (set by hand)`);
  await load();
  await expect(site.locator('#result')).toHaveText('400 {"message":"Invalid status value"}');
});

test('"All off" on the page turns every situation off, for the next loads too', async () => {
  await indicator().getByRole('button', { name: 'All off' }).click();
  await expect(indicator()).toBeHidden();
  await expect(pack().locator('header .pill')).toHaveText(`0 of ${packSituations()} on`);
  await expect(situation('findPetsByStatus:400')).not.toBeChecked();
  await expect.poll(badge).toBe('');
  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await site.reload();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(indicator()).toBeHidden();
});

test('a whole-API situation and removing the pack', async () => {
  await panel.getByTestId('situation-filter').fill('');
  // Groups with nothing on are folded.
  await expect(situation('api:unreachable')).toBeHidden();
  await pack().locator('details[data-group="Whole API"] > summary').click();
  await situation('api:unreachable').check();
  await expect(pack().locator('details[data-group="Whole API"] > summary')).toHaveText('Whole API (1 on)');
  await site.getByRole('button', { name: 'Load inventory' }).click();
  await expect(site.locator('#result')).toHaveText('failed: Failed to fetch');

  await pack().locator('[data-action="remove-pack"]').click();
  await expect(pack()).toBeHidden();
  await expect(indicator()).toBeHidden();
  await site.getByRole('button', { name: 'Load inventory' }).click();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
});

test('a file that is not a pack is refused with a reason', async () => {
  await panel.getByTestId('pack-file').setInputFiles({ name: 'not-a-pack.json', mimeType: 'application/json', buffer: Buffer.from('{"openapi":"3.0.0"}') });
  await expect(panel.getByTestId('error')).toHaveText('pack: is missing: this is not a pack file');
  await panel.getByTestId('pack-file').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(panel.getByTestId('error')).toHaveText('broken.json is not a JSON file.');
});
