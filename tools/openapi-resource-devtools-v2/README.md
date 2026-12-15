# OpenAPI Resource Mocks — v2 extension shell (preview)

Phase 2 of the [v2 design](../../docs/design/devtools-v2.md): the extension shell the v2 panel will run in. It is
built and tested here but **not released**: the shipped extension is still v1 (`tools/openapi-resource-devtools`),
and this one replaces it once the v2 panel reaches parity. Both can be loaded side by side.

## What is in it

| Part | File | Job |
| --- | --- | --- |
| Manifest | `manifest.json` | `scripting` only, plus `optional_host_permissions: ["<all_urls>"]`. No static content script, no `tabs` |
| Page runtime | `src/page/inject.ts` | MAIN world, document start: installs the mock runtime and serves it (`serveRuntime`) over DOM events |
| Relay | `src/page/content.ts` | Isolated world, document start: DOM events ↔ a port to the service worker. Checks what the page sends |
| Service worker | `src/background/sw.ts`, `sites.ts` | Relays the protocol between a tab's page and its panels; switches sites on and off. Keeps no mock state |
| Panel | `src/panel/` | A minimal plain-DOM panel over `@angular-openapi-gen/devtools-protocol`, the test bed of the shell. The v2 Angular panel replaces it |

**A site is off until the user allows it.** "Allow on this site" in the panel asks for the host permission (the
browser's prompt names the site), then the service worker registers the two document-start scripts for the host (all
ports) and patches the open tab in place. Turning it off unregisters them and gives the permission back; the open page
keeps the patch until it reloads.

**Nothing is stored yet.** Mocks set from the panel live in the page's runtime and are gone after a reload. Packs and
situations (phase 3) bring persistence.

## The panel's three modes

- Inside DevTools: the "API Mocks v2" panel follows the inspected tab.
- `panel.html?tabId=N` (optionally `&origin=…`): follows tab N from a normal tab. The e2e tests use this.
- `panel.html?loopback=NAME`: no extension at all; talks over a `BroadcastChannel` to a page of the same origin that
  runs the runtime (`e2e/fixtures/loopback.html`). Handy for working on the panel without DevTools.

## Build, load, test

```bash
npx nx build openapi-resource-devtools-v2   # → dist/tools/openapi-resource-devtools-v2 (Load unpacked in chrome://extensions)
npx nx e2e openapi-resource-devtools-v2     # builds the e2e variant and runs Playwright (needs `npx playwright install chromium`)
npx nx typecheck openapi-resource-devtools-v2
```

The e2e variant (`build-e2e` → `dist/tools/openapi-resource-devtools-v2-e2e`) grants `localhost` and `127.0.0.1` in
the manifest, because Playwright cannot click the browser's permission prompt, and adds the loopback fixture page.

Not covered by the e2e tests: the panel inside real DevTools (`chrome.devtools.*`), and the permission prompt itself.
