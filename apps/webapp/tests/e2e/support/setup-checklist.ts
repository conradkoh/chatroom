import type { Page } from '@playwright/test';

import { expect } from '../fixtures/auth.fixture';

/** The two steps the setup checklist can open on. */
const SETUP_STEP_TITLE = /^(Setup Workspace|Agent Team)$/;

/**
 * A fresh chatroom auto-opens the setup checklist. The modal marks the app root
 * `aria-hidden`, so every role query inside the app matches nothing and its
 * portal intercepts clicks. Close whichever step is open.
 *
 * A chatroom past setup shows no dialog. This helper returns without waiting for
 * one, so callers can run it after every landing instead of guessing the step.
 */
export async function dismissSetupChecklistIfShown(page: Page): Promise<void> {
  const dialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: SETUP_STEP_TITLE }) });
  const shown = await dialog
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
}
