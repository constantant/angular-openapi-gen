import { sitePattern, type SiteState } from '@angular-openapi-gen/devtools-core';

/** The IDs of the two document-start scripts registered for a site pattern. */
function scriptIds(pattern: string): { inject: string; content: string } {
  const id = `oarm-v2:${pattern}`;
  return { inject: `${id}:inject`, content: `${id}:content` };
}

function patternOf(origin: string): string {
  const pattern = sitePattern(origin);
  if (!pattern) throw new Error(`The extension cannot run on ${origin}.`);
  return pattern;
}

export async function siteState(origin: string): Promise<SiteState> {
  const pattern = patternOf(origin);
  const ids = scriptIds(pattern);
  const [granted, registered] = await Promise.all([
    chrome.permissions.contains({ origins: [pattern] }),
    chrome.scripting.getRegisteredContentScripts({ ids: [ids.inject, ids.content] }),
  ]);
  return { origin, pattern, granted, enabled: granted && registered.length === 2 };
}

/**
 * Registers the document-start scripts for the site, so every page of it gets the runtime before the app's first
 * request, and patches the open tab in place. Needs the host permission, which only a panel can ask for (a user
 * gesture in an extension page).
 */
export async function enableSite(origin: string, tabId: number | undefined): Promise<SiteState> {
  const pattern = patternOf(origin);
  if (!(await chrome.permissions.contains({ origins: [pattern] }))) {
    throw new Error(`No permission for ${pattern}: allow the site first.`);
  }
  const ids = scriptIds(pattern);
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [ids.inject, ids.content] });
  if (registered.length > 0) await chrome.scripting.unregisterContentScripts({ ids: registered.map((s) => s.id) });
  await chrome.scripting.registerContentScripts([
    { id: ids.inject, js: ['inject.js'], matches: [pattern], runAt: 'document_start', world: 'MAIN', persistAcrossSessions: true },
    { id: ids.content, js: ['content.js'], matches: [pattern], runAt: 'document_start', persistAcrossSessions: true },
  ]);
  if (tabId !== undefined) {
    // The page that is open now: no reload needed. The runtime first, then the relay (which then makes the panel
    // say hello, so the runtime's `ready` does not have to be heard).
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['inject.js'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  }
  return siteState(origin);
}

/** Unregisters the scripts and gives the host permission back. The open page keeps the patch until it reloads. */
export async function disableSite(origin: string): Promise<SiteState> {
  const pattern = patternOf(origin);
  const ids = scriptIds(pattern);
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [ids.inject, ids.content] });
  if (registered.length > 0) await chrome.scripting.unregisterContentScripts({ ids: registered.map((s) => s.id) });
  await chrome.permissions.remove({ origins: [pattern] }).catch(() => false); // a permission from the manifest stays
  return siteState(origin);
}
