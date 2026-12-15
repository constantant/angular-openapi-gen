// Keeps the page's last errors for a report: uncaught exceptions, rejected promises nobody handled, and what the
// app wrote with console.error. In page memory only; the side panel reads them when someone makes a report.

/** Where the errors are kept on the page's window (the panel reads it with `scripting.executeScript`). */
export const PAGE_ERRORS_KEY = '__oarmPageErrors__';
/** How many are kept: older ones are dropped. */
export const MAX_PAGE_ERRORS = 50;
const MAX_MESSAGE = 2000;

interface PageError {
  ts: number;
  kind: string;
  message: string;
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function recordPageErrors(target: Window & typeof globalThis): void {
  const globals = target as unknown as Record<string, unknown>;
  if (Array.isArray(globals[PAGE_ERRORS_KEY])) return;
  const errors: PageError[] = [];
  Object.defineProperty(target, PAGE_ERRORS_KEY, { value: errors, enumerable: false });
  const keep = (kind: string, message: string): void => {
    errors.push({ ts: Date.now(), kind, message: message.slice(0, MAX_MESSAGE) });
    if (errors.length > MAX_PAGE_ERRORS) errors.splice(0, errors.length - MAX_PAGE_ERRORS);
  };
  target.addEventListener('error', (event) => keep('error', event.error ? describe(event.error) : event.message));
  target.addEventListener('unhandledrejection', (event) => keep('unhandledrejection', describe(event.reason)));
  const original = target.console.error;
  target.console.error = function (...args: unknown[]) {
    keep('console.error', args.map(describe).join(' '));
    return original.apply(this, args);
  };
}
