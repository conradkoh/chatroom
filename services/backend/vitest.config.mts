import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'edge-runtime',
    server: { deps: { inline: ['convex-test'] } },
    setupFiles: ['./tests/setup.ts'],
    // Turbo already runs packages in parallel; cap in-package file workers to
    // reduce convex-test contention and 5s timeout flakes on pre-push.
    maxWorkers: 4,
    // 60s covers the slowest access and integration specs with headroom over the runner.
    testTimeout: 60_000,
    // Hooks seed through the public API, so `beforeAll` needs more than vitest's 10s default on
    // the 2-core GitHub runner. 60s keeps headroom and still fails a genuinely hung hook quickly.
    hookTimeout: 60_000,
  },
});
