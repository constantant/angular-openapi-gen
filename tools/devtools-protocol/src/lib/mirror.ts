import { MAX_TRAFFIC, type RuleSnapshot, type RuntimeDelta, type RuntimeSnapshot } from '@constantant/openapi-resource-mocks/runtime';

function updateRule(rules: RuleSnapshot[], id: string, change: Partial<RuleSnapshot>): RuleSnapshot[] {
  return rules.map((rule) => (rule.id === id ? { ...rule, ...change } : rule));
}

/**
 * The snapshot after `delta`: a client keeps a copy of the runtime by applying each delta, in `seq` order, to the
 * snapshot it was welcomed with. Never changes its arguments. Applied in order to the snapshot they followed, the
 * deltas give exactly what `runtime.snapshot()` returns at that point.
 */
export function applyDelta(snapshot: RuntimeSnapshot, delta: RuntimeDelta): RuntimeSnapshot {
  const next: RuntimeSnapshot = { ...snapshot, seq: delta.seq };
  switch (delta.type) {
    case 'rule-upserted': {
      const known = snapshot.rules.some((rule) => rule.id === delta.rule.id);
      next.rules =
        known && !delta.registered
          ? snapshot.rules.map((rule) => (rule.id === delta.rule.id ? delta.rule : rule))
          : [...snapshot.rules.filter((rule) => rule.id !== delta.rule.id), delta.rule];
      break;
    }
    case 'rule-removed':
      next.rules = snapshot.rules.filter((rule) => rule.id !== delta.id);
      break;
    case 'event':
    case 'state':
      next.rules = updateRule(snapshot.rules, delta.id, { state: delta.state, held: delta.held });
      break;
    case 'catch-mode': {
      const others = snapshot.catchModes.filter((key) => key !== delta.key);
      next.catchModes = delta.enabled ? (snapshot.catchModes.includes(delta.key) ? snapshot.catchModes : [...others, delta.key]) : others;
      break;
    }
    case 'settings':
      next.strict = delta.strict;
      next.holding = delta.holding;
      next.observed = delta.observing ? (snapshot.observed || []) : false;
      next.traffic = delta.recording ? (snapshot.traffic || []) : false;
      next.chaos = delta.chaos;
      break;
    case 'observed':
      next.observed = [...(snapshot.observed || []), delta.request];
      break;
    case 'unmatched':
      next.unmatched = [...snapshot.unmatched, delta.request];
      break;
    case 'traffic': {
      const traffic = snapshot.traffic || [];
      const known = traffic.some((entry) => entry.id === delta.entry.id);
      next.traffic = known
        ? traffic.map((entry) => (entry.id === delta.entry.id ? delta.entry : entry))
        : [...traffic, delta.entry].slice(-MAX_TRAFFIC);
      break;
    }
  }
  return next;
}
