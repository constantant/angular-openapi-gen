import { expect, test, type Page } from '@playwright/test';
import { workspaceRoot } from '@nx/devkit';
import { chromium, type BrowserContext, type Worker } from '@playwright/test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXTENSION, tabIdOf } from '../e2e/support';

// The Chrome Web Store screenshots, 1280×800: the demo shop with the side panel beside it, and the DevTools panel.
// The side panel is drawn beside the page (Playwright cannot open the real one), at its usual width.
const OUT = join(workspaceRoot, 'dist/tools/openapi-resource-devtools-v2-store');
const WIDTH = 1280;
const HEIGHT = 800;
const PANEL = 400;

/** Where the demo shop seems to be: Playwright answers it, so no test address shows in the pictures. */
const SITE = 'https://shop.example';
const FIXTURES = join(workspaceRoot, 'tools/openapi-resource-devtools-v2/e2e/fixtures');

let ext: { context: BrowserContext; worker: Worker; base: string; dirs: string[] };
let shop: Page;
let panel: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  // The e2e build, also allowed on the shop's address.
  const copy = mkdtempSync(join(tmpdir(), 'oarm-store-ext-'));
  cpSync(EXTENSION, copy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = [...(manifest.host_permissions ?? []), `${SITE}/*`];
  writeFileSync(join(copy, 'manifest.json'), JSON.stringify(manifest));
  const profile = mkdtempSync(join(tmpdir(), 'oarm-store-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  ext = { context, worker, base: `chrome-extension://${new URL(worker.url()).host}`, dirs: [copy, profile] };
  // The shop page, and a real API that has nothing for it: every picture has a situation on.
  await context.route(`${SITE}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith('/api/')) return route.fulfill({ status: 503, json: { message: 'The real server is down' } });
    return route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIXTURES, 'shop.html')) });
  });

  shop = await context.newPage();
  await shop.setViewportSize({ width: WIDTH - PANEL, height: HEIGHT });
  await shop.goto(`${SITE}/`);
  const tabId = await tabIdOf(worker, `${SITE}/*`);
  panel = await context.newPage();
  await panel.setViewportSize({ width: PANEL, height: HEIGHT });
  await panel.goto(`${ext.base}/app/app.html?surface=side&tabId=${tabId}`);
  await panel.getByTestId('allow-site').click();
  await panel.getByTestId('add-demo').click();
  await expect(panel.locator('section[data-pack="petstore"]')).toBeVisible();
});

test.afterAll(async () => {
  await ext?.context.close();
  for (const dir of ext?.dirs ?? []) rmSync(dir, { recursive: true, force: true });
});

/** The shop and the side panel side by side, as the browser shows them. */
async function sideBySide(name: string): Promise<void> {
  const [left, right] = await Promise.all([shop.screenshot(), panel.screenshot()]);
  const frame = await ext.context.newPage();
  await frame.setViewportSize({ width: WIDTH, height: HEIGHT });
  await frame.setContent(
    `<body style="margin:0;display:flex;background:#fff">
      <img src="data:image/png;base64,${left.toString('base64')}" width="${WIDTH - PANEL}" height="${HEIGHT}">
      <img src="data:image/png;base64,${right.toString('base64')}" width="${PANEL}" height="${HEIGHT}"
        style="border-left:1px solid #dadce0;box-sizing:border-box">
    </body>`,
  );
  await frame.screenshot({ path: join(OUT, name) });
  await frame.close();
}

const situation = (id: string) => panel.locator(`input[data-situation="${id}"]`);
const refresh = async (state: string): Promise<void> => {
  await shop.bringToFront();
  await shop.getByRole('button', { name: 'Refresh' }).click();
  await expect(shop.locator(`[data-state="${state}"]`)).toBeVisible();
};

test('1: switch a situation on, the page shows it', async () => {
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await situation('findPetsByStatus:example').check();
  await refresh('list');
  await sideBySide('1-situations.png');
});

test('2: an error, without touching the server', async () => {
  await situation('findPetsByStatus:example').uncheck();
  await situation('findPetsByStatus:400').check();
  await refresh('error');
  await sideBySide('2-error.png');
});

test('3: an empty list', async () => {
  await situation('findPetsByStatus:400').uncheck();
  await situation('findPetsByStatus:empty').check();
  await refresh('empty');
  await sideBySide('3-empty.png');
});

test('4: report what you see', async () => {
  await panel.getByTestId('report-open').click();
  await panel.getByTestId('report-title').fill('Empty pet list after refresh');
  await panel.getByTestId('report-note').fill('Opened the shop and pressed Refresh.');
  await expect(panel.getByTestId('report-summary')).toBeVisible();
  await sideBySide('4-report.png');
  await panel.getByTestId('report-cancel').click();
});

test('5: the DevTools panel for developers', async () => {
  await situation('findPetsByStatus:empty').uncheck();
  await situation('findPetsByStatus:example').check();
  const tabId = await tabIdOf(ext.worker, `${SITE}/*`);
  const devtools = await ext.context.newPage();
  await devtools.setViewportSize({ width: WIDTH, height: HEIGHT });
  await devtools.goto(`${ext.base}/app/app.html?surface=devtools&tabId=${tabId}`);
  await refresh('list');
  await refresh('list');
  await devtools.bringToFront();
  const rows = devtools.getByTestId('traffic').locator('[data-traffic-id]');
  await expect(rows.first()).toBeVisible();
  await rows.last().click();
  await expect(devtools.getByTestId('inspector')).toBeVisible();
  await devtools.screenshot({ path: join(OUT, '5-devtools.png') });
});
