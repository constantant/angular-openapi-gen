// MAIN world, at document start, on sites the user allowed. Installs the mock runtime (patched fetch /
// XMLHttpRequest), serves it to the content script over DOM events, applies the situations the site has on, and
// shows the "Mocked" indicator. A page whose app bundles @constantant/openapi-resource-mocks shares the same
// runtime: whichever runs first installs it.
import { installMockInterception, type ConfiguredEndpoint } from '@constantant/openapi-resource-mocks/runtime';
import { runtimeDomTransport, serveRuntime } from '@angular-openapi-gen/devtools-protocol';
import { PAGE_EVENTS, applyEndpoints } from '@angular-openapi-gen/devtools-core';
import { mountIndicator } from './indicator';

/** How long the app's first requests wait for the extension to say what to mock. */
const HOLD_MS = 1500;

const globals = window as unknown as { __oarmV2Served__?: boolean };
if (!globals.__oarmV2Served__) {
  globals.__oarmV2Served__ = true;
  const runtime = installMockInterception();
  // Not even the app's first request goes out before the situations are applied (or the wait is over).
  runtime.hold(HOLD_MS);
  // The panels list what the page requests, mocked or not: distinct requests for API address suggestions, and
  // every request with its outcome for the DevTools panel's Traffic view.
  runtime.observeRequests();
  runtime.recordTraffic();
  serveRuntime(runtime, runtimeDomTransport(document));

  const indicator = mountIndicator(runtime, () => document.dispatchEvent(new CustomEvent(PAGE_EVENTS.allOff)));
  let applied = new Set<string>();
  document.addEventListener(PAGE_EVENTS.apply, (event) => {
    const detail = (event as CustomEvent<{ endpoints?: unknown; situations?: unknown; demo?: unknown }>).detail;
    if (!detail || !Array.isArray(detail.endpoints) || !Array.isArray(detail.situations)) return;
    applied = applyEndpoints(runtime, applied, detail.endpoints as ConfiguredEndpoint[]);
    indicator.setSituations((detail.situations as Array<{ title?: unknown }>).map((s) => String(s.title)));
    indicator.setDemo(detail.demo === true);
  });
}
