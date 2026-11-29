import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

/** Creating a room is a round trip plus the reactive row; keeps the suite well under its timeout. */
const CREATE_TIMEOUT_MS = 20_000;
/**
 * The suite budget. No test waits for a container — a `provisioning` room accepts and queues user
 * messages — so the only long steps are the create round trip and the dashboard page loads.
 */
const SUITE_TIMEOUT_MS = 180_000;

type ParentSeed = {
  parentChatroomId: Id<'chatroom_rooms'>;
  parentName: string;
  /** A message in the parent's conversation; proves the room never leaks it. */
  parentMessage: string;
};

function activityBar(page: Page) {
  return page.getByTestId('activity-bar');
}

/**
 * Seeds what the wizard would create: an online machine with Docker + a stored Claude credential,
 * then a parent chatroom whose primary workspace lives on that machine.
 */
async function seedReadyParent(
  client: ConvexHttpClient,
  sessionId: SessionId
): Promise<ParentSeed> {
  const machineId = await seedConnectedMachine(client, sessionId, {
    hostname: 'e2e-breakout',
    idPrefix: 'e2e-breakout',
  });
  await client.mutation(api.machines.refreshCapabilities, {
    sessionId,
    machineId,
    availableHarnesses: ['claude-sdk'],
    breakout: {
      docker: { state: 'ready' },
      claudeCredential: { configured: true, kind: 'oauth_token' },
    },
  });
  const workingDir = `/tmp/e2e-breakout-${crypto.randomUUID()}`;
  const { chatroomId } = await client.mutation(api.chatrooms.createWithWorkspace, {
    sessionId,
    teamStructureId: 'duo',
    machineId,
    workingDir,
  });
  // A parent with history is never in setup mode, so the checklist cannot reopen over the
  // dashboard on every return, and the parent conversation is a stable isolation baseline.
  const parentMessage = `parent-only-${crypto.randomUUID()}`;
  await client.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: parentMessage,
    type: 'message',
  });
  return {
    parentChatroomId: chatroomId,
    parentName: workingDir.split('/').pop() ?? workingDir,
    parentMessage,
  };
}

/**
 * Closes the setup checklist when the dashboard opens it. `expectOpen` waits for it instead of
 * tolerating its absence: a room with no messages always opens it (setup mode is
 * `!allMembersJoined && !hasHistory`), and a tolerant probe can return before a late render
 * lands the dialog over the composer it must not cover.
 */
async function dismissSetupChecklist(
  page: Page,
  { expectOpen = false }: { expectOpen?: boolean } = {}
): Promise<void> {
  const dialog = page.getByRole('dialog');
  if (expectOpen) {
    await expect(dialog.first()).toBeVisible({ timeout: 30_000 });
  } else {
    await dialog
      .first()
      .waitFor({ state: 'visible', timeout: 5_000 })
      .catch(() => undefined);
  }
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  if ((await close.count()) > 0) await close.first().click();
  await expect(dialog).toHaveCount(0);
}

async function openBreakoutList(page: Page): Promise<void> {
  await activityBar(page)
    .getByRole('button', { name: /^Breakout Rooms/ })
    .click();
  await expect(page.getByTestId('breakout-rooms-view')).toBeVisible();
}

/** Creates a room with a blank name and returns its chatroom id and auto-name. */
async function createBreakoutRoom(
  page: Page,
  client: ConvexHttpClient,
  sessionId: SessionId,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<{ roomId: Id<'chatroom_rooms'>; roomName: string }> {
  await page.getByTestId('breakout-rooms-new').click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'New breakout room' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Create room' }).click();

  await expect(page.getByTestId('breakout-rooms-status')).toHaveText(/Breakout \d+ is starting\./, {
    timeout: CREATE_TIMEOUT_MS,
  });

  const row = page.getByTestId('breakout-room-row').first();
  await expect(row).toBeVisible();
  const roomId = await row.getAttribute('data-chatroom-id');
  expect(roomId, 'the row should carry its chatroom id').toBeTruthy();

  const rooms = await client.query(api.breakoutRooms.listBreakoutRooms, {
    sessionId,
    parentChatroomId,
  });
  const created = rooms.find((room) => room.chatroomId === roomId);
  expect(created, 'the backend should list the created room').toBeDefined();
  expect(created!.name).toMatch(/^Breakout \d+$/);
  return { roomId: roomId as Id<'chatroom_rooms'>, roomName: created!.name };
}

/**
 * `pnpm dev` (Playwright's webServer) answers on the Next port before the local Convex
 * deployment finishes booting its functions. Without this wait, the first `/app` query can sit
 * at "Loading chatrooms..." until the auth fixture's 5s heading check expires.
 */
async function waitForBackend(url: string): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const ready = await fetch(`${url}/version`, { signal: AbortSignal.timeout(5_000) })
      .then((response) => response.ok)
      .catch(() => false);
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`The Convex deployment at ${url} did not answer /version within 120s`);
}

test.describe('Breakout rooms', { tag: [TAG_DOWNSTREAM] }, () => {
  // Both tests seed a parent, create a room and drive the dashboard. Neither needs a container
  // (a provisioning room accepts and queues messages), but the create round trip and two full
  // dashboard flows need more than the default 30s per-test budget.
  test.describe.configure({ timeout: SUITE_TIMEOUT_MS });
  // The agent sidebar (team label) is a desktop surface.
  test.use({ viewport: { width: 1440, height: 1000 } });

  test.beforeAll(async () => {
    await waitForBackend(getConvexUrl());
  });

  test('creates a room, opens its own view and retires it read-only', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const { parentChatroomId, parentMessage } = await seedReadyParent(client, sessionId);
    const roomMessage = `room-only-${crypto.randomUUID()}`;

    await page.goto(`/app/chatroom?id=${parentChatroomId}`);
    await dismissSetupChecklist(page);
    await openBreakoutList(page);

    const { roomId, roomName } = await createBreakoutRoom(
      page,
      client,
      sessionId,
      parentChatroomId
    );

    // The loading placeholder derives its box from this row (`BREAKOUT_ROW_BOX_CLASS`), so the 49px
    // parity is only real if the loaded row measures 49px in a browser — jsdom has no layout. A
    // fresh room is `provisioning`, so it carries no `Restart room` button and the actions column
    // cannot inflate the row.
    await expect(page.getByTestId('breakout-room-restart')).toHaveCount(0);
    const loadedRowHeight = await page
      .getByTestId('breakout-room-row')
      .first()
      .evaluate((element) => element.closest('li')?.getBoundingClientRect().height ?? -1);
    expect(
      loadedRowHeight,
      'the loaded row keeps the 49px box the loading row mirrors'
    ).toBeCloseTo(49, 1);

    // A provisioning room accepts and queues a user message, so the isolation check does not
    // depend on a container runtime.
    await client.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId: roomId,
      senderRole: 'user',
      content: roomMessage,
      type: 'message',
    });

    // Open the room: its own header, conversation and composer state.
    await page.getByTestId('breakout-room-row').first().click();
    await page.waitForURL((url) => url.searchParams.get('id') === roomId);
    await expect(page.getByTestId('breakout-room-header')).toBeVisible();
    await expect(page.getByTestId('breakout-room-name')).toHaveText(roomName);
    await expect(page.getByTestId('breakout-room-status')).toHaveText('Starting');
    await expect(page.getByTestId('breakout-header-restart')).toHaveCount(0);

    // A provisioning room still accepts user messages (they are queued until it runs), so the
    // composer stays mounted here. The notice replaces it only when the room cannot send at all,
    // which the retired state below proves.
    await expect(page.getByTestId('breakout-composer-notice')).toHaveCount(0);
    await expect(page.getByPlaceholder('Type a message...')).toBeVisible();

    // The room renders its own conversation and never the parent's. The queued-message strip
    // repeats pending text, so the timeline element is the unambiguous target.
    await expect(page.getByTestId('timeline-user-message').getByText(roomMessage)).toBeVisible();
    await expect(page.getByText(parentMessage)).toHaveCount(0);

    // The backlog lives in the parent; the room shows a link instead.
    await expect(page.getByTestId('work-queue-backlog-parent')).toContainText(
      'Backlog is in the parent chatroom.'
    );

    // Processes is host-only: notice, never the panel.
    await activityBar(page).getByRole('button', { name: 'Processes', exact: true }).click();
    await expect(page.getByTestId('breakout-feature-notice')).toHaveAttribute(
      'data-kind',
      'processes'
    );

    // The explorer waits for the room's own workspace.
    await activityBar(page).getByRole('button', { name: 'Explorer', exact: true }).click();
    await expect(page.getByText('Workspace appears when the room starts.')).toBeVisible();

    // Return to the parent: the parent's list is restored and its conversation is untouched.
    await page.getByTestId('breakout-back-to-parent').click();
    await page.waitForURL((url) => url.searchParams.get('id') === parentChatroomId);
    await expect(page.getByTestId('breakout-rooms-view')).toBeVisible();
    await activityBar(page).getByRole('button', { name: 'Messages', exact: true }).click();
    await expect(page.getByTestId('timeline-user-message').getByText(parentMessage)).toBeVisible();
    await expect(page.getByText(roomMessage)).toHaveCount(0);

    // Retire from the room header, without navigating.
    await openBreakoutList(page);
    await page.getByTestId('breakout-room-row').first().click();
    await page.waitForURL((url) => url.searchParams.get('id') === roomId);
    await activityBar(page).getByRole('button', { name: 'Messages', exact: true }).click();
    await page.getByTestId('breakout-header-actions').click();
    await page.getByTestId('breakout-header-retire').click();
    const retireDialog = page.getByTestId('retire-breakout-room-dialog');
    await expect(retireDialog).toBeVisible();
    await expect(retireDialog.getByRole('heading')).toContainText(roomName);
    await retireDialog.getByTestId('retire-breakout-room-confirm').click();

    // Retired room: read-only team, no restart, no actions, no composer.
    await expect(page.getByTestId('breakout-room-status')).toHaveText('Retired');
    await expect(page.getByTestId('breakout-header-actions')).toHaveCount(0);
    await expect(page.getByTestId('breakout-header-restart')).toHaveCount(0);
    await expect(page.getByTestId('breakout-composer-notice')).toHaveAttribute(
      'data-reason',
      'retired'
    );
    await expect(page.getByPlaceholder('Type a message...')).toHaveCount(0);
    await expect(page.getByTestId('agent-team-read-only')).toBeVisible();

    // The parent's retired section now holds it.
    await page.getByTestId('breakout-back-to-parent').click();
    await page.waitForURL((url) => url.searchParams.get('id') === parentChatroomId);
    await expect(page.getByTestId('breakout-rooms-view')).toBeVisible();
    // The parent's retired section now holds it. The section loads lazily, so the count is only
    // populated once it opens.
    await expect(page.getByTestId('breakout-retired-trigger')).toContainText('Retired');
    await page.getByTestId('breakout-retired-trigger').click();
    await expect(page.getByTestId('breakout-retired-row')).toHaveCount(1);
    await expect(page.getByTestId('breakout-retired-row')).toContainText(roomName);
  });

  test('sends from the room composer and keeps the parent conversation separate', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const { parentChatroomId, parentMessage } = await seedReadyParent(client, sessionId);
    const roomMessage = `room-sent-${crypto.randomUUID()}`;

    await page.goto(`/app/chatroom?id=${parentChatroomId}`);
    await dismissSetupChecklist(page);
    await openBreakoutList(page);
    const { roomId } = await createBreakoutRoom(page, client, sessionId, parentChatroomId);

    // A room accepts and queues user messages while it is `provisioning` (`canSend` is true for
    // every lifecycle state except retired, archived parent and offline machine), so this test
    // sends through the in-room composer without a container: it proves the composer renders, the
    // message lands in the room's own timeline, and it never appears in the parent's conversation.

    await page.goto(`/app/chatroom?id=${roomId}`);
    // The room has no messages yet, so its dashboard is in setup mode and opens Setup Workspace
    // over the composer once the agent view loads; that backdrop intercepts the Send click.
    await dismissSetupChecklist(page, { expectOpen: true });
    await expect(page.getByTestId('breakout-composer-notice')).toHaveCount(0);
    const composer = page.getByPlaceholder('Type a message...');
    await expect(composer).toBeVisible();
    await composer.fill(roomMessage);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByTestId('timeline-user-message').getByText(roomMessage)).toBeVisible();

    await page.getByTestId('breakout-back-to-parent').click();
    await page.waitForURL((url) => url.searchParams.get('id') === parentChatroomId);
    await activityBar(page).getByRole('button', { name: 'Messages', exact: true }).click();
    await expect(page.getByTestId('timeline-user-message').getByText(parentMessage)).toBeVisible();
    await expect(page.getByText(roomMessage)).toHaveCount(0);
  });

  test('deploys a backlog item, claims it and releases the claim on retire', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const { parentChatroomId } = await seedReadyParent(client, sessionId);

    // One plain line: the item's display title (and so the room-name prefill) is the whole content.
    const itemContent = `deploy-me-${crypto.randomUUID()}`;
    const itemId = await client.mutation(api.backlog.createBacklogItem, {
      sessionId,
      chatroomId: parentChatroomId,
      content: itemContent,
      createdBy: 'user',
    });

    await page.goto(`/app/chatroom?id=${parentChatroomId}`);
    await dismissSetupChecklist(page);

    // The parent's backlog row opens the item detail; deploy sits in its footer.
    await page.getByTestId('agent-sidebar').getByText(itemContent, { exact: true }).click();
    await expect(page.getByTestId('backlog-detail-deploy')).toBeVisible();
    await page.getByTestId('backlog-detail-deploy').click();

    const dialog = page.getByTestId('create-breakout-room-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading')).toContainText('Deploy to a breakout room');
    await expect(dialog.getByTestId('create-breakout-room-seed')).toContainText(itemContent);
    await expect(dialog.getByLabel('Name')).toHaveValue(itemContent);

    await dialog.getByTestId('create-breakout-room-submit').click();

    // Success closes the dialog and then the detail, without navigating.
    await expect(dialog).toHaveCount(0, { timeout: CREATE_TIMEOUT_MS });
    await expect(page.getByTestId('backlog-detail-view-body')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`[?&]id=${parentChatroomId}`));

    // The room was named after the item, and the parent row carries the claim literal.
    const rooms = await client.query(api.breakoutRooms.listBreakoutRooms, {
      sessionId,
      parentChatroomId,
    });
    const room = rooms.find((row) => row.name === itemContent);
    expect(room, 'deploy creates one room named after the item').toBeDefined();
    const claimRoomName = room!.name;
    await expect(page.getByTestId('backlog-compact-breakout-claim')).toHaveText(
      `In breakout: ${claimRoomName}`
    );

    // Reopening the item shows the claim strip and no deploy action. The room is named after the
    // item, so the claim label also contains its text: match the title exactly.
    await page.getByTestId('agent-sidebar').getByText(itemContent, { exact: true }).click();
    await expect(page.getByTestId('backlog-detail-breakout-claim')).toHaveText(
      `In breakout: ${claimRoomName}`
    );
    await expect(page.getByTestId('backlog-detail-deploy')).toHaveCount(0);

    // The room's first user message is the item's content, so it starts without a second prompt.
    await page.goto(`/app/chatroom?id=${room!.chatroomId}`);
    await expect(page.getByTestId('breakout-room-name')).toHaveText(claimRoomName);
    await expect(page.getByTestId('timeline-user-message').getByText(itemContent)).toBeVisible();

    // Retire the room from its header; the same mutation releases the claim.
    await activityBar(page).getByRole('button', { name: 'Messages', exact: true }).click();
    await page.getByTestId('breakout-header-actions').click();
    await page.getByTestId('breakout-header-retire').click();
    const retireDialog = page.getByTestId('retire-breakout-room-dialog');
    await expect(retireDialog).toBeVisible();
    await retireDialog.getByTestId('retire-breakout-room-confirm').click();
    await expect(page.getByTestId('breakout-room-status')).toHaveText('Retired');

    // Back in the parent, the claim is gone and deploy is available again.
    await page.getByTestId('breakout-back-to-parent').click();
    await page.waitForURL((url) => url.searchParams.get('id') === parentChatroomId);
    await expect(page.getByTestId('backlog-compact-breakout-claim')).toHaveCount(0);
    await page.getByTestId('agent-sidebar').getByText(itemContent, { exact: true }).click();
    await expect(page.getByTestId('backlog-detail-breakout-claim')).toHaveCount(0);
    await expect(page.getByTestId('backlog-detail-deploy')).toBeVisible();

    // The item itself never changed status while claimed.
    const items = await client.query(api.backlog.listBacklogItems, {
      sessionId,
      chatroomId: parentChatroomId,
    });
    const released = items.find((row) => row._id === itemId);
    expect(released).toBeDefined();
    expect(released!.status).toBe('backlog');
    expect('breakoutClaim' in released!).toBe(false);
  });
});
