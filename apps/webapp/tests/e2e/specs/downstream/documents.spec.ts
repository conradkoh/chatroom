import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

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

const REVIEW_PASS = [
  '## Verdict',
  '',
  'PASS — 2 findings: the preview budget is per returned batch.',
  '',
  '## Findings',
  '',
  '- The oldest row loses its text first.',
].join('\n');
const REVIEW_FAIL = [
  '## Verdict',
  '',
  'FAIL — 1 finding: the title keeps a code chip.',
  '',
  '## Findings',
  '',
  '- Flatten the leading heading in the reader.',
].join('\n');
const REVIEW_THIRD = [
  '## Verdict',
  '',
  'PASS — 0 findings: the live row arrives without a reload.',
  '',
  '## Findings',
  '',
  '- None observed.',
].join('\n');

/** The reported title: an H1 whose inline code span used to render as a chip inside the title. */
const REPORTED_TITLE = 'Trio coordinator handoff budget to `specifier`';
const REPORTED_TITLE_LABEL = 'Trio coordinator handoff budget to specifier';
const REPORTED_TITLE_DOC = [
  `# ${REPORTED_TITLE}`,
  '',
  '## Summary',
  '',
  'The trio coordinator must work within a named budget.',
  '',
  'Body `status` and **bold** prose keep their rendering.',
].join('\n');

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

/**
 * A room whose reviewer holds the active task the `review` author matrix requires. Both
 * reviews share the frozen label `review` — the reporter's ambiguity — and differ only in
 * their own prose.
 */
async function seedReviews(page: Page) {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });

  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Show me the reviews.',
    type: 'message',
  });

  // `review` may only be written by a review role, and only while that role holds a task;
  // a coordinator handoff to the reviewer creates exactly that task.
  const handoff = await client.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'coordinator',
    targetRole: 'reviewer',
    content: 'Review the preview work.',
  });
  expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);

  const publishReview = (content: string) =>
    client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'reviewer',
      kind: 'review',
      content,
    });

  await publishReview(REVIEW_PASS);
  await publishReview(REVIEW_FAIL);
  return { client, sessionId, chatroomId, publishReview };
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

const visibleTestId = (page: Page, testId: string) =>
  page.locator(`[data-testid="${testId}"]:visible`);

const visibleRows = (page: Page) => visibleTestId(page, 'documents-row');
const visibleDetail = (page: Page) => visibleTestId(page, 'documents-detail');

async function openDocumentsView(page: Page) {
  await page.getByTestId('activity-bar').getByRole('button', { name: 'Documents' }).click();
  await expect(page.getByTestId('documents-view')).toBeVisible();
}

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
    // Header (32px) + bar (70px) + 2px row border = 104px at 1280x800. This 112px cap is a
    // balloon guard, not a layout spec: a third preview line (120px) or a removed two-line
    // clamp must fail, so the preview can never grow with the document body.
    expect(box!.height).toBeLessThanOrEqual(112);
  });

  test('opens the viewer, reads the document and copies the exact citation', async ({
    authenticatedPage: page,
  }) => {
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
  });

  test('the reported title renders as one plain text title with no code chip', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await seed(page);
    // `note` is free-form and the seed already left product-manager holding the active task.
    await client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'note',
      content: REPORTED_TITLE_DOC,
    });
    await openRoom(page, chatroomId);

    // The seed's PRD plus its two notes plus this document.
    await expect(documentRows(page)).toHaveCount(4);
    const row = documentRows(page).filter({
      has: page.getByTestId('timeline-document-label').filter({ hasText: REPORTED_TITLE_LABEL }),
    });
    await expect(row).toHaveCount(1);
    // The frozen label already strips the backticks; only the body used to keep the chip.
    await expect(row.getByTestId('timeline-document-label')).toHaveText(REPORTED_TITLE_LABEL);

    await row.getByTestId('timeline-document-trigger').click();

    const body = page.getByTestId('document-markdown');
    const heading = body.locator('h1');
    // `specifier` is a text node inside the heading, not its own element, so reading the heading's
    // full text is what proves the word is visible as ordinary title text.
    await expect(heading).toHaveCount(1);
    await expect(heading).toHaveText(REPORTED_TITLE_LABEL);
    await expect(heading.locator('code')).toHaveCount(0);

    // Ordinary body code keeps its chip: the fix is scoped to the leading heading.
    await expect(body.locator('p code').first()).toHaveText('status');

    await expect(page.getByTestId('document-viewer-title')).toHaveText(REPORTED_TITLE_LABEL);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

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

  test('revise is reactive and the version chain walks both ways', async ({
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
  });

  test('the Documents view lists the newest documents and reads one inline', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seed(page);
    await openRoom(page, chatroomId);

    // The agent sidebar no longer carries the list at all.
    await expect(page.getByTestId('documents-sidebar-section')).toHaveCount(0);
    await expect(documentRows(page).first()).toBeVisible();
    await expect(prdRows(page).getByTestId('timeline-document-label')).toHaveText(PRD_TITLE);

    await openDocumentsView(page);
    const view = page.getByTestId('documents-view');
    await expect(view.getByTestId('documents-view-count')).toHaveText('Documents · 3');

    const rows = visibleRows(page);
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('Handoff notes B');

    const labels = await visibleTestId(page, 'documents-row-label').allTextContents();
    expect(labels).toContain(PRD_TITLE);
    expect(labels).toContain('Handoff notes A');
    expect(labels).toContain('Handoff notes B');

    const documentId = await rows.first().getAttribute('data-document-id');
    await rows.first().click();

    await expect(visibleDetail(page).getByTestId('documents-detail-title')).toHaveText(
      'Handoff notes B'
    );
    await expect(visibleTestId(page, 'document-markdown')).toBeVisible();
    await expect(visibleTestId(page, 'document-citation')).toHaveText(`${documentId}@1`);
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

    // Two extra publishes: wait for the feed to reflect both before reading its labels.
    await expect(documentRows(page)).toHaveCount(5);

    // The timeline rows carry the same strings the surface shows — read while the feed is mounted.
    const timelineLabels = await page.getByTestId('timeline-document-label').allTextContents();
    expect(timelineLabels).toContain(PRD_TITLE);
    expect(timelineLabels).toContain(PRD_TITLE_TWO);
    expect(timelineLabels).toContain('Override label C');
    expect(timelineLabels).not.toContain('Handoff notes C');

    await openDocumentsView(page);
    const view = page.getByTestId('documents-view');
    await expect(view.getByTestId('documents-view-count')).toHaveText('Documents · 5');

    const surfaceLabels = await visibleTestId(page, 'documents-row-label').allTextContents();
    // Two PRDs, two labels: both used to render as `prd`.
    expect(surfaceLabels).toContain(PRD_TITLE);
    expect(surfaceLabels).toContain(PRD_TITLE_TWO);
    // A supplied description is honoured on the version that supplied it.
    expect(surfaceLabels).toContain('Override label C');
    expect(surfaceLabels).not.toContain('Handoff notes C');
  });

  test('two same-label reviews are distinguishable without opening them', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seedReviews(page);
    await openRoom(page, chatroomId);

    await expect(documentRows(page)).toHaveCount(2);
    await expect(page.getByTestId('timeline-document-label')).toHaveText(['review', 'review']);

    const previews = page.getByTestId('timeline-document-preview');
    await expect(previews).toHaveCount(2);
    await expect(previews.nth(0)).toBeVisible();
    await expect(previews.nth(0)).toContainText(
      'PASS — 2 findings: the preview budget is per returned batch.'
    );
    await expect(previews.nth(0)).toContainText('The oldest row loses its text first.');
    await expect(previews.nth(1)).toContainText('FAIL — 1 finding: the title keeps a code chip.');
    await expect(previews.nth(1)).toContainText('Flatten the leading heading in the reader.');

    for (const preview of [previews.nth(0), previews.nth(1)]) {
      const text = (await preview.textContent()) ?? '';
      expect(text).not.toContain('##');
      expect(text).not.toContain('Verdict');
      expect(text).not.toContain('Findings');
    }

    await expect(documentRows(page).locator('.prose')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a preview arrives live without a reload and leaves the earlier rows where they were', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId, publishReview } = await seedReviews(page);
    await openRoom(page, chatroomId);
    await expect(documentRows(page)).toHaveCount(2);

    const firstRow = documentRows(page).first();
    const before = await firstRow.boundingBox();
    expect(before, 'the first document row should have a measurable box').not.toBeNull();

    await publishReview(REVIEW_THIRD);

    await expect(documentRows(page)).toHaveCount(3);
    const newRow = documentRows(page).last();
    await expect(newRow.getByTestId('timeline-document-preview')).toBeVisible();
    await expect(newRow.getByTestId('timeline-document-preview')).toContainText(
      'PASS — 0 findings: the live row arrives without a reload.'
    );

    const after = await firstRow.boundingBox();
    expect(after, 'the first document row should still be measurable').not.toBeNull();
    expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(1);
  });

  test('the view reacts to a new publish and Show newest clears the strip', async ({
    authenticatedPage: page,
  }) => {
    const { client, sessionId, chatroomId } = await seed(page);
    await openRoom(page, chatroomId);
    await openDocumentsView(page);

    const view = page.getByTestId('documents-view');
    // Wait for the resolved count: the strip's baseline is taken when the first read lands.
    await expect(view.getByTestId('documents-view-count')).toHaveText('Documents · 3');

    await client.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'note',
      content: '# Handoff notes C\n\nBody of Handoff notes C.',
    });

    await expect(view.getByTestId('documents-view-count')).toHaveText('Documents · 4');
    const strip = visibleTestId(page, 'documents-new-strip');
    await expect(strip).toContainText('1 document updated since you last looked');

    await strip.getByRole('button', { name: 'Show newest' }).click();
    await expect(visibleTestId(page, 'documents-new-strip')).toHaveCount(0);

    const rows = visibleRows(page);
    await expect(rows.first()).toContainText('Handoff notes C');
    await rows.first().click();
    await expect(visibleDetail(page).getByTestId('documents-detail-title')).toHaveText(
      'Handoff notes C'
    );
    await expect(visibleTestId(page, 'document-markdown')).toContainText(
      'Body of Handoff notes C.'
    );
  });

  test('the view collapses to one pane at phone width with a back strip', async ({
    authenticatedPage: page,
  }) => {
    const { chatroomId } = await seed(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await openRoom(page, chatroomId);
    await openDocumentsView(page);

    await expect(visibleTestId(page, 'documents-list')).toHaveCount(1);
    await expect(visibleTestId(page, 'documents-detail')).toHaveCount(0);

    await visibleRows(page).first().click();

    await expect(visibleTestId(page, 'documents-detail')).toHaveCount(1);
    await expect(visibleTestId(page, 'documents-list')).toHaveCount(0);
    await expect(visibleTestId(page, 'documents-detail-back')).toBeVisible();

    await visibleTestId(page, 'documents-detail-back').click();
    await expect(visibleTestId(page, 'documents-list')).toHaveCount(1);
    await expect(visibleTestId(page, 'documents-detail')).toHaveCount(0);

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
    const overflow = await page
      .getByTestId('documents-view')
      .evaluate((node) => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
    expect(
      overflow.scrollWidth,
      `documents view scrollWidth ${overflow.scrollWidth} vs clientWidth ${overflow.clientWidth}`
    ).toBeLessThanOrEqual(overflow.clientWidth);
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

    const firstPreview = page.getByTestId('timeline-document-preview').first();
    await expect(firstPreview).toBeVisible();
    const previewBox = await firstPreview.evaluate((node) => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
    }));
    expect(
      previewBox.scrollWidth,
      `preview scrollWidth ${previewBox.scrollWidth} vs clientWidth ${previewBox.clientWidth}`
    ).toBeLessThanOrEqual(previewBox.clientWidth);
    const rowBox = await documentRows(page)
      .first()
      .evaluate((node) => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
    expect(rowBox.scrollWidth).toBeLessThanOrEqual(rowBox.clientWidth);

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
});
