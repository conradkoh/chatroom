import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

/**
 * The Template tab, end to end.
 *
 * This suite needs a live backend, so CI owns it: `.github/workflows/e2e.yml` runs the
 * `@downstream` tag for pull requests targeting `master`.
 */

const PRD_TITLE = 'PRD: Template tab in the room';
const NOTE_TITLE = 'Handoff notes A';
const V1_MARKER = 'V1 marker: the viewer can show the template.';
const V2_MARKER = 'V2 marker: the viewer can show the template, revised.';

/** Valid nine-section PRD (same shape `documents.spec.ts` seeds). */
const PRD_V1 = [
  `# ${PRD_TITLE}`,
  '',
  '## Summary',
  '',
  `- ${V1_MARKER}`,
  '',
  '## Problem statement',
  '',
  '- A reader cannot see the template a document was written from.',
  '',
  '## Requirements',
  '',
  '### R1 — Show the template',
  '',
  '- The viewer switches between the document and its template.',
  '',
  '## In scope',
  '',
  '- The document modal only.',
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

  // Anchor the conversation page before the handoff so the first user message is written
  // directly instead of queueing behind the handoff's task.
  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Show me the documents.',
    type: 'message',
  });

  // The publish guard requires an active task for the publishing role.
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
  await client.mutation(api.documents.publish, {
    sessionId,
    chatroomId,
    senderRole: 'product-manager',
    kind: 'note',
    content: `# ${NOTE_TITLE}\n\nBody of ${NOTE_TITLE}.`,
  });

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

/** Every selector is scoped to the active dialog: the sidebar drawer can duplicate ids. */
const viewer = (page: Page) => page.getByRole('dialog');
const viewerBody = (page: Page) => viewer(page).locator('[data-slot="fixed-modal-body"]');

function documentRow(page: Page, label: string) {
  return page
    .locator('[data-testid="timeline-team-message"][data-message-type="document"]')
    .filter({ has: page.getByTestId('timeline-document-label').filter({ hasText: label }) });
}

async function openRow(page: Page, label: string) {
  await documentRow(page, label).getByTestId('timeline-document-trigger').click();
  await expect(viewer(page).getByTestId('document-markdown')).toBeVisible();
}

async function openTemplate(page: Page) {
  await viewer(page).getByRole('tab', { name: 'Template' }).click();
  await expect(viewer(page).getByTestId('document-template-markdown')).toBeVisible();
}

/** Both widths the design promises: no sideways scroll in the body or the page. */
async function expectNoHorizontalOverflow(page: Page) {
  const body = await viewerBody(page).evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
  }));
  expect(
    body.scrollWidth,
    `viewer body scrollWidth ${body.scrollWidth} vs clientWidth ${body.clientWidth}`
  ).toBeLessThanOrEqual(body.clientWidth);

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    )
  ).toBe(true);
}

test.describe('Document template view', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'], timezoneId: 'UTC' });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('opens the template from the timeline row and returns to the document', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seed(page);
    await openRoom(page, chatroomId);
    await openRow(page, PRD_TITLE);

    await expect(viewer(page).getByRole('tab', { name: 'Document' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    await openTemplate(page);

    const markdown = viewer(page).getByTestId('document-template-markdown');
    await expect(markdown).toContainText('PRD: <title>');
    await expect(markdown).toContainText('R1 — <requirement title>');
    await expect(markdown).toContainText('None observed.');

    const provenance = viewer(page).getByTestId('document-template-provenance');
    await expect(provenance).toContainText('current prd template');
    await expect(provenance).toContainText('was not recorded');

    await expect(viewer(page).getByTestId('document-markdown')).toHaveCount(0);

    const panel = viewer(page).getByTestId('document-template-panel');
    await expect(panel.getByRole('button', { name: /copy/i })).toHaveCount(0);
    await expect(panel.getByTestId('mermaid-inline-scroll')).toHaveCount(0);

    const citation = await viewer(page).getByTestId('document-citation').textContent();

    await viewer(page).getByRole('tab', { name: 'Document' }).click();
    await expect(viewer(page).getByTestId('document-markdown')).toBeVisible();
    await expect(viewer(page).getByTestId('document-citation')).toHaveText(citation ?? '');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('keeps a pinned older version and its citation across the two views', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId, documentId } = await seed(page);
    await openRoom(page, chatroomId);

    await client.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId,
      senderRole: 'product-manager',
      content: PRD_V2,
    });

    const v1Row = documentRow(page, PRD_TITLE).filter({
      has: page.getByTestId('timeline-document-version').filter({ hasText: /^v1$/ }),
    });
    await v1Row.getByTestId('timeline-document-trigger').click();
    await expect(viewer(page).getByTestId('document-markdown')).toBeVisible();

    await viewer(page).getByRole('button', { name: 'View version 1' }).click();
    await expect(viewer(page).getByText('Viewing an older version')).toBeVisible();
    await expect(viewer(page).getByTestId('document-citation')).toHaveText(`${documentId}@1`);

    await openTemplate(page);
    await expect(viewer(page).getByText('Viewing an older version')).toBeVisible();
    await expect(viewer(page).getByTestId('document-citation')).toHaveText(`${documentId}@1`);

    await viewer(page).getByRole('tab', { name: 'Document' }).click();
    await expect(viewer(page).getByTestId('document-markdown')).toContainText(V1_MARKER);
    await expect(viewer(page).getByTestId('document-citation')).toHaveText(`${documentId}@1`);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('reaches the template from the Documents view and the timeline', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await seed(page);
    for (const label of ['Handoff notes B', 'Handoff notes C']) {
      await client.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'product-manager',
        kind: 'note',
        content: `# ${label}\n\nBody of ${label}.`,
      });
    }
    await openRoom(page, chatroomId);

    // Entry point 1: the Documents view, inline — no dialog.
    await page.getByTestId('activity-bar').getByRole('button', { name: 'Documents' }).click();
    await expect(page.getByTestId('documents-view')).toBeVisible();

    const detail = page.locator('[data-testid="documents-detail"]:visible');
    const inlineRow = (label: string) =>
      page
        .locator('[data-testid="documents-row"]:visible')
        .filter({ has: page.getByTestId('documents-row-label').filter({ hasText: label }) });

    await inlineRow('Handoff notes C').click();
    await expect(detail.getByTestId('documents-detail-title')).toHaveText('Handoff notes C');
    await detail.getByRole('tab', { name: 'Template' }).click();
    await expect(page.locator('[data-testid="document-template-markdown"]:visible')).toContainText(
      'Document kind: note'
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The same list, a different document: the PRD renders its own template inline.
    await inlineRow(PRD_TITLE).click();
    await expect(detail.getByTestId('documents-detail-title')).toHaveText(PRD_TITLE);
    await detail.getByRole('tab', { name: 'Template' }).click();
    await expect(page.locator('[data-testid="document-template-markdown"]:visible')).toContainText(
      'PRD: <title>'
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Entry point 2: the timeline still opens the modal, and the Template tab still works there.
    await page.getByTestId('activity-bar').getByRole('button', { name: 'Messages' }).click();
    await openRow(page, PRD_TITLE);
    await openTemplate(page);
    await expect(viewer(page).getByTestId('document-template-markdown')).toContainText(
      'PRD: <title>'
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test.describe('at phone width', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('the template wraps with no horizontal overflow, keeps the tab strip reachable and reads in dark mode', async ({
      authenticatedPage: page,
    }) => {
      const { chatroomId } = await seed(page);
      await openRoom(page, chatroomId);
      // The note guidance carries the longest lines (`--from-file <path|->`).
      await openRow(page, NOTE_TITLE);
      await openTemplate(page);

      const markdown = viewer(page).getByTestId('document-template-markdown');
      await expect(markdown).toContainText('Document kind: note');
      await expectNoHorizontalOverflow(page);

      await viewerBody(page).evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await expect(viewer(page).getByRole('tab', { name: 'Template' })).toBeVisible();

      // The `.dark` class is exactly what the theme provider sets; the `theme-dark-toggle`
      // test id only exists on the developer harness page.
      await page.evaluate(() => {
        localStorage.setItem('theme', 'dark');
        document.documentElement.classList.add('dark');
      });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
        .toBe(true);

      await expect(markdown).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  });
});
