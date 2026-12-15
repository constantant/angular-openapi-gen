import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  installMockInterception,
  uninstallMockInterception,
  type MockRuntime,
} from '@constantant/openapi-resource-mocks/runtime';
import { createRuntimeClient, type RuntimeClient } from './client';
import { PROTOCOL_VERSION, type ClientMessage, type RuntimeMessage } from './messages';
import { serveRuntime } from './serve-runtime';
import {
  broadcastChannelTransport,
  clientDomTransport,
  memoryChannel,
  portTransport,
  runtimeDomTransport,
  type PortLike,
  type Transport,
} from './transport';

const BASE = 'https://api.example.com/v2';
const PETS = { method: 'get', baseUrl: BASE, path: '/pets' };

/** Lets queued messages (microtasks) and the responses of mocked requests go through. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a client following a real runtime', () => {
  let originalFetch: typeof fetch;
  let runtime: MockRuntime;
  let runtimeEnd: Transport<RuntimeMessage, ClientMessage>;
  let clientEnd: Transport<ClientMessage, RuntimeMessage>;
  let stopServing: () => void;
  let client: RuntimeClient;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('"real"', { status: 200 })) as unknown as typeof fetch;
    runtime = installMockInterception();
    [runtimeEnd, clientEnd] = memoryChannel<RuntimeMessage, ClientMessage>();
    stopServing = serveRuntime(runtime, runtimeEnd);
    client = createRuntimeClient(clientEnd);
  });

  afterEach(() => {
    client.dispose();
    stopServing();
    uninstallMockInterception();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('connects with a snapshot of what the runtime already has', async () => {
    runtime.register('LIST', PETS, { behavior: { value: [] } });
    const [freshRuntimeEnd, freshClientEnd] = memoryChannel<RuntimeMessage, ClientMessage>();
    const stop = serveRuntime(runtime, freshRuntimeEnd);
    const fresh = createRuntimeClient(freshClientEnd);
    expect(fresh.status()).toBe('connecting');
    expect(fresh.snapshot()).toBeUndefined();
    await settle();
    expect(fresh.status()).toBe('connected');
    expect(fresh.snapshot()).toEqual(runtime.snapshot());
    fresh.dispose();
    stop();
  });

  it("keeps an exact copy of the runtime through everything that can happen to it", async () => {
    await settle();
    const steps: Array<[string, () => unknown]> = [
      ['record traffic', () => runtime.recordTraffic()],
      ['chaos on', () => runtime.setChaos({ seed: 5, latency: 1 })],
      ['chaos off', () => runtime.setChaos(undefined)],
      ['register', () => runtime.register('LIST', PETS, { behavior: { value: ['a'] }, meta: { specId: 's', operationId: 'list', path: '/pets', method: 'get' } })],
      ['register another', () => runtime.register('ONE', { ...PETS, path: '/pets/{id}' })],
      ['a mocked request', () => fetch(`${BASE}/pets?limit=1`)],
      ['a request with no behavior', () => fetch(`${BASE}/pets/1`)],
      ['configure from a tool', () => runtime.configure({ endpoints: [{ key: 'TOOL', id: 'tool-1', rule: { ...PETS, path: '/owners' }, behavior: { networkError: true } }] })],
      ['a network error', () => fetch(`${BASE}/owners`).catch(() => undefined)],
      ['catch mode on a key not registered', () => runtime.setCatchMode('LATER', true)],
      ['catch mode on', () => runtime.setCatchMode('LIST', true)],
      ['a held request', () => void fetch(`${BASE}/pets`)],
      ['answer it', () => runtime.answerHeld(runtime.snapshot().rules[0].held[0]?.requestId ?? '', { value: ['held'] })],
      ['catch mode off', () => runtime.setCatchMode('LIST', false)],
      ['re-register: moves to the end', () => runtime.register('LIST', PETS, { behavior: { value: ['b'] } })],
      ['break', () => runtime.setBehavior('ONE', { break: true })],
      ['a request it holds', () => void fetch(`${BASE}/pets/2`)],
      ['released when the behavior changes', () => runtime.setBehavior('ONE', { value: 'two', delay: 1 })],
      ['progress, then an answer', () => runtime.setBehavior('LIST', { value: [], progress: [{ type: 'download', loaded: 5, total: 10 }] })],
      ['a request with progress', () => fetch(`${BASE}/pets`)],
      ['observe requests', () => runtime.observeRequests()],
      ['a real request', () => fetch(`${BASE}/real`)],
      ['an observed request', () => fetch(`${BASE}/elsewhere`)],
      ['strict mode', () => runtime.setStrict([`${BASE}/strict`])],
      ['an unmatched request', () => fetch(`${BASE}/strict/x`)],
      ['hold', () => runtime.hold(60_000)],
      ['release', () => runtime.configure({})],
      ['an aborted request', async () => {
        runtime.setBehavior('LIST', { loading: true });
        const controller = new AbortController();
        const request = fetch(`${BASE}/pets`, { signal: controller.signal }).catch(() => undefined);
        controller.abort();
        await request;
      }],
      ['reset', () => runtime.controls('LIST')?.reset()],
      ['unregister', () => runtime.unregister('ONE')],
    ];
    for (const [name, step] of steps) {
      await step();
      await settle();
      await settle();
      expect(client.snapshot(), `after: ${name}`).toEqual(runtime.snapshot());
    }
    expect(client.snapshot()?.seq).toBeGreaterThan(30);
  });

  it('runs commands; the copy shows their effect when the command resolves', async () => {
    await settle();
    await client.command({ type: 'register', endpoint: { key: 'LIST', rule: PETS } });
    expect(client.snapshot()?.rules.map((r) => r.key)).toEqual(['LIST']);

    await client.command({ type: 'set-behavior', key: 'LIST', behavior: { value: ['from-panel'] } });
    expect(client.snapshot()?.rules[0]).toMatchObject({ source: 'tool', behavior: { value: ['from-panel'] } });
    expect(await (await fetch(`${BASE}/pets`)).json()).toEqual(['from-panel']);

    await client.command({ type: 'set-catch-mode', key: 'LIST', enabled: true });
    void fetch(`${BASE}/pets`);
    await settle();
    const held = client.snapshot()?.rules[0].held[0];
    expect(held).toBeDefined();
    await expect(client.command({ type: 'answer-held', requestId: held?.requestId ?? '', behavior: { value: 1 } })).resolves.toBe(true);
    await expect(client.command({ type: 'answer-held', requestId: held?.requestId ?? '', behavior: { value: 1 } })).resolves.toBe(false);

    await client.command({ type: 'observe-requests' });
    await client.command({ type: 'set-strict', prefixes: [BASE] });
    expect(client.snapshot()).toMatchObject({ observed: [], strict: [BASE] });
    await expect(client.command({ type: 'reload', key: 'LIST' })).resolves.toBe(false); // no live resources here
    await client.command({ type: 'unregister', key: 'LIST' });
    expect(client.snapshot()).toEqual(runtime.snapshot());
  });

  it("rejects a command with the runtime's error", async () => {
    await expect(client.command({ type: 'set-behavior', key: 'NOPE', behavior: { value: 1 } })).rejects.toThrow(
      'No mocked endpoint is registered as "NOPE".',
    );
    await expect(client.command({ type: 'reload', key: 'NOPE' })).rejects.toThrow('NOPE');
  });

  it('starts over when the page reloads: a new runtime announces itself', async () => {
    runtime.register('OLD', PETS);
    await settle();
    const statuses: string[] = [];
    client.subscribe(() => statuses.push(client.status()));
    const unanswered = client.command({ type: 'set-catch-mode', key: 'OLD', enabled: true });

    // The page goes away before the command reaches it, and a new one comes up on the same channel.
    stopServing();
    uninstallMockInterception();
    runtime = installMockInterception();
    runtime.register('NEW', PETS);
    stopServing = serveRuntime(runtime, runtimeEnd);

    await expect(unanswered).rejects.toThrow('restarted');
    await settle();
    expect(statuses).toEqual(['connecting', 'connected']);
    expect(client.snapshot()?.rules.map((r) => r.key)).toEqual(['NEW']);
    expect(client.snapshot()).toEqual(runtime.snapshot());
  });

  it('says hello again when a delta goes missing, and is back in sync', async () => {
    await settle();
    // A transport that drops one delta.
    const [lossyRuntimeEnd, lossyClientEnd] = memoryChannel<RuntimeMessage, ClientMessage>();
    let dropped = false;
    const dropping: Transport<RuntimeMessage, ClientMessage> = {
      listen: lossyRuntimeEnd.listen,
      send: (message) => {
        if (message.type === 'delta' && !dropped) {
          dropped = true;
          return;
        }
        lossyRuntimeEnd.send(message);
      },
    };
    const stop = serveRuntime(runtime, dropping);
    const lossy = createRuntimeClient(lossyClientEnd);
    await settle();
    runtime.register('A', PETS); // dropped
    runtime.register('B', { ...PETS, path: '/b' }); // out of order: the client resyncs
    await settle();
    await settle();
    expect(dropped).toBe(true);
    expect(lossy.status()).toBe('connected');
    expect(lossy.snapshot()).toEqual(runtime.snapshot());
    lossy.dispose();
    stop();
  });

  it('is told when the runtime speaks another version, and refuses commands then', async () => {
    const [otherRuntimeEnd, otherClientEnd] = memoryChannel<RuntimeMessage, ClientMessage>();
    otherRuntimeEnd.listen((message) => {
      if (message.type === 'hello') otherRuntimeEnd.send({ type: 'incompatible', version: PROTOCOL_VERSION + 1 });
    });
    const other = createRuntimeClient(otherClientEnd);
    await settle();
    expect(other.status()).toBe('incompatible');
    expect(other.runtimeVersion()).toBe(PROTOCOL_VERSION + 1);
    await expect(other.command({ type: 'observe-requests' })).rejects.toThrow('another protocol version');
    other.dispose();
  });

  it('a runtime answers a hello of another version with incompatible', async () => {
    const received: RuntimeMessage[] = [];
    clientEnd.listen((message) => received.push(message));
    clientEnd.send({ type: 'hello', version: PROTOCOL_VERSION + 1 });
    await settle();
    expect(received).toContainEqual({ type: 'incompatible', version: PROTOCOL_VERSION });
  });

  it('times out a command that is never answered, and rejects what is waiting on dispose', async () => {
    vi.useFakeTimers();
    const [, silentClientEnd] = memoryChannel<RuntimeMessage, ClientMessage>();
    const silent = createRuntimeClient(silentClientEnd, { commandTimeoutMs: 100 });
    const timedOut = silent.command({ type: 'observe-requests' });
    const expectation = expect(timedOut).rejects.toThrow('did not answer "observe-requests" within 100 ms');
    await vi.advanceTimersByTimeAsync(100);
    await expectation;

    const waiting = silent.command({ type: 'observe-requests' });
    silent.dispose();
    await expect(waiting).rejects.toThrow('disposed');
    expect(silent.status()).toBe('disposed');
    await expect(silent.command({ type: 'observe-requests' })).rejects.toThrow('disposed');
  });

  it('ignores malformed messages on both sides', async () => {
    await settle();
    const before = client.snapshot();
    const sendRaw = (end: Transport<unknown, unknown>, message: unknown) => end.send(message);
    sendRaw(runtimeEnd as Transport<unknown, unknown>, { type: 'delta', delta: { seq: 'x' } });
    sendRaw(runtimeEnd as Transport<unknown, unknown>, { type: 'welcome', version: 1, snapshot: null });
    sendRaw(clientEnd as Transport<unknown, unknown>, { type: 'command', id: 'x', command: { type: 'set-catch-mode', key: 'A', enabled: 'yes' } });
    sendRaw(clientEnd as Transport<unknown, unknown>, 'hello');
    await settle();
    expect(client.snapshot()).toBe(before);
    expect(runtime.isCatchMode('A')).toBe(false);
  });

  it('reconnect() starts over: a waiting command is rejected and a fresh snapshot arrives', async () => {
    await settle();
    // A command the runtime will never see: the channel is cut while it is on its way.
    const [, deadClientEnd] = memoryChannel<RuntimeMessage, ClientMessage>();
    const cut = createRuntimeClient(deadClientEnd);
    const lost = cut.command({ type: 'observe-requests' });
    cut.reconnect();
    await expect(lost).rejects.toThrow('re-established');
    expect(cut.status()).toBe('connecting');
    cut.dispose();

    runtime.register('LIST', PETS);
    client.reconnect();
    expect(client.status()).toBe('connecting');
    await settle();
    expect(client.status()).toBe('connected');
    expect(client.snapshot()).toEqual(runtime.snapshot());
  });

  it('works over a port, carrying other messages beside the protocol', async () => {
    client.dispose();
    stopServing();
    // Two ends of a fake chrome.runtime.Port pair.
    const fakePort = (): PortLike & { peer?: PortLike & { listeners: Set<(m: unknown) => void> }; listeners: Set<(m: unknown) => void> } => {
      const listeners = new Set<(m: unknown) => void>();
      const port = {
        listeners,
        peer: undefined as undefined | (PortLike & { listeners: Set<(m: unknown) => void> }),
        postMessage: (m: unknown) => {
          const copy = structuredClone(m);
          queueMicrotask(() => port.peer?.listeners.forEach((l) => l(copy)));
        },
        onMessage: { addListener: (l: (m: unknown) => void) => listeners.add(l), removeListener: (l: (m: unknown) => void) => listeners.delete(l) },
      };
      return port;
    };
    const pageSide = fakePort();
    const panelSide = fakePort();
    pageSide.peer = panelSide;
    panelSide.peer = pageSide;
    const other: unknown[] = [];
    panelSide.onMessage.addListener((m) => (m as { kind?: string }).kind === 'shell' && other.push(m));

    const envelope = <Out, In>() => ({
      wrap: (message: Out) => ({ kind: 'protocol', message }),
      unwrap: (raw: unknown) => ((raw as { kind?: string }).kind === 'protocol' ? (raw as { message: In }).message : undefined),
    });
    const stop = serveRuntime(runtime, portTransport(pageSide, envelope<RuntimeMessage, ClientMessage>()));
    const portClient = createRuntimeClient(portTransport(panelSide, envelope<ClientMessage, RuntimeMessage>()));
    pageSide.postMessage({ kind: 'shell', type: 'page-attached' });
    runtime.register('LIST', PETS);
    await settle();
    await portClient.command({ type: 'set-catch-mode', key: 'LIST', enabled: true });
    expect(portClient.snapshot()).toEqual(runtime.snapshot());
    expect(other).toEqual([{ kind: 'shell', type: 'page-attached' }]);
    portClient.dispose();
    stop();
    stopServing = () => undefined;
  });

  it('works over a BroadcastChannel between two pages of one origin', async () => {
    client.dispose();
    stopServing();
    const name = `oarm-test-${Math.random()}`;
    const runtimeSide = broadcastChannelTransport<RuntimeMessage, ClientMessage>(name, 'runtime');
    const clientSide = broadcastChannelTransport<ClientMessage, RuntimeMessage>(name, 'client');
    const stop = serveRuntime(runtime, runtimeSide);
    const bcClient = createRuntimeClient(clientSide);
    runtime.register('LIST', PETS);
    await expect.poll(() => bcClient.status()).toBe('connected');
    await bcClient.command({ type: 'set-catch-mode', key: 'LIST', enabled: true });
    expect(bcClient.snapshot()).toEqual(runtime.snapshot());
    bcClient.dispose();
    stop();
    runtimeSide.close();
    clientSide.close();
    stopServing = () => undefined;
  });

  it('works over DOM events on the page, as the extension will use it', async () => {
    client.dispose();
    stopServing();
    const stop = serveRuntime(runtime, runtimeDomTransport(document));
    const domClient = createRuntimeClient(clientDomTransport(document));
    runtime.register('LIST', PETS, { behavior: { value: ['dom'] } });
    await fetch(`${BASE}/pets`);
    await domClient.command({ type: 'set-catch-mode', key: 'LIST', enabled: true });
    expect(domClient.status()).toBe('connected');
    expect(domClient.snapshot()).toEqual(runtime.snapshot());
    domClient.dispose();
    stop();
    stopServing = () => undefined;
  });
});
