# Privacy Policy — OpenAPI Resource Mocks (version 2)

_Last updated: 2026-12-16_

## Overview

OpenAPI Resource Mocks puts a web app into situations such as an empty list, an error or a slow server, by
answering some of the app's API requests in the page. It is used by developers, testers and product owners on apps
they work on. It does not collect, sell or share personal data, and it has no server of its own.

## Where it runs

Only on sites you allow, one by one, from the side panel or the DevTools panel. Chrome asks you before each site is
allowed. Turning a site off, or removing the extension, stops it there. On other sites it does nothing.

## Data stored on your device

Kept in `chrome.storage.local` (this browser profile only; never uploaded):

- **Packs** you add (a file, a link, an OpenAPI spec, the bundled demo pack) and replays you open.
- **What each site has set**: which situations are on, the API address set by hand, chaos settings, demo mode.
- **AI settings**, if you use AI answers in the DevTools panel: the provider, the model and, for the Anthropic API,
  the key you enter. The key is stored unencrypted in this profile; use one you can revoke.
- Whether version 1's data was moved into packs, and a few display choices (in the panel's own storage).

## Data the extension reads but does not keep

On an allowed site, the extension's script in the page sees the requests the app makes with `fetch` and
`XMLHttpRequest`, and the answers to them, so the panels can list them (method, address, headers, status and JSON
bodies up to 256 KB). This list lives in the page's memory and goes away when the page is closed or reloaded. It is
shown in the panels and is never written to disk or sent anywhere, unless you put it in a report yourself.

## Reports

**Report what you see** builds a report of the current page: its address and title, the situations that are on,
the requests listed above, the page's errors and, if you keep it, a screenshot of the tab. Before anything is saved
it removes credentials (authorization headers, cookies, tokens), e-mail addresses and fields you name, and shows you
what it removed. The report is saved as a file in your downloads. Nothing is uploaded; you decide whom to send it to.

## Network requests made by the extension

- A pack or spec **link you enter** is downloaded from that address.
- **AI answers** (DevTools panel, off until you set them up) send the response schema of the endpoint and the words
  you typed to the provider you chose: the Anthropic API with your key, Ollama on your own computer, or Chrome's
  built-in model (on the device). Nothing from the page itself is sent.

There are no other requests: no analytics, no tracking, no remote code.

## Request answering

On allowed sites, requests that match a situation you switched on are answered in the page and do not reach the
server. All other requests go to the network unchanged. A mark on the page and a count on the toolbar icon show
while anything is mocked, and **All off** turns every situation off.

## Permissions

| Permission | Why |
| --- | --- |
| `activeTab` | Know the site of the tab the side panel was opened for, and take the report's screenshot of it |
| `scripting` | Install the mock runtime and the page mark on sites you allowed, and read the page's errors for a report |
| `sidePanel` | Show the panel beside the page |
| `storage`, `unlimitedStorage` | Keep packs and settings on your device; packs made from large specs can be several megabytes |
| Optional host permissions (asked per site) | Run only on the sites you allow |

## Children

The extension is a tool for building and testing software and is not directed at children.

## Changes

Changes to this policy are published in this file, in the extension's public repository.

## Contact

Questions? Open an issue at <https://github.com/constantant/angular-openapi-gen/issues>.
