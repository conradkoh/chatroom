import { expect, test as base, type Page, type TestInfo } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { SIGNUP_DISABLED_SKIP_REASON } from './auth.fixture';
import { AppDashboardPage } from '../pages/app-dashboard.page';
import { getConvexUrl } from '../support/env';
import { isSignupDisabledError } from '../support/signup-disabled';

/** Bounded below the 90 s test budget so an unknown failure reports the navigation, not a timeout. */
const DASHBOARD_VISIBLE_TIMEOUT_MS = 20_000;

type DownstreamFixtures = {
  authenticatedPage: Page;
};

/**
 * Creates a fresh anonymous session for the test through `auth.loginAnon`, stores
 * its id in browser storage, and opens `/app`. This replaces the login-page flow
 * that every authenticated test used to repeat, while keeping one user per test.
 */
async function openAuthenticatedPage(page: Page, testInfo: TestInfo): Promise<void> {
  // SessionId is a branded string; a fresh UUID is a valid session id.
  const sessionId = crypto.randomUUID() as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  try {
    await client.mutation(api.auth.loginAnon, { sessionId });
  } catch (error) {
    if (isSignupDisabledError(error)) {
      testInfo.skip(true, SIGNUP_DISABLED_SKIP_REASON);
    }
    throw error;
  }

  await page.addInitScript((id) => {
    window.localStorage.setItem('sessionId', id);
  }, sessionId);
  await page.goto('/app');
  await expect(new AppDashboardPage(page).heading).toBeVisible({
    timeout: DASHBOARD_VISIBLE_TIMEOUT_MS,
  });
}

export const test = base.extend<DownstreamFixtures>({
  authenticatedPage: async ({ page }, use, testInfo) => {
    await openAuthenticatedPage(page, testInfo);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Playwright fixture `use` is not a React hook
    await use(page);
  },
});

export { expect };
