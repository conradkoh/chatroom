import type { Locator, Page } from '@playwright/test';

import { expect } from '../fixtures/auth.fixture';

/** The two steps the setup checklist can open on. */
const SETUP_STEP_TITLE = /^(Setup Workspace|Agent Team)$/;

/** The main composer, which the dashboard renders only after its data resolves. */
const LOADED_COMPOSER = '[data-main-chat-composer]';

/**
 * The checklist is a lazy import, so it can mount a few frames after the
 * dashboard. Poll this window before a landing counts as past setup.
 */
const CHECKLIST_MOUNT_WINDOW_MS = 500;
const POLL_INTERVAL_MS = 50;

function setupDialog(page: Page): Locator {
  return page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: SETUP_STEP_TITLE }) });
}

/**
 * A fresh chatroom auto-opens the setup checklist. The modal marks the app root
 * `aria-hidden`, so every role query inside the app matches nothing and its
 * portal intercepts clicks. Close whichever step is open.
 *
 * A chatroom past setup shows no dialog. The helper waits for the loaded
 * composer, then polls for the dialog, so a past-setup landing costs the poll
 * window instead of a fixed timeout and a late dialog is still closed.
 */
export async function dismissSetupChecklistIfShown(page: Page): Promise<void> {
  const dialog = setupDialog(page);
  await page.locator(LOADED_COMPOSER).first().waitFor({ state: 'visible' });

  const deadline = Date.now() + CHECKLIST_MOUNT_WINDOW_MS;
  while ((await dialog.count()) === 0) {
    if (Date.now() >= deadline) {
      // The app root is interactive only while it is not `aria-hidden`, so the
      // `main` landmark proves the landing has no dialog.
      await expect(page.getByRole('main')).toHaveCount(1);
      return;
    }
    await page.waitForTimeout(POLL_INTERVAL_MS);
  }

  await dialog.getByRole('button', { name: 'Close' }).click();
  // The checklist leaves the app root `aria-hidden` until it unmounts, so the
  // `main` landmark is the closed signal.
  await expect(page.getByRole('main')).toHaveCount(1);
}
