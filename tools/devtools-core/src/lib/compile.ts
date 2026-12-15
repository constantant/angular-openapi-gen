import type { ConfiguredEndpoint, MockAnswer, MockBehaviorOrCases, MockCases, MockRequestMatch } from '@constantant/openapi-resource-mocks/runtime';
import type { Pack, PackRule } from './pack';

/** A situation that is switched on for a site. */
export interface ActiveSituation {
  packId: string;
  situationId: string;
}

/** What a site has set: the situations it has on (oldest first) and base URLs typed in by hand, per pack. */
export interface SiteSetup {
  active: ActiveSituation[];
  bases?: Record<string, string>;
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
  situations: Array<ActiveSituation & { title: string }>;
  problems: string[];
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

  for (const active of site.active) {
    const pack = packs[active.packId];
    const situation = pack?.situations.find((s) => s.id === active.situationId);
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

  return { endpoints, situations, problems };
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
