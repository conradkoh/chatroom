import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

/**
 * Run in Chatroom from an open backlog item.
 *
 * The existing-chatroom leg runs at both widths. The ephemeral leg seeds one
 * eligible host, then drives the real create, claim, failure and retry path.
 */

const ITEM_CONTENT = 'Run this item in a chatroom';

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 1000 },
] as const;

interface SeededRooms {
  client: ConvexHttpClient;
  sessionId: SessionId;
  sourceChatroomId: Id<'chatroom_rooms'>;
  targetChatroomId: Id<'chatroom_rooms'>;
  sourceName: string;
  targetName: string;
}

async function createNamedChatroom(
  client: ConvexHttpClient,
  sessionId: SessionId,
  name: string,
  machineId?: string
): Promise<Id<'chatroom_rooms'>> {
  const chatroomId =
    machineId === undefined
      ? await client.mutation(api.chatrooms.create, { sessionId, teamStructureId: 'duo@1' })
      : (
          await client.mutation(api.chatrooms.createWithWorkspace, {
            sessionId,
            teamStructureId: 'duo@1',
            machineId,
            workingDir: `/tmp/${name.replace(/\s+/g, '-').toLowerCase()}`,
          })
        ).chatroomId;
  await client.mutation(api.chatrooms.rename, { sessionId, chatroomId, name });
  return chatroomId;
}

async function seedRooms(page: Page, suffix: string): Promise<SeededRooms> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());
  const sourceName = `Run source ${suffix}`;
  const targetName = `Run target ${suffix}`;
  // The workspace skips the checklist's first step; the dialog still opens and
  // `dismissSetupChecklist` closes it before any page interaction.
  const machineId = await seedConnectedMachine(client, sessionId, { idPrefix: 'e2e-run' });
  const sourceChatroomId = await createNamedChatroom(client, sessionId, sourceName, machineId);
  const targetChatroomId = await createNamedChatroom(client, sessionId, targetName, machineId);
  await client.mutation(api.backlog.createBacklogItem, {
    sessionId,
    chatroomId: sourceChatroomId,
    content: ITEM_CONTENT,
    createdBy: 'user',
  });
  return { client, sessionId, sourceChatroomId, targetChatroomId, sourceName, targetName };
}

/** The first visit auto-opens the setup checklist; close it so the page is interactive. */
async function dismissSetupChecklist(page: Page): Promise<void> {
  const close = page.getByRole('dialog').getByLabel('Close').first();
  await close.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
  if (await close.isVisible()) await close.click();
}

/** The mobile sidebar starts closed; the title menu opens it. */
async function openAgentSidebar(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  await page.getByRole('button', { name: /Open menu/ }).click();
  await page.getByText('Show Agent Sidebar', { exact: true }).click();
  await expect(page.getByTestId('agent-sidebar')).toBeVisible();
}

/** Opens the backlog item detail from the Work Queue sidebar. */
async function openBacklogItem(page: Page, isMobile: boolean): Promise<void> {
  await openAgentSidebar(page, isMobile);
  const item = page.getByRole('button', { name: new RegExp(ITEM_CONTENT) }).first();
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await expect(page.getByRole('heading', { name: 'Backlog Item' })).toBeVisible();
}

async function openPicker(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByTestId('backlog-run-in-chatroom').click();
  await expect(page.getByText('Choose where this item runs.')).toBeVisible();
}

function composerTextarea(page: Page) {
  return page.locator('[data-main-chat-composer] textarea');
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false
  );
}

for (const viewport of VIEWPORTS) {
  test.describe(`run in chatroom (${viewport.name})`, { tag: [TAG_DOWNSTREAM] }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('runs a backlog item into another chatroom with a draft attachment', async ({
      authenticatedPage: page,
    }) => {
      const rooms = await seedRooms(page, viewport.name);
      const isMobile = viewport.width < 640;

      // Keep a draft in the destination: a run must not destroy it.
      await page.goto(`/app/chatroom?id=${rooms.targetChatroomId}`);
      await dismissSetupChecklist(page);
      await page.evaluate(
        ({ chatroomId }) => {
          localStorage.setItem(
            `chatroom-draft:${chatroomId}`,
            JSON.stringify({ content: 'Keep this draft', updatedAt: Date.now() })
          );
        },
        { chatroomId: rooms.targetChatroomId }
      );

      await page.goto(`/app/chatroom?id=${rooms.sourceChatroomId}`);
      await dismissSetupChecklist(page);
      await openBacklogItem(page, isMobile);
      await openPicker(page);

      // Geometry: full screen below 640 px, the 672 px dialog above it.
      const dialog = page
        .getByRole('dialog')
        .filter({ has: page.getByText('Choose where this item runs.') });
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box?.width ?? 0)).toBe(isMobile ? viewport.width : 672);

      // The home chatroom is marked Current and preselected; ephemeral rows are absent.
      await expect(page.getByTestId('run-current-tag')).toHaveCount(1);
      const currentRow = page.locator('label', { hasText: rooms.sourceName });
      await expect(currentRow.getByTestId('run-current-tag')).toHaveText('Current');
      await expect(page.getByRole('radio', { name: new RegExp(rooms.sourceName) })).toBeChecked();
      await expect(page.getByTestId('run-create-ephemeral')).toBeVisible();

      // Choose the other main chatroom and run.
      await page.locator('label', { hasText: rooms.targetName }).click();
      await expect(page.getByRole('radio', { name: new RegExp(rooms.targetName) })).toBeChecked();
      await page.getByTestId('run-confirm').click();

      await expect(page).toHaveURL(new RegExp(`id=${rooms.targetChatroomId}`));
      // The destination is a first visit too: the checklist opens over the composer.
      await dismissSetupChecklist(page);
      await expect(composerTextarea(page)).toBeFocused();
      await expect(composerTextarea(page)).toHaveValue('Keep this draft');
      await expect(page.getByLabel('View attached backlog item')).toHaveCount(1);

      // Nothing was sent on the user's behalf.
      await expect(page.getByTestId('timeline-user-message')).toHaveCount(0);
      await expect(composerTextarea(page)).not.toHaveValue(/Run this item/);

      await expectNoHorizontalScroll(page);

      // A run is not persisted: a reload keeps the draft and drops the chip.
      await page.reload();
      await expect(composerTextarea(page)).toHaveValue('Keep this draft');
      await expect(page.getByLabel('View attached backlog item')).toHaveCount(0);
    });
  });
}

test.describe('run in chatroom ephemeral setup', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('shows the six steps, reports a failure and retries the same child', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const parentChatroomId = await createNamedChatroom(client, sessionId, 'Ephemeral run parent');
    await client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      eligibility: 'eligible',
    });
    await client.mutation(api.backlog.createBacklogItem, {
      sessionId,
      chatroomId: parentChatroomId,
      content: ITEM_CONTENT,
      createdBy: 'user',
    });

    const eligibility = await client.query(api.chatrooms.getEphemeralEligibility, {
      sessionId,
      parentChatroomId,
    });
    expect(eligibility.eligible).toBe(true);
    expect(eligibility.targetHostId).toBeTruthy();

    await page.goto(`/app/chatroom?id=${parentChatroomId}`);
    await dismissSetupChecklist(page);
    await openBacklogItem(page, false);
    await openPicker(page);

    await page.getByTestId('run-create-ephemeral').click();
    await expect(page.getByRole('heading', { name: 'Setting up a new chatroom' })).toBeVisible();
    await expect(page.getByTestId(/^run-step-/)).toHaveCount(6);

    // The UI does not claim progress: every step starts pending.
    for (const step of [
      'claim-host',
      'prepare-image',
      'deliver-credentials',
      'create-machine',
      'open-channel',
      'register-daemon',
    ]) {
      await expect(page.getByTestId(`run-step-${step}`)).toHaveAttribute('data-state', 'pending');
    }

    const children = await client.query(api.chatrooms.listEphemeralChildren, {
      sessionId,
      parentChatroomId,
    });
    expect(children).toHaveLength(1);
    const childId = children[0].chatroomId;

    const claimed = await client.mutation(api.ephemeralStarts.claimNext, {
      sessionId,
      hostId: eligibility.targetHostId as string,
      hostName: 'e2e-run-host',
    });
    expect(claimed?.requestId).toBeTruthy();

    await client.mutation(api.ephemeralStarts.complete, {
      sessionId,
      requestId: claimed!.requestId,
      status: 'failed',
      errorCategory: 'docker-unavailable',
      failedStep: 'prepare-image',
    });

    const failure = page.getByTestId('run-setup-failure');
    await expect(failure).toHaveAttribute('data-category', 'docker-unavailable');
    await expect(failure).toContainText('The host cannot reach Docker.');
    await expect(page.getByTestId('run-failed-step')).toContainText('Failed at Prepare the image');
    await expect(page.getByTestId('run-retry')).toBeVisible();
    await expect(page.getByTestId('run-retry')).toBeEnabled();

    await page.getByTestId('run-retry').click();
    await expect(page.getByTestId('run-setup-failure')).toHaveCount(0);
    await expect(page.getByTestId(/^run-step-/)).toHaveCount(6);

    // Retry reuses the child; it never creates a second one.
    const afterRetry = await client.query(api.chatrooms.listEphemeralChildren, {
      sessionId,
      parentChatroomId,
    });
    expect(afterRetry.map((child) => child.chatroomId)).toEqual([childId]);

    // Closing during setup states the cost and keeps the child.
    await page.getByLabel('Close').click();
    await expect(page.getByText('Close while setup continues?')).toBeVisible();
    await expect(page.getByText(/This item will not be attached automatically/)).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByText('Close while setup continues?')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`id=${parentChatroomId}`));
  });
});
