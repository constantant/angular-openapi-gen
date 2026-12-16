import { checkValue } from './contract';
import type { Pack } from './pack';

/** One turn of the conversation with a model. */
export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** What a provider is asked: the instructions, the turns so far (the last one is the user's) and, when it has no `$ref`, the schema to constrain the reply with. */
export interface AiRequest {
  system: string;
  messages: AiMessage[];
  schema?: object;
  signal?: AbortSignal;
}

/** Sends a request to a model and returns its reply's text. */
export type AiCall = (request: AiRequest) => Promise<string>;

export interface GenerateValueOptions {
  /** The response schema from a pack; its `$ref`s point into `components`. */
  schema: unknown;
  components?: Pack['components'];
  /** What the user asked for ("three sold-out pets with long names"); empty for "one realistic answer". */
  prompt: string;
  /** A value the user chose to share as a style reference. Never sent unless set. */
  example?: unknown;
  /** `GET /pet/findByStatus` and the operation's title: context for the model only. */
  operation?: string;
  signal?: AbortSignal;
  /** How many times the problems are sent back to the model. Default 2. */
  maxRepairs?: number;
  onAttempt?: (attempt: number) => void;
}

export interface GenerateValueResult {
  value: unknown;
  /** Empty when the value fits the schema; else what still does not fit after the repairs (`path: message`). */
  problems: string[];
  attempts: number;
}

export const AI_SYSTEM = [
  'You write realistic JSON responses of an HTTP API, used to try a frontend out.',
  'Reply with only the JSON value: no prose and no markdown fences.',
  'The JSON must validate against the JSON Schema you are given: fill every required property,',
  'use plausible, consistent values (matching ids, sensible dates, real-looking names),',
  'and respect formats, enums, minimum/maximum and string lengths. Keep arrays short (2-5 items)',
  'unless the user asks for more.',
].join(' ');

/** The JSON value in a reply that may wrap it in prose or a code fence. */
export function extractJson(text: string): unknown {
  let body = text.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(body);
  if (fence) body = fence[1].trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.search(/[{[]/);
    const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
    if (start === -1 || end <= start) throw new Error('the reply has no JSON in it');
    return JSON.parse(body.slice(start, end + 1));
  }
}

function hasRef(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasRef);
  if (node && typeof node === 'object') return Object.entries(node).some(([key, value]) => key === '$ref' || hasRef(value));
  return false;
}

/** Whether a schema can be handed to a provider that constrains its output (those cannot follow `$ref`s). */
export function isSelfContained(schema: unknown): schema is object {
  return !!schema && typeof schema === 'object' && !hasRef(schema);
}

function limitDepth(node: unknown, depth: number): unknown {
  if (Array.isArray(node)) return depth <= 0 ? [] : node.map((n) => limitDepth(n, depth - 1));
  if (node && typeof node === 'object') {
    if (depth <= 0) return {};
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, limitDepth(value, depth - 1)]));
  }
  return node;
}

/** A schema as text for a prompt, its nesting cut until it fits `maxChars`. */
export function schemaForPrompt(schema: unknown, maxChars = 24_000): string {
  const full = JSON.stringify(schema);
  if (full.length <= maxChars) return full;
  let text = full;
  for (const depth of [12, 8, 6, 4, 3, 2]) {
    text = JSON.stringify(limitDepth(schema, depth));
    if (text.length <= maxChars) break;
  }
  return text;
}

/** The components a schema's `$ref`s reach (transitively), so the prompt carries only those. */
export function usedComponents(schema: unknown, components: Pack['components'] | undefined): Record<string, unknown> {
  const all = components?.schemas ?? {};
  const out: Record<string, unknown> = {};
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        const name = /^#\/(?:components\/schemas|definitions)\/(.+)$/.exec(value)?.[1];
        if (name && !(name in out) && name in all) {
          out[name] = all[name];
          visit(all[name]);
        }
      } else visit(value);
    }
  };
  visit(schema);
  return out;
}

function firstMessage(o: GenerateValueOptions): string {
  const used = usedComponents(o.schema, o.components);
  const schema = Object.keys(used).length > 0 ? { ...(o.schema as object), components: { schemas: used } } : o.schema;
  return [
    ...(o.operation ? [`Operation: ${o.operation}`] : []),
    `JSON Schema of the response:\n${schemaForPrompt(schema)}`,
    ...(o.example !== undefined ? [`An existing response, as a style reference:\n${JSON.stringify(o.example).slice(0, 12_000)}`] : []),
    `Request: ${o.prompt.trim() || 'One realistic response.'}`,
  ].join('\n\n');
}

/**
 * Asks a model for a value that fits a response schema: the schema (with the components it uses) and the user's
 * words go out, the reply is read as JSON and checked (`checkValue`); what does not fit is sent back, up to
 * `maxRepairs` times. Only the schema, the words and an example the user chose are sent.
 */
export async function generateValue(o: GenerateValueOptions, call: AiCall): Promise<GenerateValueResult> {
  const maxRepairs = o.maxRepairs ?? 2;
  const messages: AiMessage[] = [{ role: 'user', content: firstMessage(o) }];
  const constraint = isSelfContained(o.schema) ? o.schema : undefined;
  let value: unknown;
  let problems: string[] = [];
  for (let attempt = 1; attempt <= maxRepairs + 1; attempt++) {
    o.onAttempt?.(attempt);
    const reply = await call({ system: AI_SYSTEM, messages: [...messages], ...(constraint ? { schema: constraint } : {}), ...(o.signal ? { signal: o.signal } : {}) });
    try {
      value = extractJson(reply);
      problems = checkValue(o.schema, value, o.components).map((p) => `${p.path || '(the body)'}: ${p.message}`);
    } catch (error) {
      value = undefined;
      problems = [`The reply is not valid JSON: ${(error as Error).message}`];
    }
    if (problems.length === 0) return { value, problems, attempts: attempt };
    messages.push(
      { role: 'assistant', content: reply },
      { role: 'user', content: `That does not fit the schema:\n${problems.map((p) => `- ${p}`).join('\n')}\nReply again with the corrected JSON only.` },
    );
  }
  if (value === undefined) throw new Error(problems.join('; '));
  return { value, problems, attempts: maxRepairs + 1 };
}
