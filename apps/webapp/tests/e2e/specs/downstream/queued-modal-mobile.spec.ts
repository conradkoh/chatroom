import { devices, type Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

type QueueEntry = { _id: string; content: string };

function contents(queue: QueueEntry[]): string[] {
  return queue.map((entry) => entry.content);
}

type Seeded = {
  client: ConvexHttpClient;
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  byContent: Map<string, string>;
};

/** Isolated chatroom with one active task and Message A, B, C queued in that order. */
async function seedQueue(page: Page): Promise<Seeded> {
  const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
  expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
  const sessionId = rawSessionId as SessionId;
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  await client.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    createdBy: 'planner',
    content: 'Active task so new messages queue',
  });

  for (const content of ['Message C', 'Message B', 'Message A']) {
    await client.mutation(api.messages.enqueueMessageAtFront, { sessionId, chatroomId, content });
  }

  const queue = (await client.query(api.messages.listQueued, {
    sessionId,
    chatroomId,
  })) as QueueEntry[];
  expect(contents(queue)).toEqual(['Message A', 'Message B', 'Message C']);

  return {
    client,
    sessionId,
    chatroomId,
    byContent: new Map(queue.map((e) => [e.content, e._id])),
  };
}

/** Opens the chatroom page and dismisses the first-run workspace dialog. */
async function openChatroom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  const setupWorkspaceDialog = page.getByRole('dialog');
  await expect(
    setupWorkspaceDialog.getByRole('heading', { name: 'Setup Workspace' })
  ).toBeVisible();
  await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
  await expect(setupWorkspaceDialog).toHaveCount(0);
}

const listDialog = (page: Page) => page.getByRole('dialog').filter({ hasText: 'Queued Messages' });

const addDialog = (page: Page) =>
  page.getByRole('dialog').filter({ hasText: 'Add to Front of Queue' });

async function queuedContents(seeded: Seeded): Promise<string[]> {
  return contents(
    (await seeded.client.query(api.messages.listQueued, {
      sessionId: seeded.sessionId,
      chatroomId: seeded.chatroomId,
    })) as QueueEntry[]
  );
}

/** Sidebar is mounted (off-screen) at phone width, so always scope row ids to the dialog. */
function queuedRowIds(page: Page): Promise<(string | null)[]> {
  return listDialog(page)
    .locator('[data-queued-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-queued-id')));
}

async function openQueuedDialog(page: Page): Promise<Seeded> {
  const seeded = await seedQueue(page);
  await openChatroom(page, seeded.chatroomId);
  await page.getByRole('button', { name: /3 queued messages/ }).tap();
  await expect(listDialog(page)).toBeVisible();
  return seeded;
}

test.describe('Queued messages dialog on a phone', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({
    userAgent: devices['iPhone 14'].userAgent,
    deviceScaleFactor: devices['iPhone 14'].deviceScaleFactor,
    isMobile: devices['iPhone 14'].isMobile,
    hasTouch: devices['iPhone 14'].hasTouch,
    viewport: { width: 390, height: 844 },
  });

  test('opens full screen from the queued strip and reorders by tapping the grip', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await openQueuedDialog(page);
    const dialog = listDialog(page);

    // full screen on a phone
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox?.height ?? 0).toBeGreaterThan(700);

    const handleC = dialog.getByTestId(
      `queued-reorder-handle-${seeded.byContent.get('Message C')}`
    );
    const handleBox = await handleC.boundingBox();
    expect(handleBox?.width ?? 0).toBeGreaterThanOrEqual(36);
    expect(handleBox?.height ?? 0).toBeGreaterThanOrEqual(36);
    // Native drag exists on every pointer now; the phone profile keeps its
    // touch-sized grip and the tap-to-lift path below.
    await expect(handleC).toHaveAttribute('draggable', 'true');
    await expect(handleC).toHaveAttribute('aria-label', 'Reorder: position 3 of 3');

    await handleC.tap();
    await expect(handleC).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.getByTestId('queued-move-done')).toBeVisible();

    await dialog.getByTestId('queued-move-up').tap();
    await dialog.getByTestId('queued-move-up').tap();

    // moves are local only: nothing is written until Done
    expect(await queuedContents(seeded)).toEqual(['Message A', 'Message B', 'Message C']);

    await dialog.getByTestId('queued-move-done').tap();

    await expect
      .poll(() => queuedContents(seeded), { timeout: 10_000 })
      .toEqual(['Message C', 'Message A', 'Message B']);
    await expect
      .poll(() => queuedRowIds(page), { timeout: 10_000 })
      .toEqual([
        seeded.byContent.get('Message C'),
        seeded.byContent.get('Message A'),
        seeded.byContent.get('Message B'),
      ]);
    await expect(dialog.getByTestId('queued-modal-front-add-button')).toBeVisible();
  });

  test('adds a message to the front of the queue from the dialog header', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await openQueuedDialog(page);
    const dialog = listDialog(page);

    await dialog.getByTestId('queued-modal-front-add-button').tap();

    const add = addDialog(page);
    await expect(add).toBeVisible();
    const submit = add.getByRole('button', { name: 'Add to Queue' });
    await expect(submit).toBeDisabled();

    await add.getByTestId('markdown-editor').locator('.ProseMirror').click();
    await page.keyboard.type('Priority message');
    await expect(submit).toBeEnabled();

    await submit.tap();

    await expect
      .poll(() => queuedContents(seeded), { timeout: 10_000 })
      .toEqual(['Priority message', 'Message A', 'Message B', 'Message C']);
    await expect(add).toHaveCount(0);
    await expect(dialog.getByText('Queued Messages (4)')).toBeVisible();
    await expect.poll(() => queuedRowIds(page), { timeout: 10_000 }).toHaveLength(4);
    await expect(dialog.locator('[data-queued-id]').first()).toContainText('Priority message');
  });
});
