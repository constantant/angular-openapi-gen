// MAIN world, at document start, on sites the user allowed. Installs the mock runtime (patched fetch /
// XMLHttpRequest) and serves it to the content script over DOM events. A page whose app bundles
// @constantant/openapi-resource-mocks shares the same runtime: whichever runs first installs it.
import { installMockInterception } from '@constantant/openapi-resource-mocks/runtime';
import { runtimeDomTransport, serveRuntime } from '@angular-openapi-gen/devtools-protocol';

const globals = window as unknown as { __oarmV2Served__?: boolean };
if (!globals.__oarmV2Served__) {
  globals.__oarmV2Served__ = true;
  const runtime = installMockInterception();
  // The panel lists what the page requests, mocked or not.
  runtime.observeRequests();
  serveRuntime(runtime, runtimeDomTransport(document));
}
