# devtools-core

The framework-free logic of the v2 DevTools extension: packs and situations, and the messages between its panels and
its service worker. Internal to this workspace, not
published. The service worker, the page script and the panels all use it; it is tested here, without a browser.

- `parsePack(json)`: checks a pack file and returns a `Pack` (with `id` derived from `name` when missing), or throws
  a `PackError` that says where and why (`situations[2].rules[0].action: must have exactly one of …`).
- `resolveBase(pack, pageUrl, override?)`: where a pack's API is for a page — a base set by hand for the site, else
  the first environment whose `match` fits the page (`*` wildcards; a pattern without a port matches every port),
  else an environment without `match`.
- `compileSituations(packs, siteSetup, pageUrl)`: the situations a site has on → the `ConfiguredEndpoint`s for the
  page's runtime. Rules with the same key are one endpoint; rules with a condition (`path`, `query`, `headers`,
  `body`) become cases, the others the answer for every other request; the situation switched on last wins. What
  cannot be used (a pack that is gone, no base URL for the site) is left out and listed in `problems`.
- `applyEndpoints(runtime, previousKeys, endpoints)`: brings a runtime to a new set of endpoints and releases its
  `hold()`. Removes what the tool added and no longer wants; never removes an endpoint the app registered (it gets
  its own behavior back).
- `suggestBaseUrls(operations, observed)` / `findOperation(...)` / `packOperations(pack)`: where an API is served,
  worked out from the requests the page made (ported from the v1 panel).
- `specToPack(spec, options?)` / `isOpenApiSpec` / `SpecError`: an OpenAPI 3.x or Swagger 2.0 document (parsed from
  JSON or YAML) as a pack, for an API without one: the generator's `--emitPack` situations and keys
  (`toScreamingSnake(operationId)`; checked against the generated Petstore pack), each operation's JSON response
  schemas and summary, the component schemas they use (Swagger 2.0's `#/definitions/` moved to `components`), and
  the first server as the `spec` environment.
- `describeSchema(ref)` / `resolveSchema` / `inferSchema(value)` / `defaultValue` / `sampleValue(schema, root)`:
  what a form needs from a JSON Schema (merged `allOf`, first branch of `oneOf`/`anyOf`, nullable, enum, limits), a
  schema guessed from a value when there is none, a value with only the required fields, and an example value
  (the schema's own examples, defaults and enums where it has them, every field filled, `$ref`s followed, cycles cut).
- `PackSender` / `PackReceiver`: the `packs` notice sends a pack whole once per `revision` (set by the service worker
  when it stores one), then as a `PackRef`; the panel gets the same objects back, so results kept per pack stay.
  `checkPack` keeps its result per pack object, and `checkValue` dereferences a pack's components once for all its
  schemas (GitHub's pack: 0.2 s instead of 15 s).
- `operationFor(packs, key, request?)` / `responseSchemaFor(packs, key, status?, request?)` / `responseKeyFor`: the
  operation an endpoint is (by its key in a pack, else by its request's method and address in the `operationIndex`)
  and the schema of its success or error answer.
- `edgeCases(value, schema?, root?)`: variants of a value that break UIs (empty / one / 100-item lists, long, RTL and
  emoji text within `maxLength`, optional fields left out, nulls, number limits, each enum value), each with an id and
  title. The DevTools panel and the side panel's state gallery offer them.
- A site setup's `preview` (one endpoint's answer, the state gallery; compiled last as situation `preview`, so it
  wins) and `chaos` (`CHAOS_LEVELS` light / heavy plus a seed → the runtime's `MockChaos`, on the packs' addresses).
- `buildReplay(input, options?)` / `parseReplay(json)` / `replayToPack(replay)` / `replayMarkdown(replay)` /
  `replayPageUrl`: a report's replay file (`"replay": 1`: page, packs and setup, bases, traffic, page errors,
  screenshot, what was redacted), checked when read, turned into the replay pack and what to switch on, or summed up
  for a ticket.
- `Redactor` / `redactTraffic` / `summarizeRedactions`: secrets and personal data out of traffic, addresses and texts
  (`SENSITIVE_HEADERS`, `SENSITIVE_NAMES`, e-mail addresses and tokens by their look, plus names you add).
- `toHar(traffic)` / `harToReplay(har)`: HAR 1.2 out (each entry says what answered it) and in (API calls only).
- `parseCurl(command)`: method, URL, headers and body of a cURL command.
- `endpointsFromRules(rules)` / `playwrightPlan` / `toPlaywrightSpec` / `toVitestSnippet` / `toPack`: what a page runs,
  written as a Playwright test, `mockEndpoint` providers or a pack. The v2 e2e checks that the Playwright plan answers
  byte for byte as the extension did.
- `operationIndex(packs, pageUrl, bases?)` / `findIndexedOperation` / `schemaForStatus` / `checkValue` / `driftOf` /
  `checkPack`: the contract. A real JSON answer is matched to its operation (method and path template under the
  pack's base; the most literal template of a pack wins, the first pack with a schema decides) and checked against the
  response schema for its status (exact code, `2XX`, `default`) with `@cfworker/json-schema`'s `Validator`; problems
  come as readable paths (`items[2].price`), leaf problems only, at most `MAX_PROBLEMS`. `checkPack` lists situations
  whose own answers no longer fit their pack's schemas (stale). `toJsonSchema` rewrites OAS `nullable` and v1's
  `#/definitions/` refs.
- `valueDiff(real, mock)` / `mockValueFor(packs, packId, operationId, status)`: where a real answer differs in shape
  from what a pack mocks the operation with (missing, extra, other type; values too with `values: true`).
- `migrateV1(stored)` / `v1ScenarioToPack(scenario, packs, bases)` / `isV1Scenario` (`V1_KEYS`): version 1's storage
  as packs — one per spec (`v1-<specId>`, its base as an environment, its response schemas and components), a
  situation per panel-managed endpoint with an answer set ("…: as set in v1") or in catch mode (a breakpoint), and a
  "Scenarios (from v1)" pack with a situation per saved scenario. A v1 scenario file is turned into a pack by looking
  its keys up in the site's packs. What cannot be placed (no method or path known) is listed in `skipped`.
- `locateJson(text, path)` / `parseReadablePath(path)`: where the value at a `checkValue` path is in a JSON text
  (`from`, `to`, and whether it is an object or array), so an editor can mark a problem where it is.
- `generateValue(options, call)` / `extractJson` / `schemaForPrompt` / `usedComponents` / `isSelfContained`
  (`AI_SYSTEM`): AI generation without a provider. The response schema (with only the components its `$ref`s reach)
  and the user's words go to `call`; the reply is read as JSON (prose and fences allowed), checked with `checkValue`,
  and what does not fit is sent back up to `maxRepairs` (2) times. The schema goes as a constraint only when it has no
  `$ref`. The panels app supplies the providers (Anthropic SDK, Chrome Prompt API, Ollama).
- `shell-messages.ts`: the extension's own messages — panel requests (`get-site`, `enable-site`, `add-pack`,
  `set-situation`, `set-base`, `all-off`, `set-demo`, `set-preview`, `set-chaos`, `open-replay`, …), the service worker's notices, what a page is told to
  apply, port names and `sitePattern(origin)`.
- `extensionConnection(tabId)` / `loopbackConnection(channel)`: a panel's link to a tab's runtime (a protocol client)
  and to the service worker, over a port that reconnects when the worker sleeps. Used by the side panel
  (`apps/devtools-panel-v2`) and the extension's DevTools panel.

A pack (`"pack": 1`):

```jsonc
{
  "pack": 1,
  "id": "petstore",
  "name": "Petstore",
  "environments": {
    "staging": { "match": "https://staging.shop.example/*", "base": "https://staging-api.shop.example/v3" },
    "spec": { "base": "/api/v3" }, // no match: the fallback
  },
  "situations": [
    {
      "id": "no-pets",
      "title": "No pets for sale",
      "group": "pet",
      "rules": [
        {
          "key": "FIND_PETS_BY_STATUS", // optional: the generated mock key
          "match": { "method": "GET", "url": "{base}/pet/findByStatus", "query": { "status": "available" } },
          "action": { "value": [] }, // a runtime answer: value, error, networkError, …
        },
      ],
    },
  ],
  // optional: response schemas per operation, for forms and edge cases; $refs point into components
  "operations": { "findPetsByStatus": { "responses": { "200": { "type": "array", "items": { "$ref": "#/components/schemas/Pet" } } } } },
  "components": { "schemas": { "Pet": { "type": "object" } } },
}
```

The generator writes a starter pack for a lib with `--emitPack`. See [the design note](../../docs/design/devtools-v2.md).

```bash
npx nx test devtools-core
npx nx typecheck devtools-core
npx nx lint devtools-core
```
