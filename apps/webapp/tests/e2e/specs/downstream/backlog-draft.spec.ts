import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId } from '../../support/wizard-seed';

/**
 * The Add Backlog Item dialog keeps one automatic draft per chatroom in browser
 * local storage. The draft survives every close path and a page reload, and it
 * clears only on a confirmed `Discard draft` or a successful submit.
 */

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 1000 },
] as const;

const DRAFT_PREFIX = 'backlog-item-draft:';
const PLACEHOLDER = 'Write your task description in markdown...';
const RESTORED_TEXT = 'Fix the onboarding copy for the first-run dialog';

interface SeededRoom {
  chatroomId: Id<'chatroom_rooms'>;
}

function paletteModifier(): string {
  return process.platform === 'darwin' ? 'Meta' : 'Control';
}

function draftKey(chatroomId: string): string {
  return `${DRAFT_PREFIX}${chatroomId}`;
}

/** The Add Backlog Item dialog. The discard confirmation is a separate alertdialog. */
function backlogDialog(page: Page): Locator {
  return page.getByRole('dialog').filter({ hasText: 'Add Backlog Item' });
}

function editor(dialog: Locator): Locator {
  return dialog.getByTestId('markdown-editor').locator('.ProseMirror');
}

function sidebarAddButton(page: Page): Locator {
  // The dialog submit button is `Add to Backlog`, so match the sidebar title exactly.
  return page.getByRole('button', { name: 'Add to backlog', exact: true });
}

function discardButton(dialog: Locator): Locator {
  return dialog.getByTestId('backlog-draft-discard');
}

function restoredIndicator(dialog: Locator): Locator {
  return dialog.getByTestId('backlog-draft-restored');
}

function submitButton(dialog: Locator): Locator {
  return dialog.getByRole('button', { name: 'Add to Backlog' });
}

async function seedChatroom(page: Page): Promise<SeededRoom> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const chatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  return { chatroomId };
}

async function openChatroom(page: Page, chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  await dismissSetupChecklistIfShown(page);
}

/** Below the `md` breakpoint the agent sidebar is an off-canvas overlay. */
async function showSidebar(page: Page, viewportName: string): Promise<void> {
  if (viewportName !== 'mobile') return;
  await page.getByRole('button', { name: /^Chatroom: .*\. Open menu$/ }).click();
  await page.getByRole('menuitem', { name: 'Show Agent Sidebar' }).click();
  await expect(page.getByTestId('agent-sidebar')).toBeInViewport({ ratio: 1 });
}

async function openFromSidebar(page: Page, viewportName: string): Promise<Locator> {
  await showSidebar(page, viewportName);
  await sidebarAddButton(page).click();
  const dialog = backlogDialog(page);
  await expect(dialog).toBeVisible();
  await expect(editor(dialog)).toBeVisible();
  return dialog;
}

async function openFromPalette(page: Page): Promise<Locator> {
  await page.keyboard.press(`${paletteModifier()}+Shift+P`);
  const input = page.getByPlaceholder('Type a command...');
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill('New Backlog Item');
  await page.getByRole('option', { name: /New Backlog Item/i }).click();
  await expect(input).toBeHidden();
  const dialog = backlogDialog(page);
  await expect(dialog).toBeVisible();
  await expect(editor(dialog)).toBeVisible();
  return dialog;
}

async function typeIntoEditor(page: Page, dialog: Locator, text: string): Promise<void> {
  await editor(dialog).click();
  await page.keyboard.type(text);
}

async function clearEditor(page: Page, dialog: Locator): Promise<void> {
  await editor(dialog).click();
  await page.keyboard.press(`${paletteModifier()}+a`);
  await page.keyboard.press('Backspace');
}

async function storedDraft(page: Page, chatroomId: string): Promise<string | null> {
  return page.evaluate((key) => localStorage.getItem(key), draftKey(chatroomId));
}

async function expectNoHorizontalScroll(page: Page, viewportWidth: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewportWidth);
}

async function expectHeaderOnOneRow(dialog: Locator): Promise<void> {
  const header = dialog.locator('[data-slot="fixed-modal-header"]');
  const title = dialog.locator('[data-slot="fixed-modal-title"]');
  const indicator = restoredIndicator(dialog);

  const headerBox = await header.boundingBox();
  const titleBox = await title.boundingBox();
  const indicatorBox = await indicator.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(titleBox).not.toBeNull();
  expect(indicatorBox).not.toBeNull();

  // The indicator adds no height: the header stays at 58px and the two share one row.
  expect(Math.abs((headerBox?.height ?? 0) - 58)).toBeLessThanOrEqual(2);
  expect(indicatorBox?.y ?? 0).toBeGreaterThanOrEqual((titleBox?.y ?? 0) - 2);
  expect((indicatorBox?.y ?? 0) + (indicatorBox?.height ?? 0)).toBeLessThanOrEqual(
    (titleBox?.y ?? 0) + (titleBox?.height ?? 0) + 2
  );
}

async function expectFooterOnOneRow(dialog: Locator): Promise<void> {
  // The Cancel button's parent is the footer row.
  const footer = dialog.getByRole('button', { name: 'Cancel' }).locator('..');
  const footerBox = await footer.boundingBox();
  expect(footerBox).not.toBeNull();
  expect(Math.abs((footerBox?.height ?? 0) - 58)).toBeLessThanOrEqual(2);

  const boxes = await footer.locator('button').evaluateAll((buttons) =>
    buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return { y: rect.y, height: rect.height };
    })
  );
  expect(boxes.length).toBeGreaterThanOrEqual(2);
  for (const box of boxes) {
    expect(Math.abs(box.y - boxes[0].y)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.height - 32)).toBeLessThanOrEqual(1);
  }
}

for (const viewport of VIEWPORTS) {
  test.describe(`backlog drafts (${viewport.name})`, { tag: [TAG_DOWNSTREAM] }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test.describe.configure({ timeout: 120_000 });

    test('restores a draft after each close path and a reload', async ({
      authenticatedPage: page,
    }) => {
      const room = await seedChatroom(page);
      await openChatroom(page, room.chatroomId);
      let dialog = await openFromSidebar(page, viewport.name);

      // Fresh open: placeholder, no indicator, no discard, submit disabled.
      await expect(dialog.locator(`[data-placeholder="${PLACEHOLDER}"]`)).toBeVisible();
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(discardButton(dialog)).toHaveCount(0);
      await expect(submitButton(dialog)).toBeDisabled();

      // Fresh typed text shows Discard draft and never the restored indicator.
      await typeIntoEditor(page, dialog, 'Draft one');
      await expect(discardButton(dialog)).toBeVisible();
      await expect(discardButton(dialog)).toBeEnabled();
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(submitButton(dialog)).toBeEnabled();

      // Deleting all text hides Discard draft at once; retyping keeps the indicator off.
      await clearEditor(page, dialog);
      await expect(discardButton(dialog)).toHaveCount(0);
      await expect(submitButton(dialog)).toBeDisabled();

      await typeIntoEditor(page, dialog, RESTORED_TEXT);
      await expect(discardButton(dialog)).toBeVisible();
      await expect(restoredIndicator(dialog)).toHaveCount(0);

      // Cancel closes and keeps the draft; the reopen restores it.
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(backlogDialog(page)).toHaveCount(0);

      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText(RESTORED_TEXT);
      await expect(restoredIndicator(dialog)).toHaveText('Draft restored');
      await expect(discardButton(dialog)).toBeVisible();
      await expect(discardButton(dialog)).toBeEnabled();
      await expect(submitButton(dialog)).toBeEnabled();
      await expect(page.getByRole('button', { name: 'Keep draft' })).toHaveCount(0);

      // Layout: one header row, one footer row, no horizontal scroll.
      await expectHeaderOnOneRow(dialog);
      await expectFooterOnOneRow(dialog);
      await expectNoHorizontalScroll(page, viewport.width);

      // The header close control keeps the draft.
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(backlogDialog(page)).toHaveCount(0);
      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText(RESTORED_TEXT);

      // Escape keeps the draft.
      await page.keyboard.press('Escape');
      await expect(backlogDialog(page)).toHaveCount(0);
      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText(RESTORED_TEXT);

      // The backdrop is only reachable when the dialog is smaller than the viewport.
      if (viewport.name === 'desktop') {
        await page.mouse.click(8, 8);
        await expect(backlogDialog(page)).toHaveCount(0);
        dialog = await openFromSidebar(page, viewport.name);
        await expect(editor(dialog)).toHaveText(RESTORED_TEXT);
      }

      // A page reload keeps the draft.
      await page.reload();
      await dismissSetupChecklistIfShown(page);
      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText(RESTORED_TEXT);
      await expect(restoredIndicator(dialog)).toHaveText('Draft restored');
    });

    test('asks for confirmation before discarding and returns focus', async ({
      authenticatedPage: page,
    }) => {
      const room = await seedChatroom(page);
      await openChatroom(page, room.chatroomId);
      let dialog = await openFromSidebar(page, viewport.name);

      await typeIntoEditor(page, dialog, 'Draft to discard');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(backlogDialog(page)).toHaveCount(0);

      // Dismiss from a restored draft with Keep draft: text and draft stay.
      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('Draft to discard');
      await discardButton(dialog).click();
      const confirm = page.getByRole('alertdialog');
      await expect(confirm).toBeVisible();
      await expect(confirm.getByRole('button', { name: 'Keep draft' })).toBeFocused();
      await confirm.getByRole('button', { name: 'Keep draft' }).click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(backlogDialog(page)).toBeVisible();
      await expect(discardButton(dialog)).toBeFocused();
      await expect(editor(dialog)).toHaveText('Draft to discard');
      expect(await storedDraft(page, room.chatroomId)).toContain('Draft to discard');

      // Escape dismisses only the confirmation.
      await discardButton(dialog).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(backlogDialog(page)).toBeVisible();
      await expect(discardButton(dialog)).toBeFocused();
      await expect(editor(dialog)).toHaveText('Draft to discard');

      // Confirm from a restored draft: both dialogs close and the draft is gone.
      await discardButton(dialog).click();
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(backlogDialog(page)).toHaveCount(0);
      expect(await storedDraft(page, room.chatroomId)).toBeNull();
      await expect(sidebarAddButton(page)).toBeFocused();

      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('');
      await expect(dialog.locator(`[data-placeholder="${PLACEHOLDER}"]`)).toBeVisible();
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(discardButton(dialog)).toHaveCount(0);

      // Confirm from fresh typed text: the same path clears it too.
      await typeIntoEditor(page, dialog, 'Fresh draft');
      await expect(discardButton(dialog)).toBeVisible();
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await discardButton(dialog).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(backlogDialog(page)).toHaveCount(0);
      expect(await storedDraft(page, room.chatroomId)).toBeNull();

      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('');
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(discardButton(dialog)).toHaveCount(0);
    });

    test('scopes the draft per chatroom, clears on submit, and restores from both entry points', async ({
      authenticatedPage: page,
    }) => {
      const room = await seedChatroom(page);
      const otherRoom = await seedChatroom(page);

      // Save through the sidebar add button, reopen through the command palette.
      await openChatroom(page, room.chatroomId);
      let dialog = await openFromSidebar(page, viewport.name);
      await typeIntoEditor(page, dialog, 'Keep this across entry points');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(backlogDialog(page)).toHaveCount(0);

      dialog = await openFromPalette(page);
      await expect(editor(dialog)).toHaveText('Keep this across entry points');
      await expect(restoredIndicator(dialog)).toHaveText('Draft restored');

      // Save through the command palette, reopen through the sidebar add button.
      await clearEditor(page, dialog);
      await typeIntoEditor(page, dialog, 'Palette saved draft');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(backlogDialog(page)).toHaveCount(0);

      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('Palette saved draft');
      await page.keyboard.press('Escape');
      await expect(backlogDialog(page)).toHaveCount(0);

      // Another chatroom opens empty and never shows this draft.
      await openChatroom(page, otherRoom.chatroomId);
      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('');
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(discardButton(dialog)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(backlogDialog(page)).toHaveCount(0);

      // Returning to the first chatroom restores its own draft.
      await openChatroom(page, room.chatroomId);
      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('Palette saved draft');
      await expect(restoredIndicator(dialog)).toHaveText('Draft restored');

      // A successful submit clears the draft and the next open is empty.
      await submitButton(dialog).click();
      await expect(backlogDialog(page)).toHaveCount(0);
      expect(await storedDraft(page, room.chatroomId)).toBeNull();

      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('');
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(discardButton(dialog)).toHaveCount(0);

      // Whitespace-only content stores no draft.
      await typeIntoEditor(page, dialog, '   ');
      await expect(discardButton(dialog)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(backlogDialog(page)).toHaveCount(0);
      expect(await storedDraft(page, room.chatroomId)).toBeNull();

      dialog = await openFromSidebar(page, viewport.name);
      await expect(editor(dialog)).toHaveText('');
      await expect(restoredIndicator(dialog)).toHaveCount(0);
      await expect(discardButton(dialog)).toHaveCount(0);
    });
  });
}
