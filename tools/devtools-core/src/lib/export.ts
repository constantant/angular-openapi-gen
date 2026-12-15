import type {
  MockAnswer,
  MockBehavior,
  MockBehaviorOrCases,
  MockRequestMatch,
  RuleSnapshot,
} from '@constantant/openapi-resource-mocks/runtime';
import { PACK_FORMAT, type Pack, type PackRule } from './pack';

/** One endpoint a page runs, as the exporters take it. */
export interface ExportEndpoint {
  key: string;
  method: string;
  baseUrl: string;
  path: string;
  behavior: MockBehaviorOrCases;
  /** The generated mock it belongs to, when the app registered it from a generated lib. */
  operation?: { specId?: string; operationId: string };
}

/** What could not be exported, in words. */
export interface ExportResult<T> {
  output: T;
  skipped: string[];
}

/**
 * The endpoints of a runtime snapshot that answer something an export can write down: those decided per request by
 * a function, or with nothing set (they reach the real API), are listed in `skipped`.
 */
export function endpointsFromRules(rules: readonly RuleSnapshot[]): ExportResult<ExportEndpoint[]> {
  const output: ExportEndpoint[] = [];
  const skipped: string[] = [];
  for (const rule of rules) {
    if (rule.dynamic) {
      skipped.push(`${rule.key}: decided per request by the app's code`);
      continue;
    }
    if (!rule.behavior || 'passthrough' in rule.behavior) continue; // the real API: nothing to write down
    output.push({
      key: rule.key,
      method: rule.rule.method.toUpperCase(),
      baseUrl: rule.rule.baseUrl,
      path: rule.rule.path,
      behavior: rule.behavior,
      ...(rule.meta?.operationId ? { operation: { operationId: rule.meta.operationId, ...(rule.meta.specId ? { specId: rule.meta.specId } : {}) } } : {}),
    });
  }
  return { output, skipped };
}

/** The base most endpoints share. */
function mainBase(endpoints: readonly ExportEndpoint[]): string {
  const counts = new Map<string, number>();
  for (const { baseUrl } of endpoints) counts.set(baseUrl, (counts.get(baseUrl) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** Behaviors a test cannot use: one that holds a request for someone to answer it. */
const usable = (behavior: MockBehavior): boolean => !('break' in behavior) && !('passthrough' in behavior);

/** One call on an endpoint of `installOpenApiMocks` after it is installed. */
export interface PlaywrightStep {
  key: string;
  when?: MockRequestMatch;
  call: 'set' | 'sequence';
  arg: MockBehavior | MockBehavior[];
}

/** What `installOpenApiMocks` is called with, and what is set on its endpoints next. */
export interface PlaywrightPlan {
  options: {
    baseUrl: string;
    endpoints: Array<{ key: string; method: string; path: string; baseUrl?: string; specId?: string; operationId?: string }>;
    defaults: Record<string, MockBehavior>;
  };
  steps: PlaywrightStep[];
}

/**
 * The calls that make `installOpenApiMocks` (`@constantant/openapi-resource-mocks/playwright`) answer as `endpoints`
 * do: one plain answer each becomes a default; answers in turn, and per-request cases, become calls on the endpoint.
 */
export function playwrightPlan(endpoints: readonly ExportEndpoint[]): ExportResult<PlaywrightPlan> {
  const baseUrl = mainBase(endpoints);
  const plan: PlaywrightPlan = { options: { baseUrl, endpoints: [], defaults: {} }, steps: [] };
  const skipped: string[] = [];
  const answer = (key: string, when: MockRequestMatch | undefined, value: MockAnswer): boolean => {
    if ('sequence' in value) {
      if (!value.sequence.every(usable)) return false;
      plan.steps.push({ key, ...(when ? { when } : {}), call: 'sequence', arg: value.sequence });
      return true;
    }
    if (!usable(value)) return false;
    if (when) plan.steps.push({ key, when, call: 'set', arg: value });
    else plan.options.defaults[key] = value;
    return true;
  };
  for (const endpoint of endpoints) {
    plan.options.endpoints.push({
      key: endpoint.key,
      method: endpoint.method,
      path: endpoint.path,
      ...(endpoint.baseUrl !== baseUrl ? { baseUrl: endpoint.baseUrl } : {}),
      ...(endpoint.operation?.specId ? { specId: endpoint.operation.specId } : {}),
      ...(endpoint.operation ? { operationId: endpoint.operation.operationId } : {}),
    });
    const behavior = endpoint.behavior;
    if ('cases' in behavior) {
      for (const { when, then } of behavior.cases) {
        if (!answer(endpoint.key, when, then)) skipped.push(`${endpoint.key}: a case that holds the request for someone to answer`);
      }
      if (behavior.otherwise && !answer(endpoint.key, undefined, behavior.otherwise)) {
        skipped.push(`${endpoint.key}: holds other requests for someone to answer`);
      }
    } else if (!answer(endpoint.key, undefined, behavior)) {
      skipped.push(`${endpoint.key}: holds requests for someone to answer`);
    }
  }
  return { output: plan, skipped };
}

const json = (value: unknown, indent: string): string => JSON.stringify(value, null, 2).replace(/\n/g, `\n${indent}`);
const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * A Playwright test that loads `pageUrl` with the API answering as `endpoints` do, through `installOpenApiMocks`.
 * The test ends where its checks go.
 */
export function toPlaywrightSpec(
  endpoints: readonly ExportEndpoint[],
  options: { title: string; pageUrl: string; createdAt?: Date },
): ExportResult<string> {
  const { output: plan, skipped } = playwrightPlan(endpoints);
  let path = options.pageUrl;
  try {
    const url = new URL(options.pageUrl);
    path = url.pathname + url.search + url.hash;
  } catch {
    // keep it as it was
  }
  const lines = [
    `import { test } from '@playwright/test';`,
    `import { installOpenApiMocks } from '@constantant/openapi-resource-mocks/playwright';`,
    ``,
    `// Exported from the OpenAPI Resource Mocks DevTools panel${options.createdAt ? ` on ${options.createdAt.toISOString().slice(0, 10)}` : ''}:`,
    `// what ${options.pageUrl} was answered with.`,
    ...skipped.map((reason) => `// Left out: ${reason}.`),
    `test(${quote(options.title)}, async ({ page }) => {`,
    `  const api = await installOpenApiMocks(page, ${json(plan.options, '  ')});`,
    ...plan.steps.map(
      (step) => `  await api.endpoint(${quote(step.key)})${step.when ? `.when(${json(step.when, '  ')})` : ''}.${step.call}(${json(step.arg, '  ')});`,
    ),
    `  await page.goto(${quote(path)});`,
    `  // Check what the page shows here, e.g. await expect(page.getByText('…')).toBeVisible();`,
    `});`,
    ``,
  ];
  return { output: lines.join('\n'), skipped };
}

const isGeneratedKey = (key: string): boolean => /^[A-Z][A-Z0-9_]*$/.test(key);

/**
 * Providers for a component test (Vitest or Jasmine) with `mockEndpoint` from
 * `@constantant/openapi-resource-mocks/testing`: one per endpoint of a generated lib (keys like `GET_PET`). Answers
 * per request (cases) and endpoints of no generated lib are left out.
 */
export function toVitestSnippet(endpoints: readonly ExportEndpoint[]): ExportResult<string> {
  const skipped: string[] = [];
  const providers: string[] = [];
  const imports = new Map<string, string[]>();
  for (const endpoint of endpoints) {
    if (!isGeneratedKey(endpoint.key)) {
      skipped.push(`${endpoint.key}: not an endpoint of a generated lib`);
      continue;
    }
    const behavior = endpoint.behavior;
    let arg: unknown;
    if ('cases' in behavior) {
      skipped.push(`${endpoint.key}: answers per request (mockEndpoint takes one answer, or answers in turn)`);
      continue;
    } else if ('sequence' in behavior) {
      if (!behavior.sequence.every(usable)) {
        skipped.push(`${endpoint.key}: holds requests for someone to answer`);
        continue;
      }
      arg = { sequence: behavior.sequence };
    } else {
      if (!usable(behavior)) {
        skipped.push(`${endpoint.key}: holds requests for someone to answer`);
        continue;
      }
      arg = behavior;
    }
    const name = `${endpoint.key}_MOCK`;
    const lib = endpoint.operation?.specId ?? 'your-api';
    imports.set(lib, [...(imports.get(lib) ?? []), name]);
    providers.push(`    mockEndpoint(${name}, ${json(arg, '    ')}),`);
  }
  const lines = [
    `import { TestBed } from '@angular/core/testing';`,
    `import { provideHttpClient } from '@angular/common/http';`,
    `import { mockEndpoint } from '@constantant/openapi-resource-mocks/testing';`,
    `// Change the paths to your data-access libs' mock entry points.`,
    ...[...imports.entries()].map(([lib, names]) => `import { ${names.join(', ')} } from '@your-scope/${lib}-data-access/mock';`),
    ...skipped.map((reason) => `// Left out: ${reason}.`),
    ``,
    `TestBed.configureTestingModule({`,
    `  providers: [`,
    `    provideHttpClient(),`,
    ...providers,
    `  ],`,
    `});`,
    ``,
  ];
  return { output: lines.join('\n'), skipped };
}

/**
 * A pack with one situation that answers as `endpoints` do: cases become rules with a condition, the rest one rule
 * each. Addresses under the most common base are written `{base}/…`, with that base as the pack's environment.
 */
export function toPack(endpoints: readonly ExportEndpoint[], options: { name: string; title?: string }): ExportResult<Pack> {
  const base = mainBase(endpoints);
  const skipped: string[] = [];
  const rules: PackRule[] = [];
  for (const endpoint of endpoints) {
    const url = endpoint.baseUrl === base ? `{base}${endpoint.path}` : endpoint.baseUrl + endpoint.path;
    const rule = (action: MockAnswer, when?: MockRequestMatch): PackRule => ({
      key: endpoint.key,
      match: { method: endpoint.method, url, ...(when ?? {}) },
      action,
      ...(endpoint.operation ? { operation: endpoint.operation } : {}),
    });
    const behavior = endpoint.behavior;
    if ('cases' in behavior) {
      // The otherwise first: with cases, the rule without a condition answers the rest whatever its place.
      if (behavior.otherwise) rules.push(rule(behavior.otherwise));
      for (const { when, then } of behavior.cases) rules.push(rule(then, when));
    } else {
      rules.push(rule(behavior));
    }
  }
  const pack: Pack = {
    pack: PACK_FORMAT,
    id: options.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'exported',
    name: options.name,
    ...(base ? { environments: { exported: { base } } } : {}),
    situations: [{ id: 'exported', title: options.title ?? 'As exported', rules }],
  };
  return { output: pack, skipped };
}
