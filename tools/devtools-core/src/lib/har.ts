import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { REPLAY_FORMAT, ReplayError, type Replay } from './replay';

/** The parts of HAR 1.2 written and read here. */
export interface Har {
  log: {
    version: string;
    creator: { name: string; version: string };
    pages?: Array<{ startedDateTime: string; id: string; title: string; pageTimings: Record<string, number> }>;
    entries: HarEntry[];
  };
}

export interface HarEntry {
  startedDateTime: string;
  time: number;
  request: {
    method: string;
    url: string;
    httpVersion: string;
    headers: Array<{ name: string; value: string }>;
    queryString: Array<{ name: string; value: string }>;
    cookies: unknown[];
    headersSize: number;
    bodySize: number;
    postData?: { mimeType: string; text: string };
  };
  response: {
    status: number;
    statusText: string;
    httpVersion: string;
    headers: Array<{ name: string; value: string }>;
    cookies: unknown[];
    content: { size: number; mimeType: string; text?: string; encoding?: string };
    redirectURL: string;
    headersSize: number;
    bodySize: number;
  };
  cache: Record<string, never>;
  timings: { send: number; wait: number; receive: number };
  /** What answered it here: `mocked`, `real`, `network-error`, … */
  comment?: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

/** A traffic log as HAR 1.2, for tools that read it (browsers' Network panels, proxies). Each entry says what answered it. */
export function toHar(traffic: readonly TrafficEntry[], page?: { url: string; title?: string }, createdAt = new Date()): Har {
  const started = traffic[0] ? new Date(traffic[0].ts) : createdAt;
  return {
    log: {
      version: '1.2',
      creator: { name: 'OpenAPI Resource Mocks', version: '2' },
      ...(page ? { pages: [{ startedDateTime: started.toISOString(), id: 'page_1', title: page.title || page.url, pageTimings: {} }] } : {}),
      entries: traffic.map((entry): HarEntry => {
        let queryString: Array<{ name: string; value: string }> = [];
        try {
          queryString = [...new URL(entry.url).searchParams].map(([name, value]) => ({ name, value }));
        } catch {
          // not an absolute URL
        }
        const hasBody = 'body' in entry.request && entry.request.body !== undefined;
        const hasValue = !!entry.response && 'value' in entry.response;
        const content = hasValue ? text(entry.response?.value) : undefined;
        const mimeType = entry.response?.contentType ?? (hasValue && typeof entry.response?.value !== 'string' ? 'application/json' : 'text/plain');
        return {
          startedDateTime: new Date(entry.ts).toISOString(),
          time: entry.durationMs ?? 0,
          request: {
            method: entry.method,
            url: entry.url,
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(entry.request.headers).map(([name, value]) => ({ name, value })),
            queryString,
            cookies: [],
            headersSize: -1,
            bodySize: -1,
            ...(hasBody
              ? { postData: { mimeType: typeof entry.request.body === 'string' ? 'text/plain' : 'application/json', text: text(entry.request.body) } }
              : {}),
          },
          response: {
            // HAR's way of saying "no response".
            status: entry.status ?? 0,
            statusText: '',
            httpVersion: 'HTTP/1.1',
            headers: entry.response?.contentType ? [{ name: 'content-type', value: entry.response.contentType }] : [],
            cookies: [],
            content: { size: content?.length ?? -1, mimeType, ...(content !== undefined ? { text: content } : {}) },
            redirectURL: '',
            headersSize: -1,
            bodySize: -1,
          },
          cache: {},
          timings: { send: 0, wait: entry.durationMs ?? 0, receive: 0 },
          comment: entry.chaos ? `${entry.outcome} (chaos: ${entry.chaos.kind})` : entry.outcome,
        };
      }),
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A response body as the traffic log keeps it: parsed JSON when it is JSON, else the text. */
function bodyOf(content: Record<string, unknown> | undefined): { value?: unknown; contentType?: string; omitted?: boolean } | undefined {
  if (!content) return undefined;
  const mimeType = typeof content['mimeType'] === 'string' ? content['mimeType'] : undefined;
  const textBody = content['text'];
  if (typeof textBody !== 'string') return mimeType ? { contentType: mimeType, omitted: true } : undefined;
  if (content['encoding'] === 'base64') return { ...(mimeType ? { contentType: mimeType } : {}), omitted: true };
  if (mimeType && /json/i.test(mimeType)) {
    try {
      return { value: JSON.parse(textBody), contentType: mimeType };
    } catch {
      // not JSON after all: kept as text
    }
  }
  if (!mimeType || /^text\/|xml|javascript/i.test(mimeType)) return { value: textBody, ...(mimeType ? { contentType: mimeType } : {}) };
  return { contentType: mimeType, omitted: true };
}

/**
 * A HAR file (saved from a browser's Network panel, or by this extension) as a replay with only traffic: opening it
 * answers each request as it was answered then. Requests to the page's own documents, scripts, styles and images are
 * left out: only what looks like API calls (fetch / XHR, JSON or text answers) is kept.
 */
export function harToReplay(input: unknown, title = 'Imported HAR'): Replay {
  if (!isObject(input) || !isObject(input['log']) || !Array.isArray(input['log']['entries'])) {
    throw new ReplayError('This is not a HAR file (log.entries is missing).');
  }
  const entries = input['log']['entries'] as unknown[];
  const pages = input['log']['pages'];
  const traffic: TrafficEntry[] = [];
  /** The page the requests were made from: the first document in the file. */
  let documentUrl: string | undefined;
  entries.forEach((raw, i) => {
    if (!isObject(raw) || !isObject(raw['request']) || !isObject(raw['response'])) return;
    const request = raw['request'];
    const response = raw['response'];
    if (typeof request['method'] !== 'string' || typeof request['url'] !== 'string') return;
    const resourceType = raw['_resourceType'];
    const body = bodyOf(isObject(response['content']) ? response['content'] : undefined);
    const isDocument = resourceType === 'document' || (resourceType === undefined && !!body?.contentType && /html/i.test(body.contentType));
    if (isDocument) documentUrl ??= request['url'];
    if (typeof resourceType === 'string' && resourceType !== 'fetch' && resourceType !== 'xhr') return;
    if (resourceType === undefined && body?.contentType && /html|css|image|font|javascript/i.test(body.contentType)) return;
    const headers: Record<string, string> = {};
    if (Array.isArray(request['headers'])) {
      for (const header of request['headers']) {
        if (isObject(header) && typeof header['name'] === 'string' && typeof header['value'] === 'string' && !header['name'].startsWith(':')) {
          headers[header['name'].toLowerCase()] = header['value'];
        }
      }
    }
    const postData = isObject(request['postData']) ? request['postData'] : undefined;
    let requestBody: unknown;
    if (typeof postData?.['text'] === 'string') {
      try {
        requestBody = JSON.parse(postData['text']);
      } catch {
        requestBody = postData['text'];
      }
    }
    const status = typeof response['status'] === 'number' ? response['status'] : 0;
    const started = typeof raw['startedDateTime'] === 'string' ? Date.parse(raw['startedDateTime']) : NaN;
    traffic.push({
      id: `t-${i + 1}`,
      ts: Number.isNaN(started) ? 0 : started,
      method: request['method'].toUpperCase(),
      url: request['url'],
      outcome: status === 0 ? 'network-error' : 'real',
      ...(status ? { status } : {}),
      ...(typeof raw['time'] === 'number' ? { durationMs: Math.round(raw['time']) } : {}),
      request: { headers, ...(requestBody !== undefined ? { body: requestBody } : {}) },
      ...(body ? { response: body } : {}),
    });
  });
  const firstPage = Array.isArray(pages) && isObject(pages[0]) ? pages[0] : undefined;
  let pageUrl = documentUrl ?? 'about:blank';
  if (!documentUrl && traffic[0]) {
    try {
      pageUrl = `${new URL(traffic[0].url).origin}/`;
    } catch {
      // keep about:blank
    }
  }
  return {
    replay: REPLAY_FORMAT,
    title,
    createdAt: new Date().toISOString(),
    page: { url: pageUrl, ...(typeof firstPage?.['title'] === 'string' ? { title: firstPage['title'] } : {}) },
    packs: [],
    setup: { active: [] },
    bases: {},
    traffic,
    errors: [],
    redactions: [],
  };
}
