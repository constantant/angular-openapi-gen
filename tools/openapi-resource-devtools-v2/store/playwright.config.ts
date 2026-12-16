import { defineConfig } from '@playwright/test';

// The Chrome Web Store screenshots (store/screenshots.ts), from the e2e build: run `nx run
// openapi-resource-devtools-v2:store-screenshots`. They are written to dist/tools/openapi-resource-devtools-v2-store.
export default defineConfig({
  testDir: '.',
  testMatch: /screenshots\.ts$/,
  workers: 1,
  timeout: 120000,
  outputDir: '../../../dist/tools/openapi-resource-devtools-v2-store/test-results',
});
