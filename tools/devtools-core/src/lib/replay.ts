import type { MockAnswer, TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { previewSituation, type ActiveSituation, type SiteSetup } from './compile';
import { PACK_FORMAT, parsePack, type Pack, type PackRule, type Situation } from './pack';
import { Redactor, type RedactOptions, type Redaction } from './redact';

/** The replay format this code reads and writes (`"replay": 1`). */
export const REPLAY_FORMAT = 1;

/** The pack an opened replay becomes: opening another replay replaces it. */
export const REPLAY_PACK_ID = 'replay';
/** Its situation with the answers the real API gave while the report was made. */
export const RECORDED_ID = 'recorded';

/** An error the page reported (an uncaught exception, a rejected promise, `console.error`). */
export interface PageError {
  ts: number;
  message: string;
  /** `error`, `unhandledrejection` or `console.error`. */
  kind: string;
}

/**
 * A file that recreates what someone saw: the page, the packs and situations they had on (with chaos and a state
 * shown in the gallery), the requests the page made and what answered them, errors, a note and a screenshot.
 * Secrets and personal data are taken out before it is written (see {@link buildReplay}).
 */
export interface Replay {
  replay: typeof REPLAY_FORMAT;
  title: string;
  note?: string;
  /** ISO time. */
  createdAt: string;
  page: { url: string; title?: string; userAgent?: string };
  /** The packs that had something on, whole. */
  packs: Pack[];
  /** What the site had on, as the panel had it. */
  setup: SiteSetup;
  /** Where each pack's API was, by pack id. */
  bases: Record<string, string>;
  /** Oldest first. */
  traffic: TrafficEntry[];
  errors: PageError[];
  /** A PNG or JPEG data URL. */
  screenshot?: string;
  /** What was taken out (names and places, never values). */
  redactions: Redaction[];
}

/** A replay file that cannot be used; `message` says where and why. */
export class ReplayError extends Error {
  override name = 'ReplayError';
}

export interface ReplayInput {
  title: string;
  note?: string;
  page: Replay['page'];
  packs: readonly Pack[];
  setup: SiteSetup;
  bases: Record<string, string>;
  traffic: readonly TrafficEntry[];
  errors?: readonly PageError[];
  screenshot?: string;
  /** Defaults to now. */
  createdAt?: Date;
}

/**
 * The replay of what a page shows now, with secrets and personal data taken out: credential headers, sensitive
 * query parameters and JSON fields (passwords, tokens, e-mail addresses, phone numbers, …, plus `options.names`),
 * e-mail addresses and tokens in any text. Only the packs that have something on are kept. The screenshot is kept
 * as it is: the person reviews it before saving.
 */
export function buildReplay(input: ReplayInput, options?: RedactOptions): Replay {
  const redactor = new Redactor(options);
  const used = new Set([...input.setup.active.map((a) => a.packId), ...(input.setup.preview ? [input.setup.preview.packId] : [])]);
  const traffic = input.traffic.filter((entry) => entry.outcome !== 'pending' && entry.outcome !== 'held').map((entry) => redactor.entry(entry));
  const errors = (input.errors ?? []).map((error) => ({ ...error, message: redactor.text(error.message, 'page error') }));
  return {
    replay: REPLAY_FORMAT,
    title: input.title.trim() || 'Report',
    ...(input.note?.trim() ? { note: redactor.text(input.note.trim(), 'page error') } : {}),
    createdAt: (input.createdAt ?? new Date()).toISOString(),
    page: { ...input.page, url: redactor.url(input.page.url) },
    packs: input.packs.filter((pack) => used.has(pack.id)),
    setup: {
      active: [...input.setup.active],
      ...(input.setup.preview ? { preview: input.setup.preview } : {}),
      ...(input.setup.chaos ? { chaos: input.setup.chaos } : {}),
    },
    bases: Object.fromEntries(Object.entries(input.bases).filter(([id]) => used.has(id))),
    traffic,
    errors,
    ...(input.screenshot ? { screenshot: input.screenshot } : {}),
    redactions: redactor.redactions,
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(problem: string): never {
  throw new ReplayError(problem);
}

/** Checks a replay file and returns it, or throws a {@link ReplayError} that says what is wrong. */
export function parseReplay(input: unknown): Replay {
  if (!isObject(input)) fail('A replay must be a JSON object.');
  if (input['replay'] !== REPLAY_FORMAT) {
    fail(input['replay'] === undefined ? 'This is not a replay file ("replay" is missing).' : `Replay version ${String(input['replay'])} is not supported (expected ${REPLAY_FORMAT}).`);
  }
  if (typeof input['title'] !== 'string') fail('title: must be a string');
  if (typeof input['createdAt'] !== 'string') fail('createdAt: must be a string');
  const page = input['page'];
  if (!isObject(page) || typeof page['url'] !== 'string') fail('page.url: must be a string');
  if (!Array.isArray(input['packs'])) fail('packs: must be a list');
  const packs = input['packs'].map((pack, i) => {
    try {
      return parsePack(pack);
    } catch (error) {
      return fail(`packs[${i}]: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  const setup = input['setup'];
  if (!isObject(setup) || !Array.isArray(setup['active'])) fail('setup.active: must be a list');
  setup['active'].forEach((a, i) => {
    if (!isObject(a) || typeof a['packId'] !== 'string' || typeof a['situationId'] !== 'string') fail(`setup.active[${i}]: must have packId and situationId`);
  });
  const bases = input['bases'] ?? {};
  if (!isObject(bases) || Object.values(bases).some((b) => typeof b !== 'string')) fail('bases: must map pack ids to addresses');
  if (!Array.isArray(input['traffic'])) fail('traffic: must be a list');
  input['traffic'].forEach((entry, i) => {
    if (!isObject(entry) || typeof entry['method'] !== 'string' || typeof entry['url'] !== 'string' || typeof entry['outcome'] !== 'string' || !isObject(entry['request'])) {
      fail(`traffic[${i}]: must have method, url, outcome and request`);
    }
  });
  const errors = input['errors'] ?? [];
  if (!Array.isArray(errors)) fail('errors: must be a list');
  if (input['screenshot'] !== undefined && (typeof input['screenshot'] !== 'string' || !input['screenshot'].startsWith('data:image/'))) {
    fail('screenshot: must be an image data URL');
  }
  return { ...(input as unknown as Replay), packs, bases: bases as Record<string, string>, errors: errors as PageError[], redactions: (input['redactions'] as Redaction[]) ?? [] };
}

/** `https://api.test/v2/pets?status=sold` → path and query, the query as a matcher takes it. */
function splitUrl(url: string): { href: string; query?: Record<string, string | string[]> } {
  const parsed = new URL(url);
  const query: Record<string, string | string[]> = {};
  for (const [name, value] of parsed.searchParams) {
    const known = query[name];
    query[name] = known === undefined ? value : Array.isArray(known) ? [...known, value] : [known, value];
  }
  return { href: parsed.origin + parsed.pathname, ...(parsed.search ? { query } : {}) };
}

/** The answer a recorded request got, as a rule action; `undefined` when it cannot be replayed. */
function recordedAnswer(entry: TrafficEntry): MockAnswer | undefined {
  if (entry.outcome === 'network-error') return { networkError: true };
  if (entry.outcome !== 'real' && entry.outcome !== 'mocked') return undefined;
  if (!entry.response || entry.response.omitted || !('value' in entry.response)) {
    // A body-less answer (204, a HEAD) still replays; one whose body was not kept does not.
    if (entry.status !== undefined && (entry.status === 204 || entry.method === 'HEAD')) return { value: null, status: entry.status };
    return undefined;
  }
  const status = entry.status ?? 200;
  const headers = entry.response.contentType ? { 'content-type': entry.response.contentType } : undefined;
  return status >= 400
    ? { error: entry.response.value, status, ...(headers ? { headers } : {}) }
    : { value: entry.response.value, status, ...(headers ? { headers } : {}) };
}

/** The base the replay pack's `{base}` stands for: that of the pack with the most situations on. */
function mainBase(replay: Replay): { packId?: string; base?: string } {
  const counts = new Map<string, number>();
  for (const { packId } of replay.setup.active) counts.set(packId, (counts.get(packId) ?? 0) + 1);
  const packId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? replay.setup.preview?.packId ?? replay.packs[0]?.id;
  return { packId, base: packId ? replay.bases[packId] : undefined };
}

/** The base of a page-relative or absolute address, without the trailing slash, made absolute against the page. */
function absoluteBase(base: string, pageUrl: string): string {
  try {
    return new URL(base, pageUrl).href.replace(/\/+$/, '');
  } catch {
    return base.replace(/\/+$/, '');
  }
}

/**
 * A replay as one pack (id {@link REPLAY_PACK_ID}) for the site that opens it, and what to switch on:
 * - situation {@link RECORDED_ID}, "Answers as recorded": every request the page made that the real API answered
 *   (or that failed on the network), answered as it was then, the last answer per method, address and query;
 * - each situation that was on, copied from its pack, in the same order (so they win over the recorded answers);
 * - the state shown in the gallery, last.
 *
 * Addresses under the main pack's API (the one with the most situations on) are written `{base}/…`, and the pack's
 * environment is where that API was. A developer whose app talks to another address (their own server) sets it in
 * the side panel, as for any pack. Other addresses stay as they were recorded. Chaos is kept with its seed.
 */
export function replayToPack(replay: Replay): { pack: Pack; setup: SiteSetup; skipped: number } {
  const main = mainBase(replay);
  const mainAbsolute = main.base !== undefined ? absoluteBase(main.base, replay.page.url) : undefined;
  const packsById = Object.fromEntries(replay.packs.map((pack) => [pack.id, pack]));
  /** A recorded absolute address → the pack's form of it. */
  const toPackUrl = (href: string): string =>
    mainAbsolute && (href === mainAbsolute || href.startsWith(`${mainAbsolute}/`)) ? `{base}${href.slice(mainAbsolute.length)}` : href;
  /** A rule of another pack: its `{base}` becomes where that pack's API was (or this pack's own `{base}`). */
  const moveRule = (rule: PackRule, packId: string): PackRule => {
    if (!rule.match.url.startsWith('{base}') || packId === main.packId) return rule;
    const base = replay.bases[packId];
    if (base === undefined) return rule;
    return { ...rule, match: { ...rule.match, url: toPackUrl(absoluteBase(base, replay.page.url) + rule.match.url.slice('{base}'.length)) } };
  };

  const situations: Situation[] = [];
  const active: ActiveSituation[] = [];

  // The answers of the real API, last one per request.
  const recorded = new Map<string, PackRule>();
  let skipped = 0;
  for (const entry of replay.traffic) {
    if (entry.outcome === 'mocked') continue; // the situations below answer those
    const action = recordedAnswer(entry);
    if (!action) {
      if (entry.outcome === 'real') skipped++;
      continue;
    }
    let parts: ReturnType<typeof splitUrl>;
    try {
      parts = splitUrl(entry.url);
    } catch {
      skipped++;
      continue;
    }
    const url = toPackUrl(parts.href);
    // Requests with a query are cases of their address; the key keeps them one endpoint.
    const key = entry.key ?? `${entry.method} ${url}`;
    recorded.set(`${entry.method} ${parts.href}?${JSON.stringify(parts.query ?? null)}`, {
      key,
      match: { method: entry.method, url, ...(parts.query ? { query: parts.query } : {}) },
      action,
    });
  }
  if (recorded.size > 0) {
    situations.push({ id: RECORDED_ID, title: 'Answers as recorded', description: 'What the real API answered while the report was made.', rules: [...recorded.values()] });
    active.push({ packId: REPLAY_PACK_ID, situationId: RECORDED_ID });
  }

  for (const { packId, situationId } of replay.setup.active) {
    const situation = packsById[packId]?.situations.find((s) => s.id === situationId);
    if (!situation) continue;
    const id = `${packId}:${situationId}`;
    situations.push({ ...situation, id, rules: situation.rules.map((rule) => moveRule(rule, packId)) });
    active.push({ packId: REPLAY_PACK_ID, situationId: id });
  }

  const preview = replay.setup.preview && previewSituation(packsById, replay.setup.preview);
  if (preview && replay.setup.preview) {
    const id = `shown:${replay.setup.preview.key}`;
    situations.push({ ...preview, id, title: `Shown: ${preview.title}`, rules: preview.rules.map((rule) => moveRule(rule, replay.setup.preview?.packId ?? '')) });
    active.push({ packId: REPLAY_PACK_ID, situationId: id });
  }

  const source = main.packId ? packsById[main.packId] : undefined;
  const pack: Pack = {
    pack: PACK_FORMAT,
    id: REPLAY_PACK_ID,
    name: `Replay: ${replay.title}`,
    description: `Recorded ${replay.createdAt} on ${replay.page.url}`,
    ...(main.base !== undefined ? { environments: { recorded: { base: main.base } } } : {}),
    situations,
    ...(source?.operations ? { operations: source.operations } : {}),
    ...(source?.components ? { components: source.components } : {}),
  };
  return { pack, setup: { active, ...(replay.setup.chaos ? { chaos: replay.setup.chaos } : {}) }, skipped };
}

/** The address to open to see the reported page on `origin` (the same path, query and hash). */
export function replayPageUrl(replay: Replay, origin: string): string {
  try {
    const url = new URL(replay.page.url);
    return origin.replace(/\/+$/, '') + url.pathname + url.search + url.hash;
  } catch {
    return origin;
  }
}

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * A short Markdown summary of a replay, to paste into a bug report: what was on, what failed, the page's errors and
 * what was taken out. The replay file itself is what a developer opens.
 */
export function replayMarkdown(replay: Replay): string {
  const titles = new Map(replay.packs.flatMap((pack) => pack.situations.map((s) => [`${pack.id}\n${s.id}`, s.title] as const)));
  const on = replay.setup.active.map(({ packId, situationId }) => titles.get(`${packId}\n${situationId}`) ?? situationId);
  if (replay.setup.preview) on.push(`Shown: ${replay.setup.preview.title}`);
  const failed = replay.traffic.filter((t) => t.outcome === 'network-error' || t.outcome === 'aborted' || t.outcome === 'refused' || (t.status ?? 0) >= 400);
  const lines = [`# ${replay.title}`, ''];
  if (replay.note) lines.push(replay.note, '');
  lines.push(`- Page: ${replay.page.url}`, `- When: ${replay.createdAt}`);
  if (replay.page.userAgent) lines.push(`- Browser: ${replay.page.userAgent}`);
  lines.push(`- Mocked: ${on.length > 0 ? on.join('; ') : 'nothing (the real API)'}`);
  if (replay.setup.chaos) lines.push(`- Chaos: ${replay.setup.chaos.level}, run ${replay.setup.chaos.seed}`);
  lines.push(`- Requests: ${replay.traffic.length}, ${failed.length} failed`, '');
  if (failed.length > 0) {
    lines.push('## Failed requests', '', '| Method | Address | Result | Answered by |', '| --- | --- | --- | --- |');
    for (const t of failed) {
      lines.push(`| ${t.method} | ${cell(t.url)} | ${t.status ?? t.outcome} | ${t.chaos ? `chaos (${t.chaos.kind})` : t.outcome === 'mocked' ? 'a mock' : 'the real API'} |`);
    }
    lines.push('');
  }
  if (replay.errors.length > 0) {
    lines.push('## Page errors', '');
    for (const error of replay.errors) lines.push(`- ${cell(error.message.split('\n')[0])}`);
    lines.push('');
  }
  if (replay.redactions.length > 0) {
    const names = [...new Set(replay.redactions.map((r) => r.name))];
    lines.push(`Taken out before sharing: ${names.join(', ')}.`, '');
  }
  lines.push('Open the replay file in the API Mocks side panel to see the same state.', '');
  return lines.join('\n');
}
