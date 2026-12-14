import type { Page } from '@playwright/test';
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

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false
  );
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

  test('renders the six phases and runs retry, navigate and delete', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await seedAllPhases(room);
    await openParent(page, room.parentChatroomId);

    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('ephemeral-child-row')).toHaveCount(6);

    // Newest first: the seeder inserts in phase order, so the display reverses it.
    expect(
      await page
        .getByTestId('ephemeral-child-row')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-phase')))
    ).toEqual(['delete-failed', 'deleting', 'failed', 'ready', 'starting', 'preparing']);

    for (const [phase, word] of [
      ['preparing', 'Preparing'],
      ['starting', 'Starting'],
      ['ready', 'Ready'],
      ['failed', 'Failed'],
      ['deleting', 'Deleting'],
      ['delete-failed', 'Delete failed'],
    ] as const) {
      await expect(childRow(page, phase).getByTestId('ephemeral-child-state')).toHaveText(word);
    }

    // Only the ready row is navigable.
    for (const phase of ['preparing', 'starting', 'failed', 'deleting', 'delete-failed'] as const) {
      await expect(childRow(page, phase).locator('[role="button"]')).toHaveCount(0);
    }
    await expect(childRow(page, 'ready').locator('[role="button"]')).toHaveCount(1);

    // A failed row names the category and the optional step, then offers both actions.
    await expect(childRow(page, 'failed').getByTestId('ephemeral-child-failure')).toHaveText(
      'Docker unavailable · Prepare the image'
    );
    await expect(
      childRow(page, 'failed').getByRole('button', { name: 'Retry setup' })
    ).toBeVisible();
    await expect(
      childRow(page, 'failed').getByRole('button', { name: 'Delete ephemeral chatroom' })
    ).toBeVisible();

    // A delete-failed row maps the host code and never shows it raw.
    const deleteFailedLine = childRow(page, 'delete-failed').getByTestId('ephemeral-child-failure');
    await expect(deleteFailedLine).toHaveText('Host is not connected. Start it, then retry.');
    await expect(deleteFailedLine).not.toContainText('host-offline');

    // The ready row navigates to the child.
    const readyChatroomId = await childRow(page, 'ready').getAttribute('data-chatroom-id');
    expect(readyChatroomId).toBeTruthy();
    await childRow(page, 'ready').getByRole('button', { name: CHILD_NAMES.ready }).click();
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
    await dismissSetupChecklistIfShown(page);

    // From an ephemeral chatroom the palette offers no ephemeral row.
    await openPalette(page);
    await expect(page.getByRole('option', { name: /New Ephemeral Chatroom/i })).toHaveCount(0);
    await closePalette(page);

    await openParent(page, room.parentChatroomId);

    // Retry setup starts one new attempt for the same child.
    await childRow(page, 'failed').getByRole('button', { name: 'Retry setup' }).click();
    await expect(childRow(page, 'preparing')).toHaveCount(2, { timeout: 15_000 });
    await expect(childRow(page, 'failed')).toHaveCount(0);
    await expect(page.getByTestId('ephemeral-child-row')).toHaveCount(6);

    // Delete always confirms first; Cancel changes nothing.
    await childRow(page, 'ready')
      .getByRole('button', { name: 'Delete ephemeral chatroom' })
      .click();
    await expect(page.getByText('Delete ephemeral chatroom?')).toBeVisible();
    await expect(
      page.getByText(
        'Its machine and copied workspace are removed from the host. This cannot be undone.'
      )
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Delete ephemeral chatroom?')).toHaveCount(0);
    await expect(childRow(page, 'ready')).toBeVisible();

    // Confirm moves the row to Deleting and removes its actions.
    await childRow(page, 'ready')
      .getByRole('button', { name: 'Delete ephemeral chatroom' })
      .click();
    await page.getByRole('button', { name: 'Delete chatroom' }).click();
    await expect(childRow(page, 'deleting')).toHaveCount(2, { timeout: 15_000 });

    // A delete-failed row retries through the delete mutation.
    await childRow(page, 'delete-failed').getByRole('button', { name: 'Retry delete' }).click();
    await expect(childRow(page, 'delete-failed')).toHaveCount(0, { timeout: 15_000 });
    await expect(childRow(page, 'deleting')).toHaveCount(3, { timeout: 15_000 });

    await expectNoHorizontalScroll(page);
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

  test('keeps ephemeral children out of /app and the switcher', async ({
    authenticatedPage: page,
  }) => {
    const room = await createParent(page);
    await seedAllPhases(room);

    await page.goto('/app');
    for (const name of Object.values(CHILD_NAMES)) {
      await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    }

    await page.keyboard.press(`${paletteModifier()}+K`);
    // /app also renders a page-level search input with the same placeholder; the
    // switcher one lives inside the command dialog.
    await expect(page.getByRole('dialog').getByPlaceholder('Search chatrooms...')).toBeVisible({
      timeout: 15_000,
    });
    for (const name of Object.values(CHILD_NAMES)) {
      await expect(page.getByText(name, { exact: true })).toHaveCount(0);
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
    await expect(ready.getByRole('button', { name: 'Warned child' })).toBeVisible();
    await expect(ready.getByRole('button', { name: 'Delete ephemeral chatroom' })).toBeVisible();

    const failed = group.locator('[data-testid="ephemeral-child-row"][data-phase="failed"]');
    await expect(failed.getByTestId('ephemeral-child-failure')).toHaveText('Docker unavailable');
    await expect(failed.getByTestId('ephemeral-child-credential-warning')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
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
   * Each mobile viewport checks the entry, the sheet body and the delete path.
   * The row selectors stay scoped through the sheet; see `openSheet`.
   */
  test.describe(
    `ephemeral chatroom mobile listing (${viewport.name})`,
    { tag: [TAG_DOWNSTREAM, TAG_MAIN] },
    () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      test.describe.configure({ timeout: 120_000 });

      test('reaches a ready child and removes a child through the confirm', async ({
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
          ['ready', 'Ready'],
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
        const deleteTarget = reopened.sheet.locator(
          '[data-testid="ephemeral-child-row"][data-phase="failed"]'
        );
        const deleteChatroomId = await deleteTarget.getAttribute('data-chatroom-id');
        expect(deleteChatroomId).toBeTruthy();

        await deleteTarget.getByRole('button', { name: 'Delete ephemeral chatroom' }).click();
        await expect(page.getByText('Delete ephemeral chatroom?')).toBeVisible();
        await page.getByRole('button', { name: 'Delete chatroom' }).click();
        await expect(page.getByText('Delete ephemeral chatroom?')).toHaveCount(0);

        // The confirm dialog returns focus to the sheet's Close button on a confirmed delete.
        await expect(reopened.sheet.getByRole('button', { name: 'Close' })).toBeFocused();

        const deletingRow = reopened.sheet.locator(
          `[data-testid="ephemeral-child-row"][data-chatroom-id="${deleteChatroomId}"]`
        );
        await expect(deletingRow.getByTestId('ephemeral-child-state')).toHaveText('Deleting', {
          timeout: 15_000,
        });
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
        await expect(ready.getByTestId('ephemeral-child-state')).toHaveText('Ready');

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
