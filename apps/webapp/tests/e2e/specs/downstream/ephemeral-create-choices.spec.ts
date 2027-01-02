import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom } from '../../support/chatroom-seed';
import {
  expectNoHorizontalScroll,
  openPalette,
  seedEligibility,
} from '../../support/ephemeral-chatroom-surfaces';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';

/**
 * The Team and Model preset create-time choices in the shared New Ephemeral
 * Chatroom dialog. The seeded parent team is `trio-v2`, so choosing `Duo` is a
 * team-kind change that drops the inherit option. The fresh user has no saved
 * presets, so the preset panel shows the no-saved-presets note.
 */

const TEAM_TRIGGER = 'new-ephemeral-team-trigger';
const PRESET_TRIGGER = 'new-ephemeral-preset-trigger';
const TEAM_INHERIT_LABEL = 'Team: Inherit from parent';
const PRESET_INHERIT_LABEL = 'Model preset: Inherit from parent';
const PRESET_NONE_LABEL = 'Model preset: No preset';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 1000 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

async function openDialogFromPalette(page: Page) {
  // The palette keeps a per-browser "Recent" group; clear it so the row is in its default place.
  await page.evaluate(() => localStorage.removeItem('chatroom:command-usage'));
  const room = await createChatroom(page, 'trio-v2@1');
  await seedEligibility(room, 'eligible');
  await openChatroom(page, room.chatroomId);
  await openPalette(page);
  await page.getByRole('option', { name: /New Ephemeral Chatroom/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return { room, dialog };
}

test.describe('ephemeral create choices', { tag: [TAG_DOWNSTREAM, TAG_MAIN] }, () => {
  test.describe.configure({ timeout: 120_000 });

  for (const viewport of VIEWPORTS) {
    test(`shows both inherit triggers from the palette at ${viewport.name}`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const { dialog } = await openDialogFromPalette(page);

      const teamTrigger = dialog.getByTestId(TEAM_TRIGGER);
      const presetTrigger = dialog.getByTestId(PRESET_TRIGGER);
      await expect(teamTrigger).toBeVisible();
      await expect(teamTrigger).toHaveAttribute('aria-label', TEAM_INHERIT_LABEL);
      await expect(presetTrigger).toBeVisible();
      await expect(presetTrigger).toHaveAttribute('aria-label', PRESET_INHERIT_LABEL);

      const dialogBox = await dialog.boundingBox();
      expect(dialogBox).not.toBeNull();
      if (viewport.width === 1440) {
        expect(Math.round(dialogBox!.width)).toBe(576);
        expect(Math.round(dialogBox!.height)).toBe(416);
        const header = await dialog.locator('[data-slot="fixed-modal-header"]').boundingBox();
        expect(header).not.toBeNull();
        expect(Math.round(header!.height)).toBe(58);
        const body = dialog.locator('[data-slot="fixed-modal-body"]');
        const bodyBox = await body.boundingBox();
        expect(bodyBox).not.toBeNull();
        expect(Math.round(bodyBox!.height)).toBe(296);
        const geometry = await body.evaluate((element) => ({
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        }));
        expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight);
      } else {
        expect(dialogBox).toMatchObject({
          x: 0,
          y: 0,
          width: viewport.width,
          height: viewport.height,
        });
      }

      await expectNoHorizontalScroll(page);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
    });
  }

  test('resets the preset to No preset and hides inherit when Duo is picked', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { dialog } = await openDialogFromPalette(page);

    await dialog.getByTestId(TEAM_TRIGGER).click();
    await expect(dialog.getByRole('option', { name: /^Inherit from parent/ })).toBeVisible();
    await dialog.getByRole('option', { name: /^Duo/ }).click();

    const presetTrigger = dialog.getByTestId(PRESET_TRIGGER);
    await expect(presetTrigger).toHaveAttribute('aria-label', PRESET_NONE_LABEL);

    await presetTrigger.click();
    await expect(dialog.getByRole('option', { name: /^No preset/ })).toBeVisible();
    await expect(dialog.getByRole('option', { name: /Inherit from parent/ })).toHaveCount(0);
    await expect(dialog.getByTestId('new-ephemeral-preset-note')).toHaveText(
      'No saved presets for this team.'
    );

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('creates a child on duo@1 when Duo is picked', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { room, dialog } = await openDialogFromPalette(page);

    await dialog.getByTestId(TEAM_TRIGGER).click();
    await dialog.getByRole('option', { name: /^Duo/ }).click();
    await expect(dialog.getByTestId(PRESET_TRIGGER)).toHaveAttribute(
      'aria-label',
      PRESET_NONE_LABEL
    );
    await dialog.getByRole('button', { name: 'Create Chatroom' }).click();

    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('id'), { timeout: 15_000 })
      .not.toBe(room.chatroomId);
    const childId = new URL(page.url()).searchParams.get('id');
    expect(childId).toBeTruthy();

    const structure = await room.client.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: room.sessionId,
      chatroomId: childId as Id<'chatroom_rooms'>,
    });
    expect(structure).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });
    await expectNoHorizontalScroll(page);
  });

  test('shows both triggers from the chatroom title menu at 390 x 844', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const room = await createChatroom(page, 'trio-v2@1');
    await seedEligibility(room, 'eligible');
    await openChatroom(page, room.chatroomId);

    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId(TEAM_TRIGGER)).toHaveAttribute(
      'aria-label',
      TEAM_INHERIT_LABEL
    );
    await expect(dialog.getByTestId(PRESET_TRIGGER)).toHaveAttribute(
      'aria-label',
      PRESET_INHERIT_LABEL
    );
    await expectNoHorizontalScroll(page);
  });

  test('closes the picker panel on Escape and keeps the dialog open', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { dialog } = await openDialogFromPalette(page);

    await dialog.getByTestId(TEAM_TRIGGER).click();
    await expect(dialog.getByRole('option', { name: /^Inherit from parent/ })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('option', { name: /^Inherit from parent/ })).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'First message' })).toBeVisible();
  });
});
