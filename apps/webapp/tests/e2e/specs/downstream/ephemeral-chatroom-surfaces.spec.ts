import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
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

/** The first visit auto-opens the setup checklist; close it so the page is interactive. */
async function dismissSetupChecklist(page: Page): Promise<void> {
  const close = page.getByRole('dialog').getByLabel('Close').first();
  await close.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
  if (await close.isVisible()) await close.click();
}

async function openParent(page: Page, parentChatroomId: string): Promise<void> {
  await page.goto(`/app/chatroom?id=${parentChatroomId}`);
  await dismissSetupChecklist(page);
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
  // The dialog stays mounted but hidden, so a count assertion would fail.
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
    await dismissSetupChecklist(page);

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
    // Scope to the switcher dialog; the sidebar has the same placeholder.
    await expect(page.getByRole('dialog').getByPlaceholder('Search chatrooms...')).toBeVisible({
      timeout: 15_000,
    });
    for (const name of Object.values(CHILD_NAMES)) {
      await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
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
