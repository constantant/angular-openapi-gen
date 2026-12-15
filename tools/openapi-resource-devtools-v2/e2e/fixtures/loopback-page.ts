// The page side of the loopback harness: a real mock runtime, served over a BroadcastChannel to a panel opened in
// another tab of the same origin (panel.html?loopback=NAME). No extension is involved.
import { installMockInterception } from '@constantant/openapi-resource-mocks/runtime';
import { broadcastChannelTransport, serveRuntime } from '@angular-openapi-gen/devtools-protocol';

const channel = new URLSearchParams(location.search).get('loopback') ?? 'oarm-loopback';
const runtime = installMockInterception();
runtime.observeRequests();
runtime.recordTraffic();
serveRuntime(runtime, broadcastChannelTransport(channel, 'runtime'));

const result = document.getElementById('result') as HTMLOutputElement;
document.getElementById('load')?.addEventListener('click', async () => {
  try {
    const response = await fetch('/api/pets');
    result.textContent = `${response.status} ${await response.text()}`;
  } catch (error) {
    result.textContent = `failed: ${error instanceof Error ? error.message : String(error)}`;
  }
});
