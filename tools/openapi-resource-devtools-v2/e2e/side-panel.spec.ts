import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, PETSTORE_PACK, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// The tester's flow in the side panel (apps/devtools-panel-v2, opened as a normal tab at app/app.html?surface=side&
// tabId=N, as the toolbar icon opens it beside the tab): allow the site, open the generated Petstore starter pack,
// switch situations on, see "Mocked" on the page and the count on the toolbar icon, demo mode, other packs, and turn
// everything off again. The fixture page talks to /api/v3 like the spec says.
let server: TestServer;
let ext: LoadedExtension;
let site: Page;
let panel: Page;
let tabId: number;
const packSituations = (): number => JSON.parse(readFileSync(PETSTORE_PACK, 'utf8')).situations.length;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'app/app.html')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  ext = await launchExtension();
  site = await ext.context.newPage();
  await site.goto(`${server.origin}/petstore`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  tabId = await tabIdOf(ext.worker, `${server.origin}/*`);
  panel = await ext.context.newPage();
  await panel.goto(`${ext.base}/app/app.html?surface=side&tabId=${tabId}`);
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

const pack = () => panel.locator('section[data-pack]');
const situation = (id: string) => pack().locator(`input[data-situation="${id}"]`);
const indicator = () => site.locator('oarm-mocked-indicator');
const badge = () => ext.worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
const load = async (): Promise<void> => {
  await site.locator('#result').evaluate((el) => (el.textContent = ''));
  await site.getByRole('button', { name: 'Load pets' }).click();
};

test('a site starts off; allowing it asks for a pack', async () => {
  await expect(panel.getByTestId('origin')).toHaveText(server.origin);
  await expect(panel.getByTestId('site-off')).toContainText(`Allow API Mocks on ${server.origin}`);
  await panel.getByTestId('allow-site').click();
  await expect(panel.getByTestId('packs-empty')).toBeVisible();
  await expect(panel.getByTestId('mocked')).toHaveText('Nothing is mocked: the site uses its real API.');
  await expect(panel.getByTestId('all-off')).toBeDisabled();
  // The open page was patched in place: it is connected without a reload.
  await expect(panel.getByTestId('reload-hint')).toBeHidden();
});

test('a pack loads from a link and finds the API from its environment', async () => {
  await panel.getByTestId('pack-url').fill(`${server.origin}/packs/petstore.json`);
  await panel.getByTestId('pack-load').click();
  await expect(pack()).toHaveAttribute('data-pack', 'petstore');
  await expect(panel.getByTestId('pack-count')).toHaveText(`0 of ${packSituations()} on`);
  // The spec's server, /api/v3, is the pack's fallback environment.
  await expect(pack().locator('[data-field="base"] code')).toHaveText('/api/v3');
  await expect(pack().locator('[data-field="base-source"]')).toHaveText('from the pack (spec)');
  await expect(indicator()).toBeHidden();
});

test('a situation answers the page, shows on the page and on the toolbar icon', async () => {
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await situation('findPetsByStatus:empty').check();
  await expect(panel.getByTestId('pack-count')).toHaveText(`1 of ${packSituations()} on`);
  await expect(panel.getByTestId('mocked')).toHaveText('Mocked: 1 situation');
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
  // The panel followed the reload.
  await expect(panel.getByTestId('reload-hint')).toBeHidden();
});

test('an API address set by hand moves the situations; a suggestion from the traffic moves them back', async () => {
  await pack().locator('[data-action="change-base"]').click();
  await pack().getByTestId('base').fill(`${server.origin}/elsewhere/v3`);
  await pack().locator('[data-action="set-base"]').click();
  await expect(pack().locator('[data-field="base"] code')).toHaveText(`${server.origin}/elsewhere/v3`);
  await expect(pack().locator('[data-field="base-source"]')).toHaveText('set by you');
  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]'); // the page's API is not there

  // The page's own requests point at /api/v3: offered as a suggestion.
  const suggestion = pack().locator('[data-action="use-base"]', { hasText: `${server.origin}/api/v3` });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  await expect(pack().locator('[data-field="base"] code')).toHaveText(`${server.origin}/api/v3`);
  await load();
  await expect(site.locator('#result')).toHaveText('400 {"message":"Invalid status value"}');

  // Back to what the pack says.
  await pack().locator('[data-action="change-base"]').click();
  await pack().locator('[data-action="reset-base"]').click();
  await expect(pack().locator('[data-field="base-source"]')).toHaveText('from the pack (spec)');
});

test('demo mode shrinks the page sign to a dot and keeps the toolbar count', async () => {
  await panel.getByTestId('demo').check();
  const pill = indicator().locator('.pill');
  await expect(pill).toHaveClass(/demo/);
  await expect(pill).toHaveClass(/collapsed/);
  await expect(indicator().locator('.label')).toBeHidden();
  await expect(pill).toHaveAttribute('aria-label', 'Mocked: 2 situations');
  await expect.poll(badge).toBe('2');
  // It stays a dot after a reload.
  await site.reload();
  await expect(indicator().locator('.pill')).toHaveClass(/collapsed/);
  // A click shows it in full.
  await indicator().locator('.pill').click();
  await expect(indicator().locator('.label')).toBeVisible();

  await panel.getByTestId('demo').uncheck();
  await expect(indicator().locator('.pill')).not.toHaveClass(/demo/);
  await expect(indicator().locator('.label')).toHaveText('Mocked: 2 situations');
});

test('the state gallery steps one part of the app through its states, and a form edits what it shows', async () => {
  const gallery = panel.getByTestId('gallery');
  await gallery.getByTestId('gallery-endpoint').selectOption('FIND_PETS_BY_STATUS');
  const next = gallery.getByTestId('gallery-next');
  const state = gallery.getByTestId('gallery-state');

  await next.click();
  await expect(state).toHaveText(/\b1 of \d+: Example data\s*$/);
  await load();
  await expect(site.locator('#result')).toContainText('"name":"doggie"');
  await next.click();
  await expect(state).toHaveText(/\b2 of \d+: Empty list\s*$/);
  await load();
  await expect(site.locator('#result')).toHaveText('200 []');
  await next.click();
  await expect(state).toHaveText(/\b3 of \d+: Fails with 400 \(bad request\)\s*$/);
  await load();
  await expect(site.locator('#result')).toHaveText('400 {"message":"Invalid status value"}');
  // Back one, and the edge cases further on: very long text everywhere.
  await gallery.getByTestId('gallery-prev').click();
  await expect(state).toHaveText(/\b2 of \d+: Empty list\s*$/);
  for (let step = 0; step < 30 && !/Very long text/.test((await state.textContent()) ?? ''); step++) {
    const before = (await state.textContent()) ?? '';
    await next.click();
    await expect(state).not.toHaveText(before);
  }
  await load();
  await expect(site.locator('#result')).toContainText('A very long text that keeps going');
  // The page shows what is on: the two situations from before, and the state shown, which wins over them.
  await expect(indicator().locator('.label')).toHaveText('Mocked: 3 situations');

  // Edit in a form made from the pack's schema: the pet's name.
  await gallery.getByTestId('gallery-edit').click();
  await gallery.getByTestId('gallery-value-form').click();
  await gallery.locator('[data-input="[0].name"]').fill('Edited pet');
  await gallery.getByTestId('gallery-show-edited').click();
  await expect(state).toHaveText('Finds Pets by status: edited');
  await load();
  await expect(site.locator('#result')).toContainText('"name":"Edited pet"');

  // Stop: the situations that were on answer again.
  await gallery.getByTestId('gallery-stop').click();
  await expect(gallery.getByTestId('gallery-stop')).toBeHidden();
  await expect(indicator().locator('.label')).toHaveText('Mocked: 2 situations');
  await load();
  await expect(site.locator('#result')).toHaveText('400 {"message":"Invalid status value"}');
});

test('chaos shakes the API from a seed: the same run fails the same requests again', async () => {
  const runtimeChaos = () => site.evaluate(() => (window as unknown as { __oarmRuntime__: { runtime: { snapshot(): { chaos: unknown } } } }).__oarmRuntime__.runtime.snapshot().chaos);
  // Thirty requests at once; each gives its status, or how it failed (timeouts give up after 5 s).
  const burst = () =>
    site.evaluate(async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 30 }, () => fetch('/api/v3/store/inventory', { signal: AbortSignal.timeout(5000) }).then((r) => r.status)),
      );
      return results.map((r) => (r.status === 'fulfilled' ? String(r.value) : (r.reason as Error).name));
    });

  await panel.getByTestId('chaos-level').selectOption('heavy');
  const seed = Number(((await panel.getByTestId('chaos-seed').textContent()) ?? '').replace('Run ', ''));
  expect(Number.isInteger(seed)).toBe(true);
  await expect.poll(runtimeChaos).toMatchObject({ seed, failureRate: 0.2, urls: [`${server.origin}/api/v3`] });
  await expect(indicator().locator('.label')).toHaveText('Mocked: 2 situations · chaos');
  await expect(panel.getByTestId('all-off')).toBeEnabled();

  // Each reload starts the run over: the page's own first request, then the same thirty fail in the same way.
  const run = async (): Promise<string[]> => {
    await site.reload();
    await expect.poll(runtimeChaos).toMatchObject({ seed });
    return burst();
  };
  const first = await run();
  expect(first.some((r) => r !== '200')).toBe(true);
  expect(first.some((r) => r === '200')).toBe(true);
  expect(await run()).toEqual(first);

  await panel.getByTestId('chaos-new-run').click();
  await expect(panel.getByTestId('chaos-seed')).not.toHaveText(`Run ${seed}`);
  await panel.getByTestId('chaos-level').selectOption('off');
  await expect.poll(runtimeChaos).toBe(false);
  await expect(panel.getByTestId('chaos-seed')).toBeHidden();
});

test('"All off" in the panel turns every situation off', async () => {
  // Chaos goes with it.
  await panel.getByTestId('chaos-level').selectOption('light');
  await expect(panel.getByTestId('chaos-seed')).toBeVisible();
  await panel.getByTestId('all-off').click();
  await expect(panel.getByTestId('chaos-level')).toHaveValue('off');
  await expect(panel.getByTestId('mocked')).toHaveText('Nothing is mocked: the site uses its real API.');
  await expect(panel.getByTestId('pack-count')).toHaveText(`0 of ${packSituations()} on`);
  await expect(indicator()).toBeHidden();
  await expect.poll(badge).toBe('');
  await load();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
});

test('"All off" on the page does the same, for the next loads too', async () => {
  await situation('findPetsByStatus:empty').check();
  await expect(indicator().locator('.label')).toHaveText('Mocked: 1 situation');
  await indicator().getByRole('button', { name: 'All off' }).click();
  await expect(indicator()).toBeHidden();
  await expect(situation('findPetsByStatus:empty')).not.toBeChecked();
  await expect.poll(badge).toBe('');
  await site.reload();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await expect(indicator()).toBeHidden();
});

test('a second pack: the picker switches between packs and tells what is on in the others', async () => {
  const tiny = {
    pack: 1,
    id: 'tiny',
    name: 'Tiny pets',
    environments: { local: { base: `${server.origin}/api/v3` } },
    situations: [
      {
        id: 'pets:broken',
        title: 'Pets are broken',
        group: 'Pets',
        rules: [{ match: { method: 'GET', url: '{base}/pet/findByStatus' }, action: { error: { message: 'broken' }, status: 503 } }],
      },
    ],
  };
  await situation('findPetsByStatus:empty').check();
  await panel.getByTestId('add-pack').click();
  await panel.getByTestId('pack-file').setInputFiles({ name: 'tiny.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tiny)) });
  await expect(panel.getByTestId('pack-picker')).toBeVisible();

  await panel.getByTestId('pack-picker').selectOption('tiny');
  await expect(pack()).toHaveAttribute('data-pack', 'tiny');
  await expect(panel.getByTestId('other-packs-on')).toHaveText('1 more situation is on in another pack.');
  await situation('pets:broken').check();
  await expect(panel.getByTestId('mocked')).toHaveText('Mocked: 2 situations');
  await load();
  await expect(site.locator('#result')).toHaveText('503 {"message":"broken"}');

  // The picked pack is remembered when the panel opens again.
  await panel.reload();
  await expect(pack()).toHaveAttribute('data-pack', 'tiny');
  await pack().locator('[data-action="remove-pack"]').click();
  await expect(panel.getByTestId('pack-picker')).toBeHidden();
  await expect(pack()).toHaveAttribute('data-pack', 'petstore');
  await expect(panel.getByTestId('mocked')).toHaveText('Mocked: 1 situation');
  await load();
  await expect(site.locator('#result')).toHaveText('200 []');
});

test('a whole-API situation, then removing the pack', async () => {
  await panel.getByTestId('situation-filter').fill('');
  // Groups with nothing on are folded.
  await expect(situation('api:unreachable')).toBeHidden();
  await pack().locator('details[data-group="Whole API"] > summary').click();
  await situation('api:unreachable').check();
  await expect(pack().locator('details[data-group="Whole API"] > summary')).toHaveText('Whole API (1 on)');
  await site.getByRole('button', { name: 'Load inventory' }).click();
  await expect(site.locator('#result')).toHaveText('failed: Failed to fetch');

  await pack().locator('[data-action="remove-pack"]').click();
  await expect(panel.getByTestId('packs-empty')).toBeVisible();
  await expect(indicator()).toBeHidden();
  await site.getByRole('button', { name: 'Load inventory' }).click();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
});

test('a file that is not a pack is refused with a reason', async () => {
  await panel.getByTestId('pack-file').setInputFiles({ name: 'not-a-pack.json', mimeType: 'application/json', buffer: Buffer.from('{"name":"x"}') });
  await expect(panel.getByTestId('error')).toHaveText('pack: is missing: this is not a pack file');
  await panel.getByTestId('pack-file').setInputFiles({ name: 'empty-spec.json', mimeType: 'application/json', buffer: Buffer.from('{"openapi":"3.0.0"}') });
  await expect(panel.getByTestId('error')).toHaveText('The spec has no paths: there is nothing to mock.');
  await panel.getByTestId('pack-file').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(panel.getByTestId('error')).toHaveText('broken.json is neither a pack nor an OpenAPI spec: it is not JSON or YAML.');
});

test('turning the site off goes back to the start', async () => {
  await panel.getByTestId('turn-off').click();
  await expect(panel.getByTestId('site-off')).toBeVisible();
  await expect(panel.getByTestId('allow-site')).toBeVisible();
});

test('a tab the extension may not see, and a page it cannot run on', async () => {
  const other = await ext.context.newPage();
  await other.goto('about:blank');
  // The newest tab (its address may not be visible to the extension, so it cannot be looked up by it).
  const otherTab = await ext.worker.evaluate(async () => Math.max(...(await chrome.tabs.query({})).map((t) => t.id ?? 0)));
  const side = await ext.context.newPage();
  await side.goto(`${ext.base}/app/app.html?surface=side&tabId=${otherTab}`);
  // Either way, the panel says why it cannot help instead of showing nothing.
  await expect(side.getByTestId('cannot-run').or(side.getByTestId('no-access'))).toBeVisible();
  await side.close();
  await other.close();
});
