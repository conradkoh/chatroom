import type { Locator } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom } from '../../support/chatroom-seed';
import {
  BRANCH_NAMES,
  CHILD_NAMES,
  CHILD_PHASES,
  HEADER_PHASES,
  LONG_BRANCH,
  RECOVERY_NAMES,
  VIEWPORTS,
  branchRow,
  closePalette,
  delayNextRetrySetup,
  enableNextRetryCleanupFailure,
  enableNextRetrySetupDelay,
  expectCompletedHidden,
  expectListingRowsAttached,
  expectNoHorizontalScroll,
  expectOptionHeight,
  expectReadyControls,
  expectRowActionsInside,
  expectSquareBox,
  expectVerticalSetupHeader,
  forceNextRetryCleanupFailure,
  openPalette,
  openSheet,
  paletteModifier,
  seedAllPhases,
  seedBranchChildren,
  seedChildPages,
  seedEligibility,
  seedRecoveryScenario,
  seedSingleReadyChild,
  seedWarning,
  waitForAppListingReady,
} from '../../support/ephemeral-chatroom-surfaces';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

/**
 * The ephemeral chatroom surfaces, proved without a workspace host.
 *
 * The gated `e2e.seedEphemeralChatroomSurfaces` mutation owns the parent
 * workspace, the workspace host presence and every child phase,
 * so these specs read the same queries the product reads. A real palette click
 * still creates one child through `chatrooms.createEphemeralChatroom`.
 */

test.describe('ephemeral chatroom palette', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 120_000 });

  for (const viewport of VIEWPORTS) {
    test(`shows the row after New Chatroom, disabled with its reason, then enabled at ${viewport.name}`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      // The palette keeps a per-browser "Recent" group; clear it so the row order is stable.
      await page.evaluate(() => localStorage.removeItem('chatroom:command-usage'));
      const room = await createChatroom(page);
      await seedEligibility(room, 'host-offline');
      await openChatroom(page, room.chatroomId);

      await openPalette(page);

      const labels = await page
        .getByRole('option')
        .evaluateAll((options) => options.map((option) => option.textContent ?? ''));
      const newChatroomIndex = labels.findIndex((label) => label.includes('New Chatroom'));
      const ephemeralIndex = labels.findIndex((label) => label.includes('New Ephemeral Chatroom'));
      expect(newChatroomIndex).toBeGreaterThanOrEqual(0);
      expect(ephemeralIndex).toBe(newChatroomIndex + 1);

      const disabledRow = page.getByRole('option', { name: /New Ephemeral Chatroom/i });
      await expect(disabledRow).toHaveAttribute('aria-disabled', 'true');
      await expect(disabledRow).toContainText('The workspace host is offline.');

      // Arrow keys skip the disabled row, so the next selection is not it.
      await page.keyboard.press('ArrowDown');
      await expect(disabledRow).not.toHaveAttribute('data-selected', 'true');

      await closePalette(page);
      await expectNoHorizontalScroll(page);

      // A live host makes the same row enabled with no reason line.
      await seedEligibility(room, 'eligible');
      await openPalette(page);
      const enabledRow = page.getByRole('option', { name: /New Ephemeral Chatroom/i });
      await expect(enabledRow).not.toHaveAttribute('aria-disabled', 'true');
      await expect(enabledRow).not.toContainText('The workspace host is offline.');

      await enabledRow.click();
      await expect(page.getByPlaceholder('Type a command...')).toBeHidden();
      // The palette row opens the New Ephemeral Chatroom dialog; an empty first message is allowed.
      await expect(page.getByRole('button', { name: 'Create Chatroom' })).toBeVisible();
      await page.getByRole('button', { name: 'Create Chatroom' }).click();
      // An empty first message closes the dialog and opens the new child chatroom. The
      // parent URL already matches a chatroom route, so poll the id until it changes.
      await expect
        .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
        .not.toBe(room.chatroomId);
      const childId = new URL(page.url()).searchParams.get('id');
      expect(childId).toBeTruthy();
      expect(childId).not.toBe(room.chatroomId);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const setupHeader = page.getByTestId('ephemeral-setup-header');
      await expect(setupHeader).toBeVisible({ timeout: 15_000 });
      await expect(setupHeader).toHaveAttribute('data-phase', 'preparing');
      await expectNoHorizontalScroll(page);
    });
  }

  test('creates a sibling under the main parent from inside a child and opens the new sibling', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        // The palette keeps a per-browser "Recent" group; clear it so the row order is stable.
        await page.evaluate(() => localStorage.removeItem('chatroom:command-usage'));
        const room = await createChatroom(page);
        await seedAllPhases(room);
        const children = await room.client.query(api.chatrooms.listEphemeralChildren, {
          sessionId: room.sessionId,
          parentChatroomId: room.chatroomId,
        });
        const ready = children.find((child) => child.name === CHILD_NAMES.ready);
        expect(ready).toBeDefined();
        const readyId = ready!.chatroomId;

        await page.goto(`/app/chatroom?id=${readyId}`);
        await dismissSetupChecklistIfShown(page);
        await openPalette(page);
        const row = page.getByRole('option', { name: /New Ephemeral Chatroom/i });
        await expect(row).toBeVisible();
        await expect(row).not.toHaveAttribute('aria-disabled', 'true');
        await row.click();

        const submit = page.getByRole('button', { name: 'Create Chatroom' });
        await expect(submit).toBeVisible();
        await submit.click();
        await expect(submit).toBeHidden({ timeout: 15_000 });
        // An empty first message opens the new sibling chatroom.
        await expect
          .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
          .not.toBe(readyId);
        const openedChildId = new URL(page.url()).searchParams.get('id');
        expect(openedChildId).toBeTruthy();
        expect(openedChildId).not.toBe(room.chatroomId);

        let newSiblingId: Id<'chatroom_rooms'> | undefined;
        await expect
          .poll(async () => {
            const siblings = await room.client.query(api.chatrooms.listEphemeralChildren, {
              sessionId: room.sessionId,
              parentChatroomId: room.chatroomId,
            });
            const newSibling = siblings.find(
              (child) => !children.some((existing) => existing.chatroomId === child.chatroomId)
            );
            newSiblingId = newSibling?.chatroomId;
            return siblings.length;
          })
          .toBe(children.length + 1);
        expect(newSiblingId).toBeTruthy();
        expect(newSiblingId).toBe(openedChildId);

        const stored = await room.client.query(api.chatrooms.get, {
          sessionId: room.sessionId,
          chatroomId: newSiblingId!,
        });
        expect(stored).toMatchObject({ type: 'ephemeral', parentChatroomId: room.chatroomId });
        const current = await room.client.query(api.chatrooms.get, {
          sessionId: room.sessionId,
          chatroomId: readyId,
        });
        expect(current).toMatchObject({ type: 'ephemeral', parentChatroomId: room.chatroomId });
        expect(
          await room.client.query(api.chatrooms.listEphemeralChildren, {
            sessionId: room.sessionId,
            parentChatroomId: readyId,
          })
        ).toEqual([]);
      });
    }
  });

  test('opens the new child at once when the prompt is not empty', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const room = await createChatroom(page);
    await seedEligibility(room, 'eligible');
    await openChatroom(page, room.chatroomId);

    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();

    await openPalette(page);
    await page.getByRole('option', { name: /New Ephemeral Chatroom/i }).click();
    await page.getByRole('textbox', { name: 'First message' }).fill('Review the diff');
    await page.getByRole('button', { name: 'Create Chatroom' }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
      .not.toBe(room.chatroomId);
    await expectNoHorizontalScroll(page);
  });
});

test.describe('ephemeral chatroom palette and dialog at 320px', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 320, height: 568 } });
  test.describe.configure({ timeout: 120_000 });

  test('shows the row inside a child, opens the full-screen dialog, and opens the new child route', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedAllPhases(room);
    const children = await room.client.query(api.chatrooms.listEphemeralChildren, {
      sessionId: room.sessionId,
      parentChatroomId: room.chatroomId,
    });
    const ready = children.find((child) => child.name === CHILD_NAMES.ready);
    expect(ready).toBeDefined();
    const readyId = ready!.chatroomId;

    await page.goto(`/app/chatroom?id=${readyId}`);
    await dismissSetupChecklistIfShown(page);
    await openPalette(page);
    const row = page.getByRole('option', { name: /New Ephemeral Chatroom/i });
    await expect(row).toBeVisible();
    await expect(row).not.toHaveAttribute('aria-disabled', 'true');
    await row.click();

    const submit = page.getByRole('button', { name: 'Create Chatroom' });
    await expect(submit).toBeVisible();
    const box = await page.getByRole('dialog').boundingBox();
    expect(box).toMatchObject({ x: 0, y: 0, width: 320, height: 568 });
    await expectNoHorizontalScroll(page);
    await submit.click();
    await expect(submit).toBeHidden({ timeout: 15_000 });
    await expect
      .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
      .not.toBe(readyId);
    const openedChildId = new URL(page.url()).searchParams.get('id');
    expect(openedChildId).toBeTruthy();
    expect(openedChildId).not.toBe(room.chatroomId);
    await expectNoHorizontalScroll(page);
  });

  test('starts an ephemeral chatroom with a prompt from the title menu and switches at once', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedEligibility(room, 'eligible');
    await openChatroom(page, room.chatroomId);

    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box).toMatchObject({ x: 0, y: 0, width: 320, height: 568 });

    await page.getByRole('textbox', { name: 'First message' }).fill('Review the diff');
    await page.getByRole('button', { name: 'Create Chatroom' }).click();

    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
      .not.toBe(room.chatroomId);
    const childId = new URL(page.url()).searchParams.get('id');
    expect(childId).toBeTruthy();
    const setupHeader = page.getByTestId('ephemeral-setup-header');
    await expect(setupHeader).toBeVisible({ timeout: 15_000 });
    await expect(setupHeader).toHaveAttribute('data-phase', 'preparing');
    const stored = await room.client.query(api.chatrooms.get, {
      sessionId: room.sessionId,
      chatroomId: childId as Id<'chatroom_rooms'>,
    });
    expect(stored).toMatchObject({ type: 'ephemeral', parentChatroomId: room.chatroomId });
    await expectNoHorizontalScroll(page);
  });

  test('disables the title menu entry with its reason when the host is offline', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedEligibility(room, 'host-offline');
    await openChatroom(page, room.chatroomId);

    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    const item = page.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
    await expect(item).toHaveAttribute('aria-disabled', 'true');
    await expect(item).toContainText('The workspace host is offline.');
    await item.click({ force: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });
});

test.describe('ephemeral chatroom nested rows', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });
  test.describe.configure({ timeout: 120_000 });

  test('shows live status, controls, menus and completed history', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedAllPhases(room);
    await openChatroom(page, room.chatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(6);
    expect(
      await group
        .getByTestId('ephemeral-child-row')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-phase')))
    ).toEqual(['delete-failed', 'deleting', 'failed', 'ready', 'starting', 'preparing']);

    for (const [phase, word] of [
      ['preparing', 'Preparing'],
      ['starting', 'Starting'],
      ['failed', 'Failed'],
      ['deleting', 'Deleting'],
      ['delete-failed', 'Delete failed'],
    ] as const) {
      const row = group.locator(`[data-phase="${phase}"]`);
      await expect(row.getByTestId('ephemeral-child-state')).toHaveText(word);
    }
    await expect(
      group.locator('[data-phase="starting"]').getByTestId('ephemeral-child-dot')
    ).toHaveClass(/bg-chatroom-status-warning.*animate-chatroom-status-pulse/);
    await expect(page.getByRole('button', { name: 'Delete ephemeral chatroom' })).toHaveCount(0);
    const ready = group.locator('[data-phase="ready"]');
    await expectReadyControls(ready);
    const readyId = (await ready.getAttribute('data-chatroom-id'))!;
    const readyName = ready.getByRole('button', { name: CHILD_NAMES.ready });
    await readyName.focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Mark as Read' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(readyName).toBeFocused();

    for (const phase of ['deleting', 'delete-failed']) {
      const row = group.locator(`[data-phase="${phase}"]`);
      await expect(row.locator('[role="button"]')).toHaveCount(0);
      await expect(row.locator('[tabindex]')).toHaveCount(0);
      await expect(row.locator('[aria-haspopup]')).toHaveCount(0);
      await row.click({ button: 'right' });
      await expect(page.getByRole('menuitem')).toHaveCount(0);
    }

    for (const [phase, word] of [
      ['preparing', 'Preparing'],
      ['starting', 'Starting'],
      ['failed', 'Failed'],
    ] as const) {
      const row = group.locator(`[data-phase="${phase}"]`);
      const childId = (await row.getAttribute('data-chatroom-id'))!;
      const identity = row.getByRole('button', { name: `${CHILD_NAMES[phase]}, ${word}` });
      await expect(identity).toHaveAttribute('tabindex', '0');
      await expect(identity).not.toHaveAttribute('aria-haspopup');
      await identity.focus();
      await page.keyboard.press('Shift+F10');
      await expect(page.getByRole('menuitem', { name: 'Mark as Complete' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(identity).toBeFocused();

      await identity.click();
      await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${childId}`));
      await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await openChatroom(page, room.chatroomId);
      await expect(group).toBeVisible({ timeout: 15_000 });
    }

    // Enter opens a ready room and its history.
    await readyName.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyId}`));
    await dismissSetupChecklistIfShown(page);
    // At 1440px a child chatroom also offers no New Ephemeral Chatroom menu item.
    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await openPalette(page);
    const childRowOption = page.getByRole('option', { name: /New Ephemeral Chatroom/i });
    await expect(childRowOption).toBeVisible();
    await expect(childRowOption).not.toHaveAttribute('aria-disabled', 'true');
    const childOptionLabels = await page
      .getByRole('option')
      .evaluateAll((options) => options.map((option) => option.textContent ?? ''));
    const newChatroomIndex = childOptionLabels.findIndex((label) => label.includes('New Chatroom'));
    const childEphemeralIndex = childOptionLabels.findIndex((label) =>
      label.includes('New Ephemeral Chatroom')
    );
    expect(childEphemeralIndex).toBe(newChatroomIndex + 1);
    await closePalette(page);
    await openChatroom(page, room.chatroomId);

    await room.client.mutation(api.chatrooms.markAsUnread, {
      sessionId: room.sessionId,
      chatroomId: readyId as Id<'chatroom_rooms'>,
    });
    await ready.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mark as Read' }).click();
    await ready.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Mark as Unread' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
    await expect(
      page.getByText('The chatroom leaves the list. Its history stays readable at its direct link.')
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(ready).not.toHaveAttribute('data-completed', 'true');
    await ready.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
    await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
    await expect(page.getByText('Mark this ephemeral chatroom as complete?')).toHaveCount(0);
    const parentRow = group.locator('xpath=preceding-sibling::*[@role="button"][1]');
    await expect(parentRow).toBeFocused();
    await expectCompletedHidden(group, readyId, 5);
    await expect(group.locator('[data-phase="ready"]')).toHaveCount(0);

    // The completed history stays readable at its direct route.
    await page.goto(`/app/chatroom?id=${readyId}`);
    await dismissSetupChecklistIfShown(page);
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyId}`));
    await expect(page.getByRole('button', { name: /Chatroom:.*Open menu/i })).toBeVisible({
      timeout: 15_000,
    });

    // The completed child does not enter the /app Complete tab.
    await page.goto('/app');
    await page.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(page.getByText(CHILD_NAMES.ready, { exact: true })).toHaveCount(0);
    await openChatroom(page, room.chatroomId);

    await group
      .locator('[data-phase="failed"]')
      .getByRole('button', { name: 'Retry setup', exact: true })
      .click();
    await expect(group.locator('[data-phase="preparing"]')).toHaveCount(2, { timeout: 15_000 });
    await group
      .locator('[data-phase="delete-failed"]')
      .getByRole('button', { name: 'Retry delete' })
      .click();
    await expect(group.locator('[data-phase="delete-failed"]')).toHaveCount(0, { timeout: 15_000 });
    await expectNoHorizontalScroll(page);
  });

  test('offers one recovery item for a completed failed cleanup', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId: room.sessionId,
      parentChatroomId: room.chatroomId,
      children: [
        {
          phase: 'ready',
          name: 'Completed child',
          completed: true,
          cleanupState: 'failed',
          deleteError: 'host-offline',
        },
      ],
    });
    await openChatroom(page, room.chatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(0);
    const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
    await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText('Completed child');
    await expect(recovery.getByTestId('ephemeral-cleanup-reason')).toHaveText(
      'The copied workspace was not removed. The host is offline.'
    );
    const retry = recovery.getByRole('button', {
      name: 'Retry workspace cleanup for Completed child',
    });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('group', { name: 'Ephemeral chatrooms' })).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(page.getByRole('group', { name: 'Failed workspace cleanup' })).toHaveCount(0);
  });

  test('shows failed cleanup recovery, rejected retry feedback, and parent focus in the sidebar', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedRecoveryScenario(room);
    await forceNextRetryCleanupFailure(page);
    await openChatroom(page, room.chatroomId);

    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group).toBeVisible({ timeout: 15_000 });
    const rows = group.getByTestId('ephemeral-child-row');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(RECOVERY_NAMES.active);

    const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
    await expect(recovery).toBeVisible();
    await expect(recovery.getByText('Workspace cleanup failed')).toBeVisible();
    await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);
    await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText([
      RECOVERY_NAMES.failedNew,
      RECOVERY_NAMES.failedOld,
    ]);
    await expect(recovery.getByTestId('ephemeral-cleanup-reason').first()).toHaveText(
      'The copied workspace was not removed. The host is offline.'
    );
    const firstRetry = recovery.getByRole('button', {
      name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
    });
    await expect(firstRetry).toBeVisible();
    await expect(
      group.locator(`[data-testid="ephemeral-child-row"]:has-text("${RECOVERY_NAMES.failedNew}")`)
    ).toHaveCount(0);
    await expect(
      group.locator(`[data-testid="ephemeral-child-row"]:has-text("${RECOVERY_NAMES.failedOld}")`)
    ).toHaveCount(0);

    await enableNextRetryCleanupFailure(page);
    await firstRetry.focus();
    await page.keyboard.press('Enter');
    await expect(recovery.getByTestId('ephemeral-cleanup-feedback')).toHaveText(
      'Could not retry the workspace cleanup. Try again.',
      { timeout: 15_000 }
    );
    await expect(recovery.getByRole('alert')).toHaveCount(1);
    await expect(firstRetry).toBeFocused();
    await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);

    await page.keyboard.press('Enter');
    await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText(
      RECOVERY_NAMES.failedOld
    );
    const parentRow = group.locator('xpath=preceding-sibling::*[@role="button"][1]');
    await expect(parentRow).toBeFocused();

    const secondRetry = recovery.getByRole('button', {
      name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedOld}`,
    });
    await secondRetry.focus();
    await page.keyboard.press('Enter');
    await expect(recovery).toHaveCount(0, { timeout: 15_000 });
    await expect(parentRow).toBeFocused();
    await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(1);
    await expectNoHorizontalScroll(page);
  });

  test('hides completed children from the Cmd K switcher and its search', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedRecoveryScenario(room);
    await page.goto('/app');
    await waitForAppListingReady(page);

    await page.keyboard.press(`${paletteModifier()}+K`);
    const dialog = page.getByRole('dialog');
    const search = dialog.getByPlaceholder('Search chatrooms...');
    await expect(search).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByText(RECOVERY_NAMES.active, { exact: true })).toHaveCount(1);
    await expect(dialog.getByText(RECOVERY_NAMES.failedNew, { exact: true })).toHaveCount(0);
    await expect(dialog.getByText(RECOVERY_NAMES.failedOld, { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('group', { name: 'Failed workspace cleanup' })).toHaveCount(0);

    await search.fill(RECOVERY_NAMES.failedNew);
    await expect(dialog.getByRole('option')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('hides the mobile listing entry and sheet at 1024px and wider', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedAllPhases(room);
    await openChatroom(page, room.chatroomId);

    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await expect(page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' })).toHaveCount(0);
    await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);
  });

  test('shows the openable ephemeral children in the desktop /app listing and the switcher', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedAllPhases(room);

    await page.goto('/app');
    await waitForAppListingReady(page);
    const listing = page.locator(
      `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
    );
    await expect(listing).toBeVisible({ timeout: 15_000 });
    for (const phase of ['preparing', 'starting', 'failed', 'ready'] as const) {
      const row = listing.locator(`[data-testid="ephemeral-child-row"][data-phase="${phase}"]`);
      await expect(row).toHaveCount(1);
      await expect(row.getByText(CHILD_NAMES[phase], { exact: true })).toBeVisible();
      await expect(row.locator('[role="button"]').first()).toBeVisible();
    }
    // The deleting and delete-failed rows render, but they are not openable.
    for (const phase of ['deleting', 'delete-failed'] as const) {
      const row = listing.locator(`[data-testid="ephemeral-child-row"][data-phase="${phase}"]`);
      await expect(row).toHaveCount(1);
      await expect(row.locator('[role="button"]')).toHaveCount(0);
    }

    const readyRow = listing.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]');
    const readyId = (await readyRow.getAttribute('data-chatroom-id'))!;
    await readyRow.getByRole('button', { name: CHILD_NAMES.ready, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyId}`));
    await page.goto('/app');
    await waitForAppListingReady(page);

    await page.keyboard.press(`${paletteModifier()}+K`);
    // /app also renders a page-level search input with the same placeholder; the
    // switcher one lives inside the command dialog.
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByPlaceholder('Search chatrooms...')).toBeVisible({
      timeout: 15_000,
    });
    // Preparing, starting, failed and ready children have rows; deleting and
    // delete-failed stay hidden.
    const openablePhases = new Set(['preparing', 'starting', 'failed', 'ready']);
    for (const [phase, name] of Object.entries(CHILD_NAMES)) {
      await expect(dialog.getByText(name, { exact: true })).toHaveCount(
        openablePhases.has(phase) ? 1 : 0
      );
    }
    await page.keyboard.press('Escape');
  });

  test('shows one muted host warning and keeps the failure line alone', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedWarning(room);
    await openChatroom(page, room.chatroomId);

    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group).toBeVisible({ timeout: 15_000 });

    const ready = group.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]');
    await expect(ready.getByTestId('ephemeral-child-credential-warning')).toHaveText(
      'GitHub CLI is not signed in on the host'
    );
    const readyButton = ready.getByRole('button', { name: 'Warned child' });
    await expect(readyButton).toBeVisible();
    await expect(ready.getByTestId('ephemeral-child-state')).toHaveCount(0);
    await expect(ready.getByRole('button', { name: 'Delete ephemeral chatroom' })).toHaveCount(0);

    const failed = group.locator('[data-testid="ephemeral-child-row"][data-phase="failed"]');
    await expect(failed.getByTestId('ephemeral-child-failure')).toHaveText('Workspace copy failed');
    await expect(failed.getByTestId('ephemeral-child-credential-warning')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    const readyChatroomId = await ready.getAttribute('data-chatroom-id');
    expect(readyChatroomId).toBeTruthy();
    await readyButton.click();
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
  });

  test('renders no group and no placeholder for a parent with no children', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await openChatroom(page, room.chatroomId);

    await expect(page.getByText('Chatrooms', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('ephemeral-children')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });
});

test.describe('ephemeral chatroom branch labels', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 120_000 });

  test('shows the live branch on sidebar rows and keeps actions and notes', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const room = await createChatroom(page);
    const ids = await seedBranchChildren(room);
    await openChatroom(page, room.chatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(5);

    const known = branchRow(group, ids.known);
    await expect(known).toHaveAttribute('data-density', 'nested');
    // The parent row has no name and no team name, so its display name is Chatroom.
    await expect(known).toContainText('Chatroom · feat/invoices');
    await expect(known).not.toContainText(BRANCH_NAMES.known);
    await expect(known.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');
    await expectReadyControls(known);

    const detached = branchRow(group, ids.detached);
    await expect(detached.getByTestId('ephemeral-child-branch')).toHaveText('detached HEAD');

    const long = branchRow(group, ids.long);
    const longLabel = long.getByTestId('ephemeral-child-branch');
    await expect(longLabel).toHaveText(LONG_BRANCH);
    expect(await longLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expectRowActionsInside(long);

    for (const key of ['none', 'starting'] as const) {
      const row = branchRow(group, ids[key]);
      await expect(row.getByTestId('ephemeral-child-branch')).toHaveCount(0);
      await expect(row).not.toContainText('unknown');
      await expect(row).not.toContainText('no branch');
    }
    await expect(branchRow(group, ids.starting).getByTestId('ephemeral-child-state')).toHaveText(
      'Starting'
    );
    await expectNoHorizontalScroll(page);
  });

  test('shows the live branch on switcher child rows at 1440px and 360px', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedBranchChildren(room);

    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 640 });
      await page.goto('/app');
      await waitForAppListingReady(page);
      await page.keyboard.press(`${paletteModifier()}+K`);
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByPlaceholder('Search chatrooms...')).toBeVisible({
        timeout: 15_000,
      });
      const option = (childId: Id<'chatroom_rooms'>) =>
        dialog.locator(`[role="option"][data-value="${childId}"]`);

      const known = option(ids.known);
      await expect(known.getByTestId('chatroom-switcher-child-branch')).toHaveText('feat/invoices');
      await expectOptionHeight(known, 46);

      const detached = option(ids.detached);
      await expect(detached.getByTestId('chatroom-switcher-child-branch')).toHaveText(
        'detached HEAD'
      );
      await expectOptionHeight(detached, 46);

      const long = option(ids.long);
      const longBranch = long.getByTestId('chatroom-switcher-child-branch');
      await expect(longBranch).toHaveText(LONG_BRANCH);
      // The 600px dialog shows the whole branch text at 1440px; only 360px truncates.
      expect(await longBranch.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
        width === 360
      );
      await expectOptionHeight(long, 46);
      if (width === 360) {
        const identityWidth = await longBranch.evaluate(
          (el) => el.parentElement!.parentElement!.getBoundingClientRect().width
        );
        expect(identityWidth).toBeGreaterThanOrEqual(190);
      }

      for (const key of ['none', 'starting'] as const) {
        const branchless = option(ids[key]);
        await expect(branchless.getByTestId('chatroom-switcher-child-branch')).toHaveCount(0);
        await expectOptionHeight(branchless, 32);
      }

      await page.keyboard.press('Escape');
      await expectNoHorizontalScroll(page);
    }
  });

  test('shows the branch labels on /app card and table at 320px and 768px', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedBranchChildren(room);

    for (const width of [320, 768]) {
      await page.setViewportSize({ width, height: 568 });
      await page.goto('/app');
      await waitForAppListingReady(page);

      for (const view of ['grid', 'table'] as const) {
        await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
        const group = page.getByTestId('listing-ephemeral-children');
        await expect(group).toBeVisible({ timeout: 15_000 });
        await expect(group).toHaveAttribute('data-surface', view === 'grid' ? 'card' : 'table');

        const known = branchRow(group, ids.known);
        await expect(known).toHaveAttribute('data-density', 'listing');
        // The parent row has no name and no team name, so its display name is Chatroom.
        await expect(known).toContainText('Chatroom · feat/invoices');
        await expect(known).not.toContainText(BRANCH_NAMES.known);
        await expect(known.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');
        await expect(
          branchRow(group, ids.detached).getByTestId('ephemeral-child-branch')
        ).toHaveText('detached HEAD');

        const long = branchRow(group, ids.long);
        const longLabel = long.getByTestId('ephemeral-child-branch');
        await expect(longLabel).toHaveText(LONG_BRANCH);
        // Only the 768px table view has a label box wide enough for the whole branch text.
        const truncates = width === 320 || view === 'grid';
        expect(await longLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(truncates);
        await expectRowActionsInside(long);

        for (const key of ['none', 'starting'] as const) {
          await expect(
            branchRow(group, ids[key]).getByTestId('ephemeral-child-branch')
          ).toHaveCount(0);
        }
        // Measure the row body: the wrapper adds a 1px group divider to non-last rows.
        for (const key of ['known', 'none', 'long'] as const) {
          const box = await branchRow(group, ids[key])
            .locator(':scope > :first-child')
            .boundingBox();
          expect(box).not.toBeNull();
          expect(Math.round(box!.height)).toBe(44);
        }
        await expectNoHorizontalScroll(page);
      }
    }
  });

  test('shows the branch labels in the mobile sheet at 320px and 390px', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedBranchChildren(room);

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 568 });
      const { sheet, parentName } = await openSheet(page, room.chatroomId);
      expect(parentName).not.toBe('');

      const known = branchRow(sheet, ids.known);
      await expect(known).toHaveAttribute('data-density', 'panel');
      // The sheet composes the child name with the open parent display name and the branch part.
      await expect(known).toContainText(`${parentName} · feat/invoices`);
      await expect(known).not.toContainText(BRANCH_NAMES.known);
      await expect(known.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');
      await expect(branchRow(sheet, ids.detached).getByTestId('ephemeral-child-branch')).toHaveText(
        'detached HEAD'
      );

      const long = branchRow(sheet, ids.long);
      const longLabel = long.getByTestId('ephemeral-child-branch');
      await expect(longLabel).toHaveText(LONG_BRANCH);
      expect(await longLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      await expectRowActionsInside(long);

      for (const key of ['none', 'starting'] as const) {
        await expect(branchRow(sheet, ids[key]).getByTestId('ephemeral-child-branch')).toHaveCount(
          0
        );
      }
      // The 44px targets plus py-2 padding and the 1px bottom border.
      for (const key of ['known', 'none', 'long'] as const) {
        const box = await branchRow(sheet, ids[key]).boundingBox();
        expect(box).not.toBeNull();
        expect(Math.round(box!.height)).toBe(61);
      }
      await expectNoHorizontalScroll(page);
    }
  });

  test('updates a branch label in place after patchWorkspaceGitState', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const room = await createChatroom(page);
    const { childChatroomIds } = await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId: room.sessionId,
      parentChatroomId: room.chatroomId,
      eligibility: 'eligible',
      children: [{ phase: 'ready', name: BRANCH_NAMES.known, branch: 'feat/invoices' }],
    });
    const childId = childChatroomIds[0]!;
    await openChatroom(page, room.chatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    const row = group.locator(`[data-testid="ephemeral-child-row"][data-chatroom-id="${childId}"]`);
    await expect(row.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');

    const workspaces = await room.client.query(api.workspaces.listWorkspacesForChatroom, {
      sessionId: room.sessionId,
      chatroomId: childId,
    });
    const workspace = workspaces[0];
    if (workspace === undefined) throw new Error('missing seeded child workspace');
    const result = await room.client.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: room.sessionId,
      machineId: workspace.machineId,
      workingDir: workspace.workingDir,
      unit: { kind: 'head', status: 'available', branch: 'feat/late' },
    });
    expect(result).toEqual({ applied: true });

    await expect(row.getByTestId('ephemeral-child-branch')).toHaveText('feat/late');
    await expectNoHorizontalScroll(page);
  });
});

test.describe('ephemeral chatroom child page', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 120_000 });

  for (const viewport of VIEWPORTS) {
    for (const phase of ['preparing', 'starting'] as const) {
      test(`renders the setup header on direct load and reload for a ${phase} child at ${viewport.name}`, async ({
        authenticatedPage: page,
      }) => {
        const room = await createChatroom(page);
        const ids = await seedChildPages(room);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto(`/app/chatroom?id=${ids[phase]}`);
        const header = page.getByTestId('ephemeral-setup-header');
        await expect(header).toBeVisible({ timeout: 15_000 });
        await expect(header).toHaveAttribute('data-phase', phase);
        await expect(
          header.getByRole('heading', { name: 'Setting up a new chatroom' })
        ).toBeVisible();
        await expect(header.getByText('This takes a few minutes.')).toBeVisible();
        await expect(header.getByTestId('run-step-claim-host')).toContainText('Claim a host');
        await expect(header.getByTestId('run-step-copy-workspace')).toContainText(
          'Copy the workspace'
        );
        await expect(header.getByTestId('run-step-register-workspace')).toContainText(
          'Register the workspace'
        );
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Open setup' })).toHaveCount(0);
        await expect(header.getByRole('button')).toHaveCount(0);
        await expectVerticalSetupHeader(header);
        await expectNoHorizontalScroll(page);

        await page.reload();
        await expect(header).toBeVisible({ timeout: 15_000 });
        await expect(header).toHaveAttribute('data-phase', phase);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Open setup' })).toHaveCount(0);
        await expectVerticalSetupHeader(header);

        const composer = page.locator('[data-main-chat-composer]').first();
        await expect(composer).toBeVisible({ timeout: 15_000 });
        const headerBox = await header.boundingBox();
        const composerBox = await composer.boundingBox();
        expect(headerBox).not.toBeNull();
        expect(composerBox).not.toBeNull();
        expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(composerBox!.y + 0.5);
      });
    }
  }

  test('shows the failed header and retries setup to preparing', async ({
    authenticatedPage: page,
  }) => {
    await delayNextRetrySetup(page, 400);

    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        const room = await createChatroom(page);
        const ids = await seedChildPages(room);

        await page.goto(`/app/chatroom?id=${ids.failed}`);
        const header = page.getByTestId('ephemeral-setup-header');
        await expect(header).toBeVisible({ timeout: 15_000 });
        await expect(header).toHaveAttribute('data-phase', 'failed');
        await expect(header).toContainText('Workspace copy failed');
        await expect(header).toContainText('seeded failure');
        await expect(header.getByTestId('run-setup-failure')).toHaveAttribute(
          'data-category',
          'workspace-copy-failed'
        );
        await expect(header.getByTestId('run-failed-step')).toHaveText(
          'Failed at Copy the workspace'
        );
        const retry = header.getByRole('button', { name: 'Retry setup' });
        await expect(retry).toHaveCount(1);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expectVerticalSetupHeader(header);
        const failedStepBox = await header.getByTestId('run-failed-step').boundingBox();
        const retryBox = await retry.boundingBox();
        expect(failedStepBox).not.toBeNull();
        expect(retryBox).not.toBeNull();
        expect(failedStepBox!.y + failedStepBox!.height).toBeLessThanOrEqual(retryBox!.y + 0.5);

        await enableNextRetrySetupDelay(page);
        await retry.click();
        await expect(retry).toBeDisabled();
        await expect(retry).toHaveAttribute('aria-busy', 'true');
        await expect(header).toHaveAttribute('data-phase', 'preparing', { timeout: 15_000 });
        await expect(header.getByTestId('run-setup-failure')).toHaveCount(0);
        await expect(header.getByTestId('run-failed-step')).toHaveCount(0);
        await expect(header.getByRole('button', { name: 'Retry setup' })).toHaveCount(0);
        await expectNoHorizontalScroll(page);
      });
    }
  });

  for (const viewport of VIEWPORTS) {
    test(`shows the starting warning, hides the ready header, and keeps the setup dialog off every phase at ${viewport.name}`, async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      const ids = await seedChildPages(room);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      await page.goto(`/app/chatroom?id=${ids.starting}`);
      const header = page.getByTestId('ephemeral-setup-header');
      await expect(header).toBeVisible({ timeout: 15_000 });
      const warning = header.getByTestId('setup-header-credential-warning');
      await expect(warning).toHaveText('GitHub CLI is not installed on the host');
      await expect(header).not.toContainText('gh-missing');

      await page.goto(`/app/chatroom?id=${ids.ready}`);
      await expect(page.getByTestId('conversation-message-list')).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId('ephemeral-setup-header')).toHaveCount(0);

      for (const phase of CHILD_PHASES) {
        await page.goto(`/app/chatroom?id=${ids[phase]}`);
        await expect(page.locator('[data-main-chat-composer]').first()).toBeVisible({
          timeout: 15_000,
        });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Open setup' })).toHaveCount(0);
        if (HEADER_PHASES.has(phase)) {
          await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible();
        } else {
          await expect(page.getByTestId('ephemeral-setup-header')).toHaveCount(0);
        }
      }
      await expectNoHorizontalScroll(page);
    });
  }

  for (const viewport of VIEWPORTS) {
    test(`never mounts the setup header for a ready child at ${viewport.name}`, async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      const ids = await seedChildPages(room);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.addInitScript(() => {
        const state = window as unknown as { __setupHeaderSeen?: boolean };
        const selector = '[data-testid="ephemeral-setup-header"]';
        state.__setupHeaderSeen = false;
        // Record the mount from added nodes, so a header removed in the same task still counts.
        new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            for (const node of Array.from(mutation.addedNodes)) {
              if (!(node instanceof Element)) continue;
              if (node.matches(selector) || node.querySelector(selector)) {
                state.__setupHeaderSeen = true;
              }
            }
          }
        }).observe(document, { childList: true, subtree: true });
      });

      await page.goto(`/app/chatroom?id=${ids.ready}`);
      await expect(page.getByTestId('conversation-message-list')).toBeVisible({
        timeout: 15_000,
      });
      expect(
        await page.evaluate(
          () => (window as unknown as { __setupHeaderSeen?: boolean }).__setupHeaderSeen
        )
      ).toBe(false);

      await page.reload();
      await expect(page.getByTestId('conversation-message-list')).toBeVisible({
        timeout: 15_000,
      });
      expect(
        await page.evaluate(
          () => (window as unknown as { __setupHeaderSeen?: boolean }).__setupHeaderSeen
        )
      ).toBe(false);
    });
  }

  test('keeps the preparing header inside 375 px with the base container layout', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedChildPages(room);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(`/app/chatroom?id=${ids.preparing}`);

    const header = page.getByTestId('ephemeral-setup-header');
    await expect(header).toBeVisible({ timeout: 15_000 });
    await expect(header).toHaveAttribute('data-phase', 'preparing');
    await expectVerticalSetupHeader(header);
    await expectNoHorizontalScroll(page);

    const box = await header.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box!.x)).toBe(48);
    expect(Math.round(box!.width)).toBe(327);
    expect(Math.round(box!.height)).toBeGreaterThanOrEqual(109);
    expect(Math.round(box!.height)).toBeLessThanOrEqual(111);

    const steps = await header.getByTestId('run-steps').boundingBox();
    expect(steps).not.toBeNull();
    expect(Math.round(steps!.height)).toBe(60);
  });

  test('keeps the setup checklist on a new main chatroom', async ({ authenticatedPage: page }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        const room = await createChatroom(page);
        await page.goto(`/app/chatroom?id=${room.chatroomId}`);
        const setupDialog = page.getByRole('dialog').filter({
          has: page.getByRole('heading', { name: /^(Setup Workspace|Agent Team)$/ }),
        });
        await expect(setupDialog).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('ephemeral-setup-header')).toHaveCount(0);
      });
    }
  });

  for (const viewport of VIEWPORTS) {
    for (const [phase, text] of [
      ['preparing', 'Message while preparing'],
      ['starting', 'Message while starting'],
      ['failed', 'Message while failed'],
    ] as const) {
      test(`keeps the composer usable and sends a message during ${phase} at ${viewport.name}`, async ({
        authenticatedPage: page,
      }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const room = await createChatroom(page);
        const ids = await seedChildPages(room);
        await page.goto(`/app/chatroom?id=${ids[phase]}`);
        await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({
          timeout: 15_000,
        });
        const composerBox = page.locator('[data-main-chat-composer]').first();
        await expect(composerBox).toBeVisible();
        const textarea = page.getByPlaceholder('Type a message...');
        await expect(textarea).toBeEditable();
        const sendButton = composerBox.getByRole('button', { name: 'Send message' });
        await textarea.pressSequentially(text);
        await expect(sendButton).toBeEnabled({ timeout: 15_000 });
        await sendButton.click();

        const row = page.locator('[data-testid="timeline-user-message"]').filter({ hasText: text });
        await expect(row).toBeVisible({ timeout: 15_000 });
        await expect(textarea).toHaveValue('');
        await expectNoHorizontalScroll(page);
      });
    }
  }

  test('lists the openable children in the Cmd K dialog and opens a preparing child on Enter', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedChildPages(room);

    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await page.goto('/app');
        await waitForAppListingReady(page);

        await page.keyboard.press(`${paletteModifier()}+K`);
        const dialog = page.getByRole('dialog');
        const search = dialog.getByPlaceholder('Search chatrooms...');
        await expect(search).toBeVisible({ timeout: 15_000 });

        for (const phase of ['preparing', 'starting', 'failed', 'ready'] as const) {
          await expect(dialog.getByText(CHILD_NAMES[phase], { exact: true })).toHaveCount(1);
        }
        for (const phase of ['deleting', 'delete-failed'] as const) {
          await expect(dialog.getByText(CHILD_NAMES[phase], { exact: true })).toHaveCount(0);
        }

        await search.fill(CHILD_NAMES.preparing);
        await expect(dialog.getByRole('option')).not.toHaveCount(0);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');

        await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${ids.preparing}`));
        await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({
          timeout: 15_000,
        });
        await expect(page.getByRole('dialog')).toHaveCount(0);
      });
    }
  });
});

const MOBILE_VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'small', width: 320, height: 568 },
  // The sidebar is hidden from 768px up to 1024px too, so the entry must not use the 768px gate.
  { name: 'tablet', width: 900, height: 1000 },
] as const;

/**
 * Each mobile viewport checks the entry, the sheet body and the completion path.
 * The row selectors stay scoped through the sheet; see `openSheet`.
 */
test.describe('ephemeral chatroom mobile listing', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 240_000 });

  for (const viewport of MOBILE_VIEWPORTS) {
    test(
      `reaches a ready child and keeps its completed history at ${viewport.name}`,
      { tag: [TAG_MAIN] },
      async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const room = await createChatroom(page);
        await seedAllPhases(room);

        const { sheet, parentName } = await openSheet(page, room.chatroomId);
        expect(parentName).not.toBe('');
        await expect(sheet.getByTestId('ephemeral-sheet-parent')).toHaveText(parentName);
        await expect(sheet.getByTestId('ephemeral-child-row')).toHaveCount(6);
        await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
        await expectNoHorizontalScroll(page);

        for (const [phase, word] of [
          ['preparing', 'Preparing'],
          ['starting', 'Starting'],
          ['failed', 'Failed'],
          ['deleting', 'Deleting'],
          ['delete-failed', 'Delete failed'],
        ] as const) {
          const row = sheet.locator(`[data-testid="ephemeral-child-row"][data-phase="${phase}"]`);
          await expect(row).toHaveCount(1);
          await expect(row.getByTestId('ephemeral-child-state')).toHaveText(word);
          await expect(row).toHaveAttribute('data-density', 'panel');
        }

        const ready = sheet.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]');
        await expectReadyControls(ready);
        await expect(ready).toHaveAttribute('data-density', 'panel');
        expectSquareBox(
          await ready.getByRole('button', { name: 'Chatroom actions' }).boundingBox(),
          44
        );
        expectSquareBox(
          await ready.getByRole('button', { name: 'Stop agents and command runs' }).boundingBox(),
          44
        );
        await expect(sheet.getByRole('button', { name: 'Delete ephemeral chatroom' })).toHaveCount(
          0
        );
        const readyChatroomId = await ready.getAttribute('data-chatroom-id');
        expect(readyChatroomId).toBeTruthy();
        await ready.getByRole('button', { name: CHILD_NAMES.ready }).click();
        await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
        await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);
        await dismissSetupChecklistIfShown(page);

        // A child cannot be a parent, so its title menu offers no listing entry.
        await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
        await expect(page.getByRole('menu')).toBeVisible();
        await expect(page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' })).toHaveCount(
          0
        );
        const childCreateItem = page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' });
        await expect(childCreateItem).toBeVisible();
        await expect(childCreateItem).not.toHaveAttribute('aria-disabled', 'true');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toBeHidden();

        const reopened = await openSheet(page, room.chatroomId);
        const completeTarget = reopened.sheet.locator(
          '[data-testid="ephemeral-child-row"][data-phase="ready"]'
        );
        await expectReadyControls(completeTarget);
        await completeTarget.getByRole('button', { name: 'Chatroom actions' }).click();
        await expect(page.getByRole('menuitem', { name: 'Mark as Unread' })).toBeVisible();
        await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
        await expect(page.getByText('Mark this ephemeral chatroom as complete?')).toBeVisible();
        await expect(page.getByText('Its copied workspace is removed.')).toBeVisible();
        await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
        await expect(page.getByText('Mark this ephemeral chatroom as complete?')).toHaveCount(0);
        await expect(reopened.sheet.getByRole('button', { name: 'Close' })).toBeFocused();
        await expectCompletedHidden(reopened.sheet, readyChatroomId!, 5);
        await expect(
          reopened.sheet.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]')
        ).toHaveCount(0);
        await expect(
          reopened.sheet.getByRole('button', { name: 'Delete ephemeral chatroom' })
        ).toHaveCount(0);

        // The completed history stays readable at its direct route.
        await page.goto(`/app/chatroom?id=${readyChatroomId}`);
        await dismissSetupChecklistIfShown(page);
        await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
        await expect(page.getByRole('button', { name: /Chatroom:.*Open menu/i })).toBeVisible({
          timeout: 15_000,
        });
        await expectNoHorizontalScroll(page);
      }
    );
  }

  for (const viewport of MOBILE_VIEWPORTS) {
    for (const [phase, word] of [
      ['preparing', 'Preparing'],
      ['starting', 'Starting'],
      ['failed', 'Failed'],
    ] as const) {
      test(
        `opens a ${phase} panel row and closes the sheet at ${viewport.name}`,
        { tag: [TAG_MAIN] },
        async ({ authenticatedPage: page }) => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          const room = await createChatroom(page);
          const ids = await seedChildPages(room);
          const { sheet } = await openSheet(page, room.chatroomId);
          await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
          await sheet.getByRole('button', { name: `${CHILD_NAMES[phase]}, ${word}` }).click();
          await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${ids[phase]}`));
          await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);
          await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({
            timeout: 15_000,
          });
          await expectNoHorizontalScroll(page);
        }
      );
    }
  }

  for (const viewport of MOBILE_VIEWPORTS) {
    test(
      `shows failed cleanup recovery in the sheet and focuses Close after retry at ${viewport.name}`,
      { tag: [TAG_MAIN] },
      async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const room = await createChatroom(page);
        await seedRecoveryScenario(room);
        const { sheet } = await openSheet(page, room.chatroomId);

        await expect(sheet.getByTestId('ephemeral-child-row')).toHaveCount(1);
        await expect(sheet.getByTestId('ephemeral-child-row')).toContainText(RECOVERY_NAMES.active);
        const recovery = sheet.getByRole('group', { name: 'Failed workspace cleanup' });
        await expect(recovery).toBeVisible();
        await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText([
          RECOVERY_NAMES.failedNew,
          RECOVERY_NAMES.failedOld,
        ]);
        await expect(sheet.getByTestId('ephemeral-sheet-empty')).toHaveCount(0);
        const retry = recovery.getByRole('button', {
          name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
        });
        const box = await retry.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);

        await retry.focus();
        await page.keyboard.press('Enter');
        await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(1, {
          timeout: 15_000,
        });
        await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText(
          RECOVERY_NAMES.failedOld
        );
        await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused();
        await expectNoHorizontalScroll(page);
      }
    );
  }

  for (const viewport of MOBILE_VIEWPORTS) {
    test(
      `shows the host warning under the panel row at ${viewport.name}`,
      { tag: [TAG_MAIN] },
      async ({ authenticatedPage: page }) => {
        const room = await createChatroom(page);
        await seedWarning(room);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const { sheet } = await openSheet(page, room.chatroomId);

        const ready = sheet.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]');
        await expect(ready).toHaveAttribute('data-density', 'panel');
        await expect(ready.getByTestId('ephemeral-child-credential-warning')).toHaveText(
          'GitHub CLI is not signed in on the host'
        );
        await expect(ready.getByTestId('ephemeral-child-state')).toHaveCount(0);
        await expect(ready.getByRole('button', { name: 'Delete ephemeral chatroom' })).toHaveCount(
          0
        );

        const failed = sheet.locator('[data-testid="ephemeral-child-row"][data-phase="failed"]');
        await expect(failed.getByTestId('ephemeral-child-credential-warning')).toHaveCount(0);
        await expect(failed.getByTestId('ephemeral-child-failure')).toBeVisible();
        await expectNoHorizontalScroll(page);

        // The line takes no focus and the ready row keeps its activation.
        const row = ready.getByRole('button', { name: 'Warned child' });
        await row.focus();
        await expect(row).toBeFocused();
        await expect(ready.getByTestId('ephemeral-child-credential-warning')).not.toHaveAttribute(
          'tabindex'
        );
        const readyChatroomId = await ready.getAttribute('data-chatroom-id');
        expect(readyChatroomId).toBeTruthy();
        await row.click();
        await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
      }
    );
  }

  test(
    'shows the empty state for a parent with no children',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const room = await createChatroom(page);

      for (const viewport of MOBILE_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          const { sheet } = await openSheet(page, room.chatroomId);
          await expect(sheet.getByTestId('ephemeral-sheet-empty')).toBeVisible();
          await expect(sheet.getByText('No ephemeral chatrooms yet.')).toBeVisible();
          await expect(sheet.getByText('Tap New Ephemeral Chatroom to start one.')).toBeVisible();
          await expectNoHorizontalScroll(page);
        });
      }
    }
  );

  test(
    'starts an ephemeral chatroom with an empty message from the sheet footer',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const room = await createChatroom(page);
      await seedEligibility(room, 'eligible');
      const { sheet } = await openSheet(page, room.chatroomId);

      const footerAction = sheet.getByTestId('ephemeral-sheet-new');
      const actionBox = await footerAction.boundingBox();
      const footerBox = await footerAction.locator('xpath=..').boundingBox();
      expect(actionBox).not.toBeNull();
      expect(footerBox).not.toBeNull();
      expect(Math.round(actionBox!.height)).toBe(44);
      expect(Math.round(footerBox!.width - actionBox!.width)).toBe(32);

      await footerAction.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(sheet).toHaveCount(0);

      await page.getByRole('button', { name: 'Create Chatroom' }).click();
      await expect(dialog).toHaveCount(0);
      await expect
        .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
        .not.toBe(room.chatroomId);
      const setupHeader = page.getByTestId('ephemeral-setup-header');
      await expect(setupHeader).toBeVisible({ timeout: 15_000 });
      await expect(setupHeader).toHaveAttribute('data-phase', 'preparing');
      await expectNoHorizontalScroll(page);
    }
  );
});

for (const viewport of VIEWPORTS) {
  test.describe(
    `ephemeral chatroom /app listing entry (${viewport.name})`,
    { tag: [TAG_DOWNSTREAM] },
    () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      test.describe.configure({ timeout: 120_000 });

      test('opens the dialog from the card and table menus and closes it by each path', async ({
        authenticatedPage: page,
      }) => {
        const room = await createChatroom(page);
        await seedEligibility(room, 'eligible');
        await page.goto('/app');
        await waitForAppListingReady(page);

        const card = page.locator(
          `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"]`
        );
        const cardTrigger = card.getByRole('button', { name: 'Chatroom actions', exact: true });
        const dialog = page.getByRole('dialog');

        const openFromCard = async () => {
          await cardTrigger.click();
          const item = page.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
          await expect(item).toBeVisible();
          await expect(item).not.toHaveAttribute('aria-disabled', 'true');
          await item.click();
          await expect(dialog).toBeVisible();
          await expect(page.getByRole('textbox', { name: 'First message' })).toBeFocused();
          expect(new URL(page.url()).pathname).toBe('/app');
        };

        const expectClosed = async (trigger: Locator) => {
          await expect(dialog).toHaveCount(0);
          await expect(trigger).toBeFocused();
        };

        await openFromCard();
        await page.keyboard.press('Escape');
        await expectClosed(cardTrigger);
        await expectNoHorizontalScroll(page);

        await openFromCard();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expectClosed(cardTrigger);

        await openFromCard();
        await dialog.getByRole('button', { name: 'Close' }).click();
        await expectClosed(cardTrigger);

        if (viewport.name === 'desktop') {
          await openFromCard();
          await page.mouse.click(8, 8);
          await expectClosed(cardTrigger);
        }
        await expectNoHorizontalScroll(page);

        await page.getByTitle('Table view').click();
        const row = page.locator(
          `[data-testid="chatroom-table-row"][data-chatroom-id="${room.chatroomId}"]`
        );
        const rowTrigger = row.getByRole('button', { name: 'Chatroom actions' });

        await rowTrigger.click();
        const rowItem = page.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
        await expect(rowItem).toBeVisible();
        await expect(rowItem).not.toHaveAttribute('aria-disabled', 'true');
        await rowItem.click();
        await expect(dialog).toBeVisible();
        await expect(page.getByRole('textbox', { name: 'First message' })).toBeFocused();
        expect(new URL(page.url()).pathname).toBe('/app');
        await page.keyboard.press('Escape');
        await expectClosed(rowTrigger);
        await expectNoHorizontalScroll(page);
      });

      test('disables the listing item with its reason and creates a child from the listing', async ({
        authenticatedPage: page,
      }) => {
        const room = await createChatroom(page);
        await seedEligibility(room, 'host-offline');
        await page.goto('/app');
        await waitForAppListingReady(page);

        await page.getByTitle('Table view').click();
        const row = page.locator(
          `[data-testid="chatroom-table-row"][data-chatroom-id="${room.chatroomId}"]`
        );
        const rowTrigger = row.getByRole('button', { name: 'Chatroom actions' });
        await rowTrigger.click();
        const disabledItem = page.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
        await expect(disabledItem).toBeVisible();
        await expect(disabledItem).toHaveAttribute('aria-disabled', 'true');
        await expect(disabledItem).toContainText('The workspace host is offline.');
        await disabledItem.click({ force: true });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(new URL(page.url()).pathname).toBe('/app');
        await expectNoHorizontalScroll(page);

        await page.keyboard.press('Escape');
        await seedEligibility(room, 'eligible');
        await rowTrigger.click();
        const enabledItem = page.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
        await expect(enabledItem).toBeVisible();
        await expect(enabledItem).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
        await enabledItem.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Create Chatroom' }).click();
        await expect
          .poll(() => new URL(page.url()).pathname, { timeout: 15_000 })
          .toBe('/app/chatroom');
        const childId = new URL(page.url()).searchParams.get('id');
        expect(childId).toBeTruthy();
        expect(childId).not.toBe(room.chatroomId);
        await expect(dialog).toHaveCount(0);
        const stored = await room.client.query(api.chatrooms.get, {
          sessionId: room.sessionId,
          chatroomId: childId as Id<'chatroom_rooms'>,
        });
        expect(stored).toMatchObject({
          type: 'ephemeral',
          parentChatroomId: room.chatroomId,
        });
        await expectNoHorizontalScroll(page);
      });
    }
  );
}

test.describe(
  'ephemeral chatroom /app cleanup recovery actions',
  { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
  () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test.describe.configure({ timeout: 120_000 });

    test('reports a rejected retry and moves focus to the parent card after an accepted retry', async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      await seedRecoveryScenario(room);
      await forceNextRetryCleanupFailure(page);
      await page.goto('/app');

      const group = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
      await expect(recovery).toBeVisible({ timeout: 15_000 });
      const firstRetry = recovery.getByRole('button', {
        name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
      });

      await enableNextRetryCleanupFailure(page);
      await firstRetry.focus();
      await page.keyboard.press('Enter');
      await expect(recovery.getByTestId('ephemeral-cleanup-feedback')).toHaveText(
        'Could not retry the workspace cleanup. Try again.',
        { timeout: 15_000 }
      );
      await expect(recovery.getByRole('alert')).toHaveCount(1);
      await expect(firstRetry).toBeFocused();
      await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);

      await page.keyboard.press('Enter');
      await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText(
        RECOVERY_NAMES.failedOld
      );
      const parentCardButton = page.locator(
        `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"] [role="button"][data-chat-status]`
      );
      await expect(parentCardButton).toBeFocused();
      await expectNoHorizontalScroll(page);
    });

    test('moves focus to the parent table row after an accepted retry', async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      await seedRecoveryScenario(room);
      await page.goto('/app');
      await page.getByTitle('Table view').click();

      const group = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group).toHaveAttribute('data-surface', 'table');
      const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
      const firstRetry = recovery.getByRole('button', {
        name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
      });
      await firstRetry.focus();
      await page.keyboard.press('Enter');
      await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(page.locator('div[role="button"][aria-busy]')).toBeFocused();
      await expectNoHorizontalScroll(page);
    });

    test('hides completed children from /app card and table groups after completion', async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      await seedSingleReadyChild(room, 'Card child');
      await page.goto('/app');

      const cardGroup = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(cardGroup).toBeVisible({ timeout: 15_000 });
      await expect(cardGroup.getByTestId('ephemeral-child-row')).toHaveCount(1);
      await cardGroup.getByRole('button', { name: 'Chatroom actions' }).click();
      await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
      await expect(
        page.getByText(
          'The chatroom leaves the list. Its history stays readable at its direct link.'
        )
      ).toBeVisible();
      await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
      await expect(cardGroup).toHaveCount(0, { timeout: 15_000 });
      const parentCardButton = page.locator(
        `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"] [role="button"][data-chat-status]`
      );
      await expect(parentCardButton).toBeFocused();

      await seedSingleReadyChild(room, 'Table child');
      await expect(cardGroup).toBeVisible({ timeout: 15_000 });
      await page.getByTitle('Table view').click();
      const tableGroup = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(tableGroup).toBeVisible({ timeout: 15_000 });
      await expect(tableGroup).toHaveAttribute('data-surface', 'table');
      await tableGroup.getByRole('button', { name: 'Chatroom actions' }).click();
      await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
      await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
      await expect(tableGroup).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('div[role="button"][aria-busy]')).toBeFocused();
      await expectNoHorizontalScroll(page);
    });
  }
);

test.describe(
  'ephemeral chatroom /app listing breakpoint',
  { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
  () => {
    test.use({ viewport: { width: 1024, height: 1000 } });
    test.describe.configure({ timeout: 120_000 });

    test('renders the listing child group at 1024px and wider in either view', async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      await seedAllPhases(room);
      await page.goto('/app');

      const cell = page.locator(
        `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"]`
      );
      await expect(cell).toBeVisible({ timeout: 15_000 });
      const cardSurface = cell.locator('[data-testid="chatroom-card-surface"]');
      const group = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group).toHaveAttribute('data-surface', 'card');
      const parentName = cardSurface.locator('[role="button"] span.text-xs').first();
      await expectListingRowsAttached(group, cardSurface, parentName, 1024);
      const rowBox = await group
        .locator('[data-testid="ephemeral-child-row"][data-phase="ready"]')
        .boundingBox();
      const cardBox = await cardSurface.boundingBox();
      expect(rowBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);
      const cellBox = await cell.boundingBox();
      expect(cellBox).not.toBeNull();
      expect(Math.abs(cellBox!.width - 480)).toBeLessThanOrEqual(1);
      await expectNoHorizontalScroll(page);

      await page.getByTitle('Table view').click();
      await expect(page.getByText('Name', { exact: true })).toBeVisible();
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group).toHaveAttribute('data-surface', 'table');
      const table = group.locator('xpath=..');
      const tableParentName = group
        .locator('xpath=preceding-sibling::*[1]')
        .locator('span.text-xs')
        .first();
      await expectListingRowsAttached(group, table, tableParentName, 1024);
      const childName = group
        .locator('[data-testid="ephemeral-child-row"][data-phase="ready"] [role="button"] > span')
        .first();
      const childNameBox = await childName.boundingBox();
      const tableParentNameBox = await tableParentName.boundingBox();
      expect(childNameBox).not.toBeNull();
      expect(tableParentNameBox).not.toBeNull();
      expect(Math.abs(childNameBox!.x - tableParentNameBox!.x)).toBeLessThanOrEqual(1);
      await expectNoHorizontalScroll(page);
    });

    test('renders the cleanup recovery group at 1024px in either view', async ({
      authenticatedPage: page,
    }) => {
      const room = await createChatroom(page);
      await seedRecoveryScenario(room);
      await page.goto('/app');

      await expect(page.locator('[data-testid="chatroom-card-cell"]').first()).toBeVisible({
        timeout: 15_000,
      });
      const group = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(1);
      const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
      await expect(recovery).toBeVisible();
      await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);
      const retry = recovery.getByRole('button', {
        name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
      });
      await expect(retry).toBeVisible();
      await expectNoHorizontalScroll(page);

      await page.getByTitle('Table view').click();
      await expect(page.getByText('Name', { exact: true })).toBeVisible();
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group).toHaveAttribute('data-surface', 'table');
      await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(1);
      await expect(recovery).toBeVisible();
      await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);
      await expect(retry).toBeVisible();
      await expectNoHorizontalScroll(page);
    });
  }
);

/**
 * A resize across the 1024px breakpoint unmounts the sheet. The sequence runs
 * once, because it measures the gate rather than a device size.
 */
test.describe('ephemeral chatroom listing breakpoint', { tag: [TAG_DOWNSTREAM, TAG_MAIN] }, () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.describe.configure({ timeout: 120_000 });

  test('closes an open sheet on widening and does not reopen it on return', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await seedAllPhases(room);

    const { sheet } = await openSheet(page, room.chatroomId);
    await expect(sheet.getByTestId('ephemeral-child-row')).toHaveCount(6);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);

    // The sheet was open when it unmounted; a return to the phone width must stay closed.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);

    // The entry still opens the sheet again, so nothing was left locked.
    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' }).click();
    await expect(page.getByTestId('ephemeral-sheet')).toBeVisible();
  });
});

/**
 * Regression for the touchpad-scroll defect in the new-ephemeral dialog. The
 * modal body is a scrollable flex column, so a shrinkable textarea wrapper
 * clips below the 160px cap and the clipped part never receives wheel or
 * touchpad scrolling. jsdom cannot observe layout, so this test measures
 * real geometry in Chromium at the desktop dialog height.
 */
test.describe(
  'ephemeral chatroom dialog textarea growth',
  { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
  () => {
    test.use({ viewport: { width: 1440, height: 1000 } });
    test.describe.configure({ timeout: 120_000 });

    test('keeps the capped textarea fully visible and wheel-scrollable', async ({
      authenticatedPage: page,
    }) => {
      await page.evaluate(() => localStorage.removeItem('chatroom:command-usage'));
      const room = await createChatroom(page);
      await seedEligibility(room, 'eligible');
      await openChatroom(page, room.chatroomId);
      await openPalette(page);
      await page.getByRole('option', { name: /New Ephemeral Chatroom/i }).click();

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      const textarea = dialog.getByRole('textbox', { name: 'First message' });
      await expect(textarea).toBeFocused();

      const twentyLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n');
      await textarea.fill(twentyLines);
      // Wait for the autosize effect to apply the 160px cap before measuring.
      // A one-shot evaluate can run before that effect and read a stale height.
      await expect(textarea).toHaveCSS('height', '160px');

      const geometry = await textarea.evaluate((element) => {
        const wrapper = element.parentElement;
        if (!wrapper) throw new Error('Textarea wrapper not found');
        const textareaRect = element.getBoundingClientRect();
        const wrapperRect = wrapper.getBoundingClientRect();
        return {
          textareaHeight: textareaRect.height,
          wrapperHeight: wrapperRect.height,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        };
      });
      // The textarea stops growing at its 160px cap and scrolls inside itself.
      expect(geometry.textareaHeight).toBe(160);
      expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight);
      // The wrapper must cover the whole capped textarea. A flex-shrunk
      // wrapper is shorter than the textarea and clips its lower part.
      expect(geometry.wrapperHeight).toBeGreaterThanOrEqual(geometry.textareaHeight);

      // Wheel scrolling over the visible textarea moves its lines.
      const box = await textarea.boundingBox();
      if (!box) throw new Error('Textarea bounding box not found');
      await textarea.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const scrollTopAtBottom = await textarea.evaluate((element) => element.scrollTop);
      expect(scrollTopAtBottom).toBeGreaterThan(0);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -600);
      await expect
        .poll(() => textarea.evaluate((element) => element.scrollTop))
        .toBeLessThan(scrollTopAtBottom);

      // Keyboard cursor movement still works after scrolling.
      const caretAtEnd = await textarea.evaluate(
        (element) => (element as HTMLTextAreaElement).selectionStart
      );
      await page.keyboard.press('ArrowUp');
      const caretAfterArrowUp = await textarea.evaluate(
        (element) => (element as HTMLTextAreaElement).selectionStart
      );
      expect(caretAfterArrowUp).toBeLessThan(caretAtEnd ?? 0);

      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });
  }
);
