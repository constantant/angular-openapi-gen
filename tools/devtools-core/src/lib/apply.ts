import type { ConfiguredEndpoint, MockRuntime } from '@constantant/openapi-resource-mocks/runtime';

const sameRule = (a: ConfiguredEndpoint['rule'], b: ConfiguredEndpoint['rule']): boolean =>
  a.method.toUpperCase() === b.method.toUpperCase() && a.baseUrl === b.baseUrl && a.path === b.path;

/**
 * Brings a runtime from the endpoints it was last given (`previous`, their keys) to `endpoints`, and releases a
 * `hold()`. Returns the keys to pass as `previous` next time.
 *
 * An endpoint the tool added is removed when it is no longer wanted, and re-registered when its rule changed (e.g.
 * a new base URL). An endpoint the app registered itself is never removed: it gets the new behavior, or its own
 * behavior back.
 */
export function applyEndpoints(runtime: MockRuntime, previous: ReadonlySet<string>, endpoints: readonly ConfiguredEndpoint[]): Set<string> {
  const wanted = new Map(endpoints.map((endpoint) => [endpoint.key, endpoint]));
  const rules = new Map(runtime.snapshot().rules.map((rule) => [rule.key, rule]));

  for (const key of previous) {
    const rule = rules.get(key);
    if (!rule || wanted.has(key)) continue;
    if (rule.source === 'tool') runtime.unregister(key);
    else runtime.setBehavior(key, undefined);
  }

  for (const endpoint of endpoints) {
    const rule = rules.get(endpoint.key);
    if (rule?.source === 'tool' && !sameRule(rule.rule, endpoint.rule)) runtime.unregister(endpoint.key);
    runtime.configureEndpoint(endpoint);
  }

  runtime.configure({}); // releases hold()
  return new Set(wanted.keys());
}
