import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceRoot } from '@nx/devkit';
import { EXTENSION, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// An OpenAPI spec where there is no pack: the side panel makes situations from it, and the DevTools panel starts an
// answer for any of its operations from the response schema. The test server's real API answers `["real"]`.
const PETSTORE_SPEC = join(workspaceRoot, 'specs/petstore.yaml');
let server: TestServer;
let ext: LoadedExtension;
let site: Page;
let tabId: number;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'app/app.html')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  ext = await launchExtension();
  site = await ext.context.newPage();
  await site.goto(`${server.origin}/petstore`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  tabId = await tabIdOf(ext.worker, `${server.origin}/*`);
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

const openPanel = async (surface: 'side' | 'devtools'): Promise<Page> => {
  const panel = await ext.context.newPage();
  await panel.goto(`${ext.base}/app/app.html?surface=${surface}&tabId=${tabId}`);
  return panel;
};

test('a YAML spec is added like a pack: its situations answer the page at the spec’s server', async () => {
  const panel = await openPanel('side');
  await panel.getByTestId('allow-site').click();
  await panel.getByTestId('pack-file').setInputFiles(PETSTORE_SPEC);
  const pack = panel.locator('section[data-pack="swagger-petstore-openapi-3-0"]');
  await expect(pack).toBeVisible();
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await panel.locator('input[data-situation="findPetsByStatus:empty"]').check();
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText('200 []');
  await panel.locator('input[data-situation="findPetsByStatus:empty"]').uncheck();
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  await panel.close();
});

test('Rules starts an answer from an operation of the spec, filled from its schema, and the page gets it', async () => {
  const panel = await openPanel('devtools');
  await panel.getByTestId('tab-rules').click();
  await panel.getByTestId('add-from-spec').click();
  await panel.getByTestId('spec-filter').fill('findByStatus');
  await expect(panel.locator('[data-testid="spec-operations"] [data-operation]')).toHaveCount(1);
  await panel.locator('[data-operation="findPetsByStatus"]').click();

  const editor = panel.getByTestId('rule-editor');
  await expect(editor).toHaveAttribute('data-key', 'FIND_PETS_BY_STATUS');
  await panel.getByTestId('rule-value-json').click();
  await expect(panel.getByTestId('rule-value')).toHaveClass(/cm-content/);
  const text = async () => JSON.parse((await panel.getByTestId('rule-value').innerText()).replace(/\u00a0/g, ' '));
  const sample = await text();
  expect(sample).toEqual([expect.objectContaining({ id: 10, name: 'doggie', status: 'available' })]);
  await expect(panel.getByTestId('rule-value-problems')).toHaveCount(0);

  await panel.getByTestId('rule-value-required').click();
  await expect.poll(text).toEqual([]);
  await panel.getByTestId('rule-value-sample').click();
  await editor.locator('[data-action="respond"]').click();
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText(`200 ${JSON.stringify(sample)}`);
  await panel.close();
});

test('a big spec (GitHub, 9.5 MB of YAML) loads without freezing the panel, and switching stays quick', async () => {
  const panel = await openPanel('side');
  // A timer on the panel's thread: it stops while the thread is blocked.
  await panel.evaluate(() => {
    const w = window as unknown as { longest: number };
    w.longest = 0;
    let last = performance.now();
    const tick = (): void => {
      const now = performance.now();
      w.longest = Math.max(w.longest, now - last);
      last = now;
      setTimeout(tick, 20);
    };
    tick();
  });
  const started = Date.now();
  await panel.getByTestId('add-pack').click();
  await panel.getByTestId('pack-file').setInputFiles(join(workspaceRoot, 'specs/github.yaml'));
  await panel.getByTestId('pack-picker').selectOption('github-v3-rest-api', { timeout: 30000 });
  const pack = panel.locator('section[data-pack="github-v3-rest-api"]');
  await expect(pack).toBeVisible();
  const loaded = Date.now() - started;
  const longest = await panel.evaluate(() => (window as unknown as { longest: number }).longest);
  test.info().annotations.push({ type: 'timing', description: `loaded in ${loaded} ms; longest block of the panel ${Math.round(longest)} ms` });
  expect(loaded).toBeLessThan(20000);
  // Parsing and converting run in a worker; receiving the 7.5 MB pack takes a few hundred ms.
  expect(longest).toBeLessThan(2000);
  // The description is a line or two, whatever the spec says.
  expect((await pack.locator('.description').boundingBox())?.height ?? 0).toBeLessThan(40);

  await panel.getByTestId('situation-filter').fill('get the authenticated user');
  const situation = panel.locator('input[data-situation="users/get-authenticated:example"]');
  const switched = Date.now();
  await situation.check();
  await expect(panel.getByTestId('mocked')).toContainText('1 situation');
  expect(Date.now() - switched).toBeLessThan(3000);
  await situation.uncheck();
  await panel.close();
});
