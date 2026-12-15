import { expect, test, type Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, PETSTORE_PACK, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// Phase 8: the real API against its spec (drift), and version 1's data moved into packs. The test server's real API
// answers `["real"]` to everything, which is not what the Petstore spec says a pet list is: a contract break.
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

test('version 1 data in storage becomes packs, said once in the side panel', async () => {
  await ext.worker.evaluate(async () => {
    await chrome.storage.local.set({
      oarm_specs: {
        petstore: {
          specId: 'petstore',
          baseUrl: '/api/v3',
          mocks: [{ tokenName: 'FIND_PETS_BY_STATUS', operationId: 'findPetsByStatus', path: '/pet/findByStatus', method: 'get', tag: 'pet' }],
          responseSchemas: { findPetsByStatus: { type: 'array', items: { $ref: '#/definitions/Pet' } } },
          rawDefinitions: { Pet: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } },
        },
      },
      oarm_local_mocks: {
        FIND_PETS_BY_STATUS: {
          meta: { specId: 'petstore', operationId: 'findPetsByStatus', path: '/pet/findByStatus', method: 'get', tag: 'pet' },
          catchMode: false,
          override: { value: [{ name: 'Set in v1' }] },
        },
      },
      oarm_scenarios: {
        'Sold out': { name: 'Sold out', savedAt: 1, mocks: [{ key: 'FIND_PETS_BY_STATUS', value: [], catchMode: false }] },
      },
    });
    await chrome.storage.session.set({ oarm_catch_1: { FIND_PETS_BY_STATUS: true } });
  });

  const panel = await openPanel('side');
  await panel.getByTestId('allow-site').click();
  await expect(panel.getByTestId('v1-migrated')).toContainText('2 packs');
  const stored = await ext.worker.evaluate(async () => ({
    packs: Object.keys(((await chrome.storage.local.get('oarm_v2_packs'))['oarm_v2_packs'] ?? {}) as object).sort(),
    v1Kept: Object.keys(await chrome.storage.local.get(['oarm_local_mocks', 'oarm_scenarios', 'oarm_specs'])).length,
    catches: Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('oarm_catch_')),
  }));
  expect(stored).toEqual({ packs: ['v1-petstore', 'v1-scenarios'], v1Kept: 3, catches: [] });

  // The answer set in v1 is a situation of the migrated pack, and answers the page.
  await panel.getByTestId('pack-picker').selectOption('v1-petstore');
  await panel.locator('input[data-situation="FIND_PETS_BY_STATUS:v1"]').check();
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText('200 [{"name":"Set in v1"}]');
  await panel.locator('input[data-situation="FIND_PETS_BY_STATUS:v1"]').uncheck();

  await panel.getByTestId('v1-dismiss').click();
  await expect(panel.getByTestId('v1-migrated')).toHaveCount(0);
  await panel.reload();
  await expect(panel.locator('section[data-pack]')).not.toHaveCount(0);
  await expect(panel.getByTestId('v1-migrated')).toHaveCount(0);
  await panel.close();
});

test('a v1 scenario file is added as a pack, answered at the address of the site\'s Petstore pack', async () => {
  const panel = await openPanel('side');
  await panel.getByTestId('add-pack').click();
  await panel.getByTestId('pack-file').setInputFiles(PETSTORE_PACK);
  await panel.getByTestId('pack-picker').selectOption('petstore');
  await expect(panel.locator('section[data-pack="petstore"]')).toBeVisible();
  const file = test.info().outputPath('v1-scenario.json');
  writeFileSync(file, JSON.stringify({ name: 'From v1', savedAt: 1, mocks: [{ key: 'FIND_PETS_BY_STATUS', value: [{ name: 'Scenario pet', photoUrls: [] }], catchMode: false }] }));
  await panel.getByTestId('add-pack').click();
  await panel.getByTestId('pack-file').setInputFiles(file);
  await panel.getByTestId('pack-picker').selectOption('v1-scenario-from-v1');
  await expect(panel.locator('section[data-pack="v1-scenario-from-v1"]')).toBeVisible();
  await panel.locator('input[data-situation="scenario:from-v1"]').check();
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText('200 [{"name":"Scenario pet","photoUrls":[]}]');
  await panel.locator('input[data-situation="scenario:from-v1"]').uncheck();
  await panel.close();
});

test('a real answer that is not what the spec says is marked in Traffic and summed up in Contract', async () => {
  const panel = await openPanel('devtools');
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText('200 ["real"]');

  const row = panel.locator('.row[data-outcome="real"]', { hasText: '/pet/findByStatus' }).last();
  await expect(row.locator('[data-field="drift"]')).toBeVisible();
  await row.click();
  const drift = panel.getByTestId('drift');
  await expect(drift).toHaveAttribute('data-fits', 'false');
  await expect(drift.locator('[data-path="[0]"]').first()).toBeVisible();
  await expect(panel.getByTestId('mock-diff')).toBeVisible();

  await panel.getByTestId('tab-contract').click();
  const op = panel.locator('[data-testid="contract-operation"][data-operation="findPetsByStatus"]').first();
  await expect(op).toContainText('not as the spec says');
  await expect(op).not.toHaveAttribute('data-drifted', '0');
  await panel.close();
});
