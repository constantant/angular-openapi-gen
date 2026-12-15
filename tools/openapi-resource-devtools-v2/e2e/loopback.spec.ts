import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, startServer, type TestServer } from './support';

// The DevTools panel without the extension: it talks to a real mock runtime in another tab of the same origin over
// a BroadcastChannel. This is how the panel can be tested and worked on without Chrome DevTools.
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
  await panel.goto(`${server.origin}/app/app.html?surface=devtools&loopback=${channel}`);

  await expect(panel.getByTestId('site')).toHaveText(`Loopback: ${channel}`);
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(panel.getByTestId('tab-situations')).toHaveCount(0);

  // The page asks the real API; Traffic lists the request.
  await page.getByRole('button', { name: 'Load pets' }).click();
  await expect(page.locator('#result')).toHaveText('200 ["real"]');
  const row = panel.getByTestId('traffic').locator('[data-traffic-id]').last();
  await expect(row).toHaveAttribute('data-outcome', 'real');

  // Mock it from the panel and answer with a typed value.
  await row.click();
  await panel.getByTestId('inspector').locator('[data-action="mock-this"]').click();
  const key = `GET ${new URL(server.origin).host}/api/pets`;
  await panel.getByTestId('rule-value-json').click();
  await panel.getByTestId('rule-value').fill('["from the panel"]');
  await panel.getByTestId('rule-editor').locator('[data-action="respond"]').click();
  await expect(panel.getByTestId('rules').locator(`li[data-key="${key}"] [data-field="behavior"]`)).toHaveText('Responds 200');

  await page.getByRole('button', { name: 'Load pets' }).click();
  await expect(page.locator('#result')).toHaveText('200 ["from the panel"]');
  expect(server.realHits()).toBe(1);

  // A new page (a reload) brings a new runtime: the panel starts over with it.
  await page.reload();
  await expect(panel.getByTestId('rules-empty')).toBeVisible();
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
});
