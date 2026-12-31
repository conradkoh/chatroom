import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { EPHEMERAL_START_STEPS } from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom } from '../../support/chatroom-seed';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM } from '../../support/tags';

/**
 * Run in Chatroom from an open backlog item.
 *
 * The picker lists only runnable ephemeral children. Its primary action starts
 * a new ephemeral chatroom through the three-step host-only setup; an existing
 * child requires explicit selection.
 */

const ITEM_CONTENT = 'Run this item in a chatroom';

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 1000 },
] as const;

async function createNamedChatroom(page: Page, name: string) {
  const room = await createChatroom(page);
  await room.client.mutation(api.chatrooms.rename, {
    sessionId: room.sessionId,
    chatroomId: room.chatroomId,
    name,
  });
  return room;
}

/** The mobile sidebar starts closed; the title menu opens it. */
async function openAgentSidebar(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  await page.getByRole('button', { name: /Open menu/ }).click();
  await page.getByText('Show Agent Sidebar', { exact: true }).click();
  await expect(page.getByTestId('agent-sidebar')).toBeVisible();
}

/** Opens the backlog item detail from the Work Queue sidebar. */
async function openBacklogItem(page: Page, isMobile: boolean): Promise<void> {
  await openAgentSidebar(page, isMobile);
  const item = page.getByRole('button', { name: new RegExp(ITEM_CONTENT) }).first();
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await expect(page.getByRole('heading', { name: 'Backlog Item' })).toBeVisible();
}

async function openPicker(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByTestId('backlog-run-in-chatroom').click();
  await expect(
    page.getByText('Run this item in a new ephemeral chatroom or an existing one.')
  ).toBeVisible();
}

function composerTextarea(page: Page) {
  return page.locator('[data-main-chat-composer] textarea');
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false
  );
}

/**
 * Make `chatrooms.listEphemeralChildren` fail while the page stays loaded.
 *
 * The patch replaces the subscribe arguments, so the backend rejects the query
 * with an argument validation error. The sidebar child list hides a failed read,
 * so the picker is the only surface that shows the error.
 */
async function forceListChildrenQueryFailure(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const LIST_CHILDREN_PATH = 'listEphemeralChildren';

    interface QuerySetModification {
      type?: string;
      udfPath?: string;
      args?: unknown;
    }

    interface ClientMessage {
      type?: string;
      modifications?: QuerySetModification[];
    }

    /** Returns the message with invalid child-list arguments, or null to keep it as is. */
    function failChildListSubscribes(
      data: string | ArrayBufferLike | Blob | ArrayBufferView
    ): string | null {
      if (typeof data !== 'string') return null;
      let message: ClientMessage;
      try {
        message = JSON.parse(data) as ClientMessage;
      } catch {
        return null;
      }
      if (message.type !== 'ModifyQuerySet' || !Array.isArray(message.modifications)) return null;
      let failed = false;
      const modifications = message.modifications.map((modification) => {
        if (modification.type !== 'Add') return modification;
        if (!modification.udfPath?.includes(LIST_CHILDREN_PATH)) return modification;
        failed = true;
        return { ...modification, args: [{}] };
      });
      return failed ? JSON.stringify({ ...message, modifications }) : null;
    }

    const originalSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function send(
      data: string | ArrayBufferLike | Blob | ArrayBufferView
    ) {
      originalSend.call(this, failChildListSubscribes(data) ?? data);
    };
  });
}

interface MeasuredBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The rendered box of one locator, in rounded CSS pixels. */
async function measureBox(locator: Locator): Promise<MeasuredBox> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return {
    x: Math.round(box!.x),
    y: Math.round(box!.y),
    width: Math.round(box!.width),
    height: Math.round(box!.height),
  };
}

/** The picker fills the screen below 640 px; a wider viewport centers a 672x700 dialog. */
async function expectPickerDialogBox(
  dialog: Locator,
  viewport: (typeof VIEWPORTS)[number]
): Promise<MeasuredBox> {
  const isMobile = viewport.width < 640;
  const box = await measureBox(dialog);
  expect(box).toEqual({
    x: isMobile ? 0 : 384,
    y: isMobile ? 0 : 150,
    width: isMobile ? viewport.width : 672,
    height: isMobile ? viewport.height : 700,
  });
  return box;
}

async function reportSucceededSteps(
  client: ConvexHttpClient,
  sessionId: SessionId,
  requestId: Id<'chatroom_ephemeralStartRequests'>
): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await client.mutation(api.ephemeralStarts.reportStep, {
      sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
}

async function finishSetup(
  client: ConvexHttpClient,
  sessionId: SessionId,
  targetHostId: string,
  childId: Id<'chatroom_rooms'>
): Promise<void> {
  const claimed = await client.mutation(api.ephemeralStarts.claimNext, {
    sessionId,
    hostId: targetHostId,
    hostName: 'e2e-run-host',
  });
  expect(claimed?.requestId).toBeTruthy();
  await reportSucceededSteps(client, sessionId, claimed!.requestId);
  await client.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
    sessionId,
    chatroomId: childId,
    workingDir: `/tmp/e2e-run-${childId}`,
  });
  await client.mutation(api.ephemeralStarts.complete, {
    sessionId,
    requestId: claimed!.requestId,
    status: 'ready',
  });
}

test.describe('run in chatroom', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 120_000 });

  test('runs the primary new-chatroom action and scopes the picker to ephemeral targets', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const sourceName = `Run source ${viewport.name}`;
        const {
          client,
          sessionId,
          chatroomId: parentChatroomId,
        } = await createNamedChatroom(page, sourceName);
        const isMobile = viewport.width < 640;
        await client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
          sessionId,
          parentChatroomId,
          eligibility: 'eligible',
        });
        await client.mutation(api.backlog.createBacklogItem, {
          sessionId,
          chatroomId: parentChatroomId,
          content: ITEM_CONTENT,
          createdBy: 'user',
        });
        const eligibility = await client.query(api.chatrooms.getEphemeralEligibility, {
          sessionId,
          parentChatroomId,
        });
        expect(eligibility.eligible).toBe(true);
        expect(eligibility.targetHostId).toBeTruthy();

        await openChatroom(page, parentChatroomId);
        await openBacklogItem(page, isMobile);
        await openPicker(page);

        const dialog = page.getByRole('dialog').filter({
          has: page.getByText('Run this item in a new ephemeral chatroom or an existing one.'),
        });
        const dialogBox = await expectPickerDialogBox(dialog, viewport);

        // The primary action is inset 16 px and keeps a 64 px minimum height.
        const primaryBox = await measureBox(dialog.getByTestId('run-create-ephemeral'));
        const insetLeft = primaryBox.x - dialogBox.x;
        const insetRight = dialogBox.x + dialogBox.width - (primaryBox.x + primaryBox.width);
        expect(insetLeft).toBe(insetRight);
        expect(insetLeft).toBeGreaterThanOrEqual(16);
        expect(primaryBox.height).toBeGreaterThanOrEqual(64);

        // The footer keeps an 84 px minimum height.
        const footerBox = await measureBox(dialog.getByTestId('run-picker-footer'));
        expect(footerBox.height).toBeGreaterThanOrEqual(84);

        // Only ephemeral children are targets: the main chatroom has no row or tag.
        await expect(dialog.getByRole('radio', { name: new RegExp(sourceName) })).toHaveCount(0);
        await expect(dialog.getByTestId('run-current-tag')).toHaveCount(0);
        await expect(dialog.getByTestId('run-target-ephemeral')).toHaveCount(0);
        await expect(dialog.getByRole('radio')).toHaveCount(0);
        await expect(dialog.getByTestId('run-picker-empty')).toContainText(
          'No existing ephemeral chatrooms'
        );
        await expect(dialog.getByTestId('run-create-ephemeral')).toBeVisible();
        await expect(dialog.getByTestId('run-create-ephemeral')).toBeEnabled();
        await expect(dialog.getByTestId('run-confirm')).toBeDisabled();
        await expectNoHorizontalScroll(page);

        await page.getByTestId('run-create-ephemeral').click();
        await expect(
          page.getByRole('heading', { name: 'Setting up a new chatroom' })
        ).toBeVisible();
        await expect(page.getByTestId(/^run-step-/)).toHaveCount(3);

        // The UI does not claim progress: every step starts pending.
        for (const step of ['claim-host', 'copy-workspace', 'register-workspace']) {
          await expect(page.getByTestId(`run-step-${step}`)).toHaveAttribute(
            'data-state',
            'pending'
          );
        }

        const children = await client.query(api.chatrooms.listEphemeralChildren, {
          sessionId,
          parentChatroomId,
        });
        expect(children).toHaveLength(1);
        const childId = children[0].chatroomId;

        if (!isMobile) {
          const claimed = await client.mutation(api.ephemeralStarts.claimNext, {
            sessionId,
            hostId: eligibility.targetHostId as string,
            hostName: 'e2e-run-host',
          });
          expect(claimed?.requestId).toBeTruthy();

          await client.mutation(api.ephemeralStarts.complete, {
            sessionId,
            requestId: claimed!.requestId,
            status: 'failed',
            errorCategory: 'workspace-copy-failed',
          });

          const failure = page.getByTestId('run-setup-failure');
          await expect(failure).toHaveAttribute('data-category', 'workspace-copy-failed');
          await expect(failure).toContainText(
            'The workspace could not be copied on the host. Try again.'
          );
          await expect(page.getByTestId('run-failed-step')).toHaveCount(0);
          await expect(page.getByTestId('run-retry')).toBeVisible();
          await expect(page.getByTestId('run-retry')).toBeEnabled();

          await page.getByTestId('run-retry').click();
          await expect(page.getByTestId('run-setup-failure')).toHaveCount(0);
          await expect(page.getByTestId(/^run-step-/)).toHaveCount(3);

          // Retry reuses the child; it never creates a second one.
          const afterRetry = await client.query(api.chatrooms.listEphemeralChildren, {
            sessionId,
            parentChatroomId,
          });
          expect(afterRetry.map((child) => child.chatroomId)).toEqual([childId]);
        }

        // Closing during setup is immediate: one click closes the dialog with no warning.
        await page.getByLabel('Close').click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await expect(page.getByRole('heading', { name: 'Setting up a new chatroom' })).toHaveCount(
          0
        );
        await expect(page).toHaveURL(new RegExp(`[?&]id=${parentChatroomId}`));

        // Finish the setup on the host. The child still runs the item.
        await finishSetup(client, sessionId, eligibility.targetHostId as string, childId);
        await expect(page).toHaveURL(new RegExp(`[?&]id=${parentChatroomId}`));

        await openChatroom(page, childId);
        await expect(page.getByTestId('timeline-user-message')).toHaveCount(1);
        await expect(page.getByTestId('timeline-user-message')).toContainText(
          'Raise a PR for the attached backlog item'
        );
        await expect(
          page.getByTestId('timeline-user-message').getByLabel('View attached backlog item')
        ).toHaveCount(1);
        await expect(composerTextarea(page)).toHaveValue('');
        await expectNoHorizontalScroll(page);
      });
    }
  });

  test('lists runnable ephemeral children and runs an existing ready child', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const {
          client,
          sessionId,
          chatroomId: parentChatroomId,
        } = await createNamedChatroom(page, `Child target parent ${viewport.name}`);
        const isMobile = viewport.width < 640;
        const seeded = await client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
          sessionId,
          parentChatroomId,
          children: [
            { phase: 'ready', name: 'Ready child' },
            { phase: 'preparing', name: 'Preparing child' },
            { phase: 'failed', name: 'Failed child' },
            { phase: 'ready', name: 'Archived child', archived: true },
          ],
        });
        const [readyChildId] = seeded.childChatroomIds;
        await client.mutation(api.backlog.createBacklogItem, {
          sessionId,
          chatroomId: parentChatroomId,
          content: ITEM_CONTENT,
          createdBy: 'user',
        });

        await openChatroom(page, parentChatroomId);
        await openBacklogItem(page, isMobile);
        await openPicker(page);

        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('radio', { name: /Failed child/ })).toHaveCount(0);
        await expect(dialog.getByRole('radio', { name: /Archived child/ })).toHaveCount(0);
        await expect(dialog.getByTestId('run-target-ephemeral')).toHaveCount(2);
        await expect(dialog.getByText('Ready', { exact: true })).toBeVisible();
        await expect(dialog.getByText('Preparing', { exact: true })).toBeVisible();
        await expect(dialog.getByTestId('run-picker-hidden')).toHaveText(
          'Failed, deleting, and completed ephemeral chatrooms are not listed.'
        );
        await expect(dialog.getByTestId('run-current-tag')).toHaveCount(0);
        await expect(dialog.getByText('Current', { exact: true })).toHaveCount(0);
        await expect(dialog.getByRole('radio')).toHaveCount(2);
        for (const radio of await dialog.getByRole('radio').all()) {
          await expect(radio).not.toBeChecked();
        }
        await expect(dialog.getByTestId('run-confirm')).toBeDisabled();
        await expectNoHorizontalScroll(page);

        // The populated list keeps the same minimum heights.
        expect(
          (await measureBox(dialog.getByTestId('run-create-ephemeral'))).height
        ).toBeGreaterThanOrEqual(64);
        expect(
          (await measureBox(dialog.getByTestId('run-picker-footer'))).height
        ).toBeGreaterThanOrEqual(84);

        // Select the ready child and confirm: the backend sends at once.
        await dialog.locator('label', { hasText: 'Ready child' }).click();
        await expect(dialog.getByRole('radio', { name: /Ready child.*Ready/ })).toBeChecked();
        await expect(dialog.getByTestId('run-target-note')).toHaveText(
          'Sends this item to the selected chatroom immediately.'
        );
        await expect(dialog.getByTestId('run-confirm')).toBeEnabled();
        await dialog.getByTestId('run-confirm').click();

        await expect(page).toHaveURL(new RegExp(`id=${readyChildId}`));
        await dismissSetupChecklistIfShown(page);
        await expect(page.getByTestId('timeline-user-message')).toHaveCount(1);
        await expect(page.getByTestId('timeline-user-message')).toContainText(
          'Raise a PR for the attached backlog item'
        );
        await expect(
          page.getByTestId('timeline-user-message').getByLabel('View attached backlog item')
        ).toHaveCount(1);
        await expectNoHorizontalScroll(page);
      });
    }
  });

  test('shows the list-error state without horizontal scroll when the child list read fails', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const {
          client,
          sessionId,
          chatroomId: parentChatroomId,
        } = await createNamedChatroom(page, `List error parent ${viewport.name}`);
        const isMobile = viewport.width < 640;
        await client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
          sessionId,
          parentChatroomId,
          eligibility: 'eligible',
        });
        await client.mutation(api.backlog.createBacklogItem, {
          sessionId,
          chatroomId: parentChatroomId,
          content: ITEM_CONTENT,
          createdBy: 'user',
        });
        await forceListChildrenQueryFailure(page);

        await openChatroom(page, parentChatroomId);
        await openBacklogItem(page, isMobile);
        await openPicker(page);

        const dialog = page.getByRole('dialog').filter({
          has: page.getByText('Run this item in a new ephemeral chatroom or an existing one.'),
        });
        const error = dialog.getByTestId('run-picker-error');
        await expect(error).toBeVisible();
        await expect(error.getByRole('alert')).toContainText(
          'Could not load existing ephemeral chatrooms'
        );
        await expect(error.getByRole('alert')).toContainText(
          'Check your connection and try again.'
        );
        await expect(error.getByRole('button', { name: 'Try again' })).toBeVisible();
        await expect(dialog.getByTestId('run-picker-empty')).toHaveCount(0);
        await expect(dialog.getByTestId('run-picker-hidden')).toHaveCount(0);
        await expect(dialog.getByRole('radio')).toHaveCount(0);

        // A connected host keeps the primary action usable; no child is selectable.
        await expect(dialog.getByTestId('run-create-ephemeral')).toBeEnabled();
        await expect(dialog.getByTestId('run-create-reason')).toHaveText(
          'Starts a new ephemeral chatroom and runs this item there.'
        );
        await expect(dialog.getByTestId('run-confirm')).toBeDisabled();
        await expect(dialog.getByTestId('run-target-note')).toHaveCount(0);

        // The error state keeps the dialog geometry and the minimum heights.
        await expectPickerDialogBox(dialog, viewport);
        expect(
          (await measureBox(dialog.getByTestId('run-create-ephemeral'))).height
        ).toBeGreaterThanOrEqual(64);
        expect(
          (await measureBox(dialog.getByTestId('run-picker-footer'))).height
        ).toBeGreaterThanOrEqual(84);
        await expectNoHorizontalScroll(page);
      });
    }
  });
});
