import { defineConfig } from '@playwright/test';
import { nxE2EPreset } from '@nx/playwright/preset';

// Needs dist/apps/api-explorer and dist/tools/openapi-resource-devtools-v2-e2e (built by the e2e-extension-v2
// target). Serves the app itself, so there is no webServer; extensions only load in Chromium.
export default defineConfig({
  ...nxE2EPreset(__filename, { testDir: './src/extension-v2' }),
  workers: 1,
  use: { trace: 'on-first-retry' },
});
