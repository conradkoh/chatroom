import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId } from '../../support/wizard-seed';

/**
 * Archive from the chatroom header dropdown menu. The main-room dialog reads
 * lifecycle impacts, keeps Cancel/Escape side-effect free, completes archive,
 * returns focus to the header trigger, and drops the menu item once archived.
 * One ephemeral-child run proves the child variant title and skips impacts.
 */

const VIEWPORTS = [
  { name: 'small', width: 360, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

interface SeededRoom {
  client: ConvexHttpClient;
  sessionId: SessionId;
  parentChatroomId: Id<'chatroom_rooms'>;
}

async function seedParentRoom(page: Page): Promise<SeededRoom> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const parentChatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  return { client, sessionId, parentChatroomId };
}

function headerTrigger(page: Page): Locator {
  return page.getByRole('button', { name: /Chatroom:.*Open menu/i });
}

async function openRoom(page: Page, chatroomId: string): Promise<void> {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  await dismissSetupChecklistIfShown(page);
}

async function openHeaderMenu(page: Page): Promise<void> {
  const trigger = headerTrigger(page);
  await expect(trigger).toBeVisible({ timeout: 15_000 });
  await trigger.click();
  await expect(page.getByRole('menu')).toBeVisible({ timeout: 15_000 });
}

async function menuItemLabels(page: Page): Promise<string[]> {
  const labels = await page.getByRole('menuitem').allTextContents();
  return labels.map((label) => label.trim());
}

/** Base UI menus and dialogs zoom in on open. Wait for the transform to settle before measuring. */
async function waitForSettled(locator: Locator): Promise<void> {
  await locator.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished.catch(() => undefined))
    );
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`chatroom header archive (${viewport.name})`, { tag: [TAG_DOWNSTREAM] }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test.describe.configure({ timeout: 120_000 });

    test('cancels and confirms archive from the header menu', async ({
      authenticatedPage: page,
    }) => {
      const room = await seedParentRoom(page);
      await openRoom(page, room.parentChatroomId);
      const trigger = headerTrigger(page);

      await openHeaderMenu(page);
      const labels = await menuItemLabels(page);
      expect(labels.indexOf('Archive Chat')).toBe(labels.indexOf('Settings') + 1);
      const archiveItem = page.getByRole('menuitem', { name: 'Archive Chat' });
      await expect(archiveItem).toHaveClass(/text-chatroom-status-error/);
      await expect(archiveItem).toBeEnabled();

      if (viewport.width === 360) {
        const menu = page.getByRole('menu');
        await waitForSettled(menu);
        const box = await menu.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(360);
        expect(box!.y + box!.height).toBeLessThanOrEqual(640);
        expect(box!.width).toBeGreaterThanOrEqual(160);
        expect(box!.width).toBeLessThanOrEqual(328);
      }

      // Cancel closes without archiving and returns focus to the header trigger.
      await archiveItem.click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Archive this chat?')).toBeVisible();

      if (viewport.width === 360) {
        await waitForSettled(dialog);
        const dialogBox = await dialog.boundingBox();
        expect(dialogBox).not.toBeNull();
        expect(Math.round(dialogBox!.x)).toBe(20);
        expect(Math.round(dialogBox!.width)).toBe(320);
        expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
        expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(640);

        const archiveBox = await dialog
          .getByRole('button', { name: 'Archive', exact: true })
          .boundingBox();
        const cancelBox = await dialog.getByRole('button', { name: 'Cancel' }).boundingBox();
        expect(archiveBox).not.toBeNull();
        expect(cancelBox).not.toBeNull();
        expect(archiveBox!.y + archiveBox!.height).toBeLessThanOrEqual(cancelBox!.y);
        // The 320px dialog has a 2px border and p-6 (24px) per side: 320 - 4 - 48 = 268px.
        expect(Math.round(archiveBox!.width)).toBe(268);
        expect(Math.round(cancelBox!.width)).toBe(268);
        expect(Math.round(archiveBox!.height)).toBe(36);
        expect(Math.round(cancelBox!.height)).toBe(36);
      }

      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(page.getByLabel('Archived')).toHaveCount(0);

      // Confirm archives, closes, restores focus, and drops the menu item.
      await openHeaderMenu(page);
      await page.getByRole('menuitem', { name: 'Archive Chat' }).click();
      await expect(dialog).toBeVisible();
      const archiveButton = dialog.getByRole('button', { name: 'Archive', exact: true });
      await expect(archiveButton).toBeEnabled();

      if (viewport.width === 1440) {
        await waitForSettled(dialog);
        const dialogBox = await dialog.boundingBox();
        const archiveBox = await archiveButton.boundingBox();
        const cancelBox = await dialog.getByRole('button', { name: 'Cancel' }).boundingBox();
        expect(dialogBox).not.toBeNull();
        expect(archiveBox).not.toBeNull();
        expect(cancelBox).not.toBeNull();
        expect(Math.round(dialogBox!.width)).toBe(512);
        expect(Math.abs(archiveBox!.y - cancelBox!.y)).toBeLessThanOrEqual(1);
        expect(archiveBox!.width).toBeGreaterThanOrEqual(120);
        expect(archiveBox!.x).toBeGreaterThanOrEqual(cancelBox!.x + cancelBox!.width);
        // The footer row is right-aligned: both actions sit in the right half of the dialog.
        expect(cancelBox!.x).toBeGreaterThan(dialogBox!.x + dialogBox!.width / 2);
      }

      await archiveButton.click();
      await expect(dialog).toHaveCount(0, { timeout: 15_000 });
      await expect(trigger).toBeFocused();

      const archivedDot = page.getByLabel('Archived');
      await expect(archivedDot).toBeVisible({ timeout: 15_000 });
      await expect(archivedDot).toHaveClass(/bg-chatroom-text-muted/);
      await expect(archivedDot).toHaveClass(/opacity-40/);

      await openHeaderMenu(page);
      const reopenedLabels = await menuItemLabels(page);
      expect(reopenedLabels).toContain('Settings');
      expect(reopenedLabels).not.toContain('Archive Chat');
      await expect(page.getByRole('menuitem', { name: 'Archive Chat' })).toHaveCount(0);
      for (const item of await page.getByRole('menuitem').all()) {
        await expect(item).toBeEnabled();
      }
    });
  });
}

test.describe('chatroom header archive (ephemeral child)', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.describe.configure({ timeout: 120_000 });

  test('opens the ephemeral-child dialog and keeps Archive Chat after cancel', async ({
    authenticatedPage: page,
  }) => {
    const room = await seedParentRoom(page);
    const { childChatroomIds } = await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId: room.sessionId,
      parentChatroomId: room.parentChatroomId,
      eligibility: 'eligible',
      children: [{ phase: 'ready', name: 'Header archive child' }],
    });
    const childId = childChatroomIds[0]!;

    await openRoom(page, childId);
    const trigger = headerTrigger(page);
    await openHeaderMenu(page);

    await page.getByRole('menuitem', { name: 'Archive Chat' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Archive this ephemeral chatroom?')).toBeVisible();
    await expect(dialog.getByText('The following applies to this chatroom:')).toBeVisible();

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await openHeaderMenu(page);
    await expect(page.getByRole('menuitem', { name: 'Archive Chat' })).toBeVisible();
  });
});
