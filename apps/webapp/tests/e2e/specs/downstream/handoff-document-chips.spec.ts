import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

const PRD_TITLE = 'PRD: Documents cited by a handoff';
const PRD_DESCRIPTION = 'the PRD the handoff cites';
const PRD_MARKER = 'V1 marker: the handoff cites this document.';

const PRD_V1 = [
  `# ${PRD_TITLE}`,
  '',
  '## Summary',
  '',
  `- ${PRD_MARKER}`,
  '',
  '## Problem statement',
  '',
  '- A handoff cannot show its cited documents without expanding the row.',
  '',
  '## Requirements',
  '',
  '### R1 — Cite the document',
  '',
  '- The handoff cites this document at version 1.',
  '',
  '## In scope',
  '',
  '- The handoff document chips.',
  '',
  '## Out of scope',
  '',
  '- None observed.',
  '',
  '## Consistency with existing functionality',
  '',
  '- Reuses the shared viewer.',
  '',
  '## UI and UX review',
  '',
  '- The uiux-engineer design owns the surface.',
  '',
  '## Product decisions made',
  '',
  '- None observed.',
  '',
  '## Open questions for the user',
  '',
  '- None observed.',
].join('\n');

type Seed = {
  chatroomId: Id<'chatroom_rooms'>;
  documentId: Id<'chatroom_artifacts'>;
};

async function seed(page: Page): Promise<Seed> {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
  // Answer the Trio migration prompt so the existing setup-dialog flow is unchanged.
  await client.mutation(api.chatrooms.dismissTrioMigrationPrompt, { sessionId, chatroomId });

  // Anchor the conversation page first: with no active task the user message is written
  // directly (a later user message would queue behind the handoff's task).
  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Which document governs this change?',
    type: 'message',
  });

  // The publish guard requires an active task for the publishing role; a coordinator
  // handoff to product-manager creates exactly that pending task.
  const handoff = await client.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'coordinator',
    targetRole: 'product-manager',
    content: 'Publish the PRD for this room.',
  });
  expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);

  const published = await client.mutation(api.documents.publish, {
    sessionId,
    chatroomId,
    senderRole: 'product-manager',
    kind: 'prd',
    content: PRD_V1,
  });

  // The entry-agent handoff cites the document in `## Document ids`, so the chip row
  // must render below the eager body and above the footer.
  const cited = await client.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'coordinator',
    targetRole: 'user',
    content: [
      '## Summary',
      'The PRD is ready.',
      '',
      '## Document ids',
      `- \`${published.documentId}@1\` — \`prd\` — ${PRD_DESCRIPTION}`,
    ].join('\n'),
  });
  expect(cited.success, JSON.stringify(cited.error)).toBe(true);

  return { chatroomId, documentId: published.documentId };
}

async function openRoom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  // A seeded room may already be past setup; dismiss the dialog only when it appears.
  const setupWorkspaceDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Setup Workspace' }) });
  const setupShown = await setupWorkspaceDialog
    .waitFor({ state: 'visible', timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (setupShown) {
    await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
    await expect(setupWorkspaceDialog).toHaveCount(0);
  }
}

/** The one handoff row that carries a citation list: the eager coordinator → user row. */
const citedHandoffRow = (page: Page) =>
  page
    .locator('[data-testid="timeline-team-message"][data-message-type="handoff"]')
    .filter({ has: page.getByTestId('handoff-document-chips') });

test.describe('Handoff document chips', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ timezoneId: 'UTC' });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test(
    'shows a cited document below the handoff content and opens it at the cited version',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const { chatroomId, documentId } = await seed(page);
      await openRoom(page, chatroomId);

      const row = citedHandoffRow(page);
      await expect(row).toHaveCount(1);

      const chip = row.getByTestId('handoff-document-chip');
      await expect(chip).toHaveCount(1);
      await expect(chip).toContainText('PRD');
      await expect(chip).toContainText(PRD_DESCRIPTION);
      await expect(chip).toContainText('v1');
      await expect(chip).toHaveAttribute('data-document-id', documentId);
      await expect(chip).toHaveAttribute('data-document-version', '1');

      const chipBox = await chip.boundingBox();
      const bodyBox = await row.locator('.prose').first().boundingBox();
      const footerBox = await row.getByTestId('timeline-message-footer').boundingBox();
      expect(chipBox, 'the chip should have a measurable box').not.toBeNull();
      expect(bodyBox, 'the handoff body should have a measurable box').not.toBeNull();
      expect(footerBox, 'the handoff footer should have a measurable box').not.toBeNull();
      expect(chipBox!.y).toBeGreaterThanOrEqual(bodyBox!.y + bodyBox!.height);
      expect(chipBox!.y + chipBox!.height).toBeLessThanOrEqual(footerBox!.y);

      await page.setViewportSize({ width: 390, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);

      await chip.click();

      await expect(page.getByTestId('document-viewer-title')).toHaveText(PRD_DESCRIPTION);
      await expect(page.getByTestId('document-markdown')).toContainText(PRD_MARKER);
      await expect(page.getByTestId('document-citation')).toContainText(`${documentId}@1`);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(chip).toBeFocused();
    }
  );
});
