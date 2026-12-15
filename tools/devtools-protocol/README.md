# devtools-protocol

The messages between the mock runtime in a page (`@constantant/openapi-resource-mocks`) and a client that follows
and drives it: the v2 DevTools extension, or a test. Internal to this workspace, not published.

- `serveRuntime(runtime, transport)`: page side. Announces `ready`, answers `hello` with a `welcome` snapshot,
  forwards every delta, and runs commands (`register`, `set-behavior`, `set-catch-mode`, `answer-held`,
  `record-traffic` to start the traffic log, `set-chaos`, …).
- `createRuntimeClient(transport)`: client side. Keeps a copy of the runtime's snapshot current from the deltas
  (`applyDelta`), says `hello` again when the page reloads or a delta goes missing, and sends commands as promises.
- Transports: `runtimeDomTransport()` / `clientDomTransport()` (DOM events on `document`), `portTransport()` (a
  `chrome.runtime.Port`, optionally sharing it with other messages), `broadcastChannelTransport()` (pages of one
  origin: the extension panel's loopback mode), `memoryChannel()` (tests).
- Guards: `isClientMessage`, `isRuntimeMessage`, `isRuntimeCommand`. A page is not trusted: validate what it sends.

See [the design note](../../docs/design/devtools-v2.md).

```bash
npx nx test devtools-protocol
npx nx typecheck devtools-protocol
npx nx lint devtools-protocol
```
