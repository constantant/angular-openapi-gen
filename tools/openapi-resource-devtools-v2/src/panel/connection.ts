import {
  broadcastChannelTransport,
  createRuntimeClient,
  portTransport,
  type ClientMessage,
  type RuntimeClient,
  type RuntimeMessage,
} from '@angular-openapi-gen/devtools-protocol';
import { PANEL_PORT_PREFIX, isEnvelope, type PanelNotice, type PanelRequest } from '../shared/shell-messages';

/** How the panel reaches the runtime: through the extension, or (loopback) a BroadcastChannel to a page beside it. */
export interface PanelConnection {
  readonly client: RuntimeClient;
  /** `undefined` in loopback mode, where there is no site to switch on. */
  readonly shell?: {
    request(request: PanelRequest): void;
    onNotice(listener: (notice: PanelNotice) => void): void;
  };
}

export function loopbackConnection(channel: string): PanelConnection {
  return { client: createRuntimeClient(broadcastChannelTransport<ClientMessage, RuntimeMessage>(channel, 'client')) };
}

/**
 * A port to the service worker for tab `tabId`, carrying the protocol and shell messages. The worker may sleep and
 * drop the port at any time: a new one is opened, and the client says hello again.
 */
export function extensionConnection(tabId: number): PanelConnection {
  const noticeListeners = new Set<(notice: PanelNotice) => void>();
  const protocolListeners = new Set<(message: RuntimeMessage) => void>();
  let port: chrome.runtime.Port;

  const connect = (): void => {
    port = chrome.runtime.connect({ name: `${PANEL_PORT_PREFIX}${tabId}` });
    port.onMessage.addListener((raw: unknown) => {
      if (!isEnvelope(raw)) return;
      if (raw.kind === 'protocol') {
        protocolListeners.forEach((listener) => listener(raw.message as RuntimeMessage));
        return;
      }
      const notice = raw.message as PanelNotice;
      // The page (re)connected: its runtime may be new and announced itself before the relay was there.
      if (notice.type === 'page-attached') client.reconnect();
      noticeListeners.forEach((listener) => listener(notice));
    });
    port.onDisconnect.addListener(() => {
      setTimeout(() => {
        connect();
        client.reconnect();
      }, 100);
    });
  };
  // The port first: the client says hello as soon as it is created. (The listeners above only run later.)
  connect();

  const client: RuntimeClient = createRuntimeClient(
    portTransport<ClientMessage, RuntimeMessage>(
      {
        postMessage: (message) => port.postMessage(message),
        onMessage: {
          addListener: (listener) => protocolListeners.add(listener as (message: RuntimeMessage) => void),
          removeListener: (listener) => protocolListeners.delete(listener as (message: RuntimeMessage) => void),
        },
      },
      { wrap: (message) => ({ kind: 'protocol', message }), unwrap: (message) => message as RuntimeMessage },
    ),
  );

  return {
    client,
    shell: {
      request: (request) => port.postMessage({ kind: 'shell', message: request }),
      onNotice: (listener) => noticeListeners.add(listener),
    },
  };
}
