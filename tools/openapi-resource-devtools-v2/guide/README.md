# API Mocks: user guide

API Mocks is a Chrome extension that changes what a web app's API answers, without changing the app or its server.
With a click you can see how a page looks when a list is empty, when the server fails, when the network is slow, or
when the data is strange: very long names, right-to-left text, missing fields.

It is made for everyone who checks an app:

- **Testers** switch situations on, try edge cases and send a developer a report that recreates what they saw.
- **Product owners and designers** step a screen through its states, and present with demo mode.
- **Developers** watch every request, answer or hold any of them, build answers from the OpenAPI spec, check the real
  API against its spec and turn what they set up into tests.

The pictures below show a small pet shop that loads one list of pets from the Petstore API. Your own app works the same.

> **Status:** version 2 is a preview and isn't in the Chrome Web Store yet. To try it now, see
> [Install the preview](#install-the-preview).

## Contents

- [Getting started](#getting-started)
- [Packs and specs: where the situations come from](#packs-and-specs-where-the-situations-come-from)
- [The side panel: for testers, product owners and everyone](#the-side-panel-for-testers-product-owners-and-everyone)
  - [Switch situations on](#switch-situations-on)
  - [See what's mocked, and switch it all off](#see-whats-mocked-and-switch-it-all-off)
  - [Step through states](#step-through-states)
  - [Unreliable network](#unreliable-network)
  - [Demo mode](#demo-mode)
  - [Report what you see](#report-what-you-see)
  - [Open a replay](#open-a-replay)
- [The DevTools panel: for developers](#the-devtools-panel-for-developers)
  - [Traffic: every request the page makes](#traffic-every-request-the-page-makes)
  - [Mock this, and the answer editor](#mock-this-and-the-answer-editor)
  - [The JSON editor checks the spec](#the-json-editor-checks-the-spec)
  - [Edge cases](#edge-cases)
  - [Break: hold a request and answer it by hand](#break-hold-a-request-and-answer-it-by-hand)
  - [From the spec, and from cURL](#from-the-spec-and-from-curl)
  - [Describe an answer (AI)](#describe-an-answer-ai)
  - [Export to tests](#export-to-tests)
  - [Contract: is the real API still what the spec says?](#contract-is-the-real-api-still-what-the-spec-says)
- [Privacy and safety](#privacy-and-safety)
- [Questions](#questions)
- [Install the preview](#install-the-preview)

---

## Getting started

When the extension is installed, it opens a welcome page with four steps:

1. **Pin the icon:** click the puzzle piece in Chrome's toolbar and pin API Mocks.
2. **Open the app you test, then click the icon.** The API Mocks panel opens beside the page and follows that tab.
3. **Allow it on the site.** Chrome asks once per site. API Mocks does nothing on sites you haven't allowed.
4. **Add a pack and switch situations on.**

![The welcome page](media/welcome.png)

No app at hand? The welcome page links to the public Swagger Petstore page, and the side panel offers a built-in
**demo pack** for it.

![Allow the site, then add the demo pack](media/get-started.gif)

| Before you allow the site                        | After: add a pack, a spec or the demo pack      |
| ------------------------------------------------ | ----------------------------------------------- |
| ![The site is not allowed yet](media/allow-site.png) | ![No pack yet: add one](media/packs-empty.png) |

To stop, click **Turn off on this site** at the bottom of the side panel. From the next page load nothing is changed.

## Packs and specs: where the situations come from

A **pack** is a file with ready-made situations for one API, such as "Finds pets by status: empty list". Developers
make one for their app (the
[`@constantant/openapi-resource-gen`](../../openapi-resource-gen/README.md) generator writes one with `--emitPack`) and
share it as a link or a file, so testers need no setup.

No pack? Use the API's **OpenAPI spec** (JSON or YAML, OpenAPI 3 or Swagger 2). API Mocks makes the situations from it:
example data, an empty list, each error the spec documents and a slow answer for every operation, "session expired"
where an operation needs a sign-in, and "server unreachable" and "server error" for the whole API.

Click **Add a pack or spec**, then paste a link or choose a file:

![Add a pack or spec](media/add-pack.png)

**Where the API is** shows the address the situations apply to. It comes from the pack or spec. If your app talks to
the API somewhere else (a staging server, a proxy), click **Change**. When the page has already made requests,
the panel suggests the address it saw.

## The side panel: for testers, product owners and everyone

### Switch situations on

Each situation is a checkbox, grouped by part of the API. Type in the filter to find one. Switch a situation on, then
use the app as usual: the answer comes from API Mocks, and the real server is never asked.

![Switching situations on: example data, empty list, an error, slow](media/situations.gif)

| Example data from the spec                     | A 400 error, without touching the server        |
| ---------------------------------------------- | ----------------------------------------------- |
| ![Example data](media/situations.png)          | ![An error](media/situation-error.png)          |

Several situations can be on at once. For the same request, the one switched on last wins.

### See what's mocked, and switch it all off

While anything is mocked:

- the page shows a red **Mocked** sign in the bottom corner, with its own **All off** button;
- the toolbar icon shows a count;
- the side panel says what is on.

**All off** switches every situation off: the app uses its real API again.

![All off: the shop uses its real API again](media/all-off.png)

### Step through states

**Step through states** shows one part of the page in each of its states, one after the other: example data, an empty
list, each error, then edge cases such as very long text or many items. Choose the part (an operation of the API),
then press **›** and **‹**. **Edit what it shows** opens a form to change the data on screen; **Stop** puts things back.

![The state gallery steps the pet list through its states](media/gallery.gif)

This is a quick way to review every state of a screen with a designer or product owner, or to check that none of them
breaks the layout.

### Unreliable network

**Unreliable network** makes some requests fail, hang or slow down at random, like a bad connection. Choose **A little**
or **A lot**.

Every run has a number. The same run fails the same requests again after a reload, so a problem it finds can be
repeated. **New run** picks other requests.

![Chaos: a request failed with 503](media/chaos.png)

### Demo mode

For presentations, **Demo mode** shrinks the red sign on the page to a small dot. The count on the toolbar icon stays,
so you still know something is mocked.

![Demo mode: the sign is a dot](media/demo-mode.png)

### Report what you see

Found a problem? Click **Report what you see**. API Mocks collects:

- the page's address and title;
- the situations that are on;
- every request the page made, with its answer;
- errors the page logged;
- a screenshot, if you open the panel from the toolbar icon.

Add a title and what you did, then **Save replay file**. You can also save a **HAR** file or a **Summary (Markdown)**
to paste into a ticket.

![Report what you see](media/report.gif)

Before anything is saved, the report shows what it **took out**: passwords, tokens, cookies, e-mail addresses and
similar personal data are replaced in headers, addresses and bodies. Check the screenshot yourself: it is saved as it
is.

### Open a replay

A developer (or anyone) who gets the replay file clicks **Open a replay…** and chooses it. The page then answers exactly
as it did for the tester, before and after a reload, without the real server. **Go to the reported page** opens the
address the report was made on.

**Open a replay…** also accepts a HAR file saved from Chrome's Network panel.

## The DevTools panel: for developers

Press F12 (or right-click and **Inspect**) and open the **API Mocks v2** tab. It works on the same site and the same
situations as the side panel, and adds four tabs: **Traffic**, **Rules**, **Contract** and **Situations** (the side
panel, inside DevTools).

### Traffic: every request the page makes

Traffic lists every `fetch` and XHR request as it happens: method, address, status, time, and what happened to it:
**Mocked**, **Real**, **Waiting** (held by a breakpoint), **No response** or **Aborted**.

Click a row to see the request (query, headers, body) and the response (status, headers, body). A **⚠** next to a real
answer means it doesn't match the spec; the inspector says what is different.

![Traffic and the request inspector](media/traffic.png)

Filter by method, address or rule, or show only mocked, real, held or failed requests. **Clear** empties the list.

Chrome's own Network tab shows the opposite: real requests, but not mocked ones, because those never reach the
network.

### Mock this, and the answer editor

**Mock this** on a request turns it into a **rule**: from now on that request is answered with what the real API sent.
The **Rules** tab opens on it, ready to change.

![From a real request to a mocked one, edited in a form](media/mock-this.gif)

The answer editor has two views:

- **Form:** a field for every property of the response schema. Required fields are marked with `*`; **×** removes
  an optional one; list items can be copied and removed.
- **JSON:** a code editor (next section).

Set a **Status** and a **Delay**, then:

- **Respond:** answer with this data;
- **Fail:** answer with an HTTP error;
- **Network error** or **Timeout:** no answer at all;
- **Break:** hold the request for you to answer;
- **Real API:** let it through.

**Catch every request** holds every request of this rule until you answer it.

![The form editor](media/rule-form.png)

### The JSON editor checks the spec

In the **JSON** view, everything the spec doesn't allow is underlined where it is and listed below the editor: a
missing required field, a wrong type, a value outside an enum. Invalid JSON is marked at the exact character.

- **Example from spec** fills in a complete example.
- **Required only** keeps only the required fields.
- **Format** indents the JSON.

![The JSON editor marks what the spec does not allow](media/rule-json.png)

### Edge cases

**Edge cases** offers variants of the current answer that a screen should survive. One click answers with it:

- every list empty, or many items (100);
- very long text, right-to-left text, emoji and accents;
- optional fields missing;
- numbers at zero, at their minimum and at their maximum;
- each allowed value of an enum.

![Edge cases, one click each](media/edge-cases.gif)

![The edge case buttons](media/edge-cases.png)

### Break: hold a request and answer it by hand

**Break** (on a request in Traffic or on a rule) holds the next matching request. The page waits as if the server were
slow, and the panel says **1 request is waiting for you**. You can then:

- edit an answer and **Respond**, or send it as an error with **Fail**;
- **Continue to server**: let it through;
- **Drop (network error)**: drop it.

![A held request, answered with a 503](media/breakpoint.gif)

**Add a breakpoint** in Rules holds every request whose address matches a pattern, such as
`https://api.example.com/orders/*`, optionally for one method only.

![A held request](media/held.png)

### From the spec, and from cURL

**From the spec** lists every operation of the site's packs and specs. Filter by method, path or name, then pick one:
its answer opens already filled with an example from the schema, and the status field suggests the statuses the spec
documents. Edit it and click **Respond**. This works even for endpoints the page hasn't called yet.

![From the spec: pick an operation](media/from-spec.png)

**Add from cURL** makes a rule from a command copied with **Copy as cURL** in Chrome's Network panel.

### Describe an answer (AI)

**Describe an answer (AI)** writes an answer from a sentence, such as "a sleepy old cat called Mittens, sold last week".
The result is checked against the schema and repaired if needed, then placed in the editor for you to review.

Under **AI settings**, choose the model:

- **Claude**, with your own Anthropic API key;
- **Chrome built-in** (Gemini Nano, on this computer);
- **Ollama** (on this computer).

Only the response schema and your words are sent. The page, its traffic and the current answer stay on your computer,
unless you tick **Use the current answer as an example**.

![Describe an answer](media/ai.png)

The API key is kept in the extension on this computer and sent only to `api.anthropic.com`. Use a key you can revoke.

### Export to tests

**Export** in Rules writes what the page is answered with right now as:

- a **Playwright test** that sets up the same answers with `installOpenApiMocks`;
- a **Component test (Vitest)** with `mockEndpoint`;
- a **Pack file** with one situation, to share with testers.

The export gives the same answers in tests as the extension gives in the browser.

![Export](media/export.png)

### Contract: is the real API still what the spec says?

Every real JSON answer is checked against the response schema in the site's packs. A row that doesn't fit gets a **⚠**
in Traffic, and the inspector lists the differences, and how the answer differs from the matching situation's example.

![A real answer that the spec does not describe](media/drift.png)

The **Contract** tab gathers them per operation. It also lists situations whose data doesn't fit their own pack's
schemas, so a pack that has drifted from the API is noticed.

![The Contract tab](media/contract.png)

## Privacy and safety

- **Nothing happens on a site until you allow it there**, and **Turn off on this site** stops it.
- **Nothing is uploaded.** Packs, specs, settings and reports stay in the extension on your computer. The only requests
  it makes are to pack links you enter, and AI calls you set up yourself.
- **Reports take out** passwords, tokens, cookies and personal data before they are saved, and show what they took out.
- **You always see when something is mocked:** the sign on the page and the count on the toolbar icon.

The full policy is in [PRIVACY.md](../PRIVACY.md).

## Questions

**My app doesn't change when I switch a situation on.**

- Check that the site is allowed. The side panel says so at the top.
- Check **Where the API is**: it must be the address your app calls.
- Some apps only load data once: refresh the page or move to another screen.

**I see "Mocked", but I didn't switch anything on.**
Another situation is still on, perhaps in a second pack. Click **All off**.

**Does it work with any app?**
With any web app that loads data with `fetch` or `XMLHttpRequest`, which is nearly all of them. WebSockets and
server-sent events aren't changed.

**Do I need DevTools?**
No. Everything for testers and product owners is in the side panel. DevTools is for developers.

**Why can't Chrome's Network tab see mocked requests?**
They are answered inside the page and never reach the network. Use the **Traffic** tab of the DevTools panel.

## Install the preview

Until version 2 is in the Chrome Web Store, load it from this repository:

1. Build it: `npx nx build openapi-resource-devtools-v2`.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and choose `dist/tools/openapi-resource-devtools-v2`.

After a new build, click the reload icon on the extension's card.

---

The pictures in this guide are made by `npx nx run openapi-resource-devtools-v2:guide-media` (it needs `ffmpeg`), from
the real extension on a demo page, so they can be redone whenever the panels change.
