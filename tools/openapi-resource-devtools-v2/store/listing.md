# Chrome Web Store listing — version 2

What goes into the Chrome Web Store developer console for 2.0.0. Version 2 replaces version 1 under the same store
item, so the item's name stays **OpenAPI Resource Mocks** (the manifest's "v2 (preview)" name is for side-by-side
testing only and is changed at release).

## Store listing

**Name** (manifest `name`, max 75): OpenAPI Resource Mocks

**Summary** (manifest `description`, max 132):

> Put a web app into an empty list, an error or a slow server without touching its code or server. For testers, POs and developers.

(129 characters.)

**Category:** Developer Tools

**Language:** English

**Description:**

> Test the screens your app shows when things go wrong, or are just unusual, without asking a developer to fake them.
>
> OpenAPI Resource Mocks answers some of your app's API requests in the browser, so the app really shows an empty
> list, an error message, an expired session or a slow server. Nothing changes in the app or on its server, and it
> works on production builds.
>
> FOR TESTERS AND PRODUCT OWNERS
> • Open the panel from the toolbar icon, allow the site, add the pack your developers gave you (or the API's
>   OpenAPI spec) and switch situations on: "Payment fails", "Empty order list", "Session expired".
> • A mark on the page shows while anything is mocked; All off puts everything back.
> • Step one part of the app through all its states, or shake the API with random failures and slowdowns.
> • Demo mode keeps the mark small for presentations.
> • Report what you see: one file with the page, the situations, the requests and a screenshot, with passwords,
>   tokens and e-mail addresses removed. A developer opens it and sees the same thing.
>
> FOR DEVELOPERS (DevTools → API Mocks)
> • Every fetch and XHR request of the page, live, with what answered it.
> • Mock any request in a click, pause requests with breakpoints and answer them by hand.
> • Answers made from the OpenAPI schema, edited as a form or JSON with schema problems marked in place.
> • Warnings when the real API no longer matches the spec.
> • Export what you set up as a Playwright test or Vitest providers. Optional AI answers with your own key.
>
> PRIVATE BY DESIGN
> • Runs only on the sites you allow, one by one.
> • Packs, settings and reports stay in your browser. No account, no analytics, no server.
>
> Try it without an app of your own: install, open the Swagger Petstore page, click the icon, allow the site and
> choose "Add the demo pack".
>
> Open source (MIT): https://github.com/constantant/angular-openapi-gen

## Graphics

| Asset | Size | Source |
| --- | --- | --- |
| Icon | 128×128 | `icons/icon128.png` (version 1's icon until v2 has its own) |
| Screenshots | 1280×800 | `nx run openapi-resource-devtools-v2:store-screenshots` → `dist/tools/openapi-resource-devtools-v2-store/` |
| Small promo tile | 440×280 | Not made yet (optional) |

Screenshots, in order, with captions:

1. `1-situations.png`: "Switch situations on: the app shows them at once."
2. `2-error.png`: "An error from the server, without touching the server."
3. `3-empty.png`: "Empty states, slow answers and expired sessions, on demand."
4. `4-report.png`: "Report what you see, with passwords and e-mail addresses removed."
5. `5-devtools.png`: "For developers: every request, rules, breakpoints and export to tests."

## Privacy practices

**Single purpose:**

> Lets the people who build and test a web app answer that app's API requests in the browser with chosen
> situations (data, errors, delays), on the sites they allow, and inspect those requests.

**Permission justifications:**

| Permission | Justification |
| --- | --- |
| `activeTab` | To know which site the side panel was opened for when the user clicks the toolbar icon, and to take the screenshot the user asks for in a report. |
| `scripting` | To install the request-answering script and the "mocked" page mark on the sites the user allowed, and to read the page's errors for a report. |
| `sidePanel` | The extension's main interface is a side panel beside the page. |
| `storage` | To keep the user's packs and per-site settings on the device. |
| `unlimitedStorage` | Packs made from large OpenAPI specs are several megabytes. |
| Optional host permissions | Requested per site, only when the user clicks Allow; the extension does nothing on other sites. |

**Remote code:** No. All code is in the package; packs are data (JSON), never executed.

**Data usage:** The extension does not collect or transmit user data. Tick none of the data types. The
certifications to confirm: no selling of user data, no use or transfer unrelated to the single purpose, no use for
creditworthiness or lending.

(The AI feature sends the endpoint's response schema and the words the user typed to an AI provider the user
configured with their own key; that is a user-initiated request to the user's own account, described in the privacy
policy.)

**Privacy policy URL:**
https://github.com/constantant/angular-openapi-gen/blob/master/tools/openapi-resource-devtools-v2/PRIVACY.md

## Before submitting

- Make the release build (manifest `name` "OpenAPI Resource Mocks", `version` 2.0.0) and upload it to the same item
  as version 1, so the move of version 1's data (`migrateV1`) runs.
- Remake the screenshots from that build.
- The usability check (`docs/design/devtools-v2-usability.md`) has passed.
