# Design note: OpenAPI Resource Mocks extension v2

_Status: **proposal** (2026-12-15). Replaces `apps/devtools-panel` and reshapes the extension shell
in `tools/openapi-resource-devtools`. Open decisions are listed at the end; where a default is
given, it is the recommendation and still needs confirmation._

## Problem

The extension was built for developers, and its design still follows the first version of the mocks,
where the app registered each endpoint under its token key. Since mocks moved to the transport layer
(`MockRuntime` patches `fetch` / `XMLHttpRequest`), the engine can mock any page, including a
production build. The panel has not followed that change, and it is only usable by people who open
DevTools, import a spec, set a base URL and edit JSON.

The people who test an app are a wider group: developers, testers, product owners, designers,
support staff. v2 is meant to be useful to all of them.

### What is wrong in v1

**Its model is built on token keys.** `MOCK_BRIDGE` (`apps/devtools-panel/src/app/mock-bridge.token.ts`,
~370 lines) keys everything by `SCREAMING_SNAKE` token names. With transport-level mocks the real
unit is a rule matched against a request; the key survives only because of the old model.

**State has four owners.**

| Owner | Holds |
| --- | --- |
| Page runtime | behaviors, catch modes, history |
| Panel | `mocks` map, `overrides`, `dismissed`, `example` |
| Service worker | `tabCatchModes` (memory + `storage.session['oarm_catch_<tabId>']`) |
| `storage.local['oarm_local_mocks']` | managed endpoints and their override |

**Discovery works by polling and timers.**

- `content.ts` sends `request-discovery` 30 times, 300 ms apart.
- The service worker reads `window.__openApiMocks__` with `executeScript`.
- The bridge waits with `setTimeout(120)` after a control (`get-state`) and with `setTimeout(150)`
  after a registration (`rediscoverSoon`).
- `__oarmPendingCatch__` pre-injection and `hold()` + `configure` both solve the same
  first-request race.

**Large specs are stored badly.** Specs are kept in `chrome.storage.local` without
`unlimitedStorage`. The GitHub spec has ~30 MB of definitions, which is why `rewrittenDefsCache`
exists.

**The manifest asks for more than it uses.** It declares a static `<all_urls>` content script,
`<all_urls>` host permissions and `tabs`, though interception is opt-in per site. That is a risk
in Chrome Web Store review and a scary install prompt for a non-developer.

**Testing does not cover the extension itself.**

- The panel e2e (`apps/devtools-panel-e2e`, 524 lines) runs against the no-op stub bridge, so it
  checks static UI only.
- The bridge, the service worker, the content script and the protocol have no tests.
- `api-explorer-e2e:e2e-extension` loads the real extension but is not part of CI.
- The panel UI has never run inside real Chrome DevTools in an automated test.

**It is invisible and unusable for non-developers.**

- It lives only in DevTools, which they never open.
- Setup (spec import, base URL, "intercept") is developer work.
- The words are developer words: rules, catch mode, passthrough, strict mode, cases.
- Responses are edited as raw JSON.
- Nothing supports their actual tasks: reaching a state, reporting a bug, demoing a feature,
  exploring edge cases.

**Smaller gaps.**

- Recording a real response into a mock is not a first-class flow.
- Scenarios are panel-local JSON and cannot become test fixtures.
- Catch mode is a per-key toggle, not a breakpoint.
- Real responses are not checked against the spec.
- The theme is hardcoded VS Code Dark+.

## Goals

1. **Anyone who tests the app can use it without developer help at the moment of use.** A tester
   opens a link and picks "Payment fails". They don't need a spec file or to set a base URL, and
   they never see JSON unless they ask for it.
2. **Developers get a more capable tool than v1.** This means traffic-first mocking, breakpoints,
   contract drift detection and export to tests.
3. **It is always clear what is mocked.** A mocked state must never be mistaken for a real one, in
   a bug report or in a demo.
4. **One engine, one protocol, one rule format.** The format is shared by the panel, `/testing`,
   `/playwright` and the extension, so a state built in the browser can be replayed in a test.
5. **The extension is tested end to end in CI,** in real Chromium.

Out of scope for 2.0: WebSocket/SSE interception, GraphQL, hosted sharing of replays (see
[Open decisions](#open-decisions)), any telemetry.

## Users and what they need

| Persona | Typical task | What v2 gives them |
| --- | --- | --- |
| **Developer** | Build against a missing or broken backend, debug, write tests | DevTools panel: traffic list, rules, breakpoints, contract drift, export to Playwright / Vitest, pack authoring |
| **Tester / QA** | Reach hard-to-reach states, explore edge cases, file bugs that reproduce | One-click situations; edge-case generator; chaos toggles; **Report** → replay file a developer can open |
| **PO / designer** | Demo before the backend is ready, review every UI state, tweak copy | Demo mode; state gallery; form-based editor |
| **Support / others** | Reproduce what a customer reported | Open a replay; switch environment inside a pack |

## Concept

### Developers author, everyone uses

```
                 ┌───────────────────────────────────────────────┐
  pack (JSON) ──▶│  Extension                                    │
  link / file /  │   ┌────────────┐            ┌──────────────┐  │
  managed policy │   │ Side panel │            │ DevTools     │  │
                 │   │ (everyone) │            │ panel (devs) │  │
                 │   └─────┬──────┘            └──────┬───────┘  │
                 │         └──── protocol v2 ─────────┘          │
                 │                   │                           │
                 │            service worker (relay + storage)   │
                 └───────────────────┼───────────────────────────┘
                                     ▼
                     page: MockRuntime (rules engine, source of truth)
```

### Two surfaces, one engine

- **Side panel** (`chrome.sidePanel`, opened from the toolbar icon): the everyday surface. It
  shows the active pack, its situations as plain switches, the "mocks are on" state, the form
  editor, Report, and the environment switch. It needs no DevTools.
- **DevTools panel**: everything in the side panel plus traffic, rules, breakpoints, contract and
  export.
- Both are the same Angular app with two entry routes, so they share components, the protocol
  client and stores. The panel also opens as a normal page (`panel.html?tabId=<n>`). That is used
  for the e2e tests and for a detached window.

As built in phase 4: the app is `apps/devtools-panel-v2`, served by the extension at
`app/app.html?surface=side&tabId=<n>` (a query parameter, not a router route). The toolbar icon opens a side panel
for that tab only (`sidePanel.setOptions({ tabId, path })`), which follows the tab and hides behind other tabs. The
click grants `activeTab`, so the panel can read the tab's address before the site is allowed; on a tab it was not
opened from it asks for that click. Demo mode is one setting for every site. The pack switcher is a native `<select>`;
the CDK is only used for `LiveAnnouncer` so far. The form editor, Report and deep links are later phases.

As built in phase 5: the DevTools panel is the same app at `app/app.html?surface=devtools` (inside DevTools it
follows `inspectedWindow.tabId`; `&tabId=<n>` or `&loopback=<name>` outside), replacing the plain-DOM test bed. Tabs
Traffic, Rules and Situations (the side panel, embedded). Traffic comes from a log kept by the runtime itself
(`recordTraffic()`, `TrafficEntry`, a `traffic` delta per change; at most 500 entries, bodies up to 256 KB), so the
panel needs no `chrome.devtools.network` and works in loopback. "Mock this", "Break" and "Fail" change the rule the
request matched, or add one keyed `METHOD host/path`. A held request is answered from an editor (respond, fail,
continue to server, drop). Breakpoints are rules with `{ break: true }` on a URL pattern. Bodies are edited as JSON in a
textarea; spec import, schema validation and generation, AI and CodeMirror are deferred to phase 8 (Contract). Rules
made here are not saved.

As built in phase 6: packs carry the response schemas of their operations (`operations.<operationId>.responses`, with
`components.schemas` as the `$ref` root; `--emitPack` writes only the components used). Every body editor (a rule, a
held request, the gallery) is a form made from that schema, or from the value when there is none, with a JSON tab;
the mode is remembered. Edge cases are computed from the value and schema (`edgeCases` in `devtools-core`): empty,
one and 100-item lists, long, RTL and emoji text within `maxLength`, optional fields left out, nulls, number limits,
each enum value. The state gallery (side panel) shows one endpoint's states in turn as a *preview* the site setup
keeps (compiled last, so it wins over situations, and switched live: the runtime reloads the page's live resources
when an answer changes, no page reload). It lists the pack's single-rule situations for that endpoint, Loading, and
the edge cases of its example; an edited state can be shown too. Chaos is a site setting (off / light / heavy, plus a
seed shown as "Run N"); the runtime rolls a seeded random per request on the pack's API addresses (503, network error,
timeout, latency), so a reload replays the same run. All off clears the preview and chaos. Not built: screenshots in
the gallery, saving an edited state as a situation, and chaos per group; CodeMirror stays deferred to phase 8.

As built in phase 7: **Report** in the side panel builds a replay (`buildReplay` in `devtools-core`, format
`"replay": 1`) from the tab's address and title, the site's packs and setup (situations, the state shown, chaos and
its seed, resolved bases), the runtime's traffic log, the page's errors (`inject.js` keeps uncaught errors, unhandled
rejections and `console.error`, read with `scripting.executeScript`) and a screenshot (`captureVisibleTab`, only when the
tab is the active one, so in practice when the panel was opened from its toolbar icon). Redaction runs before the
review: credential headers, sensitive query parameters and JSON fields by name (a default list plus names given),
e-mail addresses and tokens in any text; the review lists names and places, never values. The screenshot is kept as
it is and can be left out. Saving writes `.oarm-replay.json`, HAR or Markdown through a download; nothing is uploaded.
**Open a replay** (a replay or a HAR file) becomes one pack, id `replay`: "Answers as recorded" (the real API's answers,
the last per method, address and query), then copies of the situations that were on, then the state shown, with the
replay's chaos; addresses under the main pack's API are `{base}/…` so a developer points them at their own server. The
DevTools panel exports the page's current rules as a Playwright test (`installOpenApiMocks`, which gained a per-endpoint
`baseUrl`), `mockEndpoint` providers or a pack, and adds a rule from a cURL command. The contract test runs the
Playwright plan in a browser without the extension and compares status, content type and body with what the extension
served. Not built: v1 scenario JSON import (moved to phase 8 with the v1 migration), fields marked sensitive in a pack,
and running the exported spec file itself in CI (the e2e checks the plan it is printed from).

As built in phase 8 (contract drift and the v1 migration): the panels match each real JSON answer to an operation of the site's packs and check it against the pack's
response schema for its status (`driftOf`, `@cfworker/json-schema`'s `Validator`). Traffic marks answers that do not
fit, the inspector lists the problems by path and the shape differences from the pack's mock of that operation
(`valueDiff`), and a Contract tab sums it up per operation. Packs are checked against their own schemas too
(`checkPack`): stale situations are listed there and in the side panel. All of it runs in the panel, on what the
traffic log keeps; nothing is checked while no panel is open. Version 1's data moves into packs (see Migration from
v1).

AI generation port (phase 8): the v1 loop (prompt → reply → JSON → validate → up to two repairs) is
`generateValue` in `devtools-core`, checked with the same `checkValue` as drift, so `$ref`s resolve against the
pack's components and only the components used are sent. The panels app has the providers and settings
(`apps/devtools-panel-v2/src/app/ai/`): Claude through the official `@anthropic-ai/sdk` (browser mode, the user's
key, `claude-opus-5-5` by default at low effort, server-side refusal fallback; loaded lazily), Chrome's Prompt API
and Ollama, as in v1. Structured outputs are not used: they reject recursive schemas and numeric and length limits,
which specs have; the validate-and-repair loop covers them. The control sits under the value editor in Rules and the
held-request editor (developers only; not in the side panel). The e2e answers the Messages API from Playwright and
checks what is sent: the schema and the words, nothing from the page.

Code editor (phase 8): the value editor's JSON tab is CodeMirror 6, as in v1, in its own lazily loaded chunk (a plain
text area until it arrives, or if it cannot load; what was typed carries over). Colours come from the panel's theme
variables, so it follows light and dark. Problems are marked in place: where the text stops being JSON (CodeMirror's
own parse), and each `checkValue` problem against the pack's schema, placed by `locateJson` in `devtools-core` (a
readable path back to its place in the text; objects and arrays are marked at their opening bracket). The same
problems are listed under the editor, in the form tab too. Tab is left to move focus, not to indent.

Specs without a pack (phase 8): **Add a pack** also takes an OpenAPI spec (JSON or YAML, OpenAPI 3.x or Swagger 2.0).
`specToPack` in `devtools-core` makes it into a pack with the generator's `--emitPack` situations and keys (a test
checks this against the generated Petstore pack), its response schemas, and the first server as where the API is, so
everything that works with a pack works with a spec. Answers are built from the schema: **Example from spec** and
**Required only** in the value editor (`sampleValue`, `defaultValue`), and **From the spec** in Rules, which starts an
answer for any operation of the site's packs and specs. A rule's schema is found by its key, else by its request's
method and address, so a request mocked from Traffic gets one too.

### Concepts in plain language

| Concept | Who sees it | What it is |
| --- | --- | --- |
| **Situation** | everyone | A named, described state of the app ("Empty order list", "Session expired", "Everything slow"). One situation can set several endpoints. |
| **Pack** | everyone (as a name) | A shareable bundle: spec reference, base URL per environment, situations. |
| **Rule** | developers | What a situation is made of: match (method + URL pattern + optional query/header/body matchers) → action. |
| **Breakpoint** | developers, advanced testers | A rule whose action is "hold the request and let me decide". |
| **Replay** | everyone | A file that recreates a recorded state: the active situations, the recorded responses, the URL. |

### Rules: one serializable format

A rule is plain JSON, a superset of today's `MockBehaviorOrCases`:

```jsonc
{
  "id": "r_7f3c",
  "match": { "method": "GET", "url": "{base}/pet/findByStatus", "query": { "status": "sold" } },
  "action": { "value": [], "status": 200, "delay": 800 },
  // the runtime's own answers: { "error": {...}, "status": 402 } | { "sequence": [...] } | { "loading": true }
  //   | { "networkError": true } | { "timeout": true } | { "break": true } | { "passthrough": true }
  "operation": { "specId": "petstore", "operationId": "findPetsByStatus" }, // optional enrichment
  "key": "FIND_PETS_BY_STATUS", // optional: the generated mock key, so the rule also reaches an endpoint the app registers
  "enabled": true
}
```

As built in phase 3 (`tools/devtools-core`): rules with the same key (default: method and URL) are one endpoint;
rules with a condition become its cases and the others its answer for every other request; where situations
overlap on one endpoint, the one switched on last wins. Between endpoints the runtime's usual ranking applies (more
literal path segments first), so a whole-API wildcard does not override a specific endpoint. There is no `priority`
field yet, and packs are compiled to `configure` endpoints by the extension rather than accepted by the runtime or
the Playwright and `/testing` helpers directly.

- `{base}` resolves against the pack's environment, so one pack works on dev, staging and prod.
- The same JSON is accepted by `MockRuntime.configure`, by `installOpenApiMocks` (Playwright) and
  by `/testing`. A situation built in the browser can be replayed in a test without rewriting.
- The JSON Schema for packs, rules and replays is published from the mocks package
  (`@constantant/openapi-resource-mocks/schema`), so editors validate pack files.

### Packs

```jsonc
{
  "pack": 1,
  "name": "Petstore",
  "spec": { "url": "https://…/openapi.yaml" },           // optional; enables names, forms, validation
  "environments": {
    "staging": { "match": "https://staging.petstore.example/*", "base": "https://staging.petstore.example/api/v3" },
    "local":   { "match": "http://localhost/*",             "base": "http://localhost:4200/api/v3" },
    "spec":    { "base": "/api/v3" }                         // no match: the fallback for other sites
  },
  "situations": [
    { "id": "no-pets", "title": "No pets for sale", "description": "The shop list is empty.",
      "group": "Shop", "rules": [ /* … */ ] }
  ]
}
```

**Ways to get a pack into the extension:**

- a URL (repo raw file, CDN),
- a local file,
- a **deep link**: an `https://…#oarm=<pack-url>&situation=<id>` fragment the extension recognises
  on an opted-in site, or the "Open in extension" button of a hosted pack page,
- `chrome.storage.managed` for organisations that deploy the extension by policy.

Phase 3 built the URL and file ways; deep links and managed storage are still to come. Packs are not yet checked
against their spec when loaded (that needs the spec store of phase 6), only against the pack format.

**Who writes packs:**

- **The generator.** A new `--emitPack` option emits a starter pack. For each operation it creates
  situations from what the spec declares: example response, empty list (array responses), every
  documented error status, 401 when the operation has security, and "slow".
- **Developers,** in the DevTools panel: select rules, then "Save as situation".
- **Testers,** in the side panel: "Save current state as situation" (see Open decisions).

Packs are validated against the spec when loaded. A situation that no longer matches an operation
is flagged with "This situation no longer matches the API", instead of silently doing nothing.

### Knowing what is mocked

- **Indicator on the page.** It is a small pill, drawn in a closed shadow root by `inject.js`,
  that says "Mocked: 2 situations" and has a one-click **All off**. It can be dragged and collapsed.
- **Toolbar badge** with the number of active rules on the tab.
- **Demo mode** makes the pill discreet (a dot) for presentations; it never hides the badge.
- **Reports and replays always record what was mocked,** so a mocked state cannot be reported as
  real behaviour.

### Persona features

**Traffic (developers).** A virtualized request list, like the Network panel. Each row has a badge:
mocked, real, held, unmatched or drift. The request/response inspector extends v1's History-tab
inspector with named path params, query, body and binary badges. Every row has **Mock this**
(prefilled with the real response), **Break** and **Fail**.

**Breakpoints (developers, advanced testers).** These replace catch mode. A held request opens an
editor with status, headers, body and delay. The actions are **Continue to server**, **Respond**,
**Fail** and **Drop (network error)**. "Break on every request to /orders/*" is a rule with a URL
pattern, not a per-key toggle.

**Contract (developers).**

- Real JSON responses are validated against the spec schema (`@cfworker/json-schema` `Validator`,
  as now). A failure shows a **drift** badge with the error path.
- A diff between the real response and the active mock.
- Schema-based generation (`json-schema-faker`) and AI generation are kept from v1
  (`apps/devtools-panel/src/app/ai/`).

**Edge-case generator (testers).** It creates variants of a response from the schema:

- empty arrays, a single item, many items (100+),
- very long strings, RTL text, emoji and combining characters,
- `null` or missing for every optional field,
- minimum, maximum and zero for numbers, every enum value.

Each variant is one click and can be saved as a situation.

**Chaos (testers).** Chaos is a toggle per pack or per group: a failure rate, added latency, and an
occasional timeout or network error. It is seeded, so a report can reproduce it.

**Form editor (everyone).** It is generated from the response schema: fields, toggles, selects for
enums, tables for arrays (add, remove and duplicate rows). JSON, with CodeMirror as in v1, is the
"Advanced" tab. Without a spec, the form is inferred from the current value.

**State gallery (PO / designer).** For the current page, cycle through situations (empty, loading,
error, full, edge cases) with a "next" button. The gallery reloads the affected resources live
(`trackResource` reload, as now) and takes a screenshot of each state for review.

**Report and replay (testers → developers, support).**

- **Report** collects the URL, the pack and active situations, recorded traffic for the tab, console
  errors, a screenshot and free text.
- **Before export, secrets and personal data are redacted:** `Authorization`, `Cookie` and
  `Set-Cookie`, query parameters and fields marked sensitive in the pack or matching a
  configurable list. The user reviews what is included before exporting.
- The output is a local **`.oarm-replay.json`** file, plus HAR and Markdown summary exports.
  Nothing is uploaded by the extension.
- **Open replay** applies the recorded state to the tab: situations, plus recorded responses as
  rules. A developer reproduces exactly what the tester saw.

**Export to tests (developers).** A situation, a replay or a selection of rules can be exported as:

- a Playwright spec using `installOpenApiMocks` and the same JSON,
- a Vitest snippet using `mockEndpoint`,
- a pack file.

Import accepts HAR, cURL and v1 scenario JSON.

### UX principles

- **Plain words on every surface people other than developers use.** "Situation", "Mocked",
  "Real", "Waiting for you" (held). The terms rule, match and passthrough appear only in the
  DevTools panel.
- **Progressive disclosure.** The side panel stays small. Advanced options are one click away, not
  a second app.
- **Follow the DevTools / OS theme** (`chrome.devtools.panels.themeName`, `prefers-color-scheme`).
  Use compact density in DevTools and comfortable density in the side panel.
- **Accessible:** keyboard-first, ARIA on the CDK components, contrast checked in both themes.
- **An empty state that teaches** ("Allow on this site", "Open a pack", "Try the Petstore demo
  pack").
- **UI strings in one catalogue,** so the UI can be translated later.

## Architecture

### Page: `MockRuntime` as the single source of truth

Additive changes to `@constantant/openapi-resource-mocks` (a minor release):

- **Rules with IDs** and the extended action set: `networkError`, `timeout`, `break`, and URL
  patterns with query, header and body matchers.
- **`snapshot()`** returns all rules, held requests and recent traffic.
- **`subscribe(cb)`** delivers deltas: `rule-upserted`, `rule-removed`, `request`, `held`,
  `released`, `real`, `responded`.
- Seeded chaos.
- Traffic recording with a size cap (the existing `observeRequests` and `realResponse` grow into
  this).
- `configure()` accepts packs and situations.

Apps that bundle the runtime keep working. Token-key registration (`provideXxxMock`) becomes a rule
with `source: 'app'`.

### Protocol v2

- A shared lib, `tools/devtools-protocol`, holds message types, the version, and guards. All four
  parties import it: runtime adapter, content script, service worker and panel.
- **Handshake:** `hello{version}` → `snapshot`, then a stream of deltas. Commands are acknowledged
  by an ID, so no `setTimeout` is needed to read the result.
- **Transport:** page `CustomEvent` ↔ content script (isolated world) ↔ `runtime.Port` ↔ service
  worker ↔ panel port, one port per tab and surface.
- The v1 mechanisms are removed: the 30× discovery poll, `executeScript` discovery and state
  reads, and `__oarmPendingCatch__`. The first-request race is handled only by `hold()` +
  `configure`.

### Extension shell

- **Manifest permissions:** `storage`, `scripting`, `sidePanel`, `activeTab` (added in phase 4, see above; no install
  warning); `optional_host_permissions: ["<all_urls>"]`. There is no static content script and no `tabs` permission.
- **"Allow on this site"** requests the host permission and registers the `document_start`
  scripts for that host (`registerContentScripts`, as v1's Intercept does). The browser prompt names
  the site, which a non-developer can understand.
- **The service worker** relays messages, stores data, resolves packs, keeps the toolbar badge,
  and handles deep links. It holds no mock state of its own.

**Storage:**

| What | Where |
| --- | --- |
| Packs, rules, settings | `chrome.storage.local` (small) |
| Specs | made into packs when added (`specToPack`), so `chrome.storage.local` with `unlimitedStorage`; no separate spec store |
| Recorded traffic for reports | page memory, then the panel; IndexedDB only while a report is being prepared |

### Panel app

- **New app `apps/devtools-panel-v2`,** scaffolded with the Nx Angular application generator, per
  the workspace rule. It replaces `apps/devtools-panel` at parity and is then renamed.
- **Built on Angular 22:** zoneless, signals, InjectionToken stores (no `@Injectable`).
- **UI kit:** Angular CDK (virtual scroll, overlay, a11y, drag-drop) plus a small style layer,
  instead of Angular Material, for density, theme-following and bundle size (see Open decisions).
- **`tools/devtools-core`** is framework-free: the rule model, pack loading and validation,
  reducers over the protocol stream, edge-case generation, redaction, and exporters. Most of the
  logic lives here, where it is fast to test.

## Testing strategy

**1. Core unit tests (Vitest, no browser).**

- `devtools-core`: reducers, pack validation, redaction (with fixtures holding tokens and personal
  data), edge-case variants, and exporters (golden files).
- `devtools-protocol`: a version round-trip and a guard for every message.
- `MockRuntime`: the new actions and matchers, `snapshot` / `subscribe`, and seeded chaos.

**2. Loopback e2e (Playwright, no extension).**

- The panel's bridge token gets a second implementation over a `chrome.runtime` port shim
  (BroadcastChannel).
- The test page runs a real `MockRuntime`, and the panel runs at `panel.html` in another tab. The
  protocol, stores and UI are exercised for real, unlike the v1 stub.

**3. Real-extension e2e in CI (Playwright, Chromium new headless, unpacked extension).**

- Builds on `api-explorer-e2e:e2e-extension`, promoted into the CI `e2e` target.
- The side panel and DevTools panel are driven as `panel.html?tabId=<n>` pages.
- **Persona flows:**
  - *Tester:* open a pack deep link → allow site → turn on "Payment fails" → the indicator shows →
    Report → the replay file contains the situation, and the `Authorization` header is redacted.
  - *Developer:* open that replay → the page shows the same state → export to Playwright → the
    exported spec passes against the production build.
  - *PO:* demo mode → state gallery cycles through 4 states with no reload.
  - *Safety:* All off → no request is answered by a mock; the badge is cleared.

**4. Round-trip contract test.** A situation recorded in the panel, exported, and replayed by
`installOpenApiMocks` gives byte-identical responses. This test is what keeps the browser and the
test suite in sync.

**5. Usability check before release.** Two or three non-developers each get three tasks, with no
help: reach a state, file a report, demo a feature. Release is gated on task completion. The kit (script, tasks, what counts as done, what
to note, how to decide) and the findings of a walkthrough before the sessions are in
[devtools-v2-usability.md](devtools-v2-usability.md).

**6. Optional visual regression** on key panel states, in both themes.

## Delivery plan

| Phase | Content | Done when |
| --- | --- | --- |
| 1 | Runtime: rule IDs, new actions and matchers, `snapshot`/`subscribe`; `devtools-protocol` lib | Core and runtime unit tests green; existing mocks tests unchanged |
| 2 | Slim extension shell: optional permissions, relay-only SW, port shim for loopback | Loopback e2e runs a minimal panel against a real runtime |
| 3 | Packs and situations; indicator and badge; `--emitPack` in the generator | Petstore starter pack works on api-explorer's production build |
| 4 | Side panel: pack switcher, situations, environments, All off, demo mode | Tester flow, minus Report, passes in real-extension e2e |
| 5 | DevTools panel: traffic, rules, Mock this, breakpoints | v1 feature parity for developers |
| 6 | Form editor, edge-case generator, chaos, state gallery | PO flow passes |
| 7 | Report and replay, redaction, HAR/cURL import, export to tests | Tester → developer round trip passes; contract test green |
| 8 | Contract drift, AI generation port; v1 data migration; usability check; CWS listing and onboarding (Petstore demo pack) | Release 2.0.0 |

Phases 1–2 are the foundation. After phase 4, testers and POs can already use it, which is earlier
than the developer features. That ordering is deliberate.

Onboarding and store listing (phase 8): a welcome page opens on install (four steps, the demo, the DevTools tab for
developers), and the side panel offers **Add the demo pack** while a site has none: the generated Petstore pack,
shipped in the extension, whose relative `/api/v3` works on the public Swagger Petstore page. The listing texts,
permission justifications and privacy answers are in `tools/openapi-resource-devtools-v2/store/listing.md`, the
privacy policy in its `PRIVACY.md`, and the `store-screenshots` target makes the screenshots. Still to do for 2.0.0:
run the usability sessions, then the release build (name "OpenAPI Resource Mocks", version 2.0.0) uploaded to
version 1's store item.

## Migration from v1

- On first run, `oarm_local_mocks` becomes one pack per spec, and each managed endpoint with an
  override becomes a situation. `oarm_scenarios` entries become situations.
- Specs are moved from `storage.local` to IndexedDB. The `oarm_catch_*` session keys are dropped.
- The v1 scenario JSON format stays importable.
- As built in phase 8: `migrateV1` in `devtools-core`, run once by the service worker before it first reads the packs
  (recorded in `oarm_v2_migrated_v1`; with nothing to move, nothing is recorded). Specs do not move to IndexedDB:
  v2 has no spec store, so each spec's response schemas and components go into its `v1-<specId>` pack instead. v1's
  keys are left in place, so going back to v1 loses nothing. It only applies when v2 replaces v1 under the same
  extension id; side by side (the preview), a v1 scenario file goes through **Add a pack**.
- `docs/05-devtools.md` is rewritten. CLAUDE.md's devtools sections are updated when v2 replaces v1.

## Risks

| Risk | Mitigation |
| --- | --- |
| Two surfaces double the UI work | One app with shared components; the side panel is deliberately small |
| Packs drift from the API | Validate on load against the spec; flag stale situations |
| Personal data and secrets leak through reports | Redaction by default, a review step, local files only |
| Optional permissions mean an app that bundles its own runtime is not detected until the site is allowed | Clear empty state: "Allow on this site" |
| Page-drawn indicator collides with app UI or CSP | Closed shadow root, draggable, collapsible; injected via `scripting`, which CSP doesn't block |
| Rule format change breaks `/testing` and `/playwright` users | Additive only; old behavior shapes stay valid |

## Open decisions

1. **Who authors situations?** Default: developers in the DevTools panel and through the
   generator. Testers can save the current state as a situation in the side panel.
2. **Replay sharing.** Default for 2.0: local files only. Hosted links (gist, repo, a small
   service) are deferred to a separate security review.
3. **2.0 scope.** Should the edge-case generator, chaos and the state gallery be in 2.0, or should
   2.0 stop at packs, situations, the indicator and Report? The default is to keep them in, as
   phase 6.
4. **UI kit.** Default: CDK plus a small style layer. The alternative is staying on Angular
   Material.
5. **Migration.** Default: migrate v1 data automatically, as described above.
6. **Naming.** "Situation" vs "state" vs "scenario"; to be checked in the usability round.
