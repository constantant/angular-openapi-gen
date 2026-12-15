import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@constantant/openapi-resource-mocks/runtime': fileURLToPath(
        new URL('../openapi-resource-mocks/src/runtime.ts', import.meta.url),
      ),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['tools/devtools-protocol/src/**/*.spec.ts'],
    root: '.',
  },
});
