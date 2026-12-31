import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import { expect, test } from '../../fixtures/downstream.fixture';
import { createChatroom, openChatroom, type SeededChatroom } from '../../support/chatroom-seed';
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

const BRANCH_NAMES = {
  known: 'Branch known child',
  detached: 'Branch detached child',
  long: 'Branch long child',
  none: 'Branch none child',
  starting: 'Branch starting child',
} as const;

const LONG_BRANCH = `feat/${'x'.repeat(59)}`;

async function seedEligibility(room: SeededChatroom, scenario: 'eligible' | 'host-offline') {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: scenario,
  });
}

async function seedAllPhases(room: SeededChatroom): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: Object.entries(CHILD_NAMES).map(([phase, name]) => ({
      phase: phase as keyof typeof CHILD_NAMES,
      name,
      ...(phase === 'ready' ? { agentStatus: 'working' as const, hasUnread: true } : {}),
      ...(phase === 'failed' ? { errorCategory: 'workspace-copy-failed' as const } : {}),
      ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
    })),
  });
}

/**
 * One ready child with a host credential warning and one failed child that also
 * carries a code. The failed row proves the failure line wins.
 */
async function seedWarning(room: SeededChatroom): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: [
      { phase: 'ready', name: 'Warned child', credentialWarning: 'gh-unauthenticated' },
      {
        phase: 'failed',
        name: 'Failed child',
        errorCategory: 'workspace-copy-failed',
        credentialWarning: 'git-missing',
      },
    ],
  });
}

const CHILD_PHASES = Object.keys(CHILD_NAMES) as (keyof typeof CHILD_NAMES)[];

/** Phases where the setup progress header is visible. The header is hidden for
 * `ready`, `deleting`, `delete-failed`, and archived children. */
const HEADER_PHASES = new Set<keyof typeof CHILD_NAMES>(['preparing', 'starting', 'failed']);

/**
 * Seed one child per phase and return each child id by phase. The starting child
 * carries a credential warning, the failed child names a failed step, and the
 * ready child reports a running agent.
 */
async function seedChildPages(
  room: SeededChatroom
): Promise<Record<keyof typeof CHILD_NAMES, Id<'chatroom_rooms'>>> {
  const result = await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: CHILD_PHASES.map((phase) => ({
      phase,
      name: CHILD_NAMES[phase],
      ...(phase === 'starting' ? { credentialWarning: 'gh-missing' as const } : {}),
      ...(phase === 'ready' ? { agentStatus: 'working' as const } : {}),
      ...(phase === 'failed'
        ? {
            errorCategory: 'workspace-copy-failed' as const,
            failedStep: 'copy-workspace' as const,
          }
        : {}),
      ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
    })),
  });
  return Object.fromEntries(
    CHILD_PHASES.map((phase, index) => [phase, result.childChatroomIds[index]!])
  ) as Record<keyof typeof CHILD_NAMES, Id<'chatroom_rooms'>>;
}

/**
 * The listing sidebar is CSS-hidden below 1024px but still mounted, so every
 * row selector is scoped through the sheet. An unscoped row query would also
 * match the hidden sidebar rows.
 */
async function openSheet(page: Page, parentChatroomId: Id<'chatroom_rooms'>) {
  await openChatroom(page, parentChatroomId);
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

/**
 * The Cmd+K switcher attaches its keydown listener during hydration. Wait for the
 * /app listing heading, which renders only once the client has taken over, before
 * pressing the shortcut: a press before then is lost and the dialog never opens.
 */
async function waitForAppListingReady(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Chatrooms', exact: true })).toBeVisible({
    timeout: 15_000,
  });
}

async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press(`${paletteModifier()}+Shift+P`);
  await expect(page.getByPlaceholder('Type a command...')).toBeVisible({ timeout: 15_000 });
  // The virtualized list renders no option rows on its first frame, then
  // measures its scroll container. Wait for the first row before any read.
  await expect(page.getByRole('option').first()).toBeVisible({ timeout: 15_000 });
}

async function closePalette(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  // The command dialog stays mounted and hidden, so count is not the closed signal.
  await expect(page.getByPlaceholder('Type a command...')).toBeHidden();
}

async function expectReadyControls(ready: Locator) {
  await expect(ready.getByTestId('ephemeral-child-state')).toHaveCount(0);
  await expect(ready.getByTestId('ephemeral-child-dot')).toHaveClass(/bg-chatroom-status-info/);
  await expect(ready.getByRole('button', { name: 'Stop agents and command runs' })).toBeVisible();
  await expect(ready.getByRole('button', { name: 'Restart agents' })).toBeVisible();
}

const RECOVERY_NAMES = {
  active: 'Active child',
  failedNew: 'Failed new child',
  failedOld: 'Failed old child',
} as const;

async function seedRecoveryScenario(room: SeededChatroom): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: [
      { phase: 'ready', name: RECOVERY_NAMES.active },
      {
        phase: 'ready',
        name: RECOVERY_NAMES.failedOld,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
      {
        phase: 'ready',
        name: RECOVERY_NAMES.failedNew,
        archived: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ],
  });
}

async function seedSingleReadyChild(room: SeededChatroom, name: string): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: [{ phase: 'ready', name }],
  });
}

/** Five children covering the known, detached, long, missing and starting branch states. */
async function seedBranchChildren(
  room: SeededChatroom
): Promise<Record<keyof typeof BRANCH_NAMES, Id<'chatroom_rooms'>>> {
  const result = await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: [
      { phase: 'ready', name: BRANCH_NAMES.known, branch: 'feat/invoices', agentStatus: 'working' },
      { phase: 'ready', name: BRANCH_NAMES.detached, branch: 'HEAD' },
      { phase: 'ready', name: BRANCH_NAMES.long, branch: LONG_BRANCH },
      { phase: 'ready', name: BRANCH_NAMES.none },
      { phase: 'starting', name: BRANCH_NAMES.starting, branch: 'feat/starting' },
    ],
  });
  return Object.fromEntries(
    (Object.keys(BRANCH_NAMES) as (keyof typeof BRANCH_NAMES)[]).map((key, index) => [
      key,
      result.childChatroomIds[index]!,
    ])
  ) as Record<keyof typeof BRANCH_NAMES, Id<'chatroom_rooms'>>;
}

function branchRow(surface: Locator, name: string): Locator {
  return surface.locator(`[data-testid="ephemeral-child-row"]:has-text("${name}")`);
}

async function expectOptionHeight(option: Locator, height: number): Promise<void> {
  const box = await option.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.height)).toBe(height);
}

async function expectRowActionsInside(row: Locator): Promise<void> {
  const rowBox = await row.boundingBox();
  expect(rowBox).not.toBeNull();
  const buttons = row.getByRole('button');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    const box = await buttons.nth(index).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(rowBox!.x - 0.5);
    expect(box!.x + box!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 0.5);
  }
}

/** Force the next cleanup retry mutation to reject in the browser, then succeed. */
async function forceNextRetryCleanupFailure(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const OriginalWebSocket = window.WebSocket;
    if (!OriginalWebSocket) return;
    const state = window as unknown as { __failNextRetryCleanup?: boolean };
    class FailingRetryWebSocket extends OriginalWebSocket {
      send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        try {
          const message = typeof data === 'string' ? JSON.parse(data) : null;
          if (
            message?.type === 'Mutation' &&
            typeof message.udfPath === 'string' &&
            message.udfPath.includes('retryEphemeralArchiveCleanup') &&
            state.__failNextRetryCleanup
          ) {
            state.__failNextRetryCleanup = false;
            const response = {
              type: 'MutationResponse',
              requestId: message.requestId,
              success: false,
              result: 'forced retry failure',
              logLines: [],
            };
            queueMicrotask(() => {
              this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(response) }));
            });
            return;
          }
        } catch {
          // Fall through to the real socket for non-JSON frames.
        }
        super.send(data);
      }
    }
    window.WebSocket = FailingRetryWebSocket as typeof WebSocket;
  });
}

async function enableNextRetryCleanupFailure(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __failNextRetryCleanup?: boolean }).__failNextRetryCleanup = true;
  });
}

/** Hold the next setup retry mutation frame so the header busy state is observable. */
async function delayNextRetrySetup(page: Page, delayMs: number): Promise<void> {
  await page.addInitScript((delay) => {
    const OriginalWebSocket = window.WebSocket;
    if (!OriginalWebSocket) return;
    const state = window as unknown as { __delayNextRetrySetup?: boolean };
    class DelayingRetryWebSocket extends OriginalWebSocket {
      send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        try {
          const message = typeof data === 'string' ? JSON.parse(data) : null;
          if (
            message?.type === 'Mutation' &&
            typeof message.udfPath === 'string' &&
            message.udfPath.includes('retryEphemeralChatroom') &&
            state.__delayNextRetrySetup
          ) {
            state.__delayNextRetrySetup = false;
            const socket = this;
            setTimeout(() => OriginalWebSocket.prototype.send.call(socket, data), delay);
            return;
          }
        } catch {
          // Fall through to the real socket for non-JSON frames.
        }
        super.send(data);
      }
    }
    window.WebSocket = DelayingRetryWebSocket as typeof WebSocket;
  }, delayMs);
}

async function enableNextRetrySetupDelay(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __delayNextRetrySetup?: boolean }).__delayNextRetrySetup = true;
  });
}

async function expectArchivedHidden(
  surface: Locator,
  chatroomId: string,
  expectedRowCount: number
): Promise<void> {
  await expect(
    surface.locator(`[data-testid="ephemeral-child-row"][data-chatroom-id="${chatroomId}"]`)
  ).toHaveCount(0, { timeout: 15_000 });
  await expect(
    surface.locator(
      `[data-testid="ephemeral-cleanup-recovery-item"][data-chatroom-id="${chatroomId}"]`
    )
  ).toHaveCount(0);
  await expect(surface.getByTestId('ephemeral-child-row')).toHaveCount(expectedRowCount);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false
  );
}

async function expectVerticalSetupHeader(header: Locator): Promise<void> {
  const steps = header.getByTestId('run-steps');
  const stepsBox = await steps.boundingBox();
  expect(stepsBox).not.toBeNull();

  for (const above of [
    header.getByRole('heading', { name: 'Setting up a new chatroom' }),
    header.getByText('This takes a few minutes.'),
  ]) {
    const box = await above.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(stepsBox!.y + 0.5);
  }

  const rows = [
    header.getByTestId('run-step-claim-host'),
    header.getByTestId('run-step-copy-workspace'),
    header.getByTestId('run-step-register-workspace'),
  ];
  const boxes = await Promise.all(rows.map((row) => row.boundingBox()));
  for (const box of boxes) {
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x - boxes[0]!.x)).toBeLessThanOrEqual(0.5);
  }
  expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
  expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
}

const APP_LISTING_VIEWPORTS = [
  { name: 'small', width: 320, height: 568 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1000 },
  { name: 'laptop', width: 1024, height: 768 },
  { name: 'xl', width: 1280, height: 1000 },
  { name: 'desktop', width: 1440, height: 1000 },
  { name: '2xl', width: 1536, height: 1000 },
  { name: 'wide', width: 1920, height: 1080 },
] as const;

/** Card cell width at each desktop viewport, from the design drawings. */
const DESKTOP_CARD_CELL_WIDTH: Record<number, number> = {
  1024: 480,
  1280: 400,
  1440: 453,
  1536: 360,
  1920: 456,
};

type ListingSurface = 'card' | 'table';
type ListingTheme = 'light' | 'dark';

async function setTheme(page: Page, theme: ListingTheme): Promise<void> {
  // next-themes applies the stored theme in a mount effect. Wait for the hydrated
  // listing before the switch so the mount effect cannot overwrite the class.
  await expect(page.getByTestId('listing-ephemeral-children').first()).toBeVisible({
    timeout: 15_000,
  });
  await page.evaluate((value) => window.__theme.setTheme(value), theme);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(theme === 'dark');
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

/**
 * The group's computed inset and guide widths. The card group sits 16px in with
 * a 1px top divider. The table group sits 16px in below 1024px and 37px in at
 * 1024px and wider; the guide adds the 1px left border.
 */
async function expectListingGroupGeometry(
  group: Locator,
  surface: ListingSurface,
  viewportWidth: number
): Promise<void> {
  const style = await group.evaluate((el) => {
    const computed = getComputedStyle(el);
    return {
      marginLeft: computed.marginLeft,
      borderLeftWidth: computed.borderLeftWidth,
      borderTopWidth: computed.borderTopWidth,
    };
  });
  expect(style.borderLeftWidth).toBe('1px');
  if (surface === 'card') {
    expect(style.marginLeft).toBe('16px');
    expect(style.borderTopWidth).toBe('1px');
    return;
  }
  expect(style.marginLeft).toBe(viewportWidth >= 1024 ? '37px' : '16px');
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

test.describe('ephemeral chatroom palette', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 120_000 });

  test('shows the row after New Chatroom, disabled with its reason, then enabled', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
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
        const ephemeralIndex = labels.findIndex((label) =>
          label.includes('New Ephemeral Chatroom')
        );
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
  });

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

  test('shows live status, controls, menus and archived history', async ({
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
    await expect(ready).not.toHaveAttribute('data-archived', 'true');
    await ready.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
    await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
    await expect(page.getByText('Mark this ephemeral chatroom as complete?')).toHaveCount(0);
    const parentRow = group.locator('xpath=preceding-sibling::*[@role="button"][1]');
    await expect(parentRow).toBeFocused();
    await expectArchivedHidden(group, readyId, 5);
    await expect(group.locator('[data-phase="ready"]')).toHaveCount(0);

    // The archived history stays readable at its direct route.
    await page.goto(`/app/chatroom?id=${readyId}`);
    await dismissSetupChecklistIfShown(page);
    await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyId}`));
    await expect(page.getByRole('button', { name: /Chatroom:.*Open menu/i })).toBeVisible({
      timeout: 15_000,
    });

    // The archived child does not enter the /app Complete tab.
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

  test('offers one recovery item for an archived failed cleanup', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId: room.sessionId,
      parentChatroomId: room.chatroomId,
      children: [
        {
          phase: 'ready',
          name: 'Archived child',
          archived: true,
          cleanupState: 'failed',
          deleteError: 'host-offline',
        },
      ],
    });
    await openChatroom(page, room.chatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(0);
    const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
    await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText('Archived child');
    await expect(recovery.getByTestId('ephemeral-cleanup-reason')).toHaveText(
      'The copied workspace was not removed. The host is offline.'
    );
    const retry = recovery.getByRole('button', {
      name: 'Retry workspace cleanup for Archived child',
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

  test('hides archived children from the Cmd K switcher and its search', async ({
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
    await seedBranchChildren(room);
    await openChatroom(page, room.chatroomId);
    const group = page.getByRole('group', { name: 'Ephemeral chatrooms' });
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(5);

    const known = branchRow(group, BRANCH_NAMES.known);
    await expect(known).toHaveAttribute('data-density', 'nested');
    await expect(known.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');
    await expectReadyControls(known);

    const detached = branchRow(group, BRANCH_NAMES.detached);
    await expect(detached.getByTestId('ephemeral-child-branch')).toHaveText('detached HEAD');

    const long = branchRow(group, BRANCH_NAMES.long);
    const longLabel = long.getByTestId('ephemeral-child-branch');
    await expect(longLabel).toHaveText(LONG_BRANCH);
    expect(await longLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expectRowActionsInside(long);

    for (const name of [BRANCH_NAMES.none, BRANCH_NAMES.starting]) {
      const row = branchRow(group, name);
      await expect(row.getByTestId('ephemeral-child-branch')).toHaveCount(0);
      await expect(row).not.toContainText('unknown');
      await expect(row).not.toContainText('no branch');
    }
    await expect(
      branchRow(group, BRANCH_NAMES.starting).getByTestId('ephemeral-child-state')
    ).toHaveText('Starting');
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
    await seedBranchChildren(room);

    for (const width of [320, 768]) {
      await page.setViewportSize({ width, height: 568 });
      await page.goto('/app');
      await waitForAppListingReady(page);

      for (const view of ['grid', 'table'] as const) {
        await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
        const group = page.getByTestId('listing-ephemeral-children');
        await expect(group).toBeVisible({ timeout: 15_000 });
        await expect(group).toHaveAttribute('data-surface', view === 'grid' ? 'card' : 'table');

        const known = branchRow(group, BRANCH_NAMES.known);
        await expect(known).toHaveAttribute('data-density', 'listing');
        await expect(known.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');
        await expect(
          branchRow(group, BRANCH_NAMES.detached).getByTestId('ephemeral-child-branch')
        ).toHaveText('detached HEAD');

        const long = branchRow(group, BRANCH_NAMES.long);
        const longLabel = long.getByTestId('ephemeral-child-branch');
        await expect(longLabel).toHaveText(LONG_BRANCH);
        // Only the 768px table view has a label box wide enough for the whole branch text.
        const truncates = width === 320 || view === 'grid';
        expect(await longLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(truncates);
        await expectRowActionsInside(long);

        for (const name of [BRANCH_NAMES.none, BRANCH_NAMES.starting]) {
          await expect(branchRow(group, name).getByTestId('ephemeral-child-branch')).toHaveCount(0);
        }
        // Measure the row body: the wrapper adds a 1px group divider to non-last rows.
        for (const name of [BRANCH_NAMES.known, BRANCH_NAMES.none, BRANCH_NAMES.long]) {
          const box = await branchRow(group, name).locator(':scope > :first-child').boundingBox();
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
    await seedBranchChildren(room);

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 568 });
      const { sheet } = await openSheet(page, room.chatroomId);

      const known = branchRow(sheet, BRANCH_NAMES.known);
      await expect(known).toHaveAttribute('data-density', 'panel');
      await expect(known.getByTestId('ephemeral-child-branch')).toHaveText('feat/invoices');
      await expect(
        branchRow(sheet, BRANCH_NAMES.detached).getByTestId('ephemeral-child-branch')
      ).toHaveText('detached HEAD');

      const long = branchRow(sheet, BRANCH_NAMES.long);
      const longLabel = long.getByTestId('ephemeral-child-branch');
      await expect(longLabel).toHaveText(LONG_BRANCH);
      expect(await longLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      await expectRowActionsInside(long);

      for (const name of [BRANCH_NAMES.none, BRANCH_NAMES.starting]) {
        await expect(branchRow(sheet, name).getByTestId('ephemeral-child-branch')).toHaveCount(0);
      }
      // The 44px targets plus py-2 padding and the 1px bottom border.
      for (const name of [BRANCH_NAMES.known, BRANCH_NAMES.none, BRANCH_NAMES.long]) {
        const box = await branchRow(sheet, name).boundingBox();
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

  test('renders the setup header on direct load and reload for preparing and starting children', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedChildPages(room);

    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        for (const phase of ['preparing', 'starting'] as const) {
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
        }
      });
    }
  });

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

  test('shows the starting warning, hides the ready header, and keeps the setup dialog off every phase', async ({
    authenticatedPage: page,
  }) => {
    const room = await createChatroom(page);
    const ids = await seedChildPages(room);

    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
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

  test('keeps the composer usable and sends messages during preparing, starting and failed', async ({
    authenticatedPage: page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await test.step(viewport.name, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        const room = await createChatroom(page);
        const ids = await seedChildPages(room);

        for (const [phase, text] of [
          ['preparing', 'Message while preparing'],
          ['starting', 'Message while starting'],
          ['failed', 'Message while failed'],
        ] as const) {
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

          const row = page
            .locator('[data-testid="timeline-user-message"]')
            .filter({ hasText: text });
          await expect(row).toBeVisible({ timeout: 15_000 });
          await expect(textarea).toHaveValue('');
        }
        await expectNoHorizontalScroll(page);
      });
    }
  });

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
 * Each mobile viewport checks the entry, the sheet body and the archive path.
 * The row selectors stay scoped through the sheet; see `openSheet`.
 */
test.describe('ephemeral chatroom mobile listing', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 240_000 });

  test(
    'reaches a ready child and keeps its archived history',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      for (const viewport of MOBILE_VIEWPORTS) {
        await test.step(viewport.name, async () => {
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
          await expect(
            sheet.getByRole('button', { name: 'Delete ephemeral chatroom' })
          ).toHaveCount(0);
          const readyChatroomId = await ready.getAttribute('data-chatroom-id');
          expect(readyChatroomId).toBeTruthy();
          await ready.getByRole('button', { name: CHILD_NAMES.ready }).click();
          await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
          await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);
          await dismissSetupChecklistIfShown(page);

          // A child cannot be a parent, so its title menu offers no listing entry.
          await page.getByRole('button', { name: /Chatroom:.*Open menu/i }).click();
          await expect(page.getByRole('menu')).toBeVisible();
          await expect(
            page.getByRole('menuitem', { name: 'View Ephemeral Chatrooms' })
          ).toHaveCount(0);
          const childCreateItem = page.getByRole('menuitem', { name: 'New Ephemeral Chatroom' });
          await expect(childCreateItem).toBeVisible();
          await expect(childCreateItem).not.toHaveAttribute('aria-disabled', 'true');
          await page.keyboard.press('Escape');
          await expect(page.getByRole('menu')).toBeHidden();

          const reopened = await openSheet(page, room.chatroomId);
          const archiveTarget = reopened.sheet.locator(
            '[data-testid="ephemeral-child-row"][data-phase="ready"]'
          );
          await expectReadyControls(archiveTarget);
          await archiveTarget.getByRole('button', { name: 'Chatroom actions' }).click();
          await expect(page.getByRole('menuitem', { name: 'Mark as Unread' })).toBeVisible();
          await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
          await expect(page.getByText('Mark this ephemeral chatroom as complete?')).toBeVisible();
          await expect(page.getByText('Its copied workspace is removed.')).toBeVisible();
          await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
          await expect(page.getByText('Mark this ephemeral chatroom as complete?')).toHaveCount(0);
          await expect(reopened.sheet.getByRole('button', { name: 'Close' })).toBeFocused();
          await expectArchivedHidden(reopened.sheet, readyChatroomId!, 5);
          await expect(
            reopened.sheet.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]')
          ).toHaveCount(0);
          await expect(
            reopened.sheet.getByRole('button', { name: 'Delete ephemeral chatroom' })
          ).toHaveCount(0);

          // The archived history stays readable at its direct route.
          await page.goto(`/app/chatroom?id=${readyChatroomId}`);
          await dismissSetupChecklistIfShown(page);
          await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${readyChatroomId}`));
          await expect(page.getByRole('button', { name: /Chatroom:.*Open menu/i })).toBeVisible({
            timeout: 15_000,
          });
          await expectNoHorizontalScroll(page);
        });
      }
    }
  );

  test(
    'opens preparing, starting and failed panel rows and closes the sheet',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const room = await createChatroom(page);
      const ids = await seedChildPages(room);

      for (const viewport of MOBILE_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          for (const [phase, word] of [
            ['preparing', 'Preparing'],
            ['starting', 'Starting'],
            ['failed', 'Failed'],
          ] as const) {
            const { sheet } = await openSheet(page, room.chatroomId);
            await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
            await sheet.getByRole('button', { name: `${CHILD_NAMES[phase]}, ${word}` }).click();
            await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${ids[phase]}`));
            await expect(page.getByTestId('ephemeral-sheet')).toHaveCount(0);
            await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({
              timeout: 15_000,
            });
          }
          await expectNoHorizontalScroll(page);
        });
      }
    }
  );

  test(
    'shows failed cleanup recovery in the sheet and focuses Close after retry',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      for (const viewport of MOBILE_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          const room = await createChatroom(page);
          await seedRecoveryScenario(room);
          const { sheet } = await openSheet(page, room.chatroomId);

          await expect(sheet.getByTestId('ephemeral-child-row')).toHaveCount(1);
          await expect(sheet.getByTestId('ephemeral-child-row')).toContainText(
            RECOVERY_NAMES.active
          );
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
        });
      }
    }
  );

  test(
    'shows the host warning under the panel row',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const room = await createChatroom(page);
      await seedWarning(room);

      for (const viewport of MOBILE_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          const { sheet } = await openSheet(page, room.chatroomId);

          const ready = sheet.locator('[data-testid="ephemeral-child-row"][data-phase="ready"]');
          await expect(ready).toHaveAttribute('data-density', 'panel');
          await expect(ready.getByTestId('ephemeral-child-credential-warning')).toHaveText(
            'GitHub CLI is not signed in on the host'
          );
          await expect(ready.getByTestId('ephemeral-child-state')).toHaveCount(0);
          await expect(
            ready.getByRole('button', { name: 'Delete ephemeral chatroom' })
          ).toHaveCount(0);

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
      }
    }
  );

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

test.describe('ephemeral chatroom /app listing', { tag: [TAG_DOWNSTREAM] }, () => {
  test.describe.configure({ timeout: 240_000 });

  test(
    'renders compact listing rows in grid and table views in both themes',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const room = await createChatroom(page);
      await seedAllPhases(room);

      for (const viewport of APP_LISTING_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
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
              await expectListingGroupGeometry(group, surface, viewport.width);

              if (surface === 'card') {
                const cardCell = page.locator(
                  `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"]`
                );
                const expectedCellWidth = DESKTOP_CARD_CELL_WIDTH[viewport.width];
                if (expectedCellWidth !== undefined) {
                  const cellBox = await cardCell.boundingBox();
                  expect(cellBox).not.toBeNull();
                  expect(Math.abs(cellBox!.width - expectedCellWidth)).toBeLessThanOrEqual(1);
                }
                const cardSurface = cardCell.locator('[data-testid="chatroom-card-surface"]');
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
    }
  );

  test('marks a completed chatroom as current from the Complete tab at 268px', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const room = await createChatroom(page);
    const cell = page.locator(
      `[data-testid="chatroom-card-cell"][data-chatroom-id="${room.chatroomId}"]`
    );

    // Complete the chatroom through its card menu.
    await page.goto('/app');
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await cell.getByRole('button', { name: 'Chatroom actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Mark as Complete' }).click();
    await expect(
      page.getByText(
        'This chat will be moved to the Completed tab. You can still view its history.'
      )
    ).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Mark as Complete', exact: true }).click();
    await expect(cell).toHaveCount(0, { timeout: 15_000 });

    // At 268px the completed card menu holds only Mark as Current, inside the viewport.
    await page.setViewportSize({ width: 268, height: 1000 });
    await page.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await cell.getByRole('button', { name: 'Chatroom actions', exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(page.getByRole('menuitem')).toHaveCount(1);
    await expect(page.getByRole('menuitem', { name: 'Mark as Current' })).toBeVisible();
    const menuBox = await menu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(268);
    await expectNoHorizontalScroll(page);

    // Choosing it moves the chatroom back to the Current tab, with no dialog.
    await page.getByRole('menuitem', { name: 'Mark as Current' }).click();
    await expect(cell).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Current', exact: true }).click();
    await expect(cell).toBeVisible({ timeout: 15_000 });
    await expectNoHorizontalScroll(page);
  });

  test(
    'opens preparing, starting and failed listing rows from card and table',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      const room = await createChatroom(page);
      const ids = await seedChildPages(room);

      for (const viewport of APP_LISTING_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          for (const view of ['grid', 'table'] as const) {
            const surface = view === 'grid' ? 'card' : 'table';
            for (const [phase, word] of [
              ['preparing', 'Preparing'],
              ['starting', 'Starting'],
              ['failed', 'Failed'],
            ] as const) {
              await page.goto('/app');
              await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
              const group = page.getByTestId('listing-ephemeral-children');
              await expect(group).toBeVisible({ timeout: 15_000 });
              await expect(group).toHaveAttribute('data-surface', surface);
              await group.getByRole('button', { name: `${CHILD_NAMES[phase]}, ${word}` }).click();
              await expect(page).toHaveURL(new RegExp(`/app/chatroom\\?id=${ids[phase]}`));
              await expect(page.getByTestId('ephemeral-setup-header')).toBeVisible({
                timeout: 15_000,
              });
            }
          }
          await expectNoHorizontalScroll(page);
        });
      }
    }
  );

  test(
    'renders failed cleanup recovery in grid and table views in both themes',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const room = await createChatroom(page);
      await seedRecoveryScenario(room);

      for (const viewport of APP_LISTING_VIEWPORTS) {
        await test.step(viewport.name, async () => {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await page.goto('/app');

          const sizes: Record<string, { width: number; height: number }> = {};
          for (const theme of ['light', 'dark'] as const) {
            await setTheme(page, theme);
            for (const view of ['grid', 'table'] as const) {
              await page.getByTitle(view === 'grid' ? 'Grid view' : 'Table view').click();
              const group = page.locator(
                `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
              );
              await expect(group).toBeVisible({ timeout: 15_000 });
              await expect(group.getByTestId('ephemeral-child-row')).toHaveCount(1);
              await expect(group.getByTestId('ephemeral-child-row')).toContainText(
                RECOVERY_NAMES.active
              );
              await expect(
                group.locator(
                  `[data-testid="ephemeral-child-row"]:has-text("${RECOVERY_NAMES.failedNew}")`
                )
              ).toHaveCount(0);
              const recovery = group.getByRole('group', { name: 'Failed workspace cleanup' });
              await expect(recovery).toBeVisible();
              await expect(recovery.getByTestId('ephemeral-cleanup-recovery-item')).toHaveCount(2);
              await expect(recovery.getByTestId('ephemeral-cleanup-name')).toHaveText([
                RECOVERY_NAMES.failedNew,
                RECOVERY_NAMES.failedOld,
              ]);
              const retry = recovery.getByRole('button', {
                name: `Retry workspace cleanup for ${RECOVERY_NAMES.failedNew}`,
              });
              const retryBox = await retry.boundingBox();
              expect(retryBox).not.toBeNull();
              expect(retryBox!.height).toBeGreaterThanOrEqual(44);
              const groupBox = await group.boundingBox();
              expect(groupBox).not.toBeNull();
              expect(retryBox!.x + retryBox!.width).toBeLessThanOrEqual(
                groupBox!.x + groupBox!.width + 0.5
              );
              const box = await recovery.boundingBox();
              expect(box).not.toBeNull();
              sizes[`${theme}-${view}`] = {
                width: Math.round(box!.width),
                height: Math.round(box!.height),
              };
              await expectNoHorizontalScroll(page);
            }
          }

          expect(sizes['dark-grid']).toEqual(sizes['light-grid']);
          expect(sizes['dark-table']).toEqual(sizes['light-table']);
        });
      }
    }
  );

  test(
    'keeps the child name aligned with the parent name column in the table view at 1024px',
    { tag: [TAG_MAIN] },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1024, height: 1000 });
      const room = await createChatroom(page);
      await seedSingleReadyChild(room, 'Aligned child');
      await page.goto('/app');
      await waitForAppListingReady(page);
      await page.getByTitle('Table view').click();

      const group = page.locator(
        `[data-testid="listing-ephemeral-children"][data-parent-chatroom-id="${room.chatroomId}"]`
      );
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expect(group).toHaveAttribute('data-surface', 'table');
      const childName = group
        .locator('[data-testid="ephemeral-child-row"][data-phase="ready"] [role="button"] > span')
        .first();
      const parentName = group
        .locator('xpath=preceding-sibling::*[1]')
        .locator('span.text-xs')
        .first();
      const childBox = await childName.boundingBox();
      const parentBox = await parentName.boundingBox();
      expect(childBox).not.toBeNull();
      expect(parentBox).not.toBeNull();
      expect(Math.abs(childBox!.x - parentBox!.x)).toBeLessThanOrEqual(1);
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

    test('hides archived children from /app card and table groups after archive', async ({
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
