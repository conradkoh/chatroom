import { expect, type Page, type TestInfo } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { SIGNUP_DISABLED_SKIP_REASON, test as base } from './auth.fixture';
import { getConvexUrl } from '../support/env';

/** Raises the anonymous session through the backend, so tests skip the login page. */
const SIGNUP_DISABLED_SIGNAL = /SIGNUP_DISABLED|Self-signup is not enabled/;

type DownstreamFixtures = {
  authenticatedPage: Page;
};

function signupDisabled(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const data = (error as { data?: { code?: unknown } }).data;
  if (data?.code === 'SIGNUP_DISABLED') return true;
  const message = error instanceof Error ? error.message : String(error);
  return SIGNUP_DISABLED_SIGNAL.test(message);
}

/**
 * Creates a fresh anonymous session for the test through `auth.loginAnon`, stores
 * its id in browser storage, and opens `/app`. This replaces the login-page flow
 * that every authenticated test used to repeat, while keeping one user per test.
 */
async function openAuthenticatedPage(page: Page, testInfo: TestInfo): Promise<void> {
  const sessionId = crypto.randomUUID() as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  try {
    await client.mutation(api.auth.loginAnon, { sessionId });
  } catch (error) {
    if (signupDisabled(error)) {
      testInfo.skip(true, SIGNUP_DISABLED_SKIP_REASON);
    }
    throw error;
  }

  await page.addInitScript((id) => {
    window.localStorage.setItem('sessionId', id);
  }, sessionId);
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Welcome', exact: true })).toBeVisible({
    timeout: 20_000,
  });
}

export const test = base.extend<DownstreamFixtures>({
  authenticatedPage: async ({ page }, use, testInfo) => {
    await openAuthenticatedPage(page, testInfo);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- Playwright fixture `use` is not a React hook
    await use(page);
  },
});

export { expect } from '@playwright/test';
