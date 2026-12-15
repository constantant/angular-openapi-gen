# openapi-resource-gen

[![npm](https://img.shields.io/npm/v/@constantant/openapi-resource-gen)](https://www.npmjs.com/package/@constantant/openapi-resource-gen)

**Tree-shakeable, signal-native Angular API clients from OpenAPI: one `InjectionToken` per endpoint.**

The generator reads an OpenAPI 3.x (or Swagger 2.0) spec and emits one `InjectionToken` per
endpoint, each in its own `.ts` file, backed by `httpResource` or `HttpClient`. A token you never
`inject()` is dropped from the bundle, types come straight from the spec (via `openapi-typescript`),
and the output works with Angular 20+ and Nx 20+ (or the standalone CLI, no Nx needed).

- Runtime safety on request: response validation, read-only/write-only properties, date revival.
- Specs you do not own: overlays, operation filters, redirect endpoints as URL builders, server variables.
- Testing included: mocks, MSW handlers and a Chrome DevTools panel (see the mocks package).
- CI gate: `--check` fails when the generated code is out of date.

**Try it in the browser:** [NestJS API + Angular app on StackBlitz](https://stackblitz.com/github/constantant/angular-openapi-gen/tree/master/examples/stackblitz) (source:
[`examples/stackblitz`](https://github.com/constantant/angular-openapi-gen/tree/master/examples/stackblitz)).

## Installation

```bash
npm install -D @constantant/openapi-resource-gen
```

Then use it directly:

```bash
npx nx g @constantant/openapi-resource-gen:api-resource --specPath=specs/myapi.yaml --outputDir=libs/myapi-data-access/src
```

## Concept

Each endpoint becomes a typed `InjectionToken` whose value is a factory function.
Calling the token's factory function returns an `httpResource` — Angular's
signal-native HTTP wrapper (Angular 20+).

```
OpenAPI spec  →  generator  →  one .token.ts per endpoint
                                   └─ InjectionToken + typed factory function
                                   └─ export type Params / Body / Response
               →  one .security-token.ts per security scheme
                                   └─ InjectionToken<Signal<string | null>>
```

All types are derived from the generated `schema.d.ts` (via `openapi-typescript`)
so there is zero hand-written interface code and no runtime overhead from a
generated client library.

### Why one file per endpoint?

esbuild performs tree-shaking at the file boundary. A token that is never
`inject()`-ed is never imported, so the entire file is dropped from the bundle.
Bundling all endpoints into a single file would prevent this.

### `providedIn: 'none'` vs `'root'`

| Mode | Token has factory? | How to provide |
|------|--------------------|----------------|
| `'none'` (default) | No | Call the emitted `provide{Name}()` helper in `app.config.ts` or a route provider |
| `'root'` | Yes — self-registers | Just `inject()` it anywhere; Angular handles registration |

`'none'` is the default because it lets you inject the same token with different
base URL values in different route sub-trees (e.g. staging vs production,
or different micro-frontends). `'root'` is simpler but prevents per-scope
base URL overrides.

---

## Running the generator

Pass a local file path or any `https://` URL:

```bash
# From a local file
npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=specs/petstore.yaml \
  --outputDir=libs/petstore-data-access/src \
  --baseUrlToken=PETSTORE_BASE_URL

# From a remote URL (no curl step needed)
npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=https://petstore3.swagger.io/api/v3/openapi.yaml \
  --outputDir=libs/petstore-data-access/src \
  --baseUrlToken=PETSTORE_BASE_URL
```

### Without Nx (`openapi-resource-gen` CLI)

The package also ships a standalone command that takes the same options as the generator and runs in any project directory. It does not start Nx or read its project graph, so it also works where Nx cannot run, such as StackBlitz.

```bash
npx openapi-resource-gen specs/petstore.yaml   --outputDir src/api   --baseUrlToken PETSTORE_BASE_URL   --validateResponses
```

The first positional argument is `--specPath`. Booleans accept `--flag`, `--flag=false` or `--no-flag`. Run `npx openapi-resource-gen --help` to list every option. Paths are relative to the current directory. Files are formatted with prettier when it is installed.

Re-run the same command whenever your spec changes — the generator overwrites updated files and **deletes any token files that no longer correspond to an endpoint in the spec**.

### Options

| Option | Required | Default | Description |
|--------|----------|---------|-------------|
| `specPath` | yes | — | Local path **or** `https://` URL to the OpenAPI 3.x or Swagger 2.0 YAML or JSON spec |
| `outputDir` | yes | — | Output directory relative to the workspace root |
| `baseUrlToken` | no | `API_BASE_URL` | Name of the base-URL `InjectionToken` emitted alongside the endpoint tokens |
| `tagFilter` | no | all tags | Comma-separated list of OpenAPI tags to include |
| `namingConvention` | no | `kebab` | `kebab` → `find-pets-by-status.token.ts`; `camel` → `findPetsByStatus.token.ts` |
| `providedIn` | no | `none` | `none` or `root` — see table above |
| `includeMocks` | no | `false` | Emit a `.mock.ts` per endpoint plus `index.mock.ts` barrels and a `mocks.manifest.json` — requires [`@constantant/openapi-resource-mocks`](https://www.npmjs.com/package/@constantant/openapi-resource-mocks) |
| `mockHooks` | no | = `includeMocks` | Emit `mock-hook.ts` and pass every `httpResource` a token creates to it, so a mocking tool can re-run live resources when a mock is edited — see [Mock providers](#mock-providers---includemocks) |
| `includeMswHandlers` | no | `false` | Emit a `.msw.ts` per endpoint plus `index.msw.ts` barrels — requires [`msw`](https://mswjs.io) >= 2.0.0 |
| `specId` | no | derived from `baseUrlToken` | Identifier embedded in every generated `MockResourceMeta` and in `mocks.manifest.json`. Defaults to `baseUrlToken` with `_BASE_URL` stripped and lowercased (e.g. `PETSTORE_BASE_URL` → `petstore`). Must match the value used when importing the spec into the DevTools panel. |
| `dateType` | no | `string` | `string` (default — no change), `Date`, or `Temporal`. When set to `Date` or `Temporal`, emits a typed `XxxRevived` alias and a `reviveXxxDates()` helper per endpoint whose response contains `format: date-time` or `format: date` fields. |
| `readonlyResponses` | no | `false` | Wrap all `XxxResponse` and `XxxError` type aliases in `Readonly<>` to prevent accidental mutation of response data. |
| `callOptions` | no | `false` | Accept a trailing per-call `options` argument on every token function: `HttpContext`, headers, `withCredentials` and the other request fields Angular supports, plus (for `httpResource` tokens) `defaultValue`, `equal`, `injector` and `debugName`. See [Per-call request options](#per-call-request-options---calloptions) |
| `convertSwagger2` | no | `true` | Convert Swagger 2.0 specs to OpenAPI 3.0 in memory before generating. Set to `false` to reject them instead. See [Swagger 2.0 input](#swagger-20-input) |
| `readWriteMarkers` | no | `false` | Honor `readOnly` / `writeOnly` in the spec: request bodies drop server-generated properties (`id`, timestamps) and responses drop write-only ones (`password`). See [Read-only and write-only properties](#read-only-and-write-only-properties---readwritemarkers) |
| `check` | no | `false` | CLI and `generate` executor only. Write nothing, list what would change and exit non-zero when the generated output is out of date — a CI gate (`openapi-resource-gen spec.yaml --outputDir src/api --check`). |
| `navigationOperations` | no | — | Comma-separated operationIds that are browser navigations (a redirect such as an OAuth login). Their token is a URL builder `(pathParams…, params?) => string` instead of a request. A GET that only answers `301/302/303/307/308`, or an operation with `x-navigation: true`, is detected without this (`x-navigation: false` opts out). No mock or MSW handler is generated for them. |
| `serverVariables` | no | `false` | Emit one `InjectionToken` per variable of the first `servers[]` entry (`server-variables.token.ts`, typed from the spec `enum`) and build the default base URL from them — e.g. `https://{region}.example.com` yields `API_REGION`, overridable per environment. |
| `validateResponses` | no | `false` | Validate JSON responses at runtime against the spec's response schema via `httpResource`'s `parse` hook — requires [`@cfworker/json-schema`](https://www.npmjs.com/package/@cfworker/json-schema) |
| `clientType` | no | `httpResource` | `httpResource` or `httpClient`. With `httpClient` each token yields a function returning a cold `Observable<T>` via `HttpClient.request()` — `params` / `body` are plain values (no thunks or `Signal`s), auth signals are read per call, and `validateResponses` runs in a `map()`. |
| `reportProgress` | no | `false` | Report transfer progress. `httpClient` binary/multipart uploads and blob downloads yield `Observable<HttpEvent<T>>`; `httpResource` blob downloads get `reportProgress: true` (see [Upload / download progress](#upload--download-progress---reportprogress)) |
| `httpClientTags` | no | — | Comma-separated tags whose endpoints use `HttpClient`, overriding `clientType`. Errors if a tag matches no endpoint. |
| `httpClientOperations` | no | — | Comma-separated `operationId`s that use `HttpClient`, overriding `clientType`. Errors if an id matches no endpoint. |
| `overlay` | no | — | Comma-separated paths of [OpenAPI Overlay 1.0](https://spec.openapis.org/overlay/v1.0.0.html) documents applied to the spec before generating. See [Fixing a spec you don't own](#fixing-a-spec-you-dont-own---overlay-and-friends) |
| `stripPathPrefix` | no | — | Path prefix left out of the operationIds derived for operations that have none: with `/api`, `GET /api/pets/{id}` becomes `GET_PETS_ID` instead of `GET_API_PETS_ID` |
| `includeOperations` | no | all | Comma-separated `METHOD /path` entries or operationIds: generate only these. Errors if one matches nothing |
| `excludeOperations` | no | — | Comma-separated `METHOD /path` entries or operationIds to leave out (e.g. `GET /sitemap.xml`). Errors if one matches nothing |
| `excludeSecuritySchemes` | no | — | Comma-separated security scheme names to drop, or `*` for all: no security token for them, and tokens never send those credentials. Use it when an interceptor adds auth |
| `emitSchemas` | no | `false` | Write `api.schemas.json`: the JSON Schemas of every request body and documented response, for fixture checks and contract tests outside the bundle. See [JSON Schemas outside the bundle](#json-schemas-outside-the-bundle---emitschemas) |
| `emitPack` | no | `false` | Write `api.pack.json`: a starter pack of ready situations for the DevTools extension (v2 preview). See [A starter pack for the extension](#a-starter-pack-for-the-extension---emitpack) |
| `verbose` | no | `false` | Print a `+`/`~`/`-` summary of created, updated, and deleted files after generation. |

---

## Fixing a spec you don't own (`--overlay` and friends)

Specs exported by a backend framework are often almost right: no `operationId`s, a `200` without the
schema the API really returns, an endpoint that is not an API at all, an API key scheme next to the
one the browser uses. Four options change the spec in memory before anything is generated, so the
tokens, `schema.d.ts`, the mocks and the manifest all see the corrected spec. The spec file itself is
never written.

They run in this order: overlays, then `stripPathPrefix`, then the operation filters, then
`excludeSecuritySchemes`. The filters can therefore select an operation by the name an overlay or
`stripPathPrefix` gave it.

```bash
npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=specs/bonds.json --outputDir=libs/bonds-data-access/src \
  --overlay=specs/bonds.overlay.yaml \
  --stripPathPrefix=/api \
  --excludeOperations="GET /sitemap.xml" \
  --excludeSecuritySchemes="*"
```

### Overlays

An [Overlay 1.0](https://spec.openapis.org/overlay/v1.0.0.html) document is a list of actions, each
with a JSONPath `target` and either an `update` or `remove: true`:

```yaml
# specs/bonds.overlay.yaml
overlay: 1.0.0
info: { title: Fixes to the bonds API spec, version: 1.0.0 }
actions:
  - target: "$.paths['/api/token/exchange'].post"
    update:
      operationId: exchangeToken          # the token is EXCHANGE_TOKEN
      responses:
        '200':                            # the API returns a body the spec does not declare
          content:
            application/json:
              schema: { type: object, properties: { accessToken: { type: string, nullable: true } } }
  - target: "$.paths['/api/user/change-password'].post.responses['400']"
    update:                               # the real error shape (a list), so mocks and error types match it
      content:
        application/json:
          schema: { type: array, items: { $ref: '#/components/schemas/IdentityError' } }
  - target: "$.paths['/api/internal/health']"
    remove: true
```

- `update` merges into every object the target finds: nested objects are merged, arrays and other
  values are replaced. When the target itself is an array, the update is appended to it.
- `remove: true` deletes every node the target finds.
- **A target that matches nothing is an error.** When the backend fixes its spec or renames a path,
  generation fails and points at the action, instead of silently keeping a stale fix.
- Supported JSONPath: `$`, `.name`, `['name']` / `["name"]` (for paths such as `'/pets/{id}'`), `[0]`,
  `*` / `[*]` and `..`. Filter expressions (`[?(...)]`) are rejected with an error.
- Several overlays (`--overlay=a.yaml,b.yaml`) are applied in the order given.

### Names, operation filters and security schemes

- `--stripPathPrefix=/api` only affects operations **without** an `operationId` (an overlay can give
  any operation an explicit one). Two operations that end up with the same id are an error.
- `--includeOperations` / `--excludeOperations` take `METHOD /path` (`GET /pets/{id}`) or an
  operationId, including a derived one such as `get_pets_id`. The types of a removed operation are
  not in `schema.d.ts` either.
- `--excludeSecuritySchemes=ApiKey` removes that scheme's token and its entries from every security
  requirement: a requirement `[{ Bearer, Google }, { ApiKey }]` becomes `[{ Bearer, Google }]`, so no
  token can send an `X-Api-Key`. With `*` the tokens carry no auth at all, which is what you want when
  an `HttpInterceptor` adds the `Authorization` header (and refreshes it).

---

## Output structure

```
{outputDir}/
  schema.d.ts                       # openapi-typescript output, never edit manually
  api-base-url.token.ts             # InjectionToken<string> for the API root URL
  {scheme}.security-token.ts        # one per security scheme (if any)
  index.ts                          # re-exports all tag barrels + base-url + security tokens
  index.mock.ts                     # (--includeMocks) re-exports all tag mock barrels
  index.msw.ts                      # (--includeMswHandlers) re-exports all tag MSW handler arrays
  mock-hook.ts                      # (--includeMocks / --mockHooks) lets a mocking tool re-run live httpResources
  mocks.manifest.json               # (--includeMocks) machine-readable endpoints: params, body, every documented response, security
  mocks.endpoints.ts                # (--includeMocks) the same endpoints + type maps, no runtime imports (Playwright, Node tools)
  api.schemas.json                  # (--emitSchemas) JSON Schemas of every request body and response, for tools outside the bundle
  api.pack.json                     # (--emitPack) starter pack of situations for the DevTools extension
  webhooks/
    {webhook-name}.webhook.ts       # (OAS 3.1 webhooks) InjectionToken<HttpInterceptorFn> per webhook
  {tag}/
    index.ts                        # re-exports all token files in this tag folder
    index.mock.ts                   # (--includeMocks) re-exports all mock files in this tag
    index.msw.ts                    # (--includeMswHandlers) re-exports all MSW handlers in this tag
    {operation-id}.token.ts         # one file per endpoint
    {operation-id}.mock.ts          # (--includeMocks) typed mock provider per endpoint
    {operation-id}.msw.ts           # (--includeMswHandlers) MSW 2.x handler factory + pre-called array
```

Tags map to subfolders; untagged operations go into `default/`. OAS 3.1 `webhooks` map to `webhooks/`.

---

## Mock providers (`--includeMocks`)

Pass `--includeMocks` to co-generate a typed `provide{Operation}Mock()` wrapper
alongside every `.token.ts` file. This requires
[`@constantant/openapi-resource-mocks`](https://www.npmjs.com/package/@constantant/openapi-resource-mocks)
to be installed:

```bash
npm install -D @constantant/openapi-resource-mocks

npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=specs/petstore.yaml \
  --outputDir=libs/petstore-data-access/src \
  --baseUrlToken=PETSTORE_BASE_URL \
  --includeMocks
```

### Generated mock file

Each `.mock.ts` file exports a descriptor of the endpoint and a `provide{Operation}Mock(initialBehavior?)`
function. `initialBehavior` is typed against the operation's response type — no hand-written interfaces:

```typescript
// pet/find-pets-by-status.mock.ts  (generated)
import { EnvironmentProviders } from '@angular/core';
import { provideMockEndpoint } from '@constantant/openapi-resource-mocks';
import type { MockEndpoint, MockEndpointBehavior, MockResourceMeta } from '@constantant/openapi-resource-mocks';
import { PETSTORE_BASE_URL } from '../api-base-url.token';
import { provideFindPetsByStatus, type FindPetsByStatusResponse } from './find-pets-by-status.token';

const _meta: MockResourceMeta = {
  specId: 'petstore',
  operationId: 'findPetsByStatus',
  path: '/pet/findByStatus',
  method: 'get',
  tag: 'pet',
};

export const FIND_PETS_BY_STATUS_MOCK: MockEndpoint<FindPetsByStatusResponse> = {
  key: 'FIND_PETS_BY_STATUS',
  baseUrl: PETSTORE_BASE_URL,
  meta: _meta,
  provide: provideFindPetsByStatus,
};

export function provideFindPetsByStatusMock(
  initialBehavior?: MockEndpointBehavior<FindPetsByStatusResponse>,
): EnvironmentProviders {
  return provideMockEndpoint(FIND_PETS_BY_STATUS_MOCK, initialBehavior);
}
```

The mock does **not** replace the token. It registers a filter on the patched `fetch` /
`XMLHttpRequest`: requests for this method and path under the lib's base URL are answered in the
page, and the app keeps running the real token. The file is the same for `httpResource` and
`HttpClient` endpoints.

- `provide{Operation}Mock()` goes into your app (or route) providers, **next to** the real ones.
- `{OPERATION}_MOCK` is what `mockEndpoint()` from
  `@constantant/openapi-resource-mocks/testing` takes in unit tests.
- `_meta` also tells the DevTools panel which operation this is, so it can show the response schema.

### The mock hook (`--mockHooks`)

With `--includeMocks` the lib also gets a `mock-hook.ts`, and every `httpResource` token passes the
resources it creates through it:

```typescript
// mock-hook.ts  (generated)
export function trackResource<T extends { reload(): boolean }>(key: string, ref: T): T {
  (globalThis as { __oarmTrack__?: (key: string, ref: { reload(): boolean }) => void }).__oarmTrack__?.(key, ref);
  return ref;
}
```

This is what lets an edited mock refresh data that is already on screen: the mock runtime reloads
the resources of that endpoint. When no mocking tool is installed the hook is one global lookup per
created resource and nothing else — it imports nothing, so it is safe in a production bundle, where
it lets the DevTools extension do the same.

`--mockHooks` defaults to the value of `--includeMocks`. Pass `--mockHooks=false` to leave the
tokens untouched (an edit then applies to the next request), or `--mockHooks=true` without
`--includeMocks` to get only the hook. `HttpClient` tokens are never hooked: an Observable cannot be
re-run from outside.

### Usage in app.config.mock.ts

```typescript
import { ApplicationConfig, mergeApplicationConfig } from '@angular/core';
import { appConfig as baseConfig } from './app.config';
import { provideFindPetsByStatusMock } from '@myapp/petstore-data-access/mock';

const mockConfig: ApplicationConfig = {
  providers: [
    provideFindPetsByStatusMock({
      value: [{ id: 1, name: 'Rex', status: 'available', photoUrls: [] }],
      delay: 500,
    }),
  ],
};

export const mockAppConfig = mergeApplicationConfig(baseConfig, mockConfig);
```

`initialBehavior` supports:

| Shape | Effect |
|-------|--------|
| `{ value: T }` | Responds with `value` |
| `{ value: T, delay: ms }` | Responds after `ms` ms |
| `{ loading: true }` | Holds every request open |
| `{ error: unknown }` | Responds with a failing status (500 unless `status` is set) |
| `{ error: unknown, delay: ms }` | Fails after `ms` ms |
| _(omitted)_ | The request goes to the real API until a behavior is set at runtime |

`value` is the complete response type; with `--validateResponses` a mocked response is validated
like a real one. See [`@constantant/openapi-resource-mocks`](../openapi-resource-mocks/README.md)
for `status`, `headers`, progress and the runtime controls.

### Barrel imports

All mock providers for a tag are re-exported from `{tag}/index.mock.ts`; the root
`index.mock.ts` re-exports all tag barrels. The generator automatically registers a
`/mock` subpath alias in `tsconfig.base.json` alongside the main path alias, so you
can import from the mock barrel directly:

```typescript
import {
  provideFindPetsByStatusMock,
  provideAddPetMock,
} from '@myapp/petstore-data-access/mock';
```

The registered alias looks like:

```json
"@myapp/petstore-data-access/mock": ["libs/petstore-data-access/src/index.mock.ts"]
```

Mock providers are intentionally kept out of the main `index.ts` barrel so they
are never accidentally bundled into a production build.

### Stale cleanup

Re-running the generator cleans up any file it no longer produces. This includes:
- `.token.ts` / `.mock.ts` for removed endpoints
- `.security-token.ts` for removed security schemes
- `{tag}/index.ts` / `{tag}/index.mock.ts` barrel files when all endpoints for a tag are removed (e.g. after narrowing `--tagFilter`)
- `mocks.manifest.json` and `mocks.endpoints.ts` when `--includeMocks` is dropped
- `api.schemas.json` when `--emitSchemas` is dropped
- `api.pack.json` when `--emitPack` is dropped

Stale tag folders (left empty after their barrels are removed) are also deleted.

### Endpoints for Node tools (`mocks.endpoints.ts`)

The `/mock` barrel loads Angular at runtime, so a Playwright test or a Node script cannot import
it. `mocks.endpoints.ts` describes the same endpoints with **no runtime imports** (its token
imports are `import type`, erased when compiled), and the generator registers a `/endpoints` alias
for it next to `/mock`:

```typescript
import {
  ENDPOINTS, type EndpointKey, type EndpointResponses, type EndpointErrors, type EndpointBodies, type EndpointParams,
} from '@myapp/petstore-data-access/endpoints';

ENDPOINTS.GET_PET_BY_ID;
// { key: 'GET_PET_BY_ID', specId: 'petstore', operationId: 'getPetById', method: 'get',
//   path: '/pet/{petId}', tag: 'pet', responseType: 'json' }

const pet: EndpointResponses['GET_PET_BY_ID'] = { id: 1, name: 'Rex', photoUrls: [] };
const body: EndpointBodies['ADD_PET'] = pet;          // never for an endpoint without a body
// For a spec that documents JSON error bodies (petstore does not):
// const notFound: EndpointErrors['GET_ORDER']['404'] = { message: 'no order' };
```

| Export | What |
|--------|------|
| `ENDPOINTS` / `EndpointKey` | Every mockable endpoint (not navigation endpoints) as plain data, keyed like the mocks |
| `EndpointResponses[K]` | The success body (`undefined` when there is none, e.g. a 204) |
| `EndpointErrors[K][status]` | The documented error body per status (`'400'`, `'4XX'`, `'default'`); an undocumented status does not compile |
| `EndpointBodies[K]` / `EndpointParams[K]` | The request body / query params (`never` when there are none) |
| `SPEC_ID` | The `--specId` |

`mocks.manifest.json` carries the same endpoints for tools that read JSON (the DevTools panel, a
coverage report), with each endpoint's `parameters` (`name`, `in`, `required`), `requestBody`
(`mediaType`, `required`), every documented response (`status`, `mediaTypes`), `responseType` and
`security` (the alternatives, each a list of scheme names).

### JSON Schemas outside the bundle (`--emitSchemas`)

`--validateResponses` puts response schemas into the app bundle. `--emitSchemas` instead writes
them to `api.schemas.json`, which the lib never imports, for tools: checking that test fixtures
match the spec, or that a real backend still answers what its spec says.

```json
{
  "specId": "petstore",
  "components": { "schemas": { "Pet": { "type": "object", "...": "..." } } },
  "operations": {
    "ADD_PET": {
      "method": "post", "path": "/pet",
      "requestBody": { "required": true, "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Pet" } } } },
      "responses": { "200": { "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Pet" } } } }, "405": { "content": {} } }
    }
  }
}
```

- `components.schemas` sits at the same pointer as in the spec, so the spec's own `$ref`s stay
  valid, circular ones included. A response or request body given as a `$ref` to
  `components.responses` / `requestBodies` is followed.
- OpenAPI 3.0's `nullable: true` is rewritten to a `type` array, as JSON Schema has no `nullable`.
- Every documented status is listed; one without a body has empty `content`.

Validate with the whole document as the root and a `$ref` to the schema you want (`/` in a media
type is `~1` in a JSON pointer):

```typescript
import { Validator } from '@cfworker/json-schema';
import doc from '../libs/petstore-data-access/src/api.schemas.json';

const schemaOf = (key: string, status: string) =>
  ({ ...doc, $ref: `#/operations/${key}/responses/${status}/content/application~1json/schema` });

new Validator(schemaOf('GET_PET_BY_ID', '200'), '2020-12', false).validate(fixture).valid;
```

### A starter pack for the extension (`--emitPack`)

`--emitPack` writes `api.pack.json`, which the lib never imports: a pack of ready **situations** that a tester
switches on in the DevTools extension (v2 preview) without writing a mock. Per operation:

| Situation | When | Answer |
| --- | --- | --- |
| `<operationId>:example` | a JSON success response | the spec's `example` / first of `examples`, else a sample built from the schema (its own `example`, `default`, `const` and first `enum` values, plain placeholders otherwise; a circular schema stops where it repeats), with the documented status |
| `<operationId>:empty` | an array response | `[]` |
| `<operationId>:<status>` | each documented 4xx / 5xx | the error's example or sample, else `{ "message": <description> }` |
| `<operationId>:401` | a secured operation without a documented 401 | `401` |
| `<operationId>:slow` | an example exists | the example after 3 s |

Plus two for the whole API: **Server unreachable** (every request fails as a network error) and **Server error
everywhere** (500). Titles use the operation's summary (`Finds Pets by status: empty list`), groups its first tag.

The pack also carries each operation's JSON response schemas (`operations.<operationId>.responses.<status>`) and the
`components.schemas` they use, so the extension builds forms and edge cases from them.

```json
{
  "pack": 1,
  "id": "petstore",
  "name": "Swagger Petstore - OpenAPI 3.0",
  "environments": { "spec": { "base": "/api/v3" } },
  "situations": [
    {
      "id": "findPetsByStatus:empty",
      "title": "Finds Pets by status: empty list",
      "group": "pet",
      "rules": [
        {
          "key": "FIND_PETS_BY_STATUS",
          "match": { "method": "GET", "url": "{base}/pet/findByStatus" },
          "action": { "value": [] },
          "operation": { "operationId": "findPetsByStatus", "tag": "pet" }
        }
      ]
    }
  ]
}
```

- `{base}` is where the API is on a site: the spec's first server (variables take their defaults), or what is set
  in the extension, which suggests it from the requests the page makes.
- `key` is the generated mock key, so a situation also applies to an endpoint the app registers itself.
- An `action` is a mock behavior as the runtime takes it (`value`, `error`, `loading`, `networkError`, `timeout`,
  `break`, `passthrough`, `sequence`), with `status`, `headers` and `delay`.

---

## MSW handlers (`--includeMswHandlers`)

Pass `--includeMswHandlers` to co-generate [MSW 2.x](https://mswjs.io) handler files
alongside every `.token.ts`. Requires `msw >= 2.0.0`:

```bash
npm install -D msw

npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=specs/petstore.yaml \
  --outputDir=libs/petstore-data-access/src \
  --baseUrlToken=PETSTORE_BASE_URL \
  --includeMswHandlers
```

### Generated MSW file

Each `.msw.ts` file exports a handler factory and a pre-called array:

```typescript
// pet/find-pets-by-status.msw.ts  (generated)
import { http, HttpResponse } from 'msw';
import type { FindPetsByStatusResponse } from './find-pets-by-status.token';

export function findPetsByStatusHandler(body?: FindPetsByStatusResponse | null) {
  return http.get('/pet/findByStatus', () =>
    body !== undefined
      ? HttpResponse.json(body)
      : new HttpResponse(null, { status: 204 }),
  );
}

export const findPetsByStatusHandlers = [findPetsByStatusHandler()];
```

Path params (`{id}`) are converted to MSW `:id` syntax. DELETE and other no-response endpoints
emit `new HttpResponse(null, { status: 204 })` by default.

### Barrel imports

The generator registers a `/msw` path alias in `tsconfig.base.json` automatically:

```json
"@myapp/petstore-data-access/msw": ["libs/petstore-data-access/src/index.msw.ts"]
```

Use the pre-built arrays for a quick setup, or import the factory to override the response:

```typescript
import { findPetsByStatusHandlers } from '@myapp/petstore-data-access/msw';
import { findPetsByStatusHandler } from '@myapp/petstore-data-access/msw';

// In your MSW setup file:
server.use(...findPetsByStatusHandlers);

// Override with a specific response in a test:
server.use(findPetsByStatusHandler([{ id: 1, name: 'Rex', status: 'available' }]));
```

MSW handler files are intentionally kept out of the main `index.ts` barrel so they
are never bundled into a production build.

---

## Date revival (`--dateType`)

By default the generator uses `dateType: 'string'` — date/time fields stay as
`string` exactly as `openapi-typescript` emits them. Set `--dateType=Date` or
`--dateType=Temporal` to also generate a `XxxRevived` type alias and a
`reviveXxxDates()` helper for any endpoint whose response contains
`format: date-time` or `format: date` fields:

```typescript
// orders/get-order.token.ts  (generated with --dateType=Date)

// The raw response type still reflects the schema faithfully:
export type GetOrderResponse =
  paths['/orders/{id}']['get']['responses']['200']['content']['application/json'];

// Revived alias: date fields replaced with Date objects
export type GetOrderRevived = Omit<GetOrderResponse, 'createdAt' | 'updatedAt'> & {
  createdAt: Date;
  updatedAt: Date;
};

// Pure reviver function — does not mutate the raw object
export function reviveGetOrderDates(raw: GetOrderResponse): GetOrderRevived {
  const obj = raw as unknown as Record<string, unknown>;
  return {
    ...obj,
    createdAt: obj['createdAt'] != null ? new Date(obj['createdAt'] as string) : obj['createdAt'],
    updatedAt: obj['updatedAt'] != null ? new Date(obj['updatedAt'] as string) : obj['updatedAt'],
  } as GetOrderRevived;
}
```

For array responses (`GetOrderRevived` becomes `(Omit<…> & { … })[]`), the function
maps over each element. Using `--dateType=Temporal` produces `Temporal.Instant` for
`date-time` fields and `Temporal.PlainDate` for `date` fields:

```typescript
export type GetOrderRevived = Omit<GetOrderResponse, 'createdAt'> & {
  createdAt: Temporal.Instant;
};
```

Call the reviver after receiving the resource value:

```typescript
readonly order = this.getOrder('42');
readonly orderRevived = computed(() => {
  const raw = this.order.value();
  return raw ? reviveGetOrderDates(raw) : undefined;
});
```

---

## Readonly responses (`--readonlyResponses`)

Pass `--readonlyResponses` to wrap every emitted `XxxResponse` and `XxxError` type
alias in `Readonly<>`. This prevents accidental mutation of the returned data at the
TypeScript type level:

```typescript
// Without --readonlyResponses (default):
export type GetOrderResponse =
  paths['/orders/{id}']['get']['responses']['200']['content']['application/json'];

// With --readonlyResponses:
export type GetOrderResponse =
  Readonly<paths['/orders/{id}']['get']['responses']['200']['content']['application/json']>;
```

Multi-status union aliases use `Readonly<>` on each branch:

```typescript
export type UpsertOrderResponse =
  | Readonly<paths['/orders']['put']['responses']['200']['content']['application/json']>
  | Readonly<paths['/orders']['put']['responses']['201']['content']['application/json']>;
```

`--readonlyResponses` works in combination with `--dateType` — the `XxxRevived`
alias also wraps the `Omit & { … }` shape in `Readonly<>`.

---

## Read-only and write-only properties (`--readWriteMarkers`)

OpenAPI lets a schema mark properties `readOnly` (the server generates them: `id`, `createdAt`) or
`writeOnly` (the client sends them but never receives them: `password`). Without this option a
single type is used for both directions, so a request body *requires* the server-generated `id` and
a response *claims* to contain the `password`.

```yaml
User:
  type: object
  required: [id, name, password]
  properties:
    id:       { type: integer, readOnly: true }
    name:     { type: string }
    password: { type: string, writeOnly: true }
```

Pass `--readWriteMarkers` and the generator uses `openapi-typescript`'s read/write markers, then
wraps each alias for its direction:

```typescript
// schema.d.ts gains the helpers:  $Read<T>, $Write<T>, Readable<T>, Writable<T>
export type CreateUserBody =
  Writable<NonNullable<paths['/users']['post']['requestBody']>['content']['application/json']>;
export type CreateUserResponse =
  Readable<paths['/users']['post']['responses']['201']['content']['application/json']>;

const body: CreateUserBody = { name: 'Ada', password: 'secret' };      // no id required
const bad: CreateUserBody = { id: 1, name: 'Ada', password: 'secret' }; // ✗ id is readOnly
const user: CreateUserResponse = { id: 1, name: 'Ada' };                // no password
```

- It applies to nested objects and array items, and to JSON request bodies, `XxxResponse`, `XxxError`
  and the per-variant types of a discriminated union. Binary bodies and text / blob responses are
  unaffected.
- It composes with `--readonlyResponses` (`Readonly<Readable<…>>`), `--validateResponses`,
  `--dateType` and both `--clientType`s.
- It is **opt-in**: without it the output is byte-identical to before. Turn it on, regenerate, and fix
  the call sites the compiler now flags (typically a request body that was sending an `id`).
- Query, path and header parameters are not affected.
- **Cost:** none measurable. On the GitHub spec (a 5 MB `schema.d.ts`, where 233 of 250 token files use `Readable<>`) strict `tsc` takes about the same time and memory with and without it (run-to-run noise was larger than any difference), and the output compiles with no errors.

---

## Per-call request options (`--callOptions`)

A generated token function builds its request from the spec. Pass `--callOptions` and every token
function also takes an optional **last argument** for the things the spec can't know: an `HttpContext`
for your interceptors, extra headers, `withCredentials`, and — for `httpResource` tokens — the
resource options.

```typescript
const pets = this.findPetsByStatus(() => ({ status: this.status() }), {
  defaultValue: [],                                  // value() is never undefined
  context: new HttpContext().set(SKIP_AUTH, true),   // read by your interceptors
  headers: { 'X-Trace': traceId },
  withCredentials: true,
});
pets.value();   // typed Pet[] (not Pet[] | undefined) because a defaultValue was passed
```

| Option | `httpResource` token | `httpClient` token |
|--------|:---:|:---:|
| `context`, `withCredentials`, `keepalive`, `cache`, `credentials`, `priority`, `mode`, `redirect`, … | ✓ | ✓ |
| `headers` | ✓ | ✓ |
| `defaultValue`, `equal`, `injector`, `debugName` | ✓ | — |

- **Types follow your Angular version.** They are derived from Angular's own `HttpResourceRequest` and
  `HttpResourceOptions`, so you get exactly the fields your Angular has (`debugName`, for example,
  exists only from Angular 22), and the generated code compiles on every supported version.
- **A `defaultValue` narrows the result.** Without one, `value()` is `T | undefined`; with one it is `T`.
- **Headers.** They are merged over the generated ones (spec header params, cookies, auth), so a header
  you pass wins on a clash.
- **What you cannot override.** The URL, method, body, query params and `reportProgress` come from the
  spec. The types refuse them, and the runtime drops them too, so a cast cannot turn a GET into a DELETE.
  `parse` is also refused: it is how `--validateResponses` is wired.
- **No change without the flag.** The argument is last and optional, and the option is off by default,
  so existing output is byte-identical.

Files and types it adds:

- `request-options.ts` at the lib root (exported from the barrel): `CallOptions`,
  `ResourceCallOptions<T>`, `ResourceRefFor<T, O>` and the small `splitCallOptions` helper.
- Per token: `XxxOptions` and `XxxFn` (the function type), exported from the token file.

With `--includeMocks`, a mocked endpoint runs the real
token, so `defaultValue` and the other options behave exactly as they do against the real API.

---

## Runtime response validation (`--validateResponses`)

Types from `paths[...]` are compile-time only — they vanish at runtime. If a server's
actual response drifts from its own OpenAPI spec (a backend bug, an undocumented field
rename, a third-party API you don't control), `httpResource` hands the mismatched JSON
to your component with zero verification, and the failure surfaces later as a
`TypeError` deep in a template.

Pass `--validateResponses` to close that gap. For every endpoint with a JSON response,
the generator emits the response schema as a literal plus a validator function, wired
into `httpResource` via its `parse` hook:

```bash
npm install @cfworker/json-schema

npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=specs/petstore.yaml \
  --outputDir=libs/petstore-data-access/src \
  --baseUrlToken=PETSTORE_BASE_URL \
  --validateResponses
```

```typescript
// pet/get-pet.token.ts  (generated with --validateResponses)
import { Validator, type Schema } from '@cfworker/json-schema';
// ...
const _responseSchema: Schema = {
  type: 'object',
  properties: { id: { type: 'string' }, name: { type: 'string' } },
  required: ['id'],
};

function _validateResponse(value: unknown): GetPetResponse {
  const _result = new Validator(_responseSchema).validate(value);
  if (!_result.valid) {
    throw new Error(`GetPet response failed schema validation: ${JSON.stringify(_result.errors)}`);
  }
  return value as GetPetResponse;
}

// ...
httpResource<GetPetResponse>(() => ({ url: `${base}/pets/${id}` }), {
  parse: _validateResponse,
});
```

A failed validation throws inside `parse`, which `httpResource` surfaces through its
`.error()` signal — same as a network failure, no extra handling needed at the call site.

**Trade-offs to know before enabling this globally:**
- It's opt-in for a reason: embedding a JSON Schema per endpoint adds to bundle size,
  and validation costs a bit of CPU per response. It's most worth it for specs you don't
  control (third-party APIs); for internal specs you already test against, the risk it
  guards against is lower.
- OAS 3.0's `nullable: true` isn't a JSON Schema keyword, so the generator rewrites it to
  a `type` array (e.g. `type: ['string', 'null']`) before embedding — otherwise a
  legitimately-null field would fail validation.
- Endpoints whose dereferenced response schema contains a circular `$ref` (common in
  specs with self-referential models) can't be serialized into the generated file. The
  generator detects this and silently skips validation for that endpoint only — the
  token still works exactly as it does without `--validateResponses`, just without the
  runtime check.
- Only JSON responses are validated; `text`/`blob` response variants are unaffected.

---

## Generated token anatomy

### Query params

For endpoints with query params, the reactive lambda uses a **block-body form** so it can
return `undefined` to suppress the request when a thunk returns `undefined`.

Query params work on every method. On a mutation the `params` argument comes after the body —
`updatePetWithForm(petId, params?)`, `uploadFile(petId, body, params?)` — and is **required**
when the spec marks a query param as required, e.g. `youtubeVideosInsert(body, params)` with
`part`. GET endpoints keep their optional `params?`. Required arguments always precede optional
ones. The example below is a GET:

```typescript
import { InjectionToken, inject, FactoryProvider } from '@angular/core';
import { httpResource } from '@angular/common/http';
import type { paths } from '../schema.d';
import { PETSTORE_BASE_URL } from '../api-base-url.token';

export type FindPetsByStatusParams =
  paths['/pet/findByStatus']['get']['parameters']['query'];
export type FindPetsByStatusResponse =
  paths['/pet/findByStatus']['get']['responses']['200']['content']['application/json'];

export const FIND_PETS_BY_STATUS = new InjectionToken<
  (params?: FindPetsByStatusParams | (() => FindPetsByStatusParams | undefined))
    => ReturnType<typeof httpResource<FindPetsByStatusResponse>>
>('FIND_PETS_BY_STATUS');

export function provideFindPetsByStatus(): FactoryProvider {
  return {
    provide: FIND_PETS_BY_STATUS,
    useFactory: () => {
      const base = inject(PETSTORE_BASE_URL);
      return (params?) =>
        httpResource<FindPetsByStatusResponse>(() => {
          const _params = typeof params === 'function' ? params() : params;
          if (typeof params === 'function' && _params === undefined) return undefined;
          return {
            url: `${base}/pet/findByStatus`,
            params: _params as unknown as Record<string, string | number | boolean | readonly (string | number | boolean)[]>,
          };
        });
    },
  };
}
```

Why block-body? `httpResource(() => ({ url }))` always returns an object → always fires.
`httpResource(() => { ...; return undefined; })` → resource stays idle when `undefined` is returned.

### GET with path params

Path params (`/repos/{owner}/{repo}`) become required positional arguments on
the returned function and are interpolated into the URL template:

```typescript
export const REPOS_GET = new InjectionToken<
  (owner: string, repo: string) => ReturnType<typeof httpResource<ReposGetResponse>>
>('REPOS_GET');
```

### GET with header params

`in: header` parameters (e.g. `X-Api-Version`, `Accept-Language`) become named
string arguments on the returned function, placed after path params but before
query params. Required header params are required args; optional ones get `?`:

```typescript
export const LIST_REPORTS = new InjectionToken<
  (xApiVersion: string, acceptLanguage?: string, params?: ListReportsParams)
    => ReturnType<typeof httpResource<ListReportsResponse>>
>('LIST_REPORTS');
```

Inside the resource, they are merged into the `headers` object. Required params
are set directly; optional ones use a conditional spread so no header is sent
when the value is `undefined`:

```typescript
headers: {
  'X-Api-Version': xApiVersion,
  ...(acceptLanguage != null ? { 'Accept-Language': acceptLanguage } : {}),
},
```

### GET with cookie params

`in: cookie` parameters become named string args placed after header params. Required
cookies are required args; optional ones get `?`. All cookies for the endpoint are
combined into a single `Cookie` header value at request time:

```typescript
export const GET_CURRENT_USER = new InjectionToken<
  (session: string, theme?: string) => ReturnType<typeof httpResource<GetCurrentUserResponse>>
>('GET_CURRENT_USER');
```

Inside the resource the cookie header is built as an array join, so absent optional
cookies are not included:

```typescript
headers: {
  Cookie: [`session=${session}`, ...(theme != null ? [`theme=${theme}`] : [])].join('; '),
},
```

> **Browser note:** The `Cookie` header is a [forbidden header name](https://developer.mozilla.org/en-US/docs/Glossary/Forbidden_header_name) — browsers silently block it. Cookie params work correctly in Angular Universal / SSR (Node's `HttpClient` has no such restriction). For browser-only apps, set cookies via `document.cookie` before making the request and pass `withCredentials: true`.

### Deprecated operations

When the spec marks an operation with `deprecated: true`, the generator emits a
`/** @deprecated */` JSDoc comment immediately above the token constant:

```typescript
/** @deprecated */
export const OLD_ENDPOINT = new InjectionToken<...>('OLD_ENDPOINT');
```

TypeScript then surfaces the deprecation warning at every `inject(OLD_ENDPOINT)` call
site with no runtime cost.

### Mutation (POST/PUT/PATCH/DELETE)

The factory returns `(body: BodyType | Signal<BodyType>) => httpResource(...)`.
The resource config receives `method: 'POST'` (etc.) and `body` automatically.

#### JSON body

The common case. Pass a plain object or a signal — `HttpClient` serialises it automatically:

```typescript
const addPet = inject(ADD_PET);

readonly newPet = signal<AddPetBody>({ name: 'Rex', status: 'available' });
readonly result = addPet(this.newPet); // re-posts whenever newPet() changes
```

#### `multipart/form-data` body

The generated `${pascal}Body` type is derived from the OpenAPI schema, which
describes the *shape* of the form fields. At runtime the actual value must be a
`FormData` object — Angular's `HttpClient` does not encode plain objects as
multipart. Cast is required at the call site:

```typescript
// Generated (example from Petstore's POST /pet/{petId}/uploadImage):
//
//   export type UploadFileBody =
//     NonNullable<paths['/pet/{petId}/uploadImage']['post']['requestBody']>
//       ['content']['multipart/form-data'];
//                    // → { additionalMetadata?: string; file?: Blob }
//
//   export const UPLOAD_FILE = new InjectionToken<
//     (petId: string, body: UploadFileBody | Signal<UploadFileBody>)
//       => ReturnType<typeof httpResource<UploadFileResponse>>
//   >('UPLOAD_FILE');

@Component({ ... })
export class UploadComponent {
  private uploadFile = inject(UPLOAD_FILE);

  readonly selectedFile = signal<File | null>(null);
  readonly notes = signal('');

  // Build FormData reactively; cast to the spec type so the token accepts it.
  // FormData is the required runtime representation for multipart/form-data —
  // the spec type only describes the field names and shapes, not the encoding.
  private readonly formData = computed(() => {
    const file = this.selectedFile();
    if (!file) return null;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('additionalMetadata', this.notes());
    return fd as unknown as UploadFileBody;
  });

  readonly upload = this.uploadFile(
    '42',                    // petId (path param)
    () => this.formData(),   // thunk: resource stays idle when formData() is null
  );
}
```

> **Why the cast?** The OpenAPI schema types `multipart/form-data` bodies as a
> plain object (e.g. `{ file?: Blob; additionalMetadata?: string }`). This is
> accurate for type-checking field names and shapes, but `HttpClient` requires
> an actual `FormData` instance for multipart encoding. The `as unknown as
> UploadFileBody` cast bridges that gap without losing the field-name safety you
> get from the spec type.

#### `application/x-www-form-urlencoded` body

Pass a plain object. Angular's `HttpClient` URL-encodes it automatically — no
`URLSearchParams` wrapping needed:

```typescript
const submitForm = inject(SUBMIT_FORM);
readonly result = submitForm({ username: 'alice', password: 's3cr3t' });
```

#### Binary / octet-stream body

When the spec declares `application/octet-stream`, `image/*`, `application/pdf`, or
any other non-JSON/form/multipart content type, the generated body type is
`Blob | ArrayBuffer` rather than a `paths[...]` derivation:

```typescript
export type UploadBinaryBody = Blob | ArrayBuffer;

export const UPLOAD_BINARY = new InjectionToken<
  (body: UploadBinaryBody | Signal<UploadBinaryBody>)
    => ReturnType<typeof httpResource<UploadBinaryResponse>>
>('UPLOAD_BINARY');
```

Pass a `Blob`, `File`, or `ArrayBuffer` directly — `HttpClient` sends binary bodies
as-is without any encoding step.

### Response type unions

When an endpoint can return JSON on multiple 2xx status codes (e.g. `200` for an
update and `201` for a create), the generated `Response` type alias is a union:

```typescript
export type UpsertResourceResponse =
  | paths['/resources']['put']['responses']['200']['content']['application/json']
  | paths['/resources']['put']['responses']['201']['content']['application/json'];
```

The `httpResource<UpsertResourceResponse>` call site receives a value that is the
union of all possible success shapes.

### Non-JSON responses (text and binary)

When a 2xx response has a non-JSON content type, the generator picks the correct
`httpResource` variant automatically — no manual file maintenance needed:

| Content type | `httpResource` call | `XxxResponse` type |
|---|---|---|
| `application/json` (default) | `httpResource<XxxResponse>()` | derived from `paths[…]['application/json']` |
| `text/plain`, `text/*` | `httpResource.text()` | `string` |
| `image/*`, `video/*`, `audio/*`, `application/octet-stream`, `application/pdf`, … | `httpResource.blob()` | `Blob` |

```typescript
// GET /reports/{id} — response: { '200': { content: { 'text/plain': … } } }
export type GetReportResponse = string;

export const GET_REPORT = new InjectionToken<
  (id: string) => ReturnType<typeof httpResource.text>
>('GET_REPORT');

export function provideGetReport(): FactoryProvider {
  return {
    provide: GET_REPORT,
    useFactory: () => {
      const base = inject(MYAPI_BASE_URL);
      return (id: string) =>
        httpResource.text(() => ({ url: `${base}/reports/${id}` }));
    },
  };
}
```

```typescript
// GET /images/{id} — response: { '200': { content: { 'image/png': … } } }
export type GetImageResponse = Blob;

export const GET_IMAGE = new InjectionToken<
  (id: string) => ReturnType<typeof httpResource.blob>
>('GET_IMAGE');
```

`XxxResponse` is always emitted so consumers have a stable type to import regardless
of the content kind. Use it to type component state:

```typescript
readonly report = this.getReport('q4-2025');
readonly reportText = computed(() => this.report.value() ?? '');

readonly image = this.getImage('logo');
readonly imageUrl = computed(() => {
  const blob = this.image.value();
  return blob ? URL.createObjectURL(blob) : null;
});
```

> **`httpResource.arrayBuffer`** is available in Angular but the generator does
> not emit it — `Blob` covers all practical binary use cases (downloads, object URLs,
> streaming). Add `x-response-type: arraybuffer` as a vendor extension in the spec
> if you need raw byte access; the generator will recognise it in a future release.

### Typed error aliases

For 4xx/5xx responses that carry JSON bodies, the generator emits an `XxxError` type alias
alongside the response type. This lets callers type the `.error()` signal from `httpResource`:

```typescript
// Single error code
export type GetOrderError =
  paths['/orders/{id}']['get']['responses']['404']['content']['application/json'];

// Multiple error codes — union
export type GetOrderError =
  | paths['/orders/{id}']['get']['responses']['400']['content']['application/json']
  | paths['/orders/{id}']['get']['responses']['404']['content']['application/json'];
```

With `--readonlyResponses` each branch is wrapped in `Readonly<>`.

The same bodies keyed by status are exported as `XxxErrors`, so an error you mock or assert can be
typed by its status (a status the spec does not document does not compile):

```typescript
export type GetOrderErrors = {
  '400': paths['/orders/{id}']['get']['responses']['400']['content']['application/json'];
  '404': paths['/orders/{id}']['get']['responses']['404']['content']['application/json'];
};

const notFound: GetOrderErrors['404'] = { message: 'no order' };
```

### Enum label/description maps

When query or path params use the vendor extensions `x-enum-varnames` and/or
`x-enum-descriptions`, the generator emits typed const objects alongside the
`Params` type alias. These are useful for building select options and accessible
tooltips without hand-writing display strings:

```typescript
// find-pets-by-status.token.ts
// Spec has: enum: [available, pending, sold], x-enum-varnames: [Available, Pending, Sold]
export const findPetsByStatusStatusLabels = {
  'available': 'Available',
  'pending': 'Pending',
  'sold': 'Sold',
} as const;

// x-enum-descriptions: [Pets ready to adopt, Pending adoption, Already adopted]
export const findPetsByStatusStatusDescriptions = {
  'available': 'Pets ready to adopt',
  'pending': 'Pending adoption',
  'sold': 'Already adopted',
} as const;
```

The object key is the raw enum value (as it appears in the API request); the object
value is the human-readable label or description from the extension.

### Non-default query param serialization

When a query parameter declares a non-default `style` in the spec (`deepObject`,
`pipeDelimited`, or `spaceDelimited`), the generator emits a module-private
`_serializeParams()` helper inside the token file. This helper converts the typed
`XxxParams` object to a flat `Record<string, string | readonly string[]>` before
passing it to `HttpClient`:

```typescript
// deep-search.token.ts (generated — deepObject param 'filter')
function _serializeParams(p: DeepSearchParams | undefined): Record<string, string | readonly string[]> | undefined {
  if (p == null) return undefined;
  const _out: Record<string, string | readonly string[]> = {};
  for (const [_k, _v] of Object.entries(p as Record<string, unknown>)) {
    if (_v == null) continue;
    switch (_k) {
      case 'filter':
        for (const [_dk, _dv] of Object.entries(_v as Record<string, unknown>))
          if (_dv != null) _out['filter[' + _dk + ']'] = String(_dv);
        break;
      default:
        _out[_k] = Array.isArray(_v) ? (_v as unknown[]).map(String) : String(_v as string | number | boolean);
    }
  }
  return _out;
}
```

| Spec `style` | Serialization |
|---|---|
| `deepObject` | `filter[key]=value` — one query param per nested key |
| `pipeDelimited` | `tags=a\|b\|c` — pipe-joined array |
| `spaceDelimited` | `tags=a b c` — space-joined array |

Standard comma-separated arrays use the default `HttpClient` serialization; no helper
is emitted for those.

### Discriminated unions

When a response schema uses `oneOf`/`anyOf` with a discriminator, the generator emits
narrowing helpers alongside the `XxxResponse` type:

```typescript
// get-animal.token.ts (discriminator: { propertyName: 'type' })
export type GetAnimalDiscriminatorKey = 'dog' | 'cat';

// Mapping-style: each variant intersects its component schema with the discriminant literal
export type GetAnimalDog = components['schemas']['Dog'] & { 'type': 'dog' };
export type GetAnimalCat = components['schemas']['Cat'] & { 'type': 'cat' };

// Convenience union of all narrowed variants
export type GetAnimalDiscriminated = GetAnimalDog | GetAnimalCat;
```

When the discriminator resolves from a plain enum (no `components/schemas` mapping),
the generator uses `Extract` instead:

```typescript
export type GetAnimalDog = Extract<GetAnimalResponse, { 'type': 'dog' }>;
```

For array responses (`GetAnimalResponse` is `Animal[]`), `GetAnimalDiscriminated`
becomes `(GetAnimalDog | GetAnimalCat)[]`.

Use the narrowed types at the call site:

```typescript
const item = this.getAnimal.value();
if (item && 'type' in item && item.type === 'dog') {
  const dog: GetAnimalDog = item; // narrowed
}
```

### Security schemes

The generator emits one file per security scheme. Two patterns are used depending on the
scheme kind.

#### Signal-based schemes

`bearer`, `oauth2`, `openIdConnect`, `basic`, `apiKey-header`, `apiKey-query` — emit
`InjectionToken<Signal<string | null>>`. Endpoint tokens inject these optionally and merge
auth into the request as headers or query params. Reading the signal inside the `httpResource`
lambda creates a reactive dependency — the request re-fires automatically when the token value
changes:

```typescript
// oauth2.security-token.ts
import { InjectionToken, Signal } from '@angular/core';
export const OAUTH2 = new InjectionToken<Signal<string | null>>('OAUTH2');
```

```typescript
const oauth2 = inject(OAUTH2, { optional: true }); // Signal<string | null> | null
// In the reactive lambda:
headers: {
  ...(oauth2?.() != null ? { Authorization: `Bearer ${oauth2()}` } : {}),
},
```

| Kind | Auth mechanism |
|------|---------------|
| `bearer` / `oauth2` / `openIdConnect` | `Authorization: Bearer <token>` |
| `basic` | `Authorization: Basic <token>` |
| `apiKey-header` | Custom header (e.g. `X-API-Key: <token>`) |
| `apiKey-query` | Query param (e.g. `?apiKey=<token>`) |

Wire up in `app.config.ts`:

```typescript
export const MY_API_KEY = new InjectionToken<WritableSignal<string | null>>(
  'MY_API_KEY', { providedIn: 'root', factory: () => signal(null) }
);

{ provide: OAUTH2, useFactory: () => inject(MY_API_KEY) }
```

#### Interceptor-based schemes

`digest` — HTTP Digest is a challenge-response protocol: the Authorization header value
depends on the request URL, method, and a server-issued nonce, so it cannot be computed
as a static signal value. The generator emits `InjectionToken<HttpInterceptorFn>` plus a
**named, host-scoped interceptor wrapper**:

```typescript
// digest-auth.security-token.ts (generated for MYAPI_BASE_URL)
import { InjectionToken, inject } from '@angular/core';
import { HttpInterceptorFn } from '@angular/common/http';
import { MYAPI_BASE_URL } from './api-base-url.token';

export const DIGEST_AUTH = new InjectionToken<HttpInterceptorFn>('DIGEST_AUTH');

export const myapiDigestAuthInterceptor: HttpInterceptorFn = (req, next) => {
  const base = inject(MYAPI_BASE_URL);
  if (!req.url.startsWith(base)) return next(req); // scoped to this API only
  const fn = inject(DIGEST_AUTH, { optional: true });
  if (!fn) return next(req);
  return fn(req, next);
};
```

The interceptor name is derived from the base URL token name (`MYAPI_BASE_URL` → `myapi`)
and the scheme name. This makes it unique per API — if two APIs both use Digest, they emit
distinct interceptors with distinct host guards and never interfere with each other.

The consumer's implementation receives the full `HttpRequest`, which carries
`req.urlWithParams`, `req.method`, and `req.body` — everything needed to compute the
RFC 7616 hash with no reconstruction:

```typescript
import { myapiDigestAuthInterceptor, DIGEST_AUTH } from '@angular-openapi-gen/myapi-data-access';

export const appConfig: ApplicationConfig = {
  providers: [
    provideHttpClient(
      withInterceptors([myapiDigestAuthInterceptor])
    ),
    { provide: DIGEST_AUTH, useValue: myDigestInterceptorFn },
  ],
};
```

Digest endpoint tokens do not inject the `DIGEST_AUTH` token directly — auth is applied
transparently by the interceptor at the HTTP layer.

---

## Declarative re-generation with the executor

Instead of remembering the full `nx g` command, declare a `generate` target in
your lib's `project.json` using the bundled executor:

```json
{
  "name": "petstore-data-access",
  "targets": {
    "generate": {
      "executor": "@constantant/openapi-resource-gen:generate",
      "options": {
        "specPath": "https://petstore3.swagger.io/api/v3/openapi.yaml",
        "outputDir": "libs/petstore-data-access/src",
        "baseUrlToken": "PETSTORE_BASE_URL",
        "includeMocks": true
      }
    }
  }
}
```

Then regenerate any time with:

```bash
npx nx run petstore-data-access:generate
```

The executor accepts the same options as the generator.

---

## Consuming tokens in a component

### 1. Register providers in `app.config.ts`

```typescript
import { PETSTORE_BASE_URL, provideFindPetsByStatus } from '@angular-openapi-gen/petstore-data-access';

export const appConfig: ApplicationConfig = {
  providers: [
    provideHttpClient(),
    { provide: PETSTORE_BASE_URL, useValue: 'https://petstore3.swagger.io/api/v3' },
    provideFindPetsByStatus(),
  ],
};
```

### 2. Inject and call in a component

```typescript
@Component({ ... })
export class PetsPageComponent {
  private findPetsByStatus = inject(FIND_PETS_BY_STATUS);

  readonly status = signal<'available' | 'pending' | 'sold'>('available');

  // Pass a thunk so httpResource re-fetches whenever status() changes
  readonly pets = this.findPetsByStatus(() => ({ status: this.status() }));
}
```

```html
@if (pets.isLoading()) { <mat-progress-bar mode="indeterminate" /> }
@for (pet of pets.value() ?? []; track pet.id) {
  <p>{{ pet.name }}</p>
}
```

### Conditional requests (thunk returning undefined)

The `params` argument accepts either a plain object or a **thunk**
`() => ParamsType | undefined`. When a thunk returns `undefined`, the resource
stays idle (no HTTP request). When it returns a value, the resource fires and
re-fires on any signal change inside the thunk:

```typescript
// No request fires until both conditions are met
readonly results = this.youtubeSearch(() =>
  this.apiKey() && this.query()
    ? { q: this.query(), key: this.apiKey()! }
    : undefined
);
```

---

## Exported types

Every token file exports `Params`, `Body`, and `Response` type aliases so
consumers can derive domain types without duplicating type expressions:

```typescript
import type { FindPetsByStatusParams } from '@angular-openapi-gen/petstore-data-access';

type PetStatus = FindPetsByStatusParams['status']; // 'available' | 'pending' | 'sold'
```

---

## Sharing a resource across components

Each call to the injected factory function creates an **independent `httpResource` instance**.
Two components that both call `this.findPetsByStatus(...)` will fire two separate HTTP requests.

This is intentional — resources are reactive computations tied to a component's lifetime, and
`httpResource` does not have a built-in shared cache. For data that should be fetched once and
shared, hoist the resource call to a root-scoped service:

```typescript
// pets.store.ts  (not generated — write this yourself)
@Service()  // Angular 22 shorthand for @Injectable({ providedIn: 'root' })
export class PetsStore {
  private findPetsByStatus = inject(FIND_PETS_BY_STATUS);

  readonly status = signal<'available' | 'pending' | 'sold'>('available');

  // One httpResource instance, shared across any component that injects PetsStore
  readonly pets = this.findPetsByStatus(() => ({ status: this.status() }));
}
```

```typescript
// Component A and Component B both inject the same PetsStore singleton —
// only one HTTP request fires.
@Component({ ... })
export class PetsPageComponent {
  readonly store = inject(PetsStore);
}
```

For per-route isolation, create the resource inside a route-level provider instead:

```typescript
// In the route definition
{
  path: 'pets',
  component: PetsShellComponent,
  providers: [PetsStore, provideFindPetsByStatus()],
}
```

This scopes the resource to the route's injector — a new instance is created on
navigation in and destroyed on navigation out, with no cross-route state leakage.

---

## Adding a new data-access lib

1. Run the generator (pass a URL directly — no curl step needed):
   ```bash
   npx nx g @constantant/openapi-resource-gen:api-resource \
     --specPath=https://example.com/openapi.yaml \
     --outputDir=libs/myapi-data-access/src \
     --baseUrlToken=MYAPI_BASE_URL
   ```

2. Add a path alias to `tsconfig.base.json`:
   ```json
   "@angular-openapi-gen/myapi-data-access": ["libs/myapi-data-access/src/index.ts"]
   ```
   If you used `--includeMocks`, the generator adds the `/mock` subpath alias automatically. If you added the main alias manually, add the mock alias too:
   ```json
   "@angular-openapi-gen/myapi-data-access/mock": ["libs/myapi-data-access/src/index.mock.ts"]
   ```

3. Add base URL provider and token providers to `app.config.ts`.

4. Optionally, add a `generate` target to your lib's `project.json` (see the executor section above) so future regeneration is just `nx run myapi-data-access:generate`.

---

## Swagger 2.0 input

Point `specPath` at a Swagger 2.0 spec and the generator converts it to OpenAPI 3.0 in memory
(with [`@scalar/openapi-upgrader`](https://www.npmjs.com/package/@scalar/openapi-upgrader)), prints a
one-line notice, and then generates as usual. Nothing is written back to your spec.

```bash
npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=https://petstore.swagger.io/v2/swagger.json \
  --outputDir=libs/petstore-data-access/src --baseUrlToken=PETSTORE_BASE_URL
# Swagger 2.0 spec detected — converting to OpenAPI 3.0 in memory.
```

What the conversion maps, and what the generator then does with it:

| Swagger 2.0 | Becomes |
|-------------|---------|
| `definitions`, `parameters`, `responses` | `components.schemas` / `parameters` / `responses` (`$ref`s are rewritten) |
| `host` + `basePath` + `schemes` | `servers` |
| `in: body` parameter | a `requestBody` |
| `in: formData` (including `type: file`) | a `multipart/form-data` or `application/x-www-form-urlencoded` body; a file is `format: binary` |
| `collectionFormat: pipes / ssv / multi / csv` | `style` / `explode`, which the generator already serializes (see [Non-default query param serialization](#non-default-query-param-serialization)) |
| `consumes` / `produces` | request / response content types, so a `image/*` download is a `Blob` and `text/plain` is text |
| `securityDefinitions` | `components.securitySchemes` (one security token per scheme) |

Notes:

- **`produces` / `consumes` overrides.** The upgrader applies a *global* `produces` even to operations
  that override it, which would turn a file download into JSON. The generator therefore pushes the
  global lists down into the operations that lack their own before converting, so each operation's
  declared types win.
- It needs Node 20.19+ / 22.12+ for a direct `require()`; on older Node the generator falls back to a
  dynamic `import()`, so it works there too.
- Swagger 2.0 is an older, looser format. Skim the generated tokens the first time: constructs a
  converter can only guess at (for example a response with no `produces` anywhere defaults to JSON)
  are worth a glance. If you would rather convert once and keep the result, convert the spec yourself
  and pass `--convertSwagger2=false`, which rejects Swagger 2.0 input instead.
- Swagger 1.x is not supported.

---

## OAS 3.1 support

The generator handles OpenAPI 3.1 specs in addition to 3.0.x. The main differences
that affect code generation:

### Type arrays and implicit nullability

OAS 3.1 allows `type: ['string', 'null']` instead of `nullable: true`. Both forms
produce the same output from `openapi-typescript` (`string | null`), so generated
token types remain correct in either spec version.

### Webhooks

OAS 3.1 `webhooks` entries are emitted as `.webhook.ts` files under a `webhooks/`
subfolder. Each webhook token holds `InjectionToken<HttpInterceptorFn>` — the
consumer registers an interceptor that handles incoming webhook requests:

```typescript
// webhooks/order-placed.webhook.ts  (generated)
import { InjectionToken } from '@angular/core';
import { HttpInterceptorFn } from '@angular/common/http';
import type { webhooks } from '../schema.d';

export type OrderPlacedWebhookPayload =
  NonNullable<webhooks['order.placed']['post']['requestBody']>['content']['application/json'];

export type OrderPlacedWebhookResponse =
  webhooks['order.placed']['post']['responses']['200']['content']['application/json'];

export const ORDER_PLACED_WEBHOOK = new InjectionToken<HttpInterceptorFn>('ORDER_PLACED_WEBHOOK');
```

Wire up in `app.config.ts`:

```typescript
import { ORDER_PLACED_WEBHOOK } from '@myapp/myapi-data-access';
import type { OrderPlacedWebhookPayload } from '@myapp/myapi-data-access';

const myWebhookHandler: HttpInterceptorFn = (req, next) => {
  // req.body is the incoming webhook payload
  const payload = req.body as OrderPlacedWebhookPayload;
  // ... handle it
  return next(req);
};

{ provide: ORDER_PLACED_WEBHOOK, useValue: myWebhookHandler }
```

Webhook files are included in the root `index.ts` barrel and participate in stale
file cleanup like all other generated files.

---

## HttpClient tokens (`--clientType=httpClient`)

```typescript
// generated with --clientType=httpClient
export const FIND_PETS_BY_STATUS = new InjectionToken<
  (params?: FindPetsByStatusParams) => Observable<FindPetsByStatusResponse>
>('FIND_PETS_BY_STATUS');
```

Nothing is sent until the returned observable is subscribed to. Use `rxResource` /
`toSignal` if you want signals:

```typescript
readonly pets = rxResource({ stream: () => this.findPets({ status: 'available' }) });
```

> **`rxResource` gotcha:** unlike an `httpResource`, an `rxResource`'s `value()` **throws** while
> the resource is in an error state. Read it behind `hasValue()` (or only inside an
> `@else` after an `@if (res.error())` branch), or a computed that reads it can abort change
> detection and leave the template half-rendered.

Mix clients in one lib with `--httpClientTags=pet,store` or `--httpClientOperations=getPetById`.
With `--includeMocks`, HttpClient endpoints get the same mock file as the rest (the same DevTools
controls work). One difference at runtime: an edited mock reloads live `httpResource`s, but applies
to an HttpClient endpoint's next request.

## Upload / download progress (`--reportProgress`)

Angular's `httpResource().progress()` carries **download** progress only — it ignores upload
progress. So the option behaves differently per client:

| Endpoint | Client | Result |
|----------|--------|--------|
| binary / `multipart/*` upload, blob download | `httpClient` | token yields `Observable<HttpEvent<T>>`: `Sent`, `UploadProgress` / `DownloadProgress`, then the `Response` |
| blob download | `httpResource` | `reportProgress: true`, so `.progress()` is populated |
| anything else (JSON bodies, text, plain GETs) | either | unchanged |

```bash
npx nx g @constantant/openapi-resource-gen:api-resource \
  --specPath=specs/petstore.yaml --outputDir=libs/petstore-data-access/src \
  --baseUrlToken=PETSTORE_BASE_URL --httpClientOperations=uploadFile --reportProgress=true
```

```typescript
// pet/upload-file.token.ts  (generated)
export const UPLOAD_FILE = new InjectionToken<
  (petId: string, body: UploadFileBody) => Observable<HttpEvent<UploadFileResponse>>
>('UPLOAD_FILE');
```

```typescript
this.uploadFile('7', file).subscribe({           // a File is a Blob
  next: (event) => {
    if (event.type === HttpEventType.UploadProgress) {
      this.percent.set(event.total ? Math.round((event.loaded / event.total) * 100) : null);
    } else if (event.type === HttpEventType.Response) {
      this.result.set(event.body);
    }
  },
});
// sub.unsubscribe() aborts the request
```

> **Upload progress needs the XHR backend.** The Fetch API has no upload-progress events, so with a
> `fetch`-backed `HttpClient` you only ever get the `Sent` and `Response` events. On **Angular 20 and
> 21** XHR is the default (don't opt into `withFetch()`); on **Angular 22+** `fetch` is the default,
> so use `provideHttpClient(withXhr())`. Don't use `withXhr()` with SSR — Angular deprecates XHR on
> the server.

With `--validateResponses`, only the final `Response` event's body is validated. With
`--includeMocks`, a mocked upload reports the progress you give it (`progress`, `setProgress()`)
through the same `HttpEvent` stream — on the XHR backend only, like a real upload.

## Generated files and no-content responses

- Every generated `.ts` file starts with `// GENERATED by @constantant/openapi-resource-gen - do not edit, regenerate instead.`,
  so lint configs and reviewers can tell them apart (for example an ESLint `ignores` entry, or a
  review rule keyed on that line).
- An operation whose 2xx responses carry no body (e.g. a `204`) has the success value type `void`
  (`httpResource<void>` / `Observable<void>`), not `unknown`.
- The CLI declares `nx`, `@nx/devkit` and `typescript` as dependencies, so `npx openapi-resource-gen`
  works outside an Nx workspace.

---

## Implementation notes

| Step | Tool | Purpose |
|------|------|---------|
| Spec loading | `js-yaml` + custom `stripNonSchemaRefs()` | Handle YAML and remove non-spec `$ref` links (markdown, images) that would break parsing |
| Type generation | `openapi-typescript` programmatic API | Emit `schema.d.ts` — the single source of truth for all request/response types |
| Spec dereferencing | `@apidevtools/swagger-parser` | Resolve all `$ref` chains for endpoint extraction |
| Security parsing | `parseSecuritySchemes(api)` | Extract scheme definitions; resolve per-operation overrides |
| Code generation | `renderTokenFile()` / `renderSecurityTokenFile()` / `renderMockFile()` / `renderMswFile()` | Direct string assembly for token, mock, and MSW handler files |
| Formatting | `@nx/devkit` `formatFiles()` | Runs Prettier over all written files |

Hyphenated path parameter names (e.g. `{enterprise-team}` in the GitHub spec)
and dotted operationIds (e.g. `youtube.search.list`) are converted to camelCase /
PascalCase via `toCamelCase()` / `toPascalCase()` to produce valid JavaScript identifiers.

---

## Contributing

This package is developed in the [`angular-openapi-gen`](https://github.com/constantant/angular-openapi-gen)
Nx workspace. Issues and pull requests are welcome — see
[CONTRIBUTING.md](https://github.com/constantant/angular-openapi-gen/blob/master/CONTRIBUTING.md).

## License

[MIT](https://github.com/constantant/angular-openapi-gen/blob/master/LICENSE)
