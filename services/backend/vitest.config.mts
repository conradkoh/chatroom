import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'edge-runtime',
    server: { deps: { inline: ['convex-test'] } },
    setupFiles: ['./tests/setup.ts'],
    // Turbo already runs packages in parallel; cap in-package file workers to
    // reduce convex-test contention and 5s timeout flakes on pre-push.
    maxWorkers: 4,
    // Each case seeds through the public API and runs on a 2-core GitHub runner; 15s timed out
    // `breakoutAccess.spec.ts` "accepts a breakout session on its own room" in the
    // `Production Deployment` gate (runs 47449028733, 47301620422). 60s gives headroom and still fails a real hang.
    testTimeout: 60_000,
    // Hooks seed through the public API (`seedFixture` runs a dozen mutations), so a heavy
    // `beforeAll` costs about a second locally and ~10s on the 2-core GitHub runner — above
    // vitest's 10s hook default, which failed the `Production Deployment` test gate on master
    // (convex/breakoutAccess.spec.ts:1645). 60s keeps ~5x headroom over the runner and still
    // fails a genuinely hung hook quickly.
    hookTimeout: 60_000,
  },
});
