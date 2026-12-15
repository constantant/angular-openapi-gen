import type { ConfiguredEndpoint, MockAnswer, MockBehaviorOrCases, MockCases, MockChaos, MockRequestMatch } from '@constantant/openapi-resource-mocks/runtime';
import type { Pack, PackRule, Situation } from './pack';

/** A situation that is switched on for a site. */
export interface ActiveSituation {
  packId: string;
  situationId: string;
}

/**
 * One endpoint shown in a state the user picked (the state gallery, an edge case, a value edited in a form). It
 * wins over the situations for that endpoint until it is cleared.
 */
export interface Preview {
  packId: string;
  /** The endpoint's key, as the pack's rules give it. */
  key: string;
  /** In words, for the indicator ("Pets: Every list empty"). */
  title: string;
  action: MockAnswer;
}

/** How hard chaos shakes a site's API: requests fail, hang or slow down at random, from `seed`. */
export interface ChaosSetting {
  level: 'light' | 'heavy';
  seed: number;
}

/** What each chaos level does. */
export const CHAOS_LEVELS: Record<ChaosSetting['level'], Omit<MockChaos, 'seed' | 'urls'>> = {
  light: { failureRate: 0.05, networkErrorRate: 0.02, latency: [200, 1500] },
  heavy: { failureRate: 0.2, networkErrorRate: 0.05, timeoutRate: 0.05, latency: [500, 4000] },
};

/**
 * What a site has set: the situations it has on (oldest first), base URLs typed in by hand (per pack), a preview,
 * and chaos.
 */
export interface SiteSetup {
  active: ActiveSituation[];
  bases?: Record<string, string>;
  preview?: Preview;
  chaos?: ChaosSetting;
}

/** Where a pack's API is for a page, and why. */
export interface ResolvedBase {
  base: string;
  /** The environment it came from; absent when the base was set by hand for the site. */
  environment?: string;
}

/** What the page should run: the endpoints to configure, which situations they come from, and what could not be used. */
export interface CompiledSituations {
  endpoints: ConfiguredEndpoint[];
  /** Situations in effect, and the preview as `situationId: 'preview'`. */
  situations: Array<ActiveSituation & { title: string }>;
  problems: string[];
  /** Chaos for the page's runtime: on the API of every pack with a base URL (every request when none has one). */
  chaos?: MockChaos;
}

const BASE = '{base}';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether `pageUrl` fits a URL pattern: `*` matches any text, and a pattern without a port matches every port of
 * its host (as browser match patterns do).
 */
export function urlMatchesPattern(pattern: string, pageUrl: string): boolean {
  const regex = new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`, 'i');
  if (regex.test(pageUrl)) return true;
  try {
    const url = new URL(pageUrl);
    if (!url.port || /^[a-z]+:\/\/[^/]*:\d+/i.test(pattern)) return false;
    url.port = '';
    return regex.test(url.href);
  } catch {
    return false;
  }
}

/**
 * Where `pack`'s API is served for a page: the base typed in for the site, else the first environment whose `match`
 * fits the page, else an environment without `match`. `undefined` when none applies.
 */
export function resolveBase(pack: Pack, pageUrl: string, override?: string): ResolvedBase | undefined {
  if (override) return { base: override };
  const environments = Object.entries(pack.environments ?? {});
  for (const [name, env] of environments) {
    const patterns = typeof env.match === 'string' ? [env.match] : env.match;
    if (patterns?.some((pattern) => urlMatchesPattern(pattern, pageUrl))) return { base: env.base, environment: name };
  }
  const fallback = environments.find(([, env]) => env.match === undefined);
  return fallback && { base: fallback[1].base, environment: fallback[0] };
}

/** `{base}/pet/{petId}` with base `https://api.test/v2/` → `{ baseUrl: 'https://api.test/v2', path: '/pet/{petId}' }`. */
export function splitRuleUrl(url: string, base: string | undefined): { baseUrl: string; path: string } | undefined {
  if (url.startsWith(BASE)) {
    if (base === undefined) return undefined;
    const path = url.slice(BASE.length);
    return { baseUrl: base.replace(/\/+$/, ''), path: path.startsWith('/') ? path : `/${path}` };
  }
  const absolute = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)(\/.*)?$/i.exec(url);
  if (absolute) return { baseUrl: absolute[1], path: absolute[2] ?? '/' };
  return { baseUrl: '', path: url.startsWith('/') ? url : `/${url}` };
}

function conditionOf(rule: PackRule): MockRequestMatch | undefined {
  const { path, query, headers, body } = rule.match;
  if (path === undefined && query === undefined && headers === undefined && body === undefined) return undefined;
  return {
    ...(path !== undefined ? { path } : {}),
    ...(query !== undefined ? { query } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
  };
}

interface Group {
  endpoint: Omit<ConfiguredEndpoint, 'behavior'>;
  /** In activation order. */
  answers: Array<{ when?: MockRequestMatch; then: MockAnswer }>;
}

/**
 * Turns the situations a site has on into the endpoints the page's runtime is configured with.
 *
 * Rules with the same key (by default: method and URL) become one endpoint. Of its rules, those with a condition
 * (`path`, `query`, `headers`, `body`) become cases and the others the answer for every other request; when
 * situations overlap, the one switched on last wins. A situation whose pack is gone, or that needs a base URL the
 * site does not have, is left out and reported in `problems`.
 */
export function compileSituations(packs: Readonly<Record<string, Pack>>, site: SiteSetup, pageUrl: string): CompiledSituations {
  const groups = new Map<string, Group>();
  const situations: CompiledSituations['situations'] = [];
  const problems: string[] = [];

  const preview = site.preview ? previewSituation(packs, site.preview) : undefined;
  if (site.preview && !preview) problems.push(`The pack "${site.preview.packId}" has no endpoint "${site.preview.key}" to show.`);
  const entries = [...site.active, ...(preview && site.preview ? [{ packId: site.preview.packId, situationId: PREVIEW_ID }] : [])];

  for (const active of entries) {
    const pack = packs[active.packId];
    const situation = active.situationId === PREVIEW_ID ? preview : pack?.situations.find((s) => s.id === active.situationId);
    if (!pack || !situation) {
      problems.push(`The situation "${active.situationId}" is no longer in the pack "${pack?.name ?? active.packId}".`);
      continue;
    }
    const base = resolveBase(pack, pageUrl, site.bases?.[pack.id])?.base;
    const rules = situation.rules.filter((rule) => rule.enabled !== false);
    const located = rules.map((rule) => ({ rule, at: splitRuleUrl(rule.match.url, base) }));
    if (located.some(({ at }) => !at)) {
      problems.push(`"${situation.title}" needs to know where the ${pack.name} API is on this site: set its base URL.`);
      continue;
    }

    for (const { rule, at } of located) {
      if (!at) continue;
      const method = rule.match.method === '*' ? '*' : rule.match.method.toUpperCase();
      const key = rule.key ?? `${method} ${at.baseUrl}${at.path}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          endpoint: {
            key,
            rule: { method, baseUrl: at.baseUrl, path: at.path },
            ...(rule.operation
              ? {
                  meta: {
                    specId: rule.operation.specId ?? pack.specId ?? pack.id,
                    operationId: rule.operation.operationId,
                    path: at.path,
                    method: method.toLowerCase(),
                    ...(rule.operation.tag ? { tag: rule.operation.tag } : {}),
                  },
                }
              : {}),
          },
          answers: [],
        };
        groups.set(key, group);
      }
      group.answers.push({ when: conditionOf(rule), then: rule.action });
    }
    situations.push({ ...active, title: situation.title });
  }

  const endpoints = [...groups.values()].map(({ endpoint, answers }): ConfiguredEndpoint => {
    const latestFirst = [...answers].reverse();
    const cases: MockCases['cases'] = latestFirst.flatMap(({ when, then }) => (when ? [{ when, then }] : []));
    const otherwise = latestFirst.find(({ when }) => !when)?.then;
    const behavior: MockBehaviorOrCases | undefined =
      cases.length === 0 ? otherwise : { cases, ...(otherwise ? { otherwise } : {}) };
    return { ...endpoint, ...(behavior ? { behavior } : {}) };
  });

  const chaos = site.chaos ? chaosFor(site.chaos, packs, site, pageUrl) : undefined;
  return { endpoints, situations, problems, ...(chaos ? { chaos } : {}) };
}

/** The situation id the preview takes in {@link CompiledSituations.situations}. */
export const PREVIEW_ID = 'preview';

/** The preview as a one-rule situation: the pack's own match for the key, with the action picked. */
export function previewSituation(packs: Readonly<Record<string, Pack>>, preview: Preview): Situation | undefined {
  const rule = packs[preview.packId]?.situations.flatMap((s) => s.rules).find((r) => r.key === preview.key && !r.match.path && !r.match.query);
  if (!rule) return undefined;
  return {
    id: PREVIEW_ID,
    title: preview.title,
    rules: [{ key: preview.key, match: { method: rule.match.method, url: rule.match.url }, action: preview.action, ...(rule.operation ? { operation: rule.operation } : {}) }],
  };
}

function chaosFor(setting: ChaosSetting, packs: Readonly<Record<string, Pack>>, site: SiteSetup, pageUrl: string): MockChaos {
  const urls: string[] = [];
  for (const pack of Object.values(packs)) {
    const base = resolveBase(pack, pageUrl, site.bases?.[pack.id])?.base;
    if (!base) continue;
    try {
      urls.push(new URL(base, pageUrl).href.replace(/\/+$/, ''));
    } catch {
      // not a URL: left out
    }
  }
  return { seed: setting.seed, ...CHAOS_LEVELS[setting.level], ...(urls.length > 0 ? { urls: [...new Set(urls)] } : {}) };
}

/** The operations a pack's rules address under `{base}`, for working out its base URL from traffic. */
export function packOperations(pack: Pack): Array<{ method: string; path: string }> {
  const seen = new Map<string, { method: string; path: string }>();
  for (const situation of pack.situations) {
    for (const rule of situation.rules) {
      if (!rule.match.url.startsWith(BASE) || rule.match.method === '*') continue;
      const path = rule.match.url.slice(BASE.length) || '/';
      if (path.includes('*')) continue;
      const method = rule.match.method.toUpperCase();
      seen.set(`${method} ${path}`, { method, path });
    }
  }
  return [...seen.values()];
}
