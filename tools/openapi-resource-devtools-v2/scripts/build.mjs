// Builds the v2 extension into dist/tools/openapi-resource-devtools-v2. The panels' Angular app
// (devtools-panel-v2, built first by Nx) is copied into app/.
//   --e2e  builds the test variant into dist/tools/openapi-resource-devtools-v2-e2e: the manifest grants
//          localhost and 127.0.0.1 up front (Playwright cannot click the browser's permission prompt), and the
//          loopback fixture page is bundled beside the panel.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const e2e = process.argv.includes('--e2e');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(project, '../..');
const src = join(project, 'src');
const out = join(root, 'dist/tools', e2e ? 'openapi-resource-devtools-v2-e2e' : 'openapi-resource-devtools-v2');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const entryPoints = {
  sw: join(src, 'background/sw.ts'),
  inject: join(src, 'page/inject.ts'),
  content: join(src, 'page/content.ts'),
  devtools: join(src, 'devtools/devtools.ts'),
};
if (e2e) entryPoints['loopback-page'] = join(project, 'e2e/fixtures/loopback-page.ts');

await build({
  entryPoints,
  bundle: true,
  outdir: out,
  format: 'iife',
  platform: 'browser',
  target: 'chrome116',
  treeShaking: true,
  minify: !e2e,
  sourcemap: e2e ? 'inline' : false,
  tsconfig: join(project, 'tsconfig.lib.json'),
  // Tests reach the page indicator through an open shadow root; users get a closed one.
  define: { OARM_SHADOW_MODE: JSON.stringify(e2e ? 'open' : 'closed') },
  logLevel: 'warning',
});

const manifest = JSON.parse(readFileSync(join(project, 'manifest.json'), 'utf8'));
if (e2e) {
  manifest.name += ' — e2e';
  manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
cpSync(join(src, 'devtools/devtools.html'), join(out, 'devtools.html'));
const panels = join(root, 'dist/apps/devtools-panel-v2/browser');
if (!existsSync(join(panels, 'app.html'))) throw new Error(`Build devtools-panel-v2 first: ${panels} is missing.`);
cpSync(panels, join(out, 'app'), { recursive: true });
// The icons are the v1 extension's until v2 has its own.
cpSync(join(root, 'tools/openapi-resource-devtools/icons'), join(out, 'icons'), { recursive: true });
// The demo pack offered on first use: the Petstore starter pack the generator writes (--emitPack).
mkdirSync(join(out, 'demo'), { recursive: true });
cpSync(join(root, 'libs/petstore-data-access/src/api.pack.json'), join(out, 'demo/petstore.pack.json'));
if (e2e) cpSync(join(project, 'e2e/fixtures/loopback.html'), join(out, 'loopback.html'));

console.log(`Extension ready → ${out}`);
