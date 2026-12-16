/**
 * Finds where a value sits in a JSON text, so an editor can mark a problem where it is. Paths are the readable
 * paths `checkValue` reports (`items[0].name`, `tags["a b"]`, `''` for the whole body).
 */

export type JsonPathSegment = string | number;

/** Reads a readable path back into its segments; `undefined` when it is not one. */
export function parseReadablePath(path: string): JsonPathSegment[] | undefined {
  const segments: JsonPathSegment[] = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === '[') {
      const index = /^\[(\d+)\]/.exec(path.slice(i));
      if (index) {
        segments.push(Number(index[1]));
        i += index[0].length;
        continue;
      }
      const key = /^\[("(?:[^"\\]|\\.)*")\]/.exec(path.slice(i));
      if (!key) return undefined;
      segments.push(JSON.parse(key[1]) as string);
      i += key[0].length;
      continue;
    }
    const name = (segments.length === 0 ? /^[A-Za-z_$][\w$]*/ : /^\.([A-Za-z_$][\w$]*)/).exec(path.slice(i));
    if (!name) return undefined;
    segments.push(name[1] ?? name[0]);
    i += name[0].length;
  }
  return segments;
}

/** The place of a value in a JSON text: `from`..`to` covers the whole value, `container` when it is an object or array. */
export interface JsonPlace {
  from: number;
  to: number;
  container: boolean;
}

/**
 * Where the value at `path` is in `text`; `undefined` when the text does not have it (or is not JSON there).
 * With duplicate keys the last one counts, as for `JSON.parse`.
 */
export function locateJson(text: string, path: string | JsonPathSegment[]): JsonPlace | undefined {
  const segments = typeof path === 'string' ? parseReadablePath(path) : path;
  if (!segments) return undefined;
  const scanner = new Scanner(text);
  try {
    scanner.space();
    for (const segment of segments) {
      if (!scanner.enter(segment)) return undefined;
    }
    scanner.space();
    const from = scanner.at;
    if (from >= text.length) return undefined;
    const container = text[from] === '{' || text[from] === '[';
    scanner.skipValue();
    return { from, to: scanner.at, container };
  } catch {
    return undefined;
  }
}

class Scanner {
  at = 0;

  constructor(private readonly text: string) {}

  space(): void {
    while (this.at < this.text.length && ' \t\n\r'.includes(this.text[this.at])) this.at++;
  }

  /** Moves to the value of `segment` inside the value at the cursor; false when it has none. */
  enter(segment: JsonPathSegment): boolean {
    this.space();
    const open = this.text[this.at];
    if (typeof segment === 'number' ? open !== '[' : open !== '{') return false;
    this.at++;
    let found: number | undefined;
    let index = 0;
    this.space();
    if (this.text[this.at] === (open === '[' ? ']' : '}')) return false;
    for (;;) {
      this.space();
      if (open === '{') {
        const key = this.string();
        this.space();
        this.expect(':');
        this.space();
        if (key === segment) found = this.at;
      } else if (index === segment) {
        found = this.at;
      }
      this.skipValue();
      this.space();
      const next = this.text[this.at++];
      if (next === ',') {
        index++;
        continue;
      }
      if (next === (open === '[' ? ']' : '}')) break;
      throw new Error('Not JSON');
    }
    if (found === undefined) return false;
    this.at = found;
    return true;
  }

  skipValue(): void {
    const c = this.text[this.at];
    if (c === '"') {
      this.string();
      return;
    }
    if (c === '{' || c === '[') {
      let depth = 0;
      while (this.at < this.text.length) {
        const d = this.text[this.at];
        if (d === '"') {
          this.string();
          continue;
        }
        this.at++;
        if (d === '{' || d === '[') depth++;
        else if (d === '}' || d === ']') {
          depth--;
          if (depth === 0) return;
        }
      }
      throw new Error('Not JSON');
    }
    const start = this.at;
    while (this.at < this.text.length && !',]} \t\n\r'.includes(this.text[this.at])) this.at++;
    if (this.at === start) throw new Error('Not JSON');
  }

  private string(): string {
    if (this.text[this.at] !== '"') throw new Error('Not JSON');
    const start = this.at++;
    while (this.at < this.text.length) {
      const c = this.text[this.at++];
      if (c === '\\') this.at++;
      else if (c === '"') return JSON.parse(this.text.slice(start, this.at)) as string;
    }
    throw new Error('Not JSON');
  }

  private expect(c: string): void {
    if (this.text[this.at++] !== c) throw new Error('Not JSON');
  }
}
