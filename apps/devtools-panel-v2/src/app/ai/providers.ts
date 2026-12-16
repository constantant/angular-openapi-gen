import type { AiCall, AiRequest } from '@angular-openapi-gen/devtools-core';
import type { AiSettings } from './ai-settings';

/** An error with a readable message that keeps what caused it. */
function failure(message: string, cause: unknown): Error {
  return Object.assign(new Error(message), { cause });
}

/** Models that take the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
]);

/**
 * Claude, with the user's own API key, straight from the panel (the SDK is loaded when first used). Low effort:
 * the task is filling a schema. A model that declines hands over to its fallback; a reply that is still a refusal
 * is reported as such.
 */
async function anthropic(req: AiRequest, s: AiSettings): Promise<string> {
  const key = s.anthropicKey.trim();
  if (!key) throw new Error('Add your Anthropic API key in the AI settings.');
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  const model = s.anthropicModel.trim() || 'claude-opus-5-5';
  try {
    const response = await client.beta.messages.create(
      {
        model,
        max_tokens: 16000,
        system: req.system,
        messages: req.messages,
        ...(model.includes('haiku-4')
          ? {}
          : { output_config: { effort: 'low' as const } }),
        ...(FALLBACK_MODELS.has(model)
          ? {
              betas: ['server-side-fallback-2026-07-01'],
              fallbacks: 'default' as const,
            }
          : {}),
      },
      { signal: req.signal },
    );
    if (response.stop_reason === 'refusal')
      throw new Error('Claude declined to write this answer. Try other words.');
    if (response.stop_reason === 'max_tokens')
      throw new Error(
        'The answer was too long and got cut off. Ask for fewer items.',
      );
    return response.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
  } catch (error) {
    if (error instanceof Anthropic.APIUserAbortError) throw error;
    if (error instanceof Anthropic.AuthenticationError)
      throw failure('Anthropic did not accept the API key.', error);
    if (error instanceof Anthropic.PermissionDeniedError)
      throw failure('This API key may not use that model.', error);
    if (error instanceof Anthropic.NotFoundError)
      throw failure(`Anthropic does not know the model “${model}”.`, error);
    if (error instanceof Anthropic.RateLimitError)
      throw failure(
        'Anthropic is rate-limiting this key. Try again in a moment.',
        error,
      );
    if (error instanceof Anthropic.APIConnectionError)
      throw failure('Cannot reach the Anthropic API.', error);
    if (error instanceof Anthropic.APIError)
      throw failure(`Anthropic ${error.status ?? ''}: ${error.message}`, error);
    throw error;
  }
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: { message?: string } | string };
    return typeof body.error === 'string'
      ? body.error
      : (body.error?.message ?? text);
  } catch {
    return text || res.statusText;
  }
}

/** A local Ollama; its CORS has to allow the extension (`OLLAMA_ORIGINS="chrome-extension://*"`). */
async function ollama(req: AiRequest, s: AiSettings): Promise<string> {
  const base = s.ollamaUrl.trim().replace(/\/+$/, '');
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    signal: req.signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: s.ollamaModel,
      stream: false,
      format: req.schema ?? 'json',
      messages: [{ role: 'system', content: req.system }, ...req.messages],
    }),
  }).catch((error: Error) => {
    if (error.name === 'AbortError') throw error;
    return null;
  });
  if (!res) throw new Error(`Cannot reach Ollama at ${base}. Is it running?`);
  if (res.status === 403)
    throw new Error(
      'Ollama refused the extension. Start it with OLLAMA_ORIGINS="chrome-extension://*".',
    );
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await readError(res)}`);
  const body = (await res.json()) as { message?: { content?: string } };
  return body.message?.content ?? '';
}

// Chrome's built-in Prompt API (Gemini Nano). Minimal typings: it is not in lib.dom.
interface LanguageModelSession {
  prompt(
    input: string,
    options?: { signal?: AbortSignal; responseConstraint?: object },
  ): Promise<string>;
  destroy(): void;
}
interface LanguageModelStatic {
  availability(
    options?: object,
  ): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(options?: object): Promise<LanguageModelSession>;
}
const CHROME_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};
const chromeModel = (): LanguageModelStatic | undefined =>
  (globalThis as { LanguageModel?: LanguageModelStatic }).LanguageModel;

/** Whether Chrome's built-in model can be used here: `available`, `downloadable`, … or `unsupported`. */
export async function chromeAvailability(): Promise<string> {
  const model = chromeModel();
  if (!model) return 'unsupported';
  try {
    return await model.availability(CHROME_OPTIONS);
  } catch {
    return 'unsupported';
  }
}

async function chrome(req: AiRequest): Promise<string> {
  const model = chromeModel();
  if (!model) throw new Error('This browser has no built-in Prompt API.');
  if ((await model.availability(CHROME_OPTIONS)) === 'unavailable')
    throw new Error('Chrome says its built-in model is not available.');
  const last = req.messages[req.messages.length - 1];
  const session = await model.create({
    ...CHROME_OPTIONS,
    signal: req.signal,
    initialPrompts: [
      { role: 'system', content: req.system },
      ...req.messages.slice(0, -1),
    ],
  });
  try {
    return await session.prompt(last.content, {
      signal: req.signal,
      ...(req.schema ? { responseConstraint: req.schema } : {}),
    });
  } finally {
    session.destroy();
  }
}

/** The call for the chosen provider. */
export function providerCall(settings: AiSettings): AiCall {
  switch (settings.provider) {
    case 'anthropic':
      return (req) => anthropic(req, settings);
    case 'ollama':
      return (req) => ollama(req, settings);
    case 'chrome':
      return (req) => chrome(req);
  }
}
