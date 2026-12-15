// ISOLATED world, at document start, on sites the user allowed. Relays the protocol between the runtime in the page
// (DOM events) and the service worker (a port). What the page sends is checked before it leaves the page; nothing is
// read or kept here.
import { clientDomTransport, isClientMessage, isRuntimeMessage } from '@angular-openapi-gen/devtools-protocol';
import { PAGE_EVENTS, PAGE_PORT, isEnvelope, type PageEnvelope, type PageShellMessage } from '@angular-openapi-gen/devtools-core';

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
      document.removeEventListener(PAGE_EVENTS.allOff, allOff);
      return;
    }
    port.onMessage.addListener((raw: unknown) => {
      if (!isEnvelope(raw)) return;
      if (raw.kind === 'protocol') {
        if (isClientMessage(raw.message)) page.send(raw.message);
        return;
      }
      const message = raw.message as PageShellMessage;
      if (message.type === 'apply') {
        document.dispatchEvent(
          new CustomEvent(PAGE_EVENTS.apply, {
            detail: { endpoints: message.endpoints, situations: message.situations, demo: message.demo, chaos: message.chaos },
          }),
        );
      }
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

  // "All off" on the indicator. Anything on the page could send it; it only ever turns mocking off.
  const allOff = (): void => {
    const envelope: PageEnvelope = { kind: 'shell', message: { type: 'all-off' } };
    try {
      port?.postMessage(envelope);
    } catch {
      port = undefined;
    }
  };
  document.addEventListener(PAGE_EVENTS.allOff, allOff);

  connect();
}
