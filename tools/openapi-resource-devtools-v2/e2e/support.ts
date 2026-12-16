import { workspaceRoot } from '@nx/devkit';
import { chromium, type BrowserContext, type Worker } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

/** The test variant of the extension (`nx run openapi-resource-devtools-v2:build-e2e`). */
export const EXTENSION = join(workspaceRoot, 'dist/tools/openapi-resource-devtools-v2-e2e');
const FIXTURES = join(workspaceRoot, 'tools/openapi-resource-devtools-v2/e2e/fixtures');
/** The Petstore starter pack the generator writes with --emitPack. */
export const PETSTORE_PACK = join(workspaceRoot, 'libs/petstore-data-access/src/api.pack.json');

/** Pages served from the fixtures folder, by path. */
const PAGES: Record<string, string> = {
  '/site': 'site.html',
  '/petstore': 'petstore.html',
  '/shop': 'shop.html',
};

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.json': 'application/json',
};

export interface TestServer {
  origin: string;
  /** How often the real API (anything under `/api/`) was reached. */
  realHits(): number;
  close(): Promise<void>;
}

/**
 * Serves, on one origin: the fixture pages (`/site` loads `/api/pets`, `/petstore` loads
 * `/api/v3/pet/findByStatus`), a real API that answers `["real"]` to anything under `/api/`, the Petstore pack at
 * `/packs/petstore.json`, and the built extension's files — the loopback harness needs the panel and the page on
 * the same origin.
 */
export async function startServer(): Promise<TestServer> {
  let hits = 0;
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path.startsWith('/api/')) {
      hits++;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(['real']));
      return;
    }
    const file =
      path in PAGES
        ? join(FIXTURES, PAGES[path])
        : path === '/packs/petstore.json'
          ? PETSTORE_PACK
          : join(EXTENSION, normalize(decodeURIComponent(path)).replace(/^[/\\]+/, ''));
    if (!file.startsWith(EXTENSION) && !file.startsWith(FIXTURES) && file !== PETSTORE_PACK) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (!existsSync(file)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    realHits: () => hits,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

export interface LoadedExtension {
  context: BrowserContext;
  worker: Worker;
  /** `chrome-extension://<id>` */
  base: string;
  close(): Promise<void>;
}

/** Chromium (new headless) with the unpacked e2e build of the extension, in a throwaway profile. */
export async function launchExtension(): Promise<LoadedExtension> {
  const profile = mkdtempSync(join(tmpdir(), 'oarm-v2-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', // the new headless mode, which supports extensions
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return {
    context,
    worker,
    base: `chrome-extension://${new URL(worker.url()).host}`,
    close: async () => {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** The tab id of the page open at `url` (a pattern), as the service worker sees it. */
export function tabIdOf(worker: Worker, url: string): Promise<number> {
  return worker.evaluate(async (pattern) => (await chrome.tabs.query({ url: pattern }))[0].id as number, url);
}
