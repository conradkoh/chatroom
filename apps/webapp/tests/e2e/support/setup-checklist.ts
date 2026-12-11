import type { Page } from '@playwright/test';

import { expect } from '../fixtures/auth.fixture';

/**
 * The first visit auto-opens the setup checklist, which blocks the page behind it.
 * Close it so the spec can interact. A room past its first visit shows no
 * checklist, so a missing Close button is not a failure.
 */
export async function dismissSetupChecklist(page: Page): Promise<void> {
  const close = page.getByRole('dialog').getByLabel('Close').first();
  const shown = await close
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;
  await close.click();
  // The next interaction needs a closed checklist; prove the click worked.
  await expect(close).toBeHidden();
}
