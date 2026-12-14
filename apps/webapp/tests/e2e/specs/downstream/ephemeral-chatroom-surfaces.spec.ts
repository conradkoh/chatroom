import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM, TAG_MAIN } from '../../support/tags';
import { readSessionId } from '../../support/wizard-seed';

/**
 * The ephemeral chatroom surfaces, proved without a host or Docker.
 *
 * The gated `e2e.seedEphemeralChatroomSurfaces` mutation owns the parent
 * workspace, the fleet presence, the Docker capability and every child phase,
 * so these specs read the same queries the product reads. A real palette click
 * still creates one child through `chatrooms.createEphemeralChatroom`.
 */

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 1000 },
] as const;

const CHILD_NAMES = {
  preparing: 'Preparing child',
  starting: 'Starting child',
  ready: 'Ready child',
  failed: 'Failed child',
  deleting: 'Deleting child',
  'delete-failed': 'Delete failed child',
} as const;

interface SeededRoom {
  client: ConvexHttpClient;
  sessionId: SessionId;
  parentChatroomId: Id<'chatroom_rooms'>;
}

async function createParent(page: Page): Promise<SeededRoom> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const parentChatroomId = await client.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  return { client, sessionId, parentChatroomId };
}

async function seedEligibility(room: SeededRoom, scenario: 'eligible' | 'host-offline') {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.parentChatroomId,
    eligibility: scenario,
  });
}

async function seedAllPhases(room: SeededRoom): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.parentChatroomId,
    eligibility: 'eligible',
    children: Object.entries(CHILD_NAMES).map(([phase, name]) => ({
      phase: phase as keyof typeof CHILD_NAMES,
      name,
      ...(phase === 'ready' ? { agentStatus: 'working' as const, hasUnread: true } : {}),
      ...(phase === 'failed'
        ? { errorCategory: 'docker-unavailable' as const, failedStep: 'prepare-image' as const }
        : {}),
      ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
    })),
  });
}

/**
 * One ready child with a host credential warning and one failed child that also
 * carries a code. The failed row proves the failure line wins.
 */
async function seedWarning(room: SeededRoom): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.parentChatroomId,
    eligibility: 'eligible',
    children: [
      { phase: 'ready', name: 'Warned child', credentialWarning: 'gh-unauthenticated' },
      {
        phase: 'failed',
        name: 'Failed child',
        errorCategory: 'docker-unavailable',
        credentialWarning: 'git-missing',
      },
    ],
  });
}

/** A seeded room can be past setup; dismiss the dialog only when it appears. */
async function openParent(page: Page, parentChatroomId: string): Promise<void> {
  await page.goto(`/app/chatroom?id=${parentChatroomId}`);
  await dismissSetupChecklistIfShown(page);
}

/**
 * The listing sidebar is CSS-hidden below 1024px but still mounted, so every
 * row selector is scoped through the sheet. An unscoped row query would also
 * match the hidden sidebar rows.
 */
async function openSheet(page: Page, parentChatroomId: string) {
  await openParent(page, parentChatroomId);
  const trigger = page.getByRole('button', { name: /Chatroom:.*Open menu/i });
  // The modal marks the app root aria-hidden, so read the title before opening.
  const parentName = (await trigger.getAttribute('title')) ?? '';
  await trigger.click();
  await page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' }).click();
  const sheet = page.getByTestId('ephemeral-sheet');
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  return { sheet, parentName };
}

function paletteModifier(): string {
  return process.platform === 'darwin' ? 'Meta' : 'Control';
}

async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press(`${paletteModifier()}+Shift+P`);
  await expect(page.getByPlaceholder('Type a command...')).toBeVisible({ timeout: 15_000 });
}

async function closePalette(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  // The command dialog stays mounted and hidden, so count is not the closed signal.
  await expect(page.getByPlaceholder('Type a command...')).toBeHidden();
}

function childRow(page: Page, phase: keyof typeof CHILD_NAMES) {
  return page.locator(`[data-testid="ephemeral-child-row"][data-phase="${phase}"]`);
}

async function expectReadyControls(ready: Locator) {
  await expect(ready.getByTestId('ephemeral-child-state')).toHaveCount(0);
  await expect(ready.getByTestId('ephemeral-child-dot')).toHaveClass(/bg-chatroom-status-info/);
  await expect(ready.getByRole('button', { name: 'Stop agents and command runs' })).toBeVisible();
  await expect(ready.getByRole('button', { name: 'Restart agents' })).toBeVisible();
}

async function expectArchivedLast(surface: Locator, chatroomId: string) {
  const archived = surface.locator(
    `[data-testid="ephemeral-child-row"][data-chatroom-id="${chatroomId}"]`
  );
  await expect(archived).toHaveAttribute('data-archived', 'true', { timeout: 15_000 });
  await expect(archived.getByTestId('ephemeral-child-state')).toHaveText('Archived');
  await expect(archived.getByTestId('ephemeral-child-dot')).toHaveClass(
    /bg-chatroom-text-muted.*opacity-40/
  );
  await expect(archived.getByTestId('ephemeral-child-cleanup')).toHaveText(
    'Removing the ephemeral machine…'
  );
  await expect(
    archived.getByRole('button', {
      name: /^(Stop agents and command runs|Start agents|Restart agents|Chatroom actions)$/,
    })
  ).toHaveCount(0);
  await expect(surface.getByTestId('ephemeral-child-row').last()).toHaveAttribute(
    'data-chatroom-id',
    chatroomId
  );
  await expect(surface.getByTestId('ephemeral-child-row')).toHaveCount(6);
  return archived;
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false
  );
}

const APP_LISTING_VIEWPORTS = [
  { name: 'small', width: 320, height: 568 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1000 },
] as const;

type ListingSurface = 'card' | 'table';
type ListingTheme = 'light' | 'dark';

async function setTheme(page: Page, theme: ListingTheme): Promise<void> {
  await page.evaluate((value) => {
    localStorage.setItem('theme', value);
    document.documentElement.classList.toggle('dark', value === 'dark');
  }, theme);
  if (theme === 'dark') {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(true);
  }
}

function expectSquareBox(box: { width: number; height: number } | null, side: number): void {
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(side);
  expect(Math.round(box!.height)).toBe(side);
}

async function readTypography(
  locator: Locator
): Promise<{ textTransform: string; fontSize: string }> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return { textTransform: style.textTransform, fontSize: style.fontSize };
  });
}

async function expectListingRowsAttached(
  group: Locator,
  bounds: Locator,
  parentName: Locator,
  viewportWidth: number
): Promise<void> {
  const rows = group.getByTestId('ephemeral-child-row');
  await expect(rows).toHaveCount(6);
  const boundsBox = await bounds.boundingBox();
  expect(boundsBox).not.toBeNull();
  for (let index = 0; index < 6; index += 1) {
    const row = rows.nth(index);
    await expect(row).toHaveAttribute('data-density', 'listing');
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(boundsBox!.x + boundsBox!.width + 0.5);
  }

  const ready = group.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]');
  const childName = ready.locator('[role="button"] > span').first();
  const childType = await readTypography(childName);
  const parentType = await readTypography(parentName);
  expect(childType.textTransform).toBe('uppercase');
  // The global mobile scale sets `--text-xs` to 10px below 641px; the child
  // must match the parent card or table name at every viewport.
  expect(childType.fontSize).toBe(parentType.fontSize);
  if (viewportWidth >= 768) expect(childType.fontSize).toBe('12px');

  const menu = ready.getByRole('button', { name: 'Chatroom actions' });
  expectSquareBox(await menu.boundingBox(), 28);
  const retry = group
    .locator('[data-testid="ephemeral-child-row"][data-phase="failed"]')
    .getByRole('button', { name: 'Retry setup' });
  expectSquareBox(await retry.boundingBox(), 28);
}

async function listingThemeColors(
  group: Locator,
  surface: ListingSurface
): Promise<{ border: string; name: string }> {
  return group.evaluate((el, surfaceKind) => {
    const rowName = el.querySelector(
      '[data-testid="ephemeral-child-row"][data-phase="ready"] [role="button"] > span'
    );
    const groupStyle = getComputedStyle(el);
    return {
      border: surfaceKind === 'card' ? groupStyle.borderTopColor : groupStyle.borderBottomColor,
      name: rowName ? getComputedStyle(rowName).color : '',
    };
  }, surface);
}

for (const viewport of VIEWPORTS) {
  test.describe(`ephemeral chatroom palette (${viewport.name})`, { tag: [TAG_DOWNSTREAM] }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test.describe.configure({ timeout: 120_000 });

    test('shows the row after New Chatroom, disabled with its reason, then enabled', async ({
      authenticatedPage: page,
    }) => {
      const room = await createParent(page);
      await seedEligibility(room, 'host-offline');
      await openParent(page, room.parentChatroomId);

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
      // The sidebar is mounted but CSS-hidden below the lg breakpoint.
      await expect(page.getByTestId('ephemeral-child-row')).toHaveCount(1, { timeout: 15_000 });
      if (viewport.name === 'desktop') {
        await expect(childRow(page, 'preparing')).toBeVisible();
      }
      await expectNoHorizontalScroll(page);
    });
  });
}

test.describe('ephemeral chatroom nested rows', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });
  test.describe.configure({ timeout: 120_000 });

  test('shows live status, controls, menus and archived history', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await seedAllPhases(room);
    await openParent(page, room.parentChatroomId);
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

    const failedName = group
      .locator('[data-phase="failed"]')
      .getByRole('button', { name: `${CHILD_NAMES.failed}, Failed` });
    await expect(failedName).toHaveAttribute('aria-haspopup', 'menu');
    for (const key of ['Shift+F10', 'ContextMenu', 'Enter', 'Space']) {
      await failedName.focus();
      await page.keyboard.press(key);
      await expect(page.getByRole('menuitem', { name: 'Archive Chat' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(failedName).toBeFocused();
    }
    for (const phase of ['deleting', 'delete-failed']) {
      const row = group.locator(`[data-phase="${phase}"]`);
      await expect(row.locator('[role="button"]')).toHaveCount(0);
      await row.click({ button: 'right' });
      await expect(page.getByRole('menuitem')).toHaveCount(0);
    }

    // Enter opens a ready room and its history.
    await readyName.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyId}`));
    await dismissSetupChecklistIfShown(page);
    await openPalette(page);
    await expect(page.getByRole('option', { name: /New Ephemeral Chatroom/i })).toHaveCount(0);
    await closePalette(page);
    await openParent(page, room.parentChatroomId);

    await room.client.mutation(api.chatrooms.markAsUnread, {
      sessionId: room.sessionId,
      chatroomId: readyId as Id<'chatroom_rooms'>,
    });
    await ready.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mark as Read' }).click();
    await ready.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Mark as Unread' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Archive Chat' }).click();
    await expect(
      page.getByText('Its ephemeral machine and copied workspace are removed.')
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(ready).not.toHaveAttribute('data-archived', 'true');
    await ready.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Archive Chat' }).click();
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    const archived = await expectArchivedLast(group, readyId);
    await archived.click({ button: 'right' });
    await expect(page.getByRole('menuitem')).toHaveCount(0);
    await archived.getByRole('button', { name: CHILD_NAMES.ready }).click();
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyId}`));
    await dismissSetupChecklistIfShown(page);
    await openParent(page, room.parentChatroomId);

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

  test('offers one recovery item for an archived failed cleanup', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId: room.sessionId,
      parentChatroomId: room.parentChatroomId,
      children: [
        { phase: 'ready', name: 'Archived child', archived: true, cleanupState: 'failed' },
      ],
    });
    await openParent(page, room.parentChatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    const archived = group.getByTestId('ephemeral-child-row');
    await expect(archived.getByTestId('ephemeral-child-state')).toHaveText('Archived');
    await expect(archived.getByTestId('ephemeral-child-cleanup')).toHaveText(
      'The machine was not removed. The host is offline.'
    );
    await archived.click({ button: 'right' });
    await expect(page.getByRole('menuitem')).toHaveCount(1);
    await page.getByRole('menuitem', { name: 'Retry machine cleanup' }).click();
    await expect(archived.getByTestId('ephemeral-child-cleanup')).toHaveText(
      'Removing the ephemeral machine…'
    );
  });

  test('hides the mobile listing entry and sheet at 1024px and wider', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await seedAllPhases(room);
    await openParent(page, room.parentChatroomId);

    await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
    await expect(page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' })).toHaveCount(0);
    await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);
  });

  test('keeps ephemeral children out of the desktop /app listing and shows only the ready child in the switcher', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await seedAllPhases(room);

    // At 1440px the /app listing shows no child group.
    await page.goto('/app');
    for (const name of Object.values(CHILD_NAMES)) {
      await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    }

    await page.keyboard.press(`${paletteModifier()}+K`);
    // /app also renders a page-level search input with the same placeholder; the
    // switcher one lives inside the command dialog.
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByPlaceholder('Search chatrooms...')).toBeVisible({
      timeout: 15_000,
    });
    // Only the ready child has a row in the switcher.
    for (const [phase, name] of Object.entries(CHILD_NAMES)) {
      await expect(dialog.getByText(name, { exact: true })).toHaveCount(phase === 'ready' ? 1 : 0);
    }
    await page.keyboard.press('Escape');
  });

  test('shows one muted host warning and keeps the failure line alone', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await seedWarning(room);
    await openParent(page, room.parentChatroomId);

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
    await expect(failed.getByTestId('ephemeral-child-failure')).toHaveText('Docker unavailable');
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
    const room = await createParent(page);
    await openParent(page, room.parentChatroomId);

    await expect(page.getByText('Chatrooms', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('ephemeral-children')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });
});

const MOBILE_VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'small', width: 320, height: 568 },
  // The sidebar is hidden from 768px up to 1024px too, so the entry must not use the 768px gate.
  { name: 'tablet', width: 900, height: 1000 },
] as const;

for (const viewport of MOBILE_VIEWPORTS) {
  /**
   * Each mobile viewport checks the entry, the sheet body and the archive path.
   * The row selectors stay scoped through the sheet; see `openSheet`.
   */
  test.describe(
    `ephemeral chatroom mobile listing (${viewport.name})`,
    { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
    () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      test.describe.configure({ timeout: 120_000 });

      test('reaches a ready child and keeps its archived history', async ({
        authenticatedPage: page,
      }) => {
        const room = await createParent(page);
        await seedAllPhases(room);

        const { sheet, parentName } = await openSheet(page, room.parentChatroomId);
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
        await expect(page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' })).toHaveCount(
          0
        );
        await page.keyboard.press('Escape');

        const reopened = await openSheet(page, room.parentChatroomId);
        const archiveTarget = reopened.sheet.locator(
          '[data-testid="ephemeral-child-row"][data-phase="ready"]'
        );
        await expectReadyControls(archiveTarget);
        await archiveTarget.getByRole('button', { name: 'Chatroom actions' }).click();
        await expect(page.getByRole('menuitem', { name: 'Mark as Unread' })).toBeVisible();
        await page.getByRole('menuitem', { name: 'Archive Chat' }).click();
        await expect(page.getByText('Archive this ephemeral chatroom?')).toBeVisible();
        await expect(
          page.getByText('Its ephemeral machine and copied workspace are removed.')
        ).toBeVisible();
        await page.getByRole('button', { name: 'Archive', exact: true }).click();
        await expect(page.getByText('Archive this ephemeral chatroom?')).toHaveCount(0);
        await expect(reopened.sheet.getByRole('button', { name: 'Close' })).toBeFocused();
        const archived = await expectArchivedLast(reopened.sheet, readyChatroomId!);
        await expect(
          reopened.sheet.getByRole('button', { name: 'Delete ephemeral chatroom' })
        ).toHaveCount(0);
        await archived.getByRole('button', { name: CHILD_NAMES.ready }).click();
        await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
        await expectNoHorizontalScroll(page);
      });

      test('shows the host warning under the panel row', async ({ authenticatedPage: page }) => {
        const room = await createParent(page);
        await seedWarning(room);

        const { sheet } = await openSheet(page, room.parentChatroomId);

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
      });

      test('shows the empty state for a parent with no children', async ({
        authenticatedPage: page,
      }) => {
        const room = await createParent(page);

        const { sheet } = await openSheet(page, room.parentChatroomId);
        await expect(sheet.getByTestId('ephemeral-sheet-empty')).toBeVisible();
        await expect(sheet.getByText('No ephemeral chatrooms yet.')).toBeVisible();
        await expect(
          sheet.getByText('Run New Ephemeral Chatroom from the Command Palette.')
        ).toBeVisible();
        await expectNoHorizontalScroll(page);
      });
    }
  );
}

for (const viewport of APP_LISTING_VIEWPORTS) {
  test.describe(
    `ephemeral chatroom /app listing (${viewport.name})`,
    { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
    () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      test.describe.configure({ timeout: 120_000 });

      test('renders compact listing rows in grid and table views in both themes', async ({
        authenticatedPage: page,
      }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const room = await createParent(page);
        await seedAllPhases(room);
        await page.goto('/app');

        const group = page.getByTestId('listing-ephemeral-children');
        const themeColors: Record<string, { border: string; name: string }> = {};
        const rowBoxes: Record<string, { width: number; height: number }> = {};

        for (const theme of ['light', 'dark'] as const) {
          await setTheme(page, theme);
          for (const view of ['grid', 'table'] as const) {
            await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
            const surface: ListingSurface = view === 'grid' ? 'card' : 'table';
            await expect(group).toBeVisible({ timeout: 15_000 });
            await expect(group).toHaveAttribute('data-surface', surface);
            await expect(group).toHaveClass(surface === 'card' ? /border-t/ : /border-b/);
            await expectNoHorizontalScroll(page);

            if (surface === 'card') {
              const cardSurface = page.locator(
                `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.parentChatroomId}"] [data-testid="chatroom-card-surface"]`
              );
              const parentName = cardSurface.locator('[role="button"] span.text-xs').first();
              await expectListingRowsAttached(group, cardSurface, parentName, viewport.width);
            } else {
              const table = group.locator('xpath=..');
              const parentName = group
                .locator('xpath=preceding-sibling::*[1]')
                .locator('span.text-xs')
                .first();
              await expectListingRowsAttached(group, table, parentName, viewport.width);
            }

            const key = `${theme}-${view}`;
            themeColors[key] = await listingThemeColors(group, surface);
            const box = await group
              .locator('[data-testid="ephemeral-child-row"][data-phase="ready"]')
              .boundingBox();
            expect(box).not.toBeNull();
            rowBoxes[key] = { width: Math.round(box!.width), height: Math.round(box!.height) };
            await expectNoHorizontalScroll(page);
          }
        }

        for (const view of ['grid', 'table'] as const) {
          const light = themeColors[`light-${view}`];
          const dark = themeColors[`dark-${view}`];
          expect(dark.border).not.toBe(light.border);
          expect(dark.name).not.toBe(light.name);
          expect(rowBoxes[`dark-${view}`]).toEqual(rowBoxes[`light-${view}`]);
        }
      });
    }
  );
}

test.describe(
  'ephemeral chatroom /app listing breakpoint',
  { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
  () => {
    test.use({ viewport: { width: 1024, height: 1000 } });
    test.describe.configure({ timeout: 120_000 });

    test('renders no listing child group at 1024px and wider in either view', async ({
      authenticatedPage: page,
    }) => {
      const room = await createParent(page);
      await seedAllPhases(room);
      await page.goto('/app');

      await expect(page.locator('[data-testid="chatroom-card-cell"]').first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId('listing-ephemeral-children')).toHaveCount(0);
      await expect(page.getByTestId('ephemeral-child-row')).toHaveCount(0);
      await expectNoHorizontalScroll(page);

      await page.getByTitle('Table view').click();
      await expect(page.getByText('Name', { exact: true })).toBeVisible();
      await expect(page.getByTestId('listing-ephemeral-children')).toHaveCount(0);
      await expect(page.getByTestId('ephemeral-child-row')).toHaveCount(0);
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
    const room = await createParent(page);
    await seedAllPhases(room);

    const { sheet } = await openSheet(page, room.parentChatroomId);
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
