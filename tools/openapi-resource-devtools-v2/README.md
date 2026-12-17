# OpenAPI Resource Mocks — v2 extension shell (preview)

Phases 2–4 of the [v2 design](../../docs/design/devtools-v2.md): the extension shell, packs of situations, and the
side panel. It is built and tested here but **not released**: the shipped extension is still v1 (`tools/openapi-resource-devtools`),
and this one replaces it once the v2 panel reaches parity. Both can be loaded side by side.

**Using it?** Read the [user guide](guide/README.md): every feature, with screenshots and GIFs, for testers, product
owners and developers. Its pictures are made by `npx nx run openapi-resource-devtools-v2:guide-media` (needs `ffmpeg`),
which drives the e2e build through `guide/capture.ts` and rewrites `guide/media/`.

## What is in it

| Part | File | Job |
| --- | --- | --- |
| Manifest | `manifest.json` | `activeTab`, `scripting`, `sidePanel` and `storage`, plus `optional_host_permissions: ["<all_urls>"]` and a toolbar `action`. No static content script, no `tabs`; none of these shows an install warning |
| Page runtime | `src/page/inject.ts`, `indicator.ts` | MAIN world, document start: installs the mock runtime, holds requests until the situations arrive (1.5 s at most), serves the runtime (`serveRuntime`) over DOM events, applies situations (`applyEndpoints`), shows the "Mocked" indicator |
| Relay | `src/page/content.ts` | Isolated world, document start: DOM events ↔ a port to the service worker. Checks what the page sends; passes on what to apply and "All off" |
| Service worker | `src/background/sw.ts`, `sites.ts`, `packs.ts` | Relays the protocol between a tab's page and its panels; switches sites on and off; keeps packs, what each site has on and demo mode; sends each page what to apply; sets the toolbar badge; opens the side panel from the toolbar icon. Keeps no mock state |
| Side panel | `app/` ← [`apps/devtools-panel-v2`](../../apps/devtools-panel-v2) | The Angular panels app, copied in by the build. Its side panel is the everyday surface: site, pack, situations, where the API is, All off, demo mode |
| DevTools panel | `src/devtools/devtools.ts` → `app/app.html?surface=devtools` | The panels app's DevTools surface: Traffic, Rules and Situations for the inspected tab |

The shell messages between panels and the service worker, and the panels' port connection, are in
[devtools-core](../devtools-core/README.md) (`shell-messages.ts`, `connection.ts`), shared by both panels.

**A site is off until the user allows it.** "Allow on this site" in either panel asks for the host permission (the
browser's prompt names the site), then the service worker registers the two document-start scripts for the host (all
ports) and patches the open tab in place. Turning it off unregisters them and gives the permission back; the open page
keeps the patch until it reloads.

## Packs and situations

A **pack** is a JSON file of **situations** for one API ("Finds Pets by status: empty list", "Server unreachable");
the format and how situations combine are in [devtools-core](../devtools-core/README.md). The generator writes a
starter pack per lib with `--emitPack` (`libs/petstore-data-access/src/api.pack.json`).

- **Load** a pack in the side panel from a link or a file. It is checked first; a broken one is refused with the reason.
- **No pack? Load the API's OpenAPI spec** the same way (JSON or YAML; OpenAPI 3.x or Swagger 2.0). The panel makes a
  pack from it (`specToPack` in devtools-core): the same starter situations and keys as the generator's `--emitPack`
  (example data, empty list, each documented error, 401, slow; server unreachable, server error), the response schemas
  for the form, edge cases, Contract and AI, and the spec's first server as where the API is. Only the component
  schemas the responses use are kept. A spec example that does not fit its own schema is replaced with one made from
  the schema, so a new pack does not start out stale. Reading and converting run in a Web Worker
  (`read-pack.worker.ts`), so the panel stays responsive: GitHub's 9.5 MB spec (3,900 situations) loads in about
  2 s. The extension has `unlimitedStorage`, so large packs fit.
- **Big packs stay quick.** The service worker keeps packs in memory and writes them only when one changes
  (switching a situation writes the site's setup alone). Each stored pack has a `revision`, and a panel gets a pack
  whole once per revision, then as a reference (`PackSender` / `PackReceiver` in devtools-core), so what the panels
  work out from a pack (its check against its schemas, the state gallery) is kept while it does not change. Only open
  situation groups are drawn, and a pack's description is cut to two lines.
- **Where the API is** comes from the pack's environment for the site. It can be set by hand, and the panel suggests
  it from the requests the page makes (`Use https://petstore.swagger.io/v2 (the page used it for 3 operations)`).
- **Switch situations on** per site. They are kept in `chrome.storage.local` (`oarm_v2_packs`, `oarm_v2_setups`), so
  they apply on every load of the site, from its first request: the page holds requests until the service worker
  has sent what to apply.
- **Knowing what is mocked:** a pill on the page ("Mocked: 2 situations") with **All off**, the number of
  situations on the toolbar icon of the tab, and the same line at the top of the side panel.
- **Demo mode** (side panel, for every site): the pill shrinks to a dot until it is clicked; the toolbar count stays.

Rules made in the DevTools panel (Mock this, Respond, a breakpoint, …) live only in the page's runtime and are gone
after a reload; to keep one, it belongs in a pack (saving the current state as a situation is a later phase).

## The side panel

The toolbar icon opens it for that tab (`chrome.sidePanel.setOptions({ tabId, path })` + `open()`): it follows the
tab, hides while another tab is in front, and comes back with it. The click grants `activeTab`, which lets the panel
read the tab's address before the site is allowed; without it (a tab the panel was not opened from, on a site that
is not allowed) the panel says to click the icon on that tab. It is `app/app.html?surface=side&tabId=N`, so it also
opens as a normal tab, which is how the e2e tests drive it.

What it shows, top to bottom: the site; "Allow on this site" while it is off; what is mocked now and **All off**; the
pack (a picker when there are several, with a note when situations are on in another pack), where its API is, and its
situations as switches by group with a search; then adding a pack, demo mode and "Turn off on this site". Empty
states explain the next step in plain words; all texts are in `apps/devtools-panel-v2/src/app/strings.ts`.

- **State gallery**: pick an endpoint of the pack and step through its states with ‹ ›: the pack's situations for it
  (example data, empty list, each error, slow), Loading, and edge cases of the example (empty, one or 100 items, very
  long, right-to-left and emoji text, optional fields left out, nulls, number limits, each enum value). The open page
  changes without a reload: the runtime reloads the app's live requests. **Edit** opens the shown answer in a form
  (made from the pack's schema), **Show this** shows the edited one, **Stop** goes back to the situations. The state
  shown wins over situations and stays until stopped or All off.
- **Report what you see**: collects the page's address and title, what is mocked (packs, situations, the state
  shown, chaos with its run), every request with its answer (the traffic log), the page's errors (uncaught errors,
  rejected promises, `console.error`, kept by `inject.js`) and a screenshot (only when the panel was opened from the
  page's tab, which grants `activeTab`). Before anything is saved, credential headers (`Authorization`, `Cookie`, API
  keys), sensitive query parameters and JSON fields (passwords, tokens, e-mail addresses, phone numbers, card
  numbers, …) and e-mail addresses and tokens in any text are replaced with `[redacted]`; the panel lists what was
  taken out (names, never values). Save a **replay file** (`.oarm-replay.json`), a **HAR** file or a **Markdown
  summary** for the ticket. Nothing is uploaded.
- **Open a replay…**: a replay file, or a HAR file from any browser's Network panel. It becomes the pack "Replay: …"
  (opening another one replaces it) and switches on: the real API's answers as recorded ("Answers as recorded"),
  then the situations that were on, then the state shown, with the same chaos run. "Go to the reported page" opens
  the same path on this site. Addresses under the main pack's API use `{base}`, so on another server (a developer's
  own) set where the API is, as for any pack.
- **Chaos**: Off, Light (5% fail with 503, 2% network errors, 0.2–1.5 s latency) or Heavy (20% fail, 5% network
  errors, 5% time out, 0.5–4 s). It applies to the pack's API addresses only. Every run has a number ("Run N"): a
  reload replays the same failures in the same order; **New run** rolls a new one. The page's pill says "· chaos".

## First run, demo pack and store listing

- Installing opens a welcome page (`app/app.html?surface=welcome`, from `chrome.runtime.onInstalled`; updates open
  nothing): pin the icon, open the app and click it, allow the site, add a pack. It also offers the demo and points
  developers to the DevTools tab. It uses no connection.
- While a site has no pack, the side panel offers **Add the demo pack**: the Petstore starter pack the generator
  writes (`libs/petstore-data-access/src/api.pack.json`), copied into the extension as `demo/petstore.pack.json`.
  Its API address is the spec's relative `/api/v3`, so it works on the public Swagger Petstore page
  (https://petstore3.swagger.io/, "Try it out") and on api-explorer. Checked by hand on the live page; the e2e
  (`e2e/onboarding.spec.ts`) runs it on the local Petstore fixture.
- The Chrome Web Store listing (texts, permission justifications, privacy answers) is `store/listing.md`, the
  privacy policy `PRIVACY.md`. `npx nx run openapi-resource-devtools-v2:store-screenshots` makes the five 1280×800
  screenshots into `dist/tools/openapi-resource-devtools-v2-store/` (a demo shop, `e2e/fixtures/shop.html`, served
  as `https://shop.example` with the side panel drawn beside it).
- Release 2.0.0 is gated on the usability check: `docs/design/devtools-v2-usability.md`.

## The DevTools panel

For developers, in their words. The top bar shows the site (with Allow / Turn off) and whether a page is connected;
a banner says when requests are waiting for an answer.

- **Traffic**: every request of the page, as the runtime records it (`recordTraffic()`, switched on by `inject.js`, or
  by the panel's `record-traffic` command for a runtime the app installed itself): what answered it (Mocked, Real,
  Waiting, No response, Aborted, Refused), status, time. Filter by text or outcome, Clear. The inspector shows the
  request's headers and body and the response's body (JSON or text up to 256 KB). One click:
  - **Mock this**: from now on the request is answered as it just was (the real response, errors included);
  - **Break**: from now on it is held until answered; **Fail**: from now on it gets a 500.

  A request that matched a rule changes that rule; any other gets a new rule for its method, host and path (key
  `GET api.shop.test/v1/cart`). The panel then shows the rule.
- **A waiting request** opens in an editor: Respond (status, delay, body), Fail, Continue to server, or Drop (a
  network error). Bodies are a form, made from the pack's response schema when the endpoint is in a pack, else from
  the value; a JSON tab edits the text in CodeMirror (highlighting, folding, bracket matching; loaded on first use, a
  plain text area until then). The choice is remembered. Whatever the pack's schema does not allow is listed under the
  editor and underlined in the text where it is, as is the place where the text stops being JSON; **Format** indents
  it. With a schema, **Example from spec** replaces the answer with one made from it (the spec's own examples where it
  has them, every field filled) and **Required only** with just the required fields. The schema is found by the
  endpoint's key in a pack, else by the request's method and address among the operations of the site's packs and
  specs, so a request mocked from Traffic gets it too. A traffic row hit by chaos is marked.
- **Rules**: every endpoint the page has (from the app, a pack or this panel), what it answers, catch mode, held
  requests, request count. Pick one to Respond / Fail (form or JSON, status, delay), or an **edge case** of its
  answer (one click: it is applied and answered), Network error, Timeout, Break,
  Real API (an app's rule: its own answer), catch every request, or remove one this panel or a pack added. **Add a
  breakpoint** holds every request to a URL pattern (`*` one path segment, `**` any number), for one method or all.
- **Export** (Rules): what the page is answered with now, as a **Playwright test** (`installOpenApiMocks` with the same
  answers, cases and answers in turn; it opens the page and leaves the checks to you), a **component test**
  (`mockEndpoint` per endpoint of a generated lib) or a **pack file**. Rules that hold requests (breakpoints) or that the
  app decides per request are left out, and the panel lists them. Open a replay first to export what a tester saw.
- **From the spec** (Rules): every operation of the site's packs and specs, filtered by method, path or name. Pick
  one: its rule (the app's own, or a new one that reaches the real API until an answer is set) opens with an example
  made from the response schema, ready to change and Respond. The status field offers the documented statuses.
- **Add from cURL** (Rules): paste a command ("Copy as cURL"); it adds a rule for its method and path, which reaches the
  real API until you set an answer.
- **Contract**: real answers checked against the response schemas of the site's packs (packs generated with
  `--emitPack` carry them). A Traffic row whose real answer does not fit gets a ⚠ next to its status; its inspector
  says which operation and response it was checked against, lists the problems by path (`[0].name`: required) and
  how the answer differs in shape from what the pack mocks the operation with. The Contract tab sums it up per
  operation (checked, not as the spec says, the last problems) and lists situations whose own answers no longer fit
  their pack (also shown in the side panel). Only JSON answers kept by the traffic log (up to 256 KB) are checked.
- **Describe an answer (AI)**: under the editor in Rules and for a waiting request, when the endpoint has a response
  schema in a pack. Type what you want ("three sold-out pets with long names"); the model writes it, the reply is
  checked against the schema, and what does not fit is sent back up to twice. It lands in the editor; Respond sends
  it. Models (AI settings): **Claude** with your own Anthropic API key (default `claude-opus-5-5`, low effort, with
  the server-side refusal fallback; the SDK is loaded on first use), **Chrome built-in** (Gemini Nano, Prompt API) or
  **Ollama** on this computer (start it with `OLLAMA_ORIGINS="chrome-extension://*"`). Sent: the response schema with
  the components it uses, and your words; the current answer only when "Use the current answer as an example" is
  ticked; never the page or its traffic. Settings, the key included, are kept in `chrome.storage.local`
  (`oarm_v2_ai_settings`) on this computer, unencrypted: use a key you can revoke.
- **Situations**: the side panel, inside DevTools.

It runs in three modes:

- Inside DevTools: follows the inspected tab (`chrome.devtools.inspectedWindow`).
- `app/app.html?surface=devtools&tabId=N`: follows tab N from a normal tab. The e2e tests use this.
- `app/app.html?surface=devtools&loopback=NAME`: no extension at all; talks over a `BroadcastChannel` to a page of the
  same origin that runs the runtime (`e2e/fixtures/loopback.html`). Handy for working on the panel without DevTools.

Not yet: keeping a panel-made rule across reloads.

## Moving from version 1

When this extension runs with version 1's storage (that is, once it ships as the same Chrome Web Store item and
replaces v1), the service worker moves v1's data on first use (`migrateV1`): a pack per spec, `v1-<specId>`, with v1's
base URL, response schemas, and a situation per panel-managed endpoint that had an answer or catch mode; a pack
"Scenarios (from v1)" with v1's saved scenarios. Nothing is switched on. v1's keys stay as they were; v1's catch
modes (`oarm_catch_*` in session storage) are dropped. The side panel says once what was moved and what was left out.
While both extensions are installed side by side (as now, in preview) their storage is separate and nothing moves;
a scenario exported from v1's Scenarios dialog can be added with **Add a pack** → file: its keys are found in the
site's packs (the generated starter pack has every operation's key).

## Build, load, test

```bash
npx nx build openapi-resource-devtools-v2   # builds devtools-panel-v2 first → dist/tools/openapi-resource-devtools-v2 (Load unpacked)
npx nx e2e openapi-resource-devtools-v2     # builds the e2e variant and runs Playwright (needs `npx playwright install chromium`)
npx nx run api-explorer-e2e:e2e-extension-v2  # the side panel and the Petstore starter pack against api-explorer's production build
npx nx test devtools-panel-v2               # the panels app's unit tests (stores, side panel, DevTools panel, with a fake service worker)
npx nx typecheck openapi-resource-devtools-v2
npx nx run openapi-resource-devtools-v2:store-screenshots  # the Chrome Web Store screenshots
```

The e2e variant (`build-e2e` → `dist/tools/openapi-resource-devtools-v2-e2e`) grants `localhost` and `127.0.0.1` in
the manifest, because Playwright cannot click the browser's permission prompt, adds the loopback fixture page, and
draws the page indicator in an open shadow root (closed in the real build) so tests can reach it.

Not covered by the e2e tests: the panels inside real DevTools (`chrome.devtools.*`) and in Chrome's side panel
(opening it from the toolbar icon needs a click Playwright cannot make), `activeTab`, and the permission prompt.
