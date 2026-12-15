import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, startServer, type TestServer } from './support';

// The panel without the extension: it talks to a real mock runtime in another tab of the same origin over a
// BroadcastChannel. This is how the panel can be tested and developed without Chrome DevTools.
let server: TestServer;

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'loopback.html')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
});

test.afterAll(async () => {
  await server?.close();
});

test('the panel follows and drives a real runtime through the loopback channel', async ({ context }) => {
  const channel = `loop-${Date.now()}`;
  const page = await context.newPage();
  await page.goto(`${server.origin}/loopback.html?loopback=${channel}`);
  const panel = await context.newPage();
  await panel.goto(`${server.origin}/panel.html?loopback=${channel}`);

  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');

  // The page asks the real API; the panel lists the request.
  await page.getByRole('button', { name: 'Load pets' }).click();
  await expect(page.locator('#result')).toHaveText('200 ["real"]');
  const seen = panel.getByTestId('observed').locator(`li[data-url="${server.origin}/api/pets"]`);
  await expect(seen).toBeVisible();

  // Mock it from the panel and answer with a typed value.
  await seen.getByRole('button', { name: 'Mock this' }).click();
  const rule = panel.getByTestId('rules').locator('li[data-key="GET /api/pets"]');
  await expect(rule).toBeVisible();
  await panel.getByTestId('value').fill('["from the panel"]');
  await rule.locator('[data-action="respond"]').click();
  await expect(rule.locator('[data-field="behavior"]')).toHaveText('value');

  await page.getByRole('button', { name: 'Load pets' }).click();
  await expect(page.locator('#result')).toHaveText('200 ["from the panel"]');
  await expect(rule.locator('[data-field="status"]')).toHaveText('resolved');
  expect(server.realHits()).toBe(1);

  // A new page (a reload) brings a new runtime: the panel starts over with it.
  await page.reload();
  await expect(panel.getByTestId('rules').locator('li')).toHaveCount(0);
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
});
