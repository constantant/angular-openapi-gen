import { expect, test, type Page, type Request } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION, PETSTORE_PACK, launchExtension, startServer, tabIdOf, type LoadedExtension, type TestServer } from './support';

// AI generation in the DevTools panel, through the real Anthropic SDK in the extension page. The Messages API is
// answered by Playwright: no key or network needed, and the test sees exactly what would be sent.
let server: TestServer;
let ext: LoadedExtension;
let site: Page;
let panel: Page;
const sent: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
const replies: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!existsSync(join(EXTENSION, 'app/app.html')), 'build openapi-resource-devtools-v2:build-e2e first');
  server = await startServer();
  ext = await launchExtension();
  await ext.context.route('https://api.anthropic.com/**', async (route) => {
    const request: Request = route.request();
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    sent.push({ headers: await request.allHeaders(), body: request.postDataJSON() as Record<string, unknown> });
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({
        id: `msg_${sent.length}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: replies.shift() ?? '[]' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    });
  });
  site = await ext.context.newPage();
  await site.goto(`${server.origin}/petstore`);
  await expect(site.locator('#result')).toHaveText('200 ["real"]');
  const tabId = await tabIdOf(ext.worker, `${server.origin}/*`);

  // A pack with response schemas, and one of its situations on, so Rules has an endpoint with a schema.
  const side = await ext.context.newPage();
  await side.goto(`${ext.base}/app/app.html?surface=side&tabId=${tabId}`);
  await side.getByTestId('allow-site').click();
  await side.getByTestId('pack-file').setInputFiles(PETSTORE_PACK);
  await side.getByTestId('situation-filter').fill('finds pets by status');
  await side.locator('input[data-situation="findPetsByStatus:empty"]').check();
  await side.close();

  panel = await ext.context.newPage();
  await panel.goto(`${ext.base}/app/app.html?surface=devtools&tabId=${tabId}`);
  await expect(panel.getByTestId('status')).toHaveAttribute('data-status', 'connected');
});

test.afterAll(async () => {
  await ext?.close();
  await server?.close();
});

test('Claude writes an answer from the spec: the reply is checked, repaired, and answers the page', async () => {
  await panel.getByTestId('tab-rules').click();
  await panel.getByTestId('rules').locator('li[data-key="FIND_PETS_BY_STATUS"]').click();
  const editor = panel.getByTestId('rule-editor');
  const ai = editor.getByTestId('ai');
  await ai.locator('summary').first().click();

  // Without a key nothing is sent.
  await ai.getByTestId('ai-prompt').fill('two pets called after planets');
  await ai.locator('[data-action="ai-generate"]').click();
  await expect(ai.getByTestId('ai-error')).toContainText('API key');
  expect(sent).toHaveLength(0);

  await ai.getByTestId('ai-settings').locator('summary').click();
  await ai.getByTestId('ai-key').fill('sk-ant-test');
  await ai.getByTestId('ai-key').blur();
  // The first reply misses a required field; the problems go back and the second one fits.
  replies.push('[{"name":"Mars"}]', '```json\n[{"name":"Mars","photoUrls":[]},{"name":"Venus","photoUrls":[]}]\n```');
  await ai.locator('[data-action="ai-generate"]').click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(ai.getByTestId('ai-busy')).toHaveCount(0);
  await expect(ai.getByTestId('ai-error')).toHaveCount(0);

  const [first, repair] = sent;
  expect(first.headers['authorization']).toBe('Bearer sk-ant-test'); // how the SDK sends an API key
  expect(first.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  expect(first.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
  expect(first.body).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', output_config: { effort: 'low' } });
  const asked = JSON.stringify(first.body['messages']);
  expect(asked).toContain('two pets called after planets');
  expect(asked).toContain('photoUrls'); // the Pet schema went along
  expect(asked).not.toContain('"real"'); // nothing from the page
  expect(JSON.stringify(repair.body['messages'])).toContain('photoUrls');

  await editor.locator('[data-action="respond"]').click();
  await site.locator('#load').click();
  await expect(site.locator('#result')).toHaveText('200 [{"name":"Mars","photoUrls":[]},{"name":"Venus","photoUrls":[]}]');
});

test('the key stays in the extension\'s storage on this computer', async () => {
  const stored = await ext.worker.evaluate(async () => (await chrome.storage.local.get('oarm_v2_ai_settings'))['oarm_v2_ai_settings']);
  expect(stored).toMatchObject({ provider: 'anthropic', anthropicKey: 'sk-ant-test', anthropicModel: 'claude-opus-5-5' });
});
