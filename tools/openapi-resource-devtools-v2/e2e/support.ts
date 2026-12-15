import { workspaceRoot } from '@nx/devkit';
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

/** The test variant of the extension (`nx run openapi-resource-devtools-v2:build-e2e`). */
export const EXTENSION = join(workspaceRoot, 'dist/tools/openapi-resource-devtools-v2-e2e');
const FIXTURES = join(workspaceRoot, 'tools/openapi-resource-devtools-v2/e2e/fixtures');

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
};

export interface TestServer {
  origin: string;
  /** How often the real `/api/pets` was reached. */
  realHits(): number;
  close(): Promise<void>;
}

/**
 * Serves, on one origin: `/site` (a page that loads `/api/pets`), the real `/api/pets` (`["real"]`), and the built
 * extension's files — the loopback harness needs the panel and the page on the same origin.
 */
export async function startServer(): Promise<TestServer> {
  let hits = 0;
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/api/pets') {
      hits++;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(['real']));
      return;
    }
    const file = path === '/site' ? join(FIXTURES, 'site.html') : join(EXTENSION, normalize(decodeURIComponent(path)).replace(/^[/\\]+/, ''));
    if (!file.startsWith(EXTENSION) && !file.startsWith(FIXTURES)) {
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
