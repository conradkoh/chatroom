import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { EPHEMERAL_START_STEPS } from '@workspace/backend/src/domain/entities/ephemeral-start';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

/**
 * Run in Chatroom from an open backlog item.
 *
 * The existing-chatroom leg proves the picker scope and the reviewed draft. The
 * ephemeral legs prove the six-step setup, the failure retry, the automatic
 * message and the existing-child path.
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
  // A workspace moves the setup checklist to its second step, so both rooms open
  // it on landing; the spec dismisses it before the first role query.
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

async function reportSucceededSteps(
  client: ConvexHttpClient,
  sessionId: SessionId,
  requestId: Id<'chatroom_ephemeralStartRequests'>
): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await client.mutation(api.ephemeralStarts.reportStep, {
      sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
}

for (const viewport of VIEWPORTS) {
  test.describe(`run in chatroom (${viewport.name})`, { tag: [TAG_DOWNSTREAM] }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('scopes the picker to the item room and keeps the reviewed draft', async ({
      authenticatedPage: page,
    }) => {
      const rooms = await seedRooms(page, viewport.name);
      const isMobile = viewport.width < 640;

      // Keep a draft in the item's own room: a run must not destroy it.
      await page.goto(`/app/chatroom?id=${rooms.sourceChatroomId}`);
      await dismissSetupChecklistIfShown(page);
      await page.evaluate(
        ({ chatroomId }) => {
          localStorage.setItem(
            `chatroom-draft:${chatroomId}`,
            JSON.stringify({ content: 'Keep this draft', updatedAt: Date.now() })
          );
        },
        { chatroomId: rooms.sourceChatroomId }
      );
      await page.reload();
      await dismissSetupChecklistIfShown(page);

      await openBacklogItem(page, isMobile);
      await openPicker(page);

      // Geometry: full screen below 640 px, the 672 px dialog above it.
      const dialog = page
        .getByRole('dialog')
        .filter({ has: page.getByText('Choose where this item runs.') });
      const box = await dialog.boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box?.width ?? 0)).toBe(isMobile ? viewport.width : 672);

      // Only the item's own room is listed; the unrelated room has no radio.
      await expect(page.getByRole('radio', { name: new RegExp(rooms.targetName) })).toHaveCount(0);
      await expect(page.getByTestId('run-current-tag')).toHaveCount(1);
      const currentRow = page.locator('label', { hasText: rooms.sourceName });
      await expect(currentRow.getByTestId('run-current-tag')).toHaveText('Current');
      await expect(page.getByRole('radio', { name: new RegExp(rooms.sourceName) })).toBeChecked();
      await expect(page.getByTestId('run-create-ephemeral')).toBeVisible();

      // Confirm the main row: a draft appears and nothing is sent.
      await page.getByTestId('run-confirm').click();

      await expect(page).toHaveURL(new RegExp(`id=${rooms.sourceChatroomId}`));
      await dismissSetupChecklistIfShown(page);
      await expect(composerTextarea(page)).toBeFocused();
      await expect(composerTextarea(page)).toHaveValue('Keep this draft');
      await expect(page.getByLabel('View attached backlog item')).toHaveCount(1);

      // Nothing was sent on the user's behalf.
      await expect(page.getByTestId('timeline-user-message')).toHaveCount(0);
      await expect(composerTextarea(page)).not.toHaveValue(/Run this item/);

      await expectNoHorizontalScroll(page);

      // A run is not persisted: a reload keeps the draft and drops the chip.
      await page.reload();
      await dismissSetupChecklistIfShown(page);
      await expect(composerTextarea(page)).toHaveValue('Keep this draft');
      await expect(page.getByLabel('View attached backlog item')).toHaveCount(0);
    });
  });
}

test.describe('run in chatroom ephemeral setup', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('reports a retry and sends the item automatically when setup is ready', async ({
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
    await dismissSetupChecklistIfShown(page);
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

    // Closing during setup states that the run continues automatically.
    await page.getByLabel('Close').click();
    await expect(page.getByText('Close while setup continues?')).toBeVisible();
    await expect(
      page.getByText(
        'Setup continues on the host. When it finishes, the agents start and receive this item automatically.'
      )
    ).toBeVisible();
    await page.getByRole('button', { name: 'Keep waiting' }).click();
    await expect(page.getByText('Close while setup continues?')).toHaveCount(0);

    // Finish the retried setup. The backend sends the item; the user does nothing.
    const retriedClaim = await client.mutation(api.ephemeralStarts.claimNext, {
      sessionId,
      hostId: eligibility.targetHostId as string,
      hostName: 'e2e-run-host',
    });
    expect(retriedClaim?.requestId).toBeTruthy();
    await reportSucceededSteps(client, sessionId, retriedClaim!.requestId);
    await client.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId,
      chatroomId: childId,
      machineId: 'e2e-run-child-machine',
      workingDir: `/tmp/e2e-run-${childId}`,
    });
    await client.mutation(api.ephemeralStarts.complete, {
      sessionId,
      requestId: retriedClaim!.requestId,
      status: 'ready',
      machineId: 'e2e-run-child-machine',
    });

    await expect(page).toHaveURL(new RegExp(`id=${childId}`));
    await dismissSetupChecklistIfShown(page);
    await expect(page.getByTestId('timeline-user-message')).toHaveCount(1);
    await expect(page.getByTestId('timeline-user-message')).toContainText(
      'Raise a PR for the attached backlog item'
    );
    await expect(
      page.getByTestId('timeline-user-message').getByLabel('View attached backlog item')
    ).toHaveCount(1);
    await expect(composerTextarea(page)).toHaveValue('');
  });

  test('lists the item room and its runnable children, then runs an existing child', async ({
    authenticatedPage: page,
  }) => {
    const sessionId = await readSessionId(page);
    const client = new ConvexHttpClient(getConvexUrl());
    const parentChatroomId = await createNamedChatroom(client, sessionId, 'Child target parent');
    const seeded = await client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      children: [
        { phase: 'ready', name: 'Ready child' },
        { phase: 'preparing', name: 'Preparing child' },
        { phase: 'failed', name: 'Failed child' },
        { phase: 'ready', name: 'Archived child', archived: true },
      ],
    });
    const [readyChildId] = seeded.childChatroomIds;
    await client.mutation(api.backlog.createBacklogItem, {
      sessionId,
      chatroomId: parentChatroomId,
      content: ITEM_CONTENT,
      createdBy: 'user',
    });

    await page.goto(`/app/chatroom?id=${parentChatroomId}`);
    await dismissSetupChecklistIfShown(page);
    await openBacklogItem(page, false);
    await openPicker(page);

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: /Failed child/ })).toHaveCount(0);
    await expect(dialog.getByRole('radio', { name: /Archived child/ })).toHaveCount(0);
    await expect(dialog.getByTestId('run-target-ephemeral')).toHaveCount(2);
    await expect(dialog.getByText('Ephemeral', { exact: true })).toHaveCount(2);
    await expect(dialog.getByText('Ready', { exact: true })).toHaveCount(1);
    await expect(dialog.getByText('Preparing', { exact: true })).toHaveCount(1);
    await expect(dialog.getByTestId('run-picker-hidden')).toHaveText(
      'Failed and archived ephemeral chatrooms are not listed.'
    );
    await expect(dialog.getByTestId('run-current-tag')).toHaveText('Current');
    await expect(dialog.getByRole('radio', { name: /Child target parent/ })).toBeChecked();

    // Select the ready child and confirm: the backend sends at once.
    await dialog.locator('label', { hasText: 'Ready child' }).click();
    await dialog.getByTestId('run-confirm').click();

    await expect(page).toHaveURL(new RegExp(`id=${readyChildId}`));
    await dismissSetupChecklistIfShown(page);
    await expect(page.getByTestId('timeline-user-message')).toHaveCount(1);
    await expect(page.getByTestId('timeline-user-message')).toContainText(
      'Raise a PR for the attached backlog item'
    );
    await expect(
      page.getByTestId('timeline-user-message').getByLabel('View attached backlog item')
    ).toHaveCount(1);
  });
});
