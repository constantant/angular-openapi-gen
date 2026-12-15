// MAIN world, at document start, on sites the user allowed. Installs the mock runtime (patched fetch /
// XMLHttpRequest), serves it to the content script over DOM events, applies the situations the site has on, and
// shows the "Mocked" indicator. A page whose app bundles @constantant/openapi-resource-mocks shares the same
// runtime: whichever runs first installs it.
import { installMockInterception, type ConfiguredEndpoint, type MockChaos } from '@constantant/openapi-resource-mocks/runtime';
import { runtimeDomTransport, serveRuntime } from '@angular-openapi-gen/devtools-protocol';
import { PAGE_EVENTS, applyEndpoints } from '@angular-openapi-gen/devtools-core';
import { mountIndicator } from './indicator';
import { recordPageErrors } from './page-errors';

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
  // For reports: the page's errors, kept in page memory until someone makes one.
  recordPageErrors(window);

  const indicator = mountIndicator(runtime, () => document.dispatchEvent(new CustomEvent(PAGE_EVENTS.allOff)));
  let applied = new Set<string>();
  let chaos = '';
  document.addEventListener(PAGE_EVENTS.apply, (event) => {
    const detail = (event as CustomEvent<{ endpoints?: unknown; situations?: unknown; demo?: unknown; chaos?: unknown }>).detail;
    if (!detail || !Array.isArray(detail.endpoints) || !Array.isArray(detail.situations)) return;
    // Chaos first: applying the endpoints releases the requests held until now, and they get chaos too. Set again
    // only when it changed: setting chaos restarts its dice, and every apply would replay the start.
    const next = detail.chaos && typeof detail.chaos === 'object' ? JSON.stringify(detail.chaos) : '';
    if (next !== chaos) {
      chaos = next;
      try {
        runtime.setChaos(next ? (detail.chaos as MockChaos) : undefined);
      } catch {
        chaos = ''; // settings the runtime refuses: no chaos
      }
    }
    applied = applyEndpoints(runtime, applied, detail.endpoints as ConfiguredEndpoint[]);
    indicator.setSituations((detail.situations as Array<{ title?: unknown }>).map((s) => String(s.title)));
    indicator.setDemo(detail.demo === true);
  });
}
