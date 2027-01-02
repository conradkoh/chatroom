import { expect, type Locator, type Page } from '@playwright/test';

/** The two steps the setup checklist can open on. */
const SETUP_STEP_TITLE = /^(Setup Workspace|Agent Team)$/;

/** The main composer, which the dashboard renders only after its data resolves. */
const LOADED_COMPOSER = '[data-main-chat-composer]';

/** The dashboard root publishes its settled setup-gate decision here. */
const SETUP_DECISION_ATTRIBUTE = 'data-setup-decision';
const SETUP_DECISION_ROOT = `[${SETUP_DECISION_ATTRIBUTE}]`;
const SETTLED_SETUP_DECISION = /^(open|closed)$/;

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
 * The dashboard publishes its settled setup-gate decision on the root element
 * after the migration offer settles. Wait for that decision instead of a fixed
 * time window. An `open` decision waits for the lazy checklist and closes it; a
 * `closed` decision returns without waiting for a dialog.
 */
export async function dismissSetupChecklistIfShown(page: Page): Promise<void> {
  await page.locator(LOADED_COMPOSER).first().waitFor({ state: 'visible' });

  const root = page.locator(SETUP_DECISION_ROOT).first();
  await expect(root).toHaveAttribute(SETUP_DECISION_ATTRIBUTE, SETTLED_SETUP_DECISION);
  const decision = await root.getAttribute(SETUP_DECISION_ATTRIBUTE);

  if (decision === 'open') {
    const dialog = setupDialog(page);
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('button', { name: 'Close' }).click();
  }

  // The app root is interactive only while it is not `aria-hidden`, so the
  // `main` landmark proves the landing is interactive after the decision.
  await expect(page.getByRole('main')).toHaveCount(1);
}
