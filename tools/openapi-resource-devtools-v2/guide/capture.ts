import { expect, test, type Locator, type Page } from '@playwright/test';
import { workspaceRoot } from '@nx/devkit';
import { chromium, type BrowserContext, type Worker } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXTENSION, tabIdOf } from '../e2e/support';

// The pictures of the user guide (guide/README.md): screenshots and short GIFs of every feature, taken from the real
// extension on a small demo shop. Run `nx run openapi-resource-devtools-v2:guide-media`; it rewrites guide/media.
// The side panel is drawn beside the page and the DevTools panel below it (Playwright cannot open the real ones).
// GIFs are made from the frames with ffmpeg, which must be installed.

const MEDIA = join(workspaceRoot, 'tools/openapi-resource-devtools-v2/guide/media');
const FRAMES = join(workspaceRoot, 'dist/tools/openapi-resource-devtools-v2-guide/frames');
const FIXTURES = join(workspaceRoot, 'tools/openapi-resource-devtools-v2/e2e/fixtures');
const SITE = 'https://shop.example';

const WIDTH = 1280;
/** Side panel layout: the shop on the left, the side panel on the right. */
const SIDE = { height: 800, panel: 400 };
/** DevTools layout: the shop on top, the DevTools panel docked below it. */
const DOCKED = { page: 300, devtools: 540 };

/**
 * What the real API answers. The pet has no `photoUrls`, which the spec requires: the DevTools panel flags it as
 * drift. Anything else under /api/ is down.
 */
const REAL_PETS = [{ id: 7, name: 'Biscuit', category: { id: 1, name: 'Dogs' }, status: 'available' }];

let ext: { context: BrowserContext; worker: Worker; base: string; dirs: string[] };
let shop: Page;
let panel: Page;
let devtools: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(MEDIA, { recursive: true });
  const copy = mkdtempSync(join(tmpdir(), 'oarm-guide-ext-'));
  cpSync(EXTENSION, copy, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = [...(manifest.host_permissions ?? []), `${SITE}/*`];
  writeFileSync(join(copy, 'manifest.json'), JSON.stringify(manifest));
  const profile = mkdtempSync(join(tmpdir(), 'oarm-guide-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  ext = { context, worker, base: `chrome-extension://${new URL(worker.url()).host}`, dirs: [copy, profile] };
  await context.route(`${SITE}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v3/pet/findByStatus') return route.fulfill({ json: REAL_PETS });
    if (path.startsWith('/api/')) return route.fulfill({ status: 503, json: { message: 'The real server is down' } });
    return route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIXTURES, 'shop.html')) });
  });
  // The welcome tab the extension opens on install is pictured later, at the guide's size.
  for (const page of context.pages()) if (page.url().includes('surface=welcome')) await page.close();

  shop = await context.newPage();
  await shop.setViewportSize({ width: WIDTH - SIDE.panel, height: SIDE.height });
  await shop.goto(`${SITE}/`);
  const tabId = await tabIdOf(worker, `${SITE}/*`);
  panel = await context.newPage();
  await panel.setViewportSize({ width: SIDE.panel, height: SIDE.height });
  await panel.goto(`${ext.base}/app/app.html?surface=side&tabId=${tabId}`);
});

test.afterAll(async () => {
  await ext?.context.close();
  for (const dir of ext?.dirs ?? []) rmSync(dir, { recursive: true, force: true });
});

// ── Pictures ────────────────────────────────────────────────────────────────────────────────────────────────────

type Layout = 'side' | 'docked';

/** One picture of the browser: the shop with the side panel beside it, or with the DevTools panel below it. */
async function compose(layout: Layout): Promise<Buffer> {
  const second = layout === 'side' ? panel : devtools;
  const [top, other] = await Promise.all([shop.screenshot(), second.screenshot()]);
  const img = (png: Buffer, w: number, h: number, style = '') =>
    `<img src="data:image/png;base64,${png.toString('base64')}" width="${w}" height="${h}" style="display:block;${style}">`;
  const html =
    layout === 'side'
      ? `<body style="margin:0;display:flex;background:#fff">${img(top, WIDTH - SIDE.panel, SIDE.height)}${img(
          other,
          SIDE.panel,
          SIDE.height,
          'border-left:1px solid #dadce0;box-sizing:border-box',
        )}</body>`
      : `<body style="margin:0;background:#fff">${img(top, WIDTH, DOCKED.page)}${img(
          other,
          WIDTH,
          DOCKED.devtools,
          'border-top:1px solid #dadce0;box-sizing:border-box',
        )}</body>`;
  const frame = await ext.context.newPage();
  await frame.setViewportSize({
    width: WIDTH,
    height: layout === 'side' ? SIDE.height : DOCKED.page + DOCKED.devtools,
  });
  await frame.setContent(html);
  const png = await frame.screenshot();
  await frame.close();
  return png;
}

async function shot(name: string, layout: Layout): Promise<void> {
  writeFileSync(join(MEDIA, `${name}.png`), await compose(layout));
}

/** The frames of one GIF, each shown for `ms`; `mark` rings what is about to be clicked, since there is no cursor. */
function gif(name: string, layout: Layout, ms = 1700) {
  const dir = join(FRAMES, name);
  mkdirSync(dir, { recursive: true });
  let count = 0;
  const frame = async (repeat = 1) => {
    const png = await compose(layout);
    for (let i = 0; i < repeat; i++) writeFileSync(join(dir, `${String(count++).padStart(3, '0')}.png`), png);
  };
  return {
    frame,
    async mark(target: Locator): Promise<void> {
      await target.scrollIntoViewIfNeeded();
      await target.evaluate((el: HTMLElement) => {
        el.dataset['guideOutline'] = el.style.outline;
        el.style.outline = '3px solid #f59e0b';
        el.style.outlineOffset = '2px';
      });
      await frame();
      await target.evaluate((el: HTMLElement) => {
        el.style.outline = el.dataset['guideOutline'] ?? '';
        el.style.outlineOffset = '';
      });
    },
    save(): void {
      execFileSync('ffmpeg', [
        '-y',
        '-loglevel',
        'error',
        '-framerate',
        `1000/${ms}`,
        '-i',
        join(dir, '%03d.png'),
        '-vf',
        'scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
        '-loop',
        '0',
        join(MEDIA, `${name}.gif`),
      ]);
    },
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────

const situation = (id: string) => panel.locator(`input[data-situation="${id}"]`);

/** Press the shop's Refresh button; wait for the state it should show, if one is given. */
async function refresh(state?: string): Promise<void> {
  await shop.getByRole('button', { name: 'Refresh' }).click();
  if (state) await expect(shop.locator(`[data-state="${state}"]`)).toBeVisible();
}

async function openDevtools(): Promise<void> {
  await shop.setViewportSize({ width: WIDTH, height: DOCKED.page });
  const tabId = await tabIdOf(ext.worker, `${SITE}/*`);
  devtools = await ext.context.newPage();
  await devtools.setViewportSize({ width: WIDTH, height: DOCKED.devtools });
  await devtools.goto(`${ext.base}/app/app.html?surface=devtools&tabId=${tabId}`);
  await expect(devtools.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  // Start the pictures with a short list: what the side panel part sent is not about the DevTools panel.
  await devtools.getByTestId('traffic-clear').click();
}

const rows = () => devtools.getByTestId('traffic').locator('[data-traffic-id]');
const editor = () => devtools.getByTestId('rule-editor');

// ── First run ───────────────────────────────────────────────────────────────────────────────────────────────────

test('welcome page', async () => {
  const welcome = await ext.context.newPage();
  await welcome.setViewportSize({ width: WIDTH, height: 800 });
  await welcome.goto(`${ext.base}/app/app.html?surface=welcome`);
  await expect(welcome.getByTestId('welcome-steps')).toBeVisible();
  await welcome.screenshot({ path: join(MEDIA, 'welcome.png') });
  await welcome.close();
});

test('allow the site, add the demo pack', async () => {
  const g = gif('get-started', 'side');
  await expect(panel.getByTestId('allow-site')).toBeVisible();
  await shot('allow-site', 'side');
  await g.mark(panel.getByTestId('allow-site'));
  await panel.getByTestId('allow-site').click();
  await expect(panel.getByTestId('add-demo')).toBeVisible();
  await shot('packs-empty', 'side');
  await g.mark(panel.getByTestId('add-demo'));
  await panel.getByTestId('add-demo').click();
  await expect(panel.locator('section[data-pack="petstore"]')).toBeVisible();
  await g.frame(2);
  g.save();
});

// ── Side panel: situations ──────────────────────────────────────────────────────────────────────────────────────

test('situations change what the page shows', async () => {
  const g = gif('situations', 'side');
  await refresh('list'); // the real API
  await g.frame();
  await g.mark(panel.getByTestId('situation-filter'));
  await panel.getByTestId('situation-filter').fill('finds pets by status');
  await g.frame();
  for (const [id, state] of [
    ['findPetsByStatus:example', 'list'],
    ['findPetsByStatus:empty', 'empty'],
    ['findPetsByStatus:400', 'error'],
  ] as const) {
    await g.mark(situation(id));
    await situation(id).check();
    await refresh(state);
    await g.frame();
    if (id === 'findPetsByStatus:example') await shot('situations', 'side');
    if (id === 'findPetsByStatus:400') await shot('situation-error', 'side');
    await situation(id).uncheck();
  }
  await situation('findPetsByStatus:slow').check();
  await refresh();
  await expect(shop.locator('[data-state]')).toHaveCount(0);
  await g.frame();
  await expect(shop.locator('[data-state="list"]')).toBeVisible({ timeout: 15000 });
  await g.frame();
  await situation('findPetsByStatus:slow').uncheck();
  g.save();
});

test('Add a pack or spec', async () => {
  await panel.getByTestId('add-pack').click();
  await expect(panel.getByTestId('pack-url')).toBeVisible();
  await shot('add-pack', 'side');
  await panel.getByRole('button', { name: 'Cancel' }).click();
});

test('the state gallery', async () => {
  const g = gif('gallery', 'side', 1500);
  const gallery = panel.getByTestId('gallery');
  await gallery.scrollIntoViewIfNeeded();
  await gallery.getByTestId('gallery-endpoint').selectOption('FIND_PETS_BY_STATUS');
  await g.frame();
  for (let step = 0; step < 5; step++) {
    await g.mark(gallery.getByTestId('gallery-next'));
    await gallery.getByTestId('gallery-next').click();
    await refresh();
    await shop.waitForTimeout(400);
    await g.frame();
  }
  await gallery.getByTestId('gallery-stop').click();
  g.save();
});

test('chaos, demo mode and All off', async () => {
  await situation('findPetsByStatus:example').check();
  await panel.getByTestId('chaos-level').scrollIntoViewIfNeeded();
  await panel.getByTestId('chaos-level').selectOption('heavy');
  await expect(panel.getByTestId('chaos-seed')).toBeVisible();
  // Chaos fails or slows some requests at random: refresh until one fails, so the picture shows it.
  for (let i = 0; i < 12; i++) {
    await refresh();
    await expect(shop.locator('[data-state]')).toBeVisible({ timeout: 15000 });
    if (await shop.locator('[data-state="error"]').count()) break;
  }
  await shot('chaos', 'side');
  await panel.getByTestId('chaos-level').selectOption('off');

  await panel.getByTestId('demo').check();
  await refresh('list');
  await shot('demo-mode', 'side');
  await panel.getByTestId('demo').uncheck();
});

test('Report what you see', async () => {
  const g = gif('report', 'side');
  await situation('findPetsByStatus:example').uncheck();
  await situation('findPetsByStatus:empty').check();
  await refresh('empty');
  await g.frame();
  await g.mark(panel.getByTestId('report-open'));
  await panel.getByTestId('report-open').click();
  await expect(panel.getByTestId('report-summary')).toBeVisible();
  await panel.getByTestId('report-title').fill('Empty pet list after refresh');
  await g.frame();
  await panel.getByTestId('report-note').fill('Opened the shop and pressed Refresh. Expected the dogs.');
  await g.frame(2);
  g.save();
  await panel.getByTestId('report-cancel').click();
  await panel.getByTestId('all-off').click();
  await expect(panel.getByTestId('mocked')).toHaveText('Nothing is mocked: the site uses its real API.');
  await refresh('list');
  await shot('all-off', 'side');
});

// ── DevTools panel ──────────────────────────────────────────────────────────────────────────────────────────────

test('Traffic, Mock this and the rule editor', async () => {
  await openDevtools();
  const g = gif('mock-this', 'docked', 1900);
  await refresh('list');
  await expect(rows().first()).toBeVisible();
  await g.frame();
  const row = rows().last();
  await g.mark(row);
  await row.click();
  await expect(devtools.getByTestId('inspector')).toBeVisible();
  await shot('traffic', 'docked');
  await g.frame();
  const mockThis = devtools.getByTestId('inspector').locator('[data-action="mock-this"]');
  await g.mark(mockThis);
  await mockThis.click();
  await expect(editor()).toBeVisible();
  await expect(devtools.getByTestId('rule-value-fields')).toBeVisible();
  await shot('rule-form', 'docked');
  await g.frame();
  const name = devtools.locator('[data-input="[0].name"]');
  await g.mark(name);
  await name.fill('Biscuit the Brave');
  await g.frame();
  const respond = editor().locator('[data-action="respond"]');
  await g.mark(respond);
  await respond.click();
  await refresh('list');
  await expect(shop.getByText('Biscuit the Brave')).toBeVisible();
  await g.frame(2);
  g.save();
});

test('the JSON editor marks what the spec does not allow', async () => {
  await devtools.getByTestId('rule-value-json').click();
  await expect(devtools.getByTestId('rule-value')).toHaveClass(/cm-content/);
  await devtools
    .getByTestId('rule-value')
    .fill('[\n  {\n    "id": "seven",\n    "name": "Biscuit",\n    "status": "asleep"\n  }\n]');
  await expect(devtools.getByTestId('rule-value-problems')).toBeVisible();
  await shot('rule-json', 'docked');
  await devtools.getByTestId('rule-value-sample').click();
  await editor().locator('[data-action="respond"]').click();
  await refresh('list');
});

test('edge cases', async () => {
  const g = gif('edge-cases', 'docked', 1500);
  const cases = editor().getByTestId('edge-cases');
  await cases.locator('summary').click();
  await expect(cases.locator('[data-case]').first()).toBeVisible();
  await cases.locator('[data-case]').last().scrollIntoViewIfNeeded();
  await shot('edge-cases', 'docked');
  // The cases are made from the value in the editor, so each one starts again from the spec's example.
  const ids = (await cases.locator('[data-case]').evaluateAll((els) => els.map((el) => el.getAttribute('data-case'))))
    .filter((id): id is string => !!id)
    .slice(0, 5);
  for (const id of ids) {
    await devtools.getByTestId('rule-value-sample').click();
    const button = cases.locator(`[data-case="${id}"]`);
    await g.mark(button);
    await button.click();
    await refresh();
    await shop.waitForTimeout(400);
    await g.frame();
  }
  g.save();
  await cases.locator('summary').click();
});

test('Break: hold a request and answer it by hand', async () => {
  const g = gif('breakpoint', 'docked', 1900);
  const brk = editor().locator('[data-action="break"]');
  await g.mark(brk);
  await brk.click();
  await refresh();
  await expect(devtools.getByTestId('held-banner')).toBeVisible();
  await g.frame();
  await g.mark(devtools.getByTestId('held-banner'));
  await devtools.getByTestId('held-banner').click();
  await expect(devtools.getByTestId('held-editor')).toBeVisible();
  await devtools.getByTestId('held-body').fill('{ "message": "Payment service is down" }');
  await devtools.getByTestId('held-status').fill('503');
  await shot('held', 'docked');
  await g.frame();
  const fail = devtools.getByTestId('held-editor').locator('[data-action="fail-held"]');
  await g.mark(fail);
  await fail.click();
  await expect(shop.locator('[data-state="error"]')).toBeVisible();
  await g.frame(2);
  g.save();
});

test('From the spec, AI, export', async () => {
  await devtools.getByTestId('tab-rules').click();
  await devtools.getByTestId('rule-value-sample').click();
  await editor().locator('[data-action="respond"]').click();
  await refresh('list');
  await devtools.getByTestId('add-from-spec').click();
  await devtools.getByTestId('spec-filter').fill('pet');
  await expect(devtools.locator('[data-testid="spec-operations"] [data-operation]').first()).toBeVisible();
  await shot('from-spec', 'docked');
  await devtools.locator('[data-operation="getPetById"]').click();
  await expect(editor()).toBeVisible();
  await devtools.getByTestId('ai').locator('summary').first().click();
  await devtools.getByTestId('ai').scrollIntoViewIfNeeded();
  await devtools.getByTestId('ai-prompt').fill('A sleepy old cat called Mittens, sold last week');
  await shot('ai', 'docked');
  await editor().locator('[data-action="respond"]').click();
  await devtools.getByTestId('export').locator('summary').click();
  await devtools.getByTestId('export').scrollIntoViewIfNeeded();
  await shot('export', 'docked');
});

test('Contract: the real API against the spec', async () => {
  await devtools.getByTestId('tab-traffic').click();
  const real = rows().filter({ has: devtools.locator('[data-field="drift"]') }).first();
  await expect(real).toBeVisible();
  await real.click();
  await expect(devtools.getByTestId('drift')).toBeVisible();
  await shot('drift', 'docked');
  await devtools.getByTestId('tab-contract').click();
  await expect(devtools.getByTestId('contract')).toBeVisible();
  await shot('contract', 'docked');
});
