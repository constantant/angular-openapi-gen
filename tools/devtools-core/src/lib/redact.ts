import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';

/** What stands in for a value that was taken out. */
export const REDACTED = '[redacted]';

/** Request and response headers that carry credentials. Lower case. */
export const SENSITIVE_HEADERS: readonly string[] = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
];

/**
 * Names of query parameters and JSON fields whose values are secrets or personal data. Compared without case and
 * without `-`, `_` and other separators (`access_token`, `accessToken` and `Access-Token` are the same name).
 */
export const SENSITIVE_NAMES: readonly string[] = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'clientsecret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'key',
  'authorization',
  'auth',
  'session',
  'sessionid',
  'cookie',
  'otp',
  'pin',
  'ssn',
  'creditcard',
  'cardnumber',
  'cvv',
  'cvc',
  'iban',
  'email',
  'phone',
  'phonenumber',
];

/** Parts of a name that make a field sensitive wherever they appear in it (`userPassword`, `githubToken`). */
const SENSITIVE_PARTS = ['password', 'secret', 'token', 'apikey'];

/** One value that was taken out: where, and the name it had (never the value). */
export interface Redaction {
  /** The traffic entry it was in, when it was in one. */
  entry?: string;
  where: 'url' | 'request header' | 'request body' | 'response body' | 'page error';
  /** The header, parameter or field name; `email` / `token` for a value found by its look. */
  name: string;
}

export interface RedactOptions {
  /** More names to take out, beside {@link SENSITIVE_NAMES} (compared the same way). */
  names?: readonly string[];
}

const normalize = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** A JSON Web Token, or a bearer / basic credential written out. */
const TOKEN = /\b(?:eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*|(?:Bearer|Basic)\s+[\w~+/.=-]{8,})/g;

/** Takes secrets and personal data out of what a report keeps: headers, query parameters, bodies, error texts. */
export class Redactor {
  private readonly names: Set<string>;
  readonly redactions: Redaction[] = [];

  constructor(options: RedactOptions = {}) {
    this.names = new Set([...SENSITIVE_NAMES, ...(options.names ?? [])].map(normalize).filter(Boolean));
  }

  /** Whether a header, parameter or field of this name is taken out. */
  isSensitive(name: string): boolean {
    const plain = normalize(name);
    return this.names.has(plain) || SENSITIVE_PARTS.some((part) => plain.includes(part));
  }

  /** E-mail addresses and tokens in a text, wherever they are. */
  text(value: string, where: Redaction['where'], entry?: string): string {
    // `replace` with a global pattern always starts from the beginning.
    const noEmail = value.replace(EMAIL, REDACTED);
    if (noEmail !== value) this.note(where, 'email', entry);
    const noToken = noEmail.replace(TOKEN, REDACTED);
    if (noToken !== noEmail) this.note(where, 'token', entry);
    return noToken;
  }

  /** A JSON value: sensitive fields are replaced, and texts are cleaned. */
  json(value: unknown, where: Redaction['where'], entry?: string): unknown {
    if (typeof value === 'string') return this.text(value, where, entry);
    if (Array.isArray(value)) return value.map((item) => this.json(item, where, entry));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [name, field] of Object.entries(value)) {
        if (this.isSensitive(name) && field !== null && field !== undefined && typeof field !== 'object') {
          out[name] = REDACTED;
          this.note(where, name, entry);
        } else {
          out[name] = this.json(field, where, entry);
        }
      }
      return out;
    }
    return value;
  }

  headers(headers: Record<string, string>, entry?: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (SENSITIVE_HEADERS.includes(name.toLowerCase()) || this.isSensitive(name)) {
        out[name] = REDACTED;
        this.note('request header', name, entry);
      } else {
        out[name] = this.text(value, 'request header', entry);
      }
    }
    return out;
  }

  /** Sensitive query parameters (and credentials in the address itself) of a URL. */
  url(url: string, entry?: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return this.text(url, 'url', entry);
    }
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      this.note('url', 'credentials', entry);
    }
    // Rebuilt by hand: URLSearchParams would encode the brackets of "[redacted]".
    if (parsed.search) {
      const parts = parsed.search
        .slice(1)
        .split('&')
        .map((part) => {
          const [rawName, ...rest] = part.split('=');
          let name = rawName;
          try {
            name = decodeURIComponent(rawName.replace(/\+/g, ' '));
          } catch {
            // keep it as it was
          }
          if (rest.length && this.isSensitive(name)) {
            this.note('url', name, entry);
            return `${rawName}=${REDACTED}`;
          }
          return part;
        });
      return this.text(`${parsed.origin}${parsed.pathname}?${parts.join('&')}${parsed.hash}`, 'url', entry);
    }
    return this.text(parsed.href, 'url', entry);
  }

  entry(entry: TrafficEntry): TrafficEntry {
    const id = entry.id;
    const out: TrafficEntry = {
      ...entry,
      url: this.url(entry.url, id),
      request: {
        headers: this.headers(entry.request.headers, id),
        ...('body' in entry.request ? { body: this.json(entry.request.body, 'request body', id) } : {}),
      },
    };
    if (entry.response) {
      out.response = { ...entry.response };
      if ('value' in entry.response) out.response.value = this.json(entry.response.value, 'response body', id);
    }
    if (entry.error) out.error = this.text(entry.error, 'page error', id);
    return out;
  }

  private note(where: Redaction['where'], name: string, entry?: string): void {
    this.redactions.push({ ...(entry ? { entry } : {}), where, name });
  }
}

/** A traffic log with secrets and personal data taken out, and what was taken out. */
export function redactTraffic(
  entries: readonly TrafficEntry[],
  options?: RedactOptions,
): { entries: TrafficEntry[]; redactions: Redaction[] } {
  const redactor = new Redactor(options);
  return { entries: entries.map((entry) => redactor.entry(entry)), redactions: redactor.redactions };
}

/** Redactions grouped for a person to review: "Authorization (request header) ×3". */
export function summarizeRedactions(redactions: readonly Redaction[]): Array<{ name: string; where: Redaction['where']; count: number }> {
  const groups = new Map<string, { name: string; where: Redaction['where']; count: number }>();
  for (const { name, where } of redactions) {
    const id = `${where}\n${name.toLowerCase()}`;
    const group = groups.get(id);
    if (group) group.count++;
    else groups.set(id, { name, where, count: 1 });
  }
  return [...groups.values()];
}
