import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

const SYSTEM_TEXT =
  'You are the builder for this chatroom.\nLine two of the captured system prompt.';
const DELIVERY_TEXT = '---MESSAGE---\n## Handoff Options\nAvailable targets: coordinator, planner';

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

type Seeded = {
  client: ConvexHttpClient;
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  userMessageId: Id<'chatroom_messages'>;
  handoffMessageId: Id<'chatroom_messages'>;
};

/** A trio room with one user message (it creates a task) and one agent-to-agent handoff row. */
async function seed(page: Page): Promise<Seeded> {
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
  const userMessageId = (await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Add a retry to the upload panel.',
    type: 'message',
  })) as Id<'chatroom_messages'>;
  const handoff = await client.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'coordinator',
    targetRole: 'product-manager',
    content: '## Summary\nWrite the PRD for this room.',
  });
  expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);
  expect(handoff.messageId, 'handoff should return its message id').toBeTruthy();
  return { client, sessionId, chatroomId, userMessageId, handoffMessageId: handoff.messageId! };
}

/** Seeds one confirmed delivery for `messageId`. `delivery_only` writes the header and no text. */
async function seedRecord(
  seeded: Seeded,
  messageId: Id<'chatroom_messages'>,
  scenario: 'record' | 'delivery_only' = 'record'
): Promise<void> {
  await seeded.client.mutation(api.e2e.seedPromptRecord, {
    sessionId: seeded.sessionId,
    chatroomId: seeded.chatroomId,
    messageId,
    scenario,
    ...(scenario === 'record' ? { systemText: SYSTEM_TEXT, deliveryText: DELIVERY_TEXT } : {}),
  });
}

/** Reads a locator's bounding box with retries: the room layout settles after `load`. */
async function readBox(locator: Locator, assert: (box: Box) => void = () => {}): Promise<Box> {
  const read: { box: Box | null } = { box: null };
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box, 'element should be laid out').not.toBeNull();
    assert(box!);
    read.box = box;
  }).toPass({ timeout: 5_000 });
  if (!read.box) throw new Error('readBox: no bounding box after retries');
  return read.box;
}

async function openRoom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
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

/** Test ids of the three artifact sections, in the order the DOM presents them. */
async function sectionOrder(page: Page): Promise<string[]> {
  return page.getByTestId('prompt-record-dialog').evaluate((dialog) => {
    const wanted = ['prompt-record-system', 'prompt-record-delivery', 'prompt-record-template'];
    return Array.from(dialog.querySelectorAll('[data-testid]'))
      .map((node) => node.getAttribute('data-testid') ?? '')
      .filter((id) => wanted.includes(id));
  });
}

test.describe('Prompt record', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe('clipboard', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

    test(
      'a delivered user row opens the record, copies the exact text, and returns focus',
      { tag: [TAG_MAIN] },
      async ({ authenticatedPage: page }) => {
        test.setTimeout(120_000);
        const seeded = await seed(page);
        await seedRecord(seeded, seeded.userMessageId);
        await openRoom(page, seeded.chatroomId);

        const row = page.locator(`[data-message-id="${seeded.userMessageId}"]`);
        await expect(row.getByTestId('view-system-prompt')).toBeVisible();
        const heightBefore = (await readBox(row)).height;

        await row.getByTestId('view-system-prompt').click();
        await expect(page.getByTestId('prompt-record-dialog')).toBeVisible();
        await expect(page.getByTestId('prompt-record-system')).toBeVisible();
        // Desktop keeps the stacked reader: all three sections, no switcher.
        await expect(page.getByTestId('prompt-record-switcher')).toBeHidden();
        expect(await sectionOrder(page)).toEqual([
          'prompt-record-system',
          'prompt-record-delivery',
          'prompt-record-template',
        ]);
        expect(await page.getByTestId('prompt-record-system-text').textContent()).toBe(SYSTEM_TEXT);

        await page
          .getByTestId('prompt-record-system')
          .getByRole('button', { name: 'Copy system prompt' })
          .click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe(SYSTEM_TEXT);

        await page.keyboard.press('Escape');
        await expect(page.getByTestId('prompt-record-dialog')).toHaveCount(0);
        await expect(row.getByTestId('view-system-prompt')).toBeFocused();
        expect((await readBox(row)).height).toBe(heightBefore);
      }
    );
  });

  test('a handoff row opens the record above the details dialog and returns focus through both layers', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seed(page);
    await seedRecord(seeded, seeded.handoffMessageId);
    await openRoom(page, seeded.chatroomId);

    const row = page.locator(`[data-message-id="${seeded.handoffMessageId}"]`);
    await row.getByTestId('timeline-handoff-trigger').click();
    await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();
    await expect(
      page.getByTestId('timeline-handoff-prompt-record').getByTestId('view-system-prompt')
    ).toBeVisible();

    await page
      .getByTestId('timeline-handoff-prompt-record')
      .getByTestId('view-system-prompt')
      .click();
    await expect(page.getByTestId('prompt-record-dialog')).toBeVisible();
    await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();

    const zIndex = await page
      .getByTestId('prompt-record-dialog')
      .evaluate((el) => getComputedStyle(el).zIndex);
    expect(zIndex).toBe('100');

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('prompt-record-dialog')).toHaveCount(0);
    await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();
    await expect(
      page.getByTestId('timeline-handoff-prompt-record').getByTestId('view-system-prompt')
    ).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('timeline-handoff-dialog')).toHaveCount(0);
    await expect(row.getByTestId('timeline-handoff-trigger')).toBeFocused();
  });

  test('a delivery-only seed shows Not captured with no text', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const seeded = await seed(page);
    await seedRecord(seeded, seeded.userMessageId, 'delivery_only');
    await openRoom(page, seeded.chatroomId);

    const row = page.locator(`[data-message-id="${seeded.userMessageId}"]`);
    await row.getByTestId('view-system-prompt').click();

    const state = page.getByTestId('prompt-record-state');
    await expect(state).toHaveAttribute('data-state', 'not_captured');
    await expect(state).toContainText('Not captured');
    await expect(page.getByTestId('prompt-record-system')).toHaveCount(0);
    await expect(page.getByTestId('prompt-record-dialog').locator('pre')).toHaveCount(0);
  });

  test('rows that were never delivered never show the control', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const undelivered = await seed(page);
    await openRoom(page, undelivered.chatroomId);

    await expect(page.locator(`[data-message-id="${undelivered.userMessageId}"]`)).toBeVisible();
    await expect(page.getByTestId('view-system-prompt')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId('view-system-prompt')).toHaveCount(0);

    const client = undelivered.client;
    const chatroomId = await client.mutation(api.chatrooms.create, {
      sessionId: undelivered.sessionId,
      teamStructureId: 'trio@1',
    });
    // Answer the Trio migration prompt so the existing setup-dialog flow is unchanged.
    await client.mutation(api.chatrooms.dismissTrioMigrationPrompt, {
      sessionId: undelivered.sessionId,
      chatroomId,
    });
    const userMessageId = (await client.mutation(api.messages.sendMessage, {
      sessionId: undelivered.sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Second room prompt.',
      type: 'message',
    })) as Id<'chatroom_messages'>;
    const handoff = await client.mutation(api.messages.handoff, {
      sessionId: undelivered.sessionId,
      chatroomId,
      senderRole: 'coordinator',
      targetRole: 'product-manager',
      content: '## Summary\nSecond room handoff.',
    });
    expect(handoff.success, JSON.stringify(handoff.error)).toBe(true);
    await seedRecord(
      { ...undelivered, chatroomId, userMessageId, handoffMessageId: handoff.messageId! },
      userMessageId
    );
    await openRoom(page, chatroomId);

    await expect(page.getByTestId('view-system-prompt')).toHaveCount(1);
    await page.getByTestId('timeline-handoff-trigger').first().click();
    await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId('timeline-handoff-prompt-record')).toHaveCount(0);
  });

  test.describe('mobile', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      permissions: ['clipboard-read', 'clipboard-write'],
    });

    test('is a full-bleed sheet showing one artifact at a time', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      const longText = Array.from(
        { length: 200 },
        (_, index) => `line ${index + 1} of the captured system prompt`
      ).join('\n');
      const seeded = await seed(page);
      await seeded.client.mutation(api.e2e.seedPromptRecord, {
        sessionId: seeded.sessionId,
        chatroomId: seeded.chatroomId,
        messageId: seeded.userMessageId,
        scenario: 'record',
        systemText: longText,
        deliveryText: DELIVERY_TEXT,
      });
      await openRoom(page, seeded.chatroomId);

      const row = page.locator(`[data-message-id="${seeded.userMessageId}"]`);
      await row.getByTestId('view-system-prompt').click();

      const dialog = page.getByTestId('prompt-record-dialog');
      await expect(dialog).toBeVisible();

      // Flush with the viewport: no card inset, no backdrop gap.
      await readBox(dialog, (box) => {
        expect(box.x).toBeLessThanOrEqual(1);
        expect(box.y).toBeLessThanOrEqual(1);
        expect(box.width).toBeGreaterThanOrEqual(389);
        expect(box.height).toBeGreaterThanOrEqual(843);
      });

      // One artifact at a time; the switcher is the only way to reach the others.
      const switcher = page.getByTestId('prompt-record-switcher');
      await expect(switcher).toBeVisible();
      await expect(page.getByTestId('prompt-record-system')).toBeVisible();
      await expect(page.getByTestId('prompt-record-delivery')).toBeHidden();
      await expect(page.getByTestId('prompt-record-template')).toBeHidden();

      // The body is the only scroll container.
      const body = page.getByTestId('prompt-record-body');
      await expect.poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await body.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);

      // Sticky: the switcher pins under the header and the section header stays in view.
      const header = await readBox(page.getByTestId('prompt-record-header'));
      const pinned = await readBox(switcher);
      expect(pinned.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
      expect(pinned.y).toBeLessThanOrEqual(header.y + header.height + 4);
      await expect(
        page.getByTestId('prompt-record-system').getByRole('heading', { name: 'System prompt' })
      ).toBeInViewport();

      // Switching shows the chosen artifact, resets the pane to its top, keeps the header.
      await page.getByRole('button', { name: 'Task delivery prompt' }).click();
      await expect(page.getByTestId('prompt-record-delivery')).toBeVisible();
      await expect(page.getByTestId('prompt-record-system')).toBeHidden();
      await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
      await expect(page.getByTestId('prompt-record-header')).toBeVisible();

      // Copy still copies exactly the captured string.
      await page
        .getByTestId('prompt-record-delivery')
        .getByRole('button', { name: 'Copy delivery prompt' })
        .click();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(DELIVERY_TEXT);
    });

    test('opens full-bleed from the handoff dialog and returns focus to its control', async ({
      authenticatedPage: page,
    }) => {
      test.setTimeout(120_000);
      const seeded = await seed(page);
      await seedRecord(seeded, seeded.handoffMessageId);
      await openRoom(page, seeded.chatroomId);

      const row = page.locator(`[data-message-id="${seeded.handoffMessageId}"]`);
      await row.getByTestId('timeline-handoff-trigger').click();
      await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();

      const control = page
        .getByTestId('timeline-handoff-prompt-record')
        .getByTestId('view-system-prompt');
      await expect(control).toBeVisible();
      await control.click();

      const dialog = page.getByTestId('prompt-record-dialog');
      await expect(dialog).toBeVisible();
      await readBox(dialog, (box) => {
        expect(box.x).toBeLessThanOrEqual(1);
        expect(box.y).toBeLessThanOrEqual(1);
        expect(box.width).toBeGreaterThanOrEqual(389);
        expect(box.height).toBeGreaterThanOrEqual(843);
      });
      await expect(page.getByTestId('prompt-record-switcher')).toBeVisible();

      await page.getByTestId('prompt-record-close').click();
      await expect(dialog).toHaveCount(0);
      await expect(control).toBeFocused();
      await expect(page.getByTestId('timeline-handoff-dialog')).toBeVisible();
    });
  });
});
