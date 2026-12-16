import {
  SpecError,
  isOpenApiSpec,
  specToPack,
} from '@angular-openapi-gen/devtools-core';

/**
 * What a pack file says: a value to hand on (a pack, a v1 scenario, an OpenAPI spec made into a pack), or why it
 * cannot be used.
 */
export type ReadPackResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'unreadable' }
  | { ok: false; reason: 'spec'; message: string };

/**
 * Reads the text of a pack file: JSON, else YAML; an OpenAPI spec is made into a pack (`url`: where it came from).
 * Runs in a worker (see {@link readPack}): a big spec is megabytes of YAML.
 */
export async function readPackText(
  text: string,
  url?: string,
): Promise<ReadPackResult> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    try {
      const { load } = await import('js-yaml');
      value = load(text);
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    // YAML reads almost any text, a single word included: only a mapping can be a pack or a spec.
    if (value === null || typeof value !== 'object')
      return { ok: false, reason: 'unreadable' };
  }
  if (!isOpenApiSpec(value)) return { ok: true, value };
  try {
    return { ok: true, value: specToPack(value, url ? { url } : {}) };
  } catch (error) {
    if (error instanceof SpecError)
      return { ok: false, reason: 'spec', message: error.message };
    throw error;
  }
}

/** {@link readPackText} off the panel's thread, in a worker; on this thread where workers are not available (tests). */
export function readPack(text: string, url?: string): Promise<ReadPackResult> {
  if (typeof Worker === 'undefined') return readPackText(text, url);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./read-pack.worker', import.meta.url), {
      type: 'module',
    });
    const done = (): void => worker.terminate();
    worker.onmessage = ({
      data,
    }: MessageEvent<ReadPackResult | { error: string }>) => {
      done();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = (event) => {
      done();
      event.preventDefault();
      // A worker that cannot start (a strict page policy): read here instead.
      readPackText(text, url).then(resolve, reject);
    };
    worker.postMessage({ text, url });
  });
}
