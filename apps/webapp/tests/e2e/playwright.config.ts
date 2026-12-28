import { defineConfig, devices } from '@playwright/test';

import { getWebappBaseUrl, getWebappPort } from './support/env';

const port = getWebappPort();
const baseURL = getWebappBaseUrl();

console.log(`[e2e] Using port ${port} (baseURL: ${baseURL})`);

/**
 * Playwright configuration for e2e tests.
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './specs',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry once on CI only. A serial group re-runs its whole chain on a retry, so a
     second retry turned one flaky test into about 90 s of extra run time. Serial groups
     still multiply the cost; drop `mode: 'serial'` where the tests share no state. */
  retries: process.env.CI ? 1 : 0,
  /* Run the CI suite on four workers to match the four-vCPU runner. Most test time is
     backend round-trips and rendering, so a single worker made the full suite ~24 min. */
  workers: process.env.CI ? 4 : undefined,
  /* Four workers open the first routes while the Next.js dev server still compiles them; a
     cold navigation took over 30 s on CI. Keep the default test budget at 90 s so a
     compile wait cannot fail a test that otherwise passes in seconds. */
  timeout: 90_000,
  /* The list reporter puts per-test timings in the log, so an audit needs no artifact.
     The html report stays for the failure upload in .github/workflows/e2e.yml. */
  reporter: [['list'], ['html']],
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL,

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'webkit-markdown',
      testMatch: /specs\/upstream\/markdown-editor\.spec\.ts/,
      use: { ...devices['Desktop Safari'] },
    },
  ],

  /* Run your local dev server before starting the tests */
  webServer: {
    // CI starts the self-hosted Convex backend separately, so only start Next.js here.
    command: process.env.CI ? 'pnpm --filter @workspace/webapp dev' : 'pnpm dev',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    cwd: '../../..', // repo root — turbo starts webapp + Convex
    timeout: 120_000,
    // turbo runs each dev task in its own process group, so Playwright's default
    // SIGKILL of the shell group leaves an orphaned `next dev` holding the port.
    // SIGTERM lets turbo forward shutdown to its child tasks and exit cleanly.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    env: {
      PORT: port,
    },
  },
});
