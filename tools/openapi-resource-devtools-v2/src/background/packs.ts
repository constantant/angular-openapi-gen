// Packs and what each site has set from them, kept in chrome.storage.local. A pack is a few KB, or several MB when
// it was made from a big spec (GitHub's: 7.5 MB), so they are kept in memory once read, written only when a pack
// changes (switching a situation writes the setups alone), and each carries a revision so panels get it once.
// Updates are queued, so two quick clicks cannot overwrite each other.
import {
  compileSituations,
  parsePack,
  migrateV1,
  parseReplay,
  replayToPack,
  resolveBase,
  REPLAY_PACK_ID,
  V1_KEYS,
  type ChaosSetting,
  type CompiledSituations,
  type Pack,
  type Preview,
  type SiteSetup,
  type PacksState,
} from '@angular-openapi-gen/devtools-core';

const PACKS_KEY = 'oarm_v2_packs';
const SETUPS_KEY = 'oarm_v2_setups';
const SETTINGS_KEY = 'oarm_v2_settings';
/** Set once version 1's data was moved: what was made of it. */
const MIGRATED_KEY = 'oarm_v2_migrated_v1';

/** What moving version 1's data made: the panels say it once. */
export interface V1MigrationRecord {
  at: number;
  packs: string[];
  skipped: string[];
}

/** Settings for every site. */
interface Settings {
  demo?: boolean;
}

export async function readSettings(): Promise<Settings> {
  return ((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as Settings | undefined) ?? {};
}

export async function setDemo(enabled: boolean): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: { ...(await readSettings()), demo: enabled } });
}

type Packs = Record<string, Pack>;
type Setups = Record<string, SiteSetup>;

/** What is stored, once read; kept in step with storage, whoever writes it (this worker, another page, a test). */
let cache: { packs: Packs; setups: Setups } | undefined;

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !cache) return;
  if (PACKS_KEY in changes) cache = { ...cache, packs: withRevisions((changes[PACKS_KEY].newValue as Packs | undefined) ?? {}) };
  if (SETUPS_KEY in changes) cache = { ...cache, setups: (changes[SETUPS_KEY].newValue as Setups | undefined) ?? {} };
});

/** Packs stored before revisions get one that stays the same while nothing rewrites them. */
function withRevisions(packs: Packs): Packs {
  for (const [id, pack] of Object.entries(packs)) if (!pack.revision) packs[id] = { ...pack, revision: `stored-${id}` };
  return packs;
}

/** A new revision for a pack that is (re)stored. */
const revised = (pack: Pack): Pack => ({ ...pack, revision: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` });

async function read(): Promise<{ packs: Packs; setups: Setups }> {
  if (cache) return cache;
  const stored = await chrome.storage.local.get([PACKS_KEY, SETUPS_KEY]);
  cache = { packs: withRevisions((stored[PACKS_KEY] as Packs | undefined) ?? {}), setups: (stored[SETUPS_KEY] as Setups | undefined) ?? {} };
  return cache;
}

async function write(values: Record<string, unknown>): Promise<void> {
  try {
    await chrome.storage.local.set(values);
  } catch (error) {
    cache = undefined;
    throw error;
  }
}

let queue: Promise<unknown> = Promise.resolve();
/** Set once the migration ran or there was nothing to move; until then each read looks again. */
let v1Checked = false;

/** Runs `change` on the stored data after every earlier update, and writes back what it returns. */
function update<T>(change: (data: { packs: Packs; setups: Setups }) => T): Promise<T> {
  const next = queue.then(async () => {
    await migrateFromV1();
    const data = await read();
    const before = new Map(Object.entries(data.packs));
    let result: T;
    try {
      result = change(data);
    } catch (error) {
      cache = undefined; // a change may have been half made: read again next time
      throw error;
    }
    const after = Object.entries(data.packs);
    const packsChanged = after.length !== before.size || after.some(([id, pack]) => before.get(id) !== pack);
    await write(packsChanged ? { [PACKS_KEY]: data.packs, [SETUPS_KEY]: data.setups } : { [SETUPS_KEY]: data.setups });
    return result;
  });
  queue = next.catch(() => undefined);
  return next;
}

const setupOf = (setups: Setups, origin: string): SiteSetup => (setups[origin] ??= { active: [] });

/** Checks and keeps a pack; one with the same id is replaced and keeps the situations sites have on. */
export function addPack(input: unknown): Promise<Pack> {
  const pack = parsePack(input); // throws a readable PackError before anything is written
  return update(({ packs }) => {
    packs[pack.id] = revised(pack);
    return packs[pack.id];
  });
}

export function removePack(packId: string): Promise<void> {
  return update(({ packs, setups }) => {
    delete packs[packId];
    for (const setup of Object.values(setups)) {
      setup.active = setup.active.filter((active) => active.packId !== packId);
      if (setup.bases) delete setup.bases[packId];
    }
  });
}

export function setSituation(origin: string, packId: string, situationId: string, enabled: boolean): Promise<void> {
  return update(({ packs, setups }) => {
    if (enabled && !packs[packId]?.situations.some((s) => s.id === situationId)) {
      throw new Error(`The pack "${packId}" has no situation "${situationId}".`);
    }
    const setup = setupOf(setups, origin);
    // Switched on last wins where situations overlap, so an existing entry moves to the end.
    setup.active = setup.active.filter((a) => a.packId !== packId || a.situationId !== situationId);
    if (enabled) setup.active.push({ packId, situationId });
  });
}

export function setBase(origin: string, packId: string, base: string): Promise<void> {
  return update(({ setups }) => {
    const setup = setupOf(setups, origin);
    setup.bases ??= {};
    if (base.trim()) setup.bases[packId] = base.trim();
    else delete setup.bases[packId];
  });
}

/** Every situation off, and the preview and chaos with them: nothing on the site is mocked or shaken any more. */
export function allOff(origin: string): Promise<void> {
  return update(({ setups }) => {
    const setup = setupOf(setups, origin);
    setup.active = [];
    delete setup.preview;
    delete setup.chaos;
  });
}

export function setPreview(origin: string, preview: Preview | null): Promise<void> {
  return update(({ packs, setups }) => {
    if (preview && !packs[preview.packId]) throw new Error(`There is no pack "${preview.packId}".`);
    const setup = setupOf(setups, origin);
    if (preview) setup.preview = preview;
    else delete setup.preview;
  });
}

export function setChaos(origin: string, chaos: ChaosSetting | null): Promise<void> {
  return update(({ setups }) => {
    const setup = setupOf(setups, origin);
    if (chaos) setup.chaos = chaos;
    else delete setup.chaos;
  });
}

/**
 * Recreates a replay on a site: it becomes the replay pack (replacing the last one opened), and its situations,
 * chaos included, replace what the site had on. A base typed in for an earlier replay is dropped.
 */
export function openReplay(origin: string, input: unknown): Promise<void> {
  const { pack, setup } = replayToPack(parseReplay(input)); // throws a readable ReplayError before anything is written
  return update(({ packs, setups }) => {
    packs[REPLAY_PACK_ID] = revised(pack);
    const site = setupOf(setups, origin);
    site.active = setup.active;
    delete site.preview;
    if (setup.chaos) site.chaos = setup.chaos;
    else delete site.chaos;
    if (site.bases) delete site.bases[REPLAY_PACK_ID];
  });
}

/**
 * Moves version 1's data into packs, once (when this extension replaces v1, its storage is still there): its
 * panel-managed endpoints and their answers, its specs' schemas and its scenarios (see `migrateV1`). v1's keys are
 * left as they were; packs with the same id are not replaced. v1's catch modes in session storage are dropped.
 * With nothing to move, nothing is recorded, so data that shows up later is still moved.
 */
async function migrateFromV1(): Promise<void> {
  if (v1Checked) return;
  const stored = await chrome.storage.local.get([V1_KEYS.localMocks, V1_KEYS.scenarios, V1_KEYS.specs, MIGRATED_KEY]);
  if (stored[MIGRATED_KEY]) {
    v1Checked = true;
    return;
  }
  const { packs: made, skipped } = migrateV1(stored);
  if (made.length === 0) return;
  const { packs } = await read();
  const added = made.filter((pack) => !packs[pack.id]);
  for (const pack of added) packs[pack.id] = revised(pack);
  const record: V1MigrationRecord = { at: Date.now(), packs: added.map((p) => p.id), skipped };
  await write({ [PACKS_KEY]: packs, [MIGRATED_KEY]: record });
  v1Checked = true;
  const session = await chrome.storage.session.get(null).catch(() => ({}) as Record<string, unknown>);
  const catches = Object.keys(session).filter((key) => key.startsWith('oarm_catch_'));
  if (catches.length > 0) await chrome.storage.session.remove(catches).catch(() => undefined);
}

/** Runs the v1 migration in the update queue, so nothing reads the packs half-way. */
function migrated(): Promise<void> {
  const next = queue.then(() => migrateFromV1());
  queue = next.catch(() => undefined);
  return next.catch(() => undefined);
}

export async function readMigration(): Promise<V1MigrationRecord | undefined> {
  return (await chrome.storage.local.get(MIGRATED_KEY))[MIGRATED_KEY] as V1MigrationRecord | undefined;
}

/** What a page of the site should mock. */
export async function compileFor(pageUrl: string): Promise<CompiledSituations> {
  await migrated();
  const { packs, setups } = await read();
  return compileSituations(packs, setups[new URL(pageUrl).origin] ?? { active: [] }, pageUrl);
}

/** What a panel shows for the site; `pageUrl` picks the environments (the origin when the page is not known). */
export async function packsState(origin: string, pageUrl = `${origin}/`): Promise<PacksState> {
  await migrated();
  const [{ packs, setups }, settings, migration] = await Promise.all([read(), readSettings(), readMigration()]);
  const setup = setups[origin] ?? { active: [] };
  const bases: PacksState['bases'] = {};
  for (const pack of Object.values(packs)) bases[pack.id] = resolveBase(pack, pageUrl, setup.bases?.[pack.id]);
  return {
    origin,
    packs: Object.values(packs),
    setup,
    bases,
    problems: compileSituations(packs, setup, pageUrl).problems,
    demo: settings.demo === true,
    ...(migration ? { v1Migration: migration } : {}),
  };
}
