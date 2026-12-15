/** The request a cURL command makes. */
export interface CurlRequest {
  method: string;
  url: string;
  /** Lower-case names. */
  headers: Record<string, string>;
  /** The body as written (`-d`, `--data-raw`, `--json`, …), parsed when it is JSON. */
  body?: unknown;
}

export class CurlError extends Error {
  override name = 'CurlError';
}

/** Splits a shell command into words: quotes, `$'…'`, backslash escapes and line continuations. */
function words(command: string): string[] {
  const out: string[] = [];
  let word = '';
  let inWord = false;
  let i = 0;
  const push = (): void => {
    if (inWord) out.push(word);
    word = '';
    inWord = false;
  };
  while (i < command.length) {
    const c = command[i];
    if (c === '\\' && (command[i + 1] === '\n' || (command[i + 1] === '\r' && command[i + 2] === '\n'))) {
      i += command[i + 1] === '\r' ? 3 : 2;
      continue;
    }
    // Windows `^` line continuation (cmd.exe copies).
    if (c === '^' && command[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (/\s/.test(c)) {
      push();
      i++;
      continue;
    }
    inWord = true;
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) throw new CurlError('A quote is not closed.');
      word += command.slice(i + 1, end);
      i = end + 1;
    } else if (c === '$' && command[i + 1] === "'") {
      i += 2;
      while (i < command.length && command[i] !== "'") {
        if (command[i] === '\\' && i + 1 < command.length) {
          const next = command[i + 1];
          word += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
          i += 2;
        } else word += command[i++];
      }
      if (command[i] !== "'") throw new CurlError('A quote is not closed.');
      i++;
    } else if (c === '"') {
      i++;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\' && i + 1 < command.length && '"\\$`\n'.includes(command[i + 1])) {
          word += command[i + 1] === '\n' ? '' : command[i + 1];
          i += 2;
        } else word += command[i++];
      }
      if (command[i] !== '"') throw new CurlError('A quote is not closed.');
      i++;
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[i + 1];
      i += 2;
    } else {
      word += c;
      i++;
    }
  }
  push();
  return out;
}

const DATA_FLAGS = new Set(['-d', '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode']);
/** Flags that take a value this parser does not need. */
const IGNORED_WITH_VALUE = new Set([
  '-o', '--output', '-m', '--max-time', '--connect-timeout', '-x', '--proxy', '-e', '--referer', '-w', '--write-out',
  '--retry', '-r', '--range', '--cacert', '--cert', '--key', '-E', '-K', '--config', '--resolve', '-c', '--cookie-jar',
]);

/**
 * Reads a cURL command ("Copy as cURL" from a browser, or written by hand): method, URL, headers and body. Flags
 * that do not change the request (`--compressed`, `-s`, `-L`, …) are skipped.
 */
export function parseCurl(command: string): CurlRequest {
  const args = words(command.trim());
  if (args[0] !== 'curl' && args[0] !== 'curl.exe') throw new CurlError('This is not a cURL command (it should start with "curl").');
  let method: string | undefined;
  let url: string | undefined;
  let get = false;
  const headers: Record<string, string> = {};
  const data: string[] = [];
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = args[++i];
      if (next === undefined) throw new CurlError(`${flag} needs a value.`);
      return next;
    };
    if (flag === '-X' || flag === '--request') method = value().toUpperCase();
    else if (/^-X./.test(flag)) method = flag.slice(2).toUpperCase();
    else if (flag === '-H' || flag === '--header') {
      const header = value();
      const colon = header.indexOf(':');
      if (colon > 0) headers[header.slice(0, colon).trim().toLowerCase()] = header.slice(colon + 1).trim();
    } else if (DATA_FLAGS.has(flag)) data.push(value());
    else if (flag === '--json') {
      data.push(value());
      json = true;
    } else if (flag === '-b' || flag === '--cookie') headers['cookie'] = value();
    else if (flag === '-A' || flag === '--user-agent') headers['user-agent'] = value();
    else if (flag === '-u' || flag === '--user') headers['authorization'] = `Basic ${btoa(value())}`;
    else if (flag === '-G' || flag === '--get') get = true;
    else if (flag === '--url') url = value();
    else if (IGNORED_WITH_VALUE.has(flag)) value();
    else if (flag.startsWith('-')) continue; // --compressed, -s, -k, -L, -i, -v, …
    else url ??= arg;
  }
  if (!url) throw new CurlError('The command has no URL.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`;
  if (json) {
    headers['content-type'] ??= 'application/json';
    headers['accept'] ??= 'application/json';
  }
  const text = data.join('&');
  if (get && data.length > 0) {
    url += (url.includes('?') ? '&' : '?') + text;
  }
  const hasBody = data.length > 0 && !get;
  let body: unknown;
  if (hasBody) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { method: method ?? (hasBody ? 'POST' : 'GET'), url, headers, ...(hasBody ? { body } : {}) };
}
