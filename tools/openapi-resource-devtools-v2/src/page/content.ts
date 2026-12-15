// ISOLATED world, at document start, on sites the user allowed. Relays the protocol between the runtime in the page
// (DOM events) and the service worker (a port). What the page sends is checked before it leaves the page; nothing is
// read or kept here.
import { clientDomTransport, isClientMessage, isRuntimeMessage } from '@angular-openapi-gen/devtools-protocol';
import { PAGE_PORT, isEnvelope, type PageEnvelope } from '../shared/shell-messages';

const globals = window as unknown as { __oarmV2Relay__?: boolean };
if (!globals.__oarmV2Relay__) {
  globals.__oarmV2Relay__ = true;
  const page = clientDomTransport(document);
  let port: chrome.runtime.Port | undefined;

  const connect = (): void => {
    try {
      port = chrome.runtime.connect({ name: PAGE_PORT });
    } catch {
      // The extension was reloaded or removed: this script is orphaned.
      port = undefined;
      stopListening();
      return;
    }
    port.onMessage.addListener((raw: unknown) => {
      if (isEnvelope(raw) && raw.kind === 'protocol' && isClientMessage(raw.message)) page.send(raw.message);
    });
    // The service worker went to sleep, or the extension was reloaded: connect again (the panel then starts over).
    port.onDisconnect.addListener(() => {
      port = undefined;
      setTimeout(connect, 100);
    });
  };

  const stopListening = page.listen((message) => {
    if (!port || !isRuntimeMessage(message)) return;
    const envelope: PageEnvelope = { kind: 'protocol', message };
    try {
      port.postMessage(envelope);
    } catch {
      port = undefined;
    }
  });

  connect();
}
