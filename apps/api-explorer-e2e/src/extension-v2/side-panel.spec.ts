import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';
import { workspaceRoot } from '@nx/devkit';
import { createServer, type Server } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

// The v2 extension against the production build of api-explorer, driven from its side panel (opened as a normal tab,
// as the toolbar icon opens it beside the app): a tester allows the site, loads the generated Petstore starter pack,
// takes the API address the panel suggests from the app's own traffic, and switches situations on. The app
// has no mocking code of its own: the extension injects the runtime. The real Petstore API is stubbed by Playwright.
const EXTENSION = join(
  workspaceRoot,
  'dist/tools/openapi-resource-devtools-v2-e2e',
);
const APP = join(workspaceRoot, 'dist/apps/api-explorer/browser');
const PACK = join(workspaceRoot, 'libs/petstore-data-access/src/api.pack.json');
const PETSTORE = 'https://petstore.swagger.io/v2';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const REAL_PET = { id: 5, name: 'RealPet', photoUrls: [], status: 'available' };

let server: Server;
let origin: string;
let profile: string;
let context: BrowserContext;
let worker: Worker;
let app: Page;
let panel: Page;
let realFinds = 0;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(
    !existsSync(join(EXTENSION, 'manifest.json')),
    'build openapi-resource-devtools-v2:build-e2e first',
  );
  test.skip(!existsSync(join(APP, 'index.html')), 'build api-explorer first');

  server = createServer((req, res) => {
    const rel = normalize(
      decodeURIComponent((req.url ?? '/').split('?')[0]),
    ).replace(/^[/\\]+/, '');
    let file = join(APP, rel);
    // Unknown paths are client-side routes
    if (
      !file.startsWith(APP) ||
      !existsSync(file) ||
      statSync(file).isDirectory()
    )
      file = join(APP, 'index.html');
    res.setHeader(
      'content-type',
      MIME[extname(file)] ?? 'application/octet-stream',
    );
    res.end(readFileSync(file));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  profile = mkdtempSync(join(tmpdir(), 'oarm-v2-explorer-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', // the new headless mode, which supports extensions
    args: [
      `--disable-extensions-except=${EXTENSION}`,
      `--load-extension=${EXTENSION}`,
    ],
  });
  worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker'));

  // The "real" Petstore: one pet for sale. Every other outside request is cut off. (The route added last is asked
  // first.)
  await context.route(/^https:\/\//, (route) => route.abort());
  await context.route(`${PETSTORE}/pet/findByStatus**`, (route) => {
    realFinds++;
    return route.fulfill({
      json: [REAL_PET],
      headers: { 'access-control-allow-origin': '*' },
    });
  });

  app = await context.newPage();
  await app.goto(`${origin}/pets`);
  await expect(app.getByText('RealPet')).toBeVisible();
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({ url }))[0].id,
    `${origin}/*`,
  );
  panel = await context.newPage();
  await panel.goto(
    `chrome-extension://${new URL(worker.url()).host}/app/app.html?surface=side&tabId=${tabId}`,
  );
});

test.afterAll(async () => {
  await context?.close();
  await new Promise((done) => server?.close(done));
  if (profile) rmSync(profile, { recursive: true, force: true });
});

const pack = () => panel.locator('section[data-pack="petstore"]');
const situation = (id: string) =>
  pack().locator(`input[data-situation="${id}"]`);
const reloadApp = async (): Promise<void> => {
  await app.reload();
  await expect(app.locator('mat-progress-bar')).toBeHidden();
};

test('allow the site, load the starter pack, take the suggested base URL', async () => {
  await panel.getByTestId('allow-site').click();
  await expect(panel.getByTestId('packs-empty')).toBeVisible();
  await panel.getByTestId('pack-file').setInputFiles(PACK);
  await expect(pack()).toBeVisible();
  // The spec says /api/v3; this app talks to petstore.swagger.io/v2. Its next requests show where.
  await reloadApp();
  const suggestion = pack().locator('[data-action="use-base"]', {
    hasText: PETSTORE,
  });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  await expect(pack().locator('[data-field="base"] code')).toHaveText(PETSTORE);
  await expect(pack().locator('[data-field="base-source"]')).toHaveText(
    'set by you',
  );
});

test('the situations of the pack drive the production build', async () => {
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  const before = realFinds;

  await situation('findPetsByStatus:example').check();
  await reloadApp();
  await expect(app.getByText('doggie')).toBeVisible();
  await expect(app.getByText('RealPet')).toBeHidden();
  await expect(app.locator('oarm-mocked-indicator .label')).toHaveText(
    'Mocked: 1 situation',
  );
  await expect(panel.getByTestId('mocked')).toHaveText('Mocked: 1 situation');

  await situation('findPetsByStatus:empty').check();
  await reloadApp();
  await expect(app.getByText('No pets with status "available".')).toBeVisible();

  await situation('findPetsByStatus:400').check();
  await reloadApp();
  await expect(app.getByText('Request failed (HTTP 400).')).toBeVisible();

  expect(realFinds).toBe(before);
});

test('a PO demos the pets page: the state gallery steps through four states live, without a reload', async () => {
  let navigations = 0;
  app.on('framenavigated', (frame) => {
    if (frame === app.mainFrame()) navigations++;
  });
  const before = realFinds;
  await panel.getByTestId('demo').check();
  await expect(app.locator('oarm-mocked-indicator .pill')).toHaveClass(/demo/);

  const gallery = panel.getByTestId('gallery');
  await gallery
    .getByTestId('gallery-endpoint')
    .selectOption('FIND_PETS_BY_STATUS');
  const state = gallery.getByTestId('gallery-state');
  const next = gallery.getByTestId('gallery-next');

  await next.click();
  await expect(state).toContainText('Example data');
  await expect(app.getByText('doggie')).toBeVisible();
  await next.click();
  await expect(state).toContainText('Empty list');
  await expect(app.getByText('No pets with status "available".')).toBeVisible();
  await next.click();
  await expect(state).toContainText('Fails with 400');
  await expect(app.getByText('Request failed (HTTP 400).')).toBeVisible();
  // On to "Loading", past the 401 and the slow answer.
  await next.click();
  await expect(state).toContainText('Session expired (401)');
  await next.click();
  await expect(state).toContainText('Slow (3 s)');
  await next.click();
  await expect(state).toContainText('Loading');
  await expect(app.locator('mat-progress-bar')).toBeVisible();

  expect(navigations).toBe(0);
  expect(realFinds).toBe(before);
  await gallery.getByTestId('gallery-stop').click();
  await panel.getByTestId('demo').uncheck();
});

test('"All off" in the side panel gives the app its real API back', async () => {
  await panel.getByTestId('all-off').click();
  await expect(panel.getByTestId('mocked')).toHaveText(
    'Nothing is mocked: the site uses its real API.',
  );
  await expect(app.locator('oarm-mocked-indicator')).toBeHidden();
  await reloadApp();
  await expect(app.getByText('RealPet')).toBeVisible();
});
