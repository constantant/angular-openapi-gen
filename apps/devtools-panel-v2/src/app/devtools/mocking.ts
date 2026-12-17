import type { RuntimeCommand } from '@angular-openapi-gen/devtools-protocol';
import type {
  MockBehavior,
  MockBehaviorOrCases,
  RuleSnapshot,
  TrafficEntry,
} from '@constantant/openapi-resource-mocks/runtime';

/** `https://api.test/v2/pets?x=1` → `/v2/pets?x=1` on the page's own origin, else `api.test/v2/pets?x=1`. */
export function shortUrl(url: string, pageOrigin?: string): string {
  try {
    const parsed = new URL(url);
    // A rule's path template keeps its {params}: URL() escapes the braces.
    const rest =
      parsed.pathname.replace(/%7B/gi, '{').replace(/%7D/gi, '}') +
      parsed.search;
    return parsed.origin === pageOrigin ? rest : parsed.host + rest;
  } catch {
    return url;
  }
}

/** The key of the rule a request is mocked with when it matched none: method, host and path. */
export function keyFor(entry: Pick<TrafficEntry, 'method' | 'url'>): string {
  const url = new URL(entry.url);
  return `${entry.method} ${url.host}${url.pathname}`;
}

/**
 * The commands that make a request of the traffic log answer with `behavior` from now on: the rule it matched gets
 * the behavior, or a new rule for its method and path (without the query) is added with it.
 */
export function mockCommands(
  entry: TrafficEntry,
  behavior: MockBehaviorOrCases,
): { key: string; command: RuntimeCommand } {
  if (entry.key)
    return {
      key: entry.key,
      command: { type: 'set-behavior', key: entry.key, behavior },
    };
  const url = new URL(entry.url);
  const key = keyFor(entry);
  return {
    key,
    command: {
      type: 'register',
      endpoint: {
        key,
        rule: { method: entry.method, baseUrl: url.origin, path: url.pathname },
        behavior,
      },
    },
  };
}

/** "Mock this": answer as the request was answered (the real response, or the mock's). */
export function answerLike(entry: TrafficEntry): MockBehavior {
  const value = entry.response?.value ?? null;
  const status = entry.status ?? 200;
  return status >= 400 ? { error: value, status } : { value, status };
}

/** The value to start editing an answer from: the request's response, else the rule's last known value. */
export function startingValue(
  entry: TrafficEntry | undefined,
  rule: RuleSnapshot | undefined,
): unknown {
  if (entry?.response && 'value' in entry.response) return entry.response.value;
  return rule?.state.value ?? null;
}

/** What a rule answers, in a few words. */
export function behaviorLabel(rule: RuleSnapshot): string {
  if (rule.dynamic) return 'Decided per request';
  const behavior = rule.behavior;
  if (!behavior) return 'Real API';
  if ('cases' in behavior) return `Cases (${behavior.cases.length})`;
  if ('sequence' in behavior) return `Sequence (${behavior.sequence.length})`;
  if ('passthrough' in behavior) return 'Real API';
  if ('break' in behavior) return 'Breaks';
  if ('networkError' in behavior) return 'Network error';
  if ('timeout' in behavior) return 'Timeout';
  if ('loading' in behavior) return 'Loading';
  if ('error' in behavior) return `Fails ${behavior.status ?? 500}`;
  if ('value' in behavior) return `Responds ${behavior.status ?? 200}`;
  return 'Custom';
}

/** Reads JSON typed by the user; `''` is `null`. */
export function parseJson(
  text: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!text.trim()) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Pretty JSON for showing and editing a value. */
export function formatJson(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return JSON.stringify(value);
  return JSON.stringify(value, null, 2);
}
