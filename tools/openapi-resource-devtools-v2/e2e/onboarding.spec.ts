import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

let server: TestServer;
let ext: LoadedExtension;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'app/app.html')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  ext = await launchExtension();
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

const welcomePage = (): Page | undefined => ext.context.pages().find((page) => page.url().includes('surface=welcome'));

test('installing opens a welcome page that says where to start, and offers the demo', async () => {
  await expect.poll(() => welcomePage()?.url()).toBe(`${ext.base}/app/app.html?surface=welcome`);
  const welcome = welcomePage() as Page;
  await expect(welcome.getByRole('heading', { level: 1 })).toHaveText('API Mocks is installed');
  await expect(welcome.getByTestId('welcome-steps').locator('li')).toHaveCount(4);
  await expect(welcome.getByTestId('welcome-demo').getByRole('link')).toHaveAttribute('href', 'https://petstore3.swagger.io/');
  // It talks to nothing: no connection, no error.
  await expect(welcome.getByTestId('error')).toHaveCount(0);
});

test('a first-time tester adds the demo pack from the panel and switches a situation on', async () => {
  const site = await ext.context.newPage();
  await site.goto(`${server.origin}/petstore`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  const tabId = await tabIdOf(ext.worker, `${server.origin}/*`);
  const panel = await ext.context.newPage();
  await panel.goto(`${ext.base}/app/app.html?surface=side&tabId=${tabId}`);
  await panel.getByTestId('allow-site').click();
  await expect(panel.getByTestId('demo-pack')).toContainText('The demo pack mocks the Swagger Petstore API');

  await panel.getByTestId('add-demo').click();
  const pack = panel.locator('section[data-pack="petstore"]');
  await expect(pack).toBeVisible();
  // The spec's server is relative, so it works on any site that serves the Petstore API under /api/v3.
  await expect(pack.locator('[data-field="base"] code')).toHaveText('/api/v3');
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await pack.locator('input[data-situation="findPetsByStatus:empty"]').check();
  await expect(panel.getByTestId('mocked')).toHaveText('Mocked: 1 situation');

  const hits = server.realHits();
  await site.locator('#result').evaluate((el) => (el.textContent = ''));
  await site.getByRole('button', { name: 'Load pets' }).click();
  await expect(site.locator('#result')).toHaveText('200 []');
  expect(server.realHits()).toBe(hits);
  // The page's requests went to /api/v3 on this site, which is what the pack says: nothing to suggest.
  await expect(pack.locator('[data-action="use-base"]')).toHaveCount(0);
  // Once the site has a pack, the demo is no longer offered.
  await expect(panel.getByTestId('demo-pack')).toHaveCount(0);
});
