import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import { openChatroom, type SeededChatroom } from './chatroom-seed';

/**
 * Shared seeding and surface helpers for the ephemeral chatroom specs.
 *
 * The gated `e2e.seedEphemeralChatroomSurfaces` mutation owns the parent
 * workspace, the workspace host presence and every child phase,
 * so these specs read the same queries the product reads. A real palette click
 * still creates one child through `chatrooms.createEphemeralChatroom`.
 */

export const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 1000 },
] as const;

export const CHILD_NAMES = {
  preparing: 'Preparing child',
  starting: 'Starting child',
  ready: 'Ready child',
  failed: 'Failed child',
  deleting: 'Deleting child',
  'delete-failed': 'Delete failed child',
} as const;

export const BRANCH_NAMES = {
  known: 'Branch known child',
  detached: 'Branch detached child',
  long: 'Branch long child',
  none: 'Branch none child',
  starting: 'Branch starting child',
} as const;

export const LONG_BRANCH = `feat/${'x'.repeat(59)}`;

export async function seedEligibility(room: SeededChatroom, scenario: 'eligible' | 'host-offline') {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: scenario,
  });
}

export async function seedAllPhases(room: SeededChatroom): Promise<void> {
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
export async function seedWarning(room: SeededChatroom): Promise<void> {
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

export const CHILD_PHASES = Object.keys(CHILD_NAMES) as (keyof typeof CHILD_NAMES)[];

/** Phases where the setup progress header is visible. The header is hidden for
 * `ready`, `deleting`, `delete-failed`, and completed children. */
export const HEADER_PHASES = new Set<keyof typeof CHILD_NAMES>(['preparing', 'starting', 'failed']);

/**
 * Seed one child per phase and return each child id by phase. The starting child
 * carries a credential warning, the failed child names a failed step, and the
 * ready child reports a running agent.
 */
export async function seedChildPages(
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
export async function openSheet(page: Page, parentChatroomId: Id<'chatroom_rooms'>) {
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

export function paletteModifier(): string {
  return process.platform === 'darwin' ? 'Meta' : 'Control';
}

/**
 * The Cmd+K switcher attaches its keydown listener during hydration. Wait for the
 * /app listing heading, which renders only once the client has taken over, before
 * pressing the shortcut: a press before then is lost and the dialog never opens.
 */
export async function waitForAppListingReady(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Chatrooms', exact: true })).toBeVisible({
    timeout: 15_000,
  });
}

export async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press(`${paletteModifier()}+Shift+P`);
  await expect(page.getByPlaceholder('Type a command...')).toBeVisible({ timeout: 15_000 });
  // The virtualized list renders no option rows on its first frame, then
  // measures its scroll container. Wait for the first row before any read.
  await expect(page.getByRole('option').first()).toBeVisible({ timeout: 15_000 });
}

export async function closePalette(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  // The command dialog stays mounted and hidden, so count is not the closed signal.
  await expect(page.getByPlaceholder('Type a command...')).toBeHidden();
}

export async function expectReadyControls(ready: Locator) {
  await expect(ready.getByTestId('ephemeral-child-state')).toHaveCount(0);
  await expect(ready.getByTestId('ephemeral-child-dot')).toHaveClass(/bg-chatroom-status-info/);
  await expect(ready.getByRole('button', { name: 'Stop agents and command runs' })).toBeVisible();
  await expect(ready.getByRole('button', { name: 'Restart agents' })).toBeVisible();
}

export const RECOVERY_NAMES = {
  active: 'Active child',
  failedNew: 'Failed new child',
  failedOld: 'Failed old child',
} as const;

export async function seedRecoveryScenario(room: SeededChatroom): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: [
      { phase: 'ready', name: RECOVERY_NAMES.active },
      {
        phase: 'ready',
        name: RECOVERY_NAMES.failedOld,
        completed: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
      {
        phase: 'ready',
        name: RECOVERY_NAMES.failedNew,
        completed: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      },
    ],
  });
}

export async function seedSingleReadyChild(room: SeededChatroom, name: string): Promise<void> {
  await room.client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId: room.sessionId,
    parentChatroomId: room.chatroomId,
    eligibility: 'eligible',
    children: [{ phase: 'ready', name }],
  });
}

/** Five children covering the known, detached, long, missing and starting branch states. */
export async function seedBranchChildren(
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

/**
 * Locate a child row by its stable chatroom id, not by its displayed text. A
 * row with a branch part shows `<parent display name> · <branch part>`.
 */
export function branchRow(surface: Locator, chatroomId: Id<'chatroom_rooms'>): Locator {
  return surface.locator(`[data-testid="ephemeral-child-row"][data-chatroom-id="${chatroomId}"]`);
}

export async function expectOptionHeight(option: Locator, height: number): Promise<void> {
  const box = await option.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.height)).toBe(height);
}

export async function expectRowActionsInside(row: Locator): Promise<void> {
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
export async function forceNextRetryCleanupFailure(page: Page): Promise<void> {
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
            message.udfPath.includes('retryEphemeralCompletionCleanup') &&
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

export async function enableNextRetryCleanupFailure(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __failNextRetryCleanup?: boolean }).__failNextRetryCleanup = true;
  });
}

/** Hold the next setup retry mutation frame so the header busy state is observable. */
export async function delayNextRetrySetup(page: Page, delayMs: number): Promise<void> {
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

export async function enableNextRetrySetupDelay(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __delayNextRetrySetup?: boolean }).__delayNextRetrySetup = true;
  });
}

export async function expectCompletedHidden(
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

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false
  );
}

export async function expectVerticalSetupHeader(header: Locator): Promise<void> {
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

export const APP_LISTING_VIEWPORTS = [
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
export const DESKTOP_CARD_CELL_WIDTH: Record<number, number> = {
  1024: 480,
  1280: 400,
  1440: 453,
  1536: 360,
  1920: 456,
};

export type ListingSurface = 'card' | 'table';
export type ListingTheme = 'light' | 'dark';

export async function setTheme(page: Page, theme: ListingTheme): Promise<void> {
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

export function expectSquareBox(box: { width: number; height: number } | null, side: number): void {
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(side);
  expect(Math.round(box!.height)).toBe(side);
}

export async function readTypography(
  locator: Locator
): Promise<{ textTransform: string; fontSize: string }> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return { textTransform: style.textTransform, fontSize: style.fontSize };
  });
}

export async function expectListingRowsAttached(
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
export async function expectListingGroupGeometry(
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

export async function listingThemeColors(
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
