import { defineConfig } from '@playwright/test';

// The user guide's screenshots and GIFs (guide/capture.ts), from the e2e build: run `nx run
// openapi-resource-devtools-v2:guide-media`. They are written to guide/media; GIF frames go to dist.
export default defineConfig({
  testDir: '.',
  testMatch: /capture\.ts$/,
  workers: 1,
  timeout: 120000,
  use: { actionTimeout: 10000 },
  outputDir: '../../../dist/tools/openapi-resource-devtools-v2-guide/test-results',
});
