import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { endpointsFromRules, playwrightPlan, type Replay } from '@angular-openapi-gen/devtools-core';
import { installOpenApiMocks } from '@constantant/openapi-resource-mocks/playwright';
import type { RuleSnapshot } from '@constantant/openapi-resource-mocks/runtime';
import { EXTENSION, PETSTORE_PACK, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// The tester → developer round trip: a tester with a situation on reports what they see (the replay file has the
// situation, the traffic and the page's errors, with the Authorization header and an e-mail address taken out); a
// developer opens that file and the page answers the same, the real API's answers included, without reaching it.
// Then the contract: what the DevTools panel exports for Playwright answers byte for byte as the extension did.
let server: TestServer;
let ext: LoadedExtension;
let site: Page;
let panel: Page;
let tabId: number;
let replayFile: string;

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
  await panel.getByTestId('allow-site').click();
  await panel.getByTestId('pack-file').setInputFiles(PETSTORE_PACK);
  await expect(panel.locator('section[data-pack="petstore"]')).toBeVisible();
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

const indicator = () => site.locator('oarm-mocked-indicator .label');
const result = () => site.locator('#result');
const click = async (button: string): Promise<void> => {
  await result().evaluate((el) => (el.textContent = ''));
  await site.getByRole('button', { name: button }).click();
};

test('a tester reports what they see: the replay keeps the situation and leaves secrets out', async () => {
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await panel.locator('input[data-situation="findPetsByStatus:400"]').check();
  await expect(indicator()).toHaveText('Mocked: 1 situation');
  await click('Load pets');
  await expect(result()).toHaveText('400 {"message":"Invalid status value"}');
  // The app calls its API with a token, and logs an error with an e-mail address in it.
  await site.evaluate(async () => {
    await fetch('/api/v3/store/inventory', { headers: { authorization: 'Bearer tester-secret-123' } });
    console.error('Pets failed for jane@example.com');
  });

  await panel.getByTestId('report-open').click();
  await expect(panel.getByTestId('report-summary')).toContainText('1 page error, 1 situation on');
  await expect(panel.getByTestId('report-redactions').locator('[data-redacted="authorization"]')).toBeVisible();
  await expect(panel.getByTestId('report-redactions').locator('[data-redacted="email"]')).toBeVisible();
  await panel.getByTestId('report-title').fill('Pets do not load');
  await panel.getByTestId('report-note').fill('Opened the shop, the list failed.');
  const download = panel.waitForEvent('download');
  await panel.getByTestId('report-save').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('pets-do-not-load.oarm-replay.json');
  replayFile = test.info().outputPath('report.oarm-replay.json');
  await file.saveAs(replayFile);

  const text = readFileSync(replayFile, 'utf8');
  expect(text).not.toContain('tester-secret-123');
  expect(text).not.toContain('jane@example.com');
  const replay = JSON.parse(text) as Replay;
  expect(replay.title).toBe('Pets do not load');
  expect(replay.setup.active).toEqual([{ packId: 'petstore', situationId: 'findPetsByStatus:400' }]);
  expect(replay.page.url).toBe(`${server.origin}/petstore`);
  const inventory = replay.traffic.find((t) => t.url.endsWith('/api/v3/store/inventory'));
  expect(inventory).toMatchObject({ outcome: 'real', status: 200, request: { headers: { authorization: '[redacted]' } }, response: { value: ['real'] } });
  expect(replay.errors).toEqual([expect.objectContaining({ kind: 'console.error', message: 'Pets failed for [redacted]' })]);

  // A HAR file and a summary for the ticket, from the same report.
  const har = panel.waitForEvent('download');
  await panel.getByTestId('report-har').click();
  expect((await har).suggestedFilename()).toBe('pets-do-not-load.har');
  await panel.getByTestId('report-cancel').click();
});

test('a developer opens the replay: the page answers as the tester saw it, without the real API', async () => {
  await panel.getByTestId('all-off').click();
  await expect(panel.getByTestId('mocked')).toHaveText('Nothing is mocked: the site uses its real API.');
  await click('Load pets');
  await expect(result()).toHaveText('200 ["real"]');

  await panel.getByTestId('replay-file').setInputFiles(replayFile);
  await expect(panel.getByTestId('replay-opened')).toHaveText('Showing the replay “Pets do not load”.');
  await expect(panel.locator('section[data-pack="replay"]')).toBeVisible();
  await expect(indicator()).toHaveText('Mocked: 2 situations');
  const hits = server.realHits();
  await click('Load pets');
  await expect(result()).toHaveText('400 {"message":"Invalid status value"}');
  await click('Load inventory');
  await expect(result()).toHaveText('200 ["real"]');
  // Both came from the replay, not the server.
  expect(server.realHits()).toBe(hits);
  // A reload starts from the replay too.
  await site.reload();
  await expect(result()).toHaveText('400 {"message":"Invalid status value"}');
  expect(server.realHits()).toBe(hits);
});

test('the Playwright export answers byte for byte as the extension does', async () => {
  const devtools = await ext.context.newPage();
  await devtools.goto(`${ext.base}/app/app.html?surface=devtools&tabId=${tabId}`);
  await devtools.getByTestId('tab-rules').click();
  await devtools.getByTestId('export').locator('summary').click();
  const download = devtools.waitForEvent('download');
  await devtools.locator('[data-action="export-playwright"]').click();
  const spec = readFileSync(await (await download).path(), 'utf8');
  expect(spec).toContain(`import { installOpenApiMocks } from '@constantant/openapi-resource-mocks/playwright';`);
  expect(spec).toContain(`await page.goto('/petstore');`);
  await devtools.close();

  // The same plan the export writes, run by installOpenApiMocks in a browser without the extension.
  const rules = await site.evaluate(
    () => (window as unknown as { __oarmRuntime__: { runtime: { snapshot(): { rules: unknown } } } }).__oarmRuntime__.runtime.snapshot().rules,
  );
  const { output: plan } = playwrightPlan(endpointsFromRules(rules as RuleSnapshot[]).output);
  const requests = ['/api/v3/pet/findByStatus?status=available', '/api/v3/pet/findByStatus?status=sold', '/api/v3/store/inventory'];
  const answers = (page: Page) =>
    page.evaluate(
      (paths) =>
        Promise.all(
          paths.map(async (path) => {
            const response = await fetch(path);
            return { path, status: response.status, type: response.headers.get('content-type'), body: await response.text() };
          }),
        ),
      requests,
    );
  const fromExtension = await answers(site);

  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    const api = await installOpenApiMocks(page, plan.options);
    for (const step of plan.steps) {
      const endpoint = api.endpoint(step.key);
      const target = step.when ? endpoint.when(step.when) : endpoint;
      await (step.call === 'sequence' ? target.sequence(step.arg as never) : target.set(step.arg as never));
    }
    await page.goto(`${server.origin}/petstore`);
    expect(await answers(page)).toEqual(fromExtension);
  } finally {
    await browser?.close();
  }
  expect(fromExtension.map((a) => a.status)).toEqual([400, 400, 200]);
});
