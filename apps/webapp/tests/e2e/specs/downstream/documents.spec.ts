import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

const PRD_TITLE = 'PRD: Documents in the room';
const PRD_TITLE_TWO = 'PRD: Second document in the room';
const V1_MARKER = 'V1 marker: the room lists its documents.';
const V2_MARKER = 'V2 marker: the room lists its documents, revised.';

/** Valid PRD template (same shape as services/backend/tests/integration/document-command.spec.ts). */
const PRD_V1 = [
  `# ${PRD_TITLE}`,
  '',
  '## Summary',
  '',
  `- ${V1_MARKER}`,
  '',
  '## Problem statement',
  '',
  '- The room cannot list its documents.',
  '',
  '## Requirements',
  '',
  '### R1 — List documents',
  '',
  '- The room lists its latest documents.',
  '',
  // The reporter's case: the widest inline-code workspace path in the PRD they named
  // (86 characters) renders as an inline-block link that used to widen the viewer body.
  '- A path renders as a link: `apps/webapp/src/modules/chatroom/lib/messageExport/buildMessageMarkdownDownload.ts`.',
  '',
  '## In scope',
  '',
  '- The documents sidebar section.',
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

const PRD_V2 = PRD_V1.replace(V1_MARKER, V2_MARKER);
const PRD_V1_TWO = PRD_V1.replace(`# ${PRD_TITLE}`, `# ${PRD_TITLE_TWO}`);

type Seed = {
  client: ConvexHttpClient;
  sessionId: SessionId;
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
    content: 'Show me the documents.',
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
  for (const description of ['Handoff notes A', 'Handoff notes B']) {
    await client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'note',
      content: `# ${description}\n\nBody of ${description}.`,
    });
  }
  return { client, sessionId, chatroomId, documentId: published.documentId };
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

const documentRows = (page: Page) =>
  page.locator('[data-testid="timeline-team-message"][data-message-type="document"]');

/** The PRD's rows: the seed's two notes also publish document rows. */
const prdRows = (page: Page) =>
  documentRows(page).filter({
    has: page.getByTestId('timeline-document-label').filter({ hasText: PRD_TITLE }),
  });

test.describe('Documents in the room', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'], timezoneId: 'UTC' });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('shows a published document as one collapsed, openable row', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seed(page);
    await openRoom(page, chatroomId);

    await expect(documentRows(page)).toHaveCount(3);
    const row = prdRows(page);
    await expect(row).toHaveCount(1);
    await expect(row).toBeVisible();

    const trigger = row.getByTestId('timeline-document-trigger');
    await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(trigger).not.toHaveAttribute('aria-expanded');
    await expect(trigger).toBeVisible();

    await expect(row.getByTestId('document-kind-badge')).toHaveText('PRD');
    await expect(row.getByTestId('timeline-document-label')).toHaveText(PRD_TITLE);
    await expect(row.getByTestId('timeline-document-version')).toHaveText('v1');

    await expect(row.locator('.prose')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const box = await row.boundingBox();
    expect(box, 'the row should have a measurable box').not.toBeNull();
    expect(box!.height).toBeLessThanOrEqual(96);
  });

  test(
    'opens the viewer, reads the document and copies the exact citation',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const { chatroomId, documentId } = await seed(page);
      await openRoom(page, chatroomId);

      await prdRows(page).getByTestId('timeline-document-trigger').click();

      const body = page.getByTestId('document-markdown');
      await expect(body).toBeVisible();
      await expect(body).toContainText('V1 marker');
      await expect(page.getByTestId('document-viewer-title')).toHaveText(PRD_TITLE);

      const citation = page.getByTestId('document-citation');
      await expect(citation).toHaveText(`${documentId}@1`);
      await expect(page.getByTestId('document-citation-resolution')).toHaveCount(0);

      await page.getByTestId('document-copy-citation').click();
      await expect(page.getByTestId('document-copy-citation')).toHaveText('Copied');

      const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
      expect(clipboardText).toBe(`${documentId}@1`);
    }
  );

  test('Escape closes the viewer and returns focus to the row', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seed(page);
    await openRoom(page, chatroomId);

    const trigger = prdRows(page).getByTestId('timeline-document-trigger');
    await trigger.click();
    await expect(page.getByTestId('document-markdown')).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test(
    'revise is reactive and the version chain walks both ways',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const { client, sessionId, chatroomId, documentId } = await seed(page);
      await openRoom(page, chatroomId);

      await client.mutation(api.documents.revise, {
        sessionId,
        chatroomId,
        documentId,
        senderRole: 'product-manager',
        content: PRD_V2,
      });

      // The PRD now has two rows; the seed's two notes add two more document rows.
      await expect(documentRows(page)).toHaveCount(4);
      const rows = prdRows(page);
      await expect(rows).toHaveCount(2);
      const v1Row = rows.filter({
        has: page.getByTestId('timeline-document-version').filter({ hasText: /^v1$/ }),
      });
      await expect(v1Row).toHaveCount(1);

      await v1Row.getByTestId('timeline-document-trigger').click();

      await expect(page.getByText('Newer version exists')).toBeVisible();
      await expect(page.getByTestId('document-markdown')).toContainText('V2 marker');

      await page.getByRole('button', { name: 'View version 1' }).click();
      await expect(page.getByTestId('document-markdown')).toContainText('V1 marker');
      await expect(page.getByTestId('document-citation')).toHaveText(`${documentId}@1`);
      await expect(page.getByTestId('document-citation-resolution')).toHaveText(
        'Resolves to v2 (current version)'
      );

      await page.getByTestId('document-copy-citation').click();
      const pinnedClipboard = await page.evaluate(() => navigator.clipboard.readText());
      expect(pinnedClipboard).toBe(`${documentId}@1`);

      await page.getByRole('button', { name: 'Show latest version' }).click();
      await expect(page.getByTestId('document-markdown')).toContainText('V2 marker');
      await expect(page.getByTestId('document-citation-resolution')).toHaveCount(0);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  );

  test('the right sidebar has no documents section and the timeline row opens the viewer', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId, documentId } = await seed(page);
    await openRoom(page, chatroomId);

    const sidebar = page.getByTestId('agent-sidebar');
    await expect(sidebar).toBeVisible();

    // The agents section still heads the sidebar; nothing documents-shaped sits below it.
    await expect(sidebar.getByText(/^Agents \(\d+\)$/)).toBeVisible();
    await expect(sidebar.getByText(/^Documents/)).toHaveCount(0);
    await expect(sidebar.locator('[data-testid^="documents-"]')).toHaveCount(0);

    // The published documents still reach the reader through the timeline card.
    const row = prdRows(page);
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('timeline-document-label')).toHaveText(PRD_TITLE);

    await row.getByTestId('timeline-document-trigger').click();
    await expect(page.getByTestId('document-markdown')).toBeVisible();
    await expect(page.getByTestId('document-viewer-title')).toHaveText(PRD_TITLE);
    await expect(page.getByTestId('document-citation')).toHaveText(`${documentId}@1`);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('two PRDs in one room show their own labels and an explicit description wins', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await seed(page);
    await openRoom(page, chatroomId);

    await client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'prd',
      content: PRD_V1_TWO,
    });
    await client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'note',
      content: '# Handoff notes C\n\nBody of Handoff notes C.',
      description: 'Override label C',
    });

    // The seed published three documents; each publish adds one timeline row.
    await expect(documentRows(page)).toHaveCount(5);

    // Two PRDs, two labels: the defect this package's history fixed was both rendering as `prd`.
    const timelineLabels = await page.getByTestId('timeline-document-label').allTextContents();
    expect(timelineLabels).toContain(PRD_TITLE);
    expect(timelineLabels).toContain(PRD_TITLE_TWO);
    // A supplied description is honoured on the version that supplied it.
    expect(timelineLabels).toContain('Override label C');
    expect(timelineLabels).not.toContain('Handoff notes C');
  });

  test('a new publish adds a timeline row that opens the viewer', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await seed(page);
    await openRoom(page, chatroomId);

    await expect(documentRows(page)).toHaveCount(3);

    const published = await client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'note',
      content: '# Handoff notes C\n\nBody of Handoff notes C.',
    });

    await expect(documentRows(page)).toHaveCount(4);
    const newRow = documentRows(page).filter({
      has: page.getByTestId('timeline-document-label').filter({ hasText: 'Handoff notes C' }),
    });
    await expect(newRow).toHaveCount(1);

    await newRow.getByTestId('timeline-document-trigger').click();
    await expect(page.getByTestId('document-markdown')).toContainText('Body of Handoff notes C.');
    await expect(page.getByTestId('document-viewer-title')).toHaveText('Handoff notes C');
    await expect(page.getByTestId('document-citation')).toHaveText(`${published.documentId}@1`);
  });

  test('the mobile width has no horizontal overflow and the viewer stays readable', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seed(page);
    await openRoom(page, chatroomId);
    await page.setViewportSize({ width: 390, height: 844 });

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);

    await prdRows(page).getByTestId('timeline-document-trigger').click();
    await expect(page.getByTestId('document-markdown')).toBeVisible();
    await expect(page.getByTestId('document-viewer-title')).toHaveText(PRD_TITLE);

    // The page never scrolls; the viewer body is the element that does — a `visible` overflow-x
    // beside a non-`visible` overflow-y computes to `auto`, so any child wider than the body turns
    // into a horizontal scroll region. Measuring only `documentElement` cannot see that.
    const viewerBody = await page
      .locator('[data-slot="fixed-modal-body"]')
      .evaluate((node) => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
    expect(
      viewerBody.scrollWidth,
      `viewer body scrollWidth ${viewerBody.scrollWidth} vs clientWidth ${viewerBody.clientWidth}`
    ).toBeLessThanOrEqual(viewerBody.clientWidth);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test(
    'downloads the displayed document version from the viewer',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      // This Chromium exposes showSaveFilePicker on localhost, and the native picker swallows
      // the save. Remove it so the anchor path fires and Playwright can observe the download.
      await page.addInitScript(() => {
        Object.defineProperty(window, 'showSaveFilePicker', {
          value: undefined,
          configurable: true,
        });
      });

      const { chatroomId } = await seed(page);
      await openRoom(page, chatroomId);

      await prdRows(page).getByTestId('timeline-document-trigger').click();
      const trigger = page.getByTestId('document-download-trigger');
      await expect(trigger).toBeVisible();

      // The trigger sits in the sticky strip, so it is reachable at the narrow width with no scroll.
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(trigger).toBeVisible();
      const insideViewport = await trigger.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return (
          box.top >= 0 &&
          box.left >= 0 &&
          box.bottom <= window.innerHeight &&
          box.right <= window.innerWidth
        );
      });
      expect(insideViewport).toBe(true);

      await trigger.click();
      await expect(page.getByRole('option', { name: 'Download as Markdown' })).toBeVisible();
      await expect(page.getByRole('option', { name: 'Download as DOCX' })).toBeVisible();
      await expect(page.getByRole('option', { name: 'Download as PDF' })).toBeVisible();

      // The native picker is disabled above, so the anchor download path fires.
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('option', { name: 'Download as Markdown' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/-prd-v1\.md$/);
    }
  );
});
