import { defineConfig } from '@playwright/test';
import { nxE2EPreset } from '@nx/playwright/preset';

// Needs dist/tools/openapi-resource-devtools-v2-e2e (built by the e2e target's build-e2e dependency). The specs
// serve their own pages, so there is no webServer; extensions only load in Chromium.
export default defineConfig({
  ...nxE2EPreset(__filename, { testDir: './e2e' }),
  workers: 1,
  use: { trace: 'on-first-retry' },
});
