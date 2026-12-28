/**
 * Apply to machine end-to-end proof.
 *
 * Seeds several chatrooms that share one workspace machine, one completed
 * chatroom, one ephemeral chatroom on that machine, and one active chatroom on
 * another machine. Proves the trigger, popover, static confirmation dialog,
 * cancel path (no write), the async run's terminal panel with paginated rows,
 * persisted dismiss across a reload, and that the excluded chatrooms never
 * change. No toast or snackbar appears.
 */

import type { Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/downstream.fixture';
import { getConvexUrl } from '../../support/env';
import { dismissSetupChecklistIfShown } from '../../support/setup-checklist';
import { TAG_DOWNSTREAM } from '../../support/tags';
import { readSessionId, seedConnectedMachine } from '../../support/wizard-seed';

const HOSTNAME = 'e2e-apply-machine';
const OTHER_HOSTNAME = 'e2e-apply-other-machine';
const HARNESS = 'opencode-sdk';
const SOURCE_PLANNER_MODEL = 'claude-opus-4-8';
const SOURCE_BUILDER_MODEL = 'claude-sonnet-4-6';
const DIFFERENT_PLANNER_MODEL = 'gpt-5.6';

const SOURCE_NAME = 'Apply source room';
const SWITCH_TARGET_NAME = 'Alpha solo room';
const UPDATE_TARGET_NAME = 'Beta duo room';
const MATCHING_TARGET_NAME = 'Gamma duo room';
const COMPLETED_NAME = 'Completed solo room';
const EPHEMERAL_NAME = 'Ephemeral room';
const OTHER_MACHINE_NAME = 'Other machine room';

const SWITCH_CONSEQUENCE =
  'Chatrooms on a different team are switched to Duo. Every running agent in those chatrooms stops and nothing restarts automatically.';
const SAME_TEAM_CONSEQUENCE =
  'In chatrooms already on Duo, an agent whose harness or model changes saves the new configuration; the daemon restarts it when it is running.';
const RUN_NOTE =
  'Every other active chatroom on this machine is updated in the background, several at a time. You can cancel it while it runs.';
const CONFIRM_LABEL = 'Apply to chatrooms on this machine';
const SOURCE_WORKSPACE_LABEL = `${HOSTNAME}:/e2e/apply-to-machine/source`;

interface SavedSetting {
  agentHarness: string;
  model: string;
}

interface SeededRooms {
  client: ConvexHttpClient;
  sessionId: SessionId;
  sourceId: Id<'chatroom_rooms'>;
  switchTargetId: Id<'chatroom_rooms'>;
  updateTargetId: Id<'chatroom_rooms'>;
  matchingTargetId: Id<'chatroom_rooms'>;
  completedId: Id<'chatroom_rooms'>;
  ephemeralId: Id<'chatroom_rooms'>;
  otherMachineRoomId: Id<'chatroom_rooms'>;
}

async function createRoom(
  client: ConvexHttpClient,
  sessionId: SessionId,
  teamStructureId: string,
  name: string
): Promise<Id<'chatroom_rooms'>> {
  const chatroomId = await client.mutation(api.chatrooms.create, { sessionId, teamStructureId });
  await client.mutation(api.chatrooms.rename, { sessionId, chatroomId, name });
  return chatroomId;
}

async function attachWorkspace(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  hostname: string,
  workingDir: string
): Promise<Id<'chatroom_workspaces'>> {
  return client.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir,
    hostname,
    registeredBy: hostname,
  });
}

async function saveRoleConfig(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  workspaceId: Id<'chatroom_workspaces'>,
  machineId: string,
  workingDir: string,
  role: string,
  model: string
) {
  await client.mutation(api.agents.saveConfig, {
    sessionId,
    chatroomId,
    workspaceId,
    role,
    machineId,
    agentHarness: HARNESS,
    model,
    workingDir,
  });
}

async function teamStructureId(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<string | null> {
  const structure = await client.query(api.chatrooms.getTeamStructureForChatroom, {
    sessionId,
    chatroomId,
  });
  return structure?.teamStructureId ?? null;
}

async function savedSettings(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Record<string, SavedSetting>> {
  const rows = await client.query(api.agents.listLastSentLaunchRequests, {
    sessionId,
    chatroomId,
  });
  return Object.fromEntries(
    rows.map((row) => [row.role, { agentHarness: row.agentHarness, model: row.model }])
  );
}

const SOURCE_SAVED_SETTINGS: Record<string, SavedSetting> = {
  planner: { agentHarness: HARNESS, model: SOURCE_PLANNER_MODEL },
  builder: { agentHarness: HARNESS, model: SOURCE_BUILDER_MODEL },
};

async function seedRooms(page: Page): Promise<SeededRooms> {
  const sessionId = await readSessionId(page);
  const client = new ConvexHttpClient(getConvexUrl());

  const machineId = await seedConnectedMachine(client, sessionId, {
    hostname: HOSTNAME,
    idPrefix: 'e2e-apply-a',
  });
  const otherMachineId = await seedConnectedMachine(client, sessionId, {
    hostname: OTHER_HOSTNAME,
    idPrefix: 'e2e-apply-b',
  });

  // Source: duo team with saved planner and builder settings on the source machine.
  const sourceId = await createRoom(client, sessionId, 'duo@1', SOURCE_NAME);
  const sourceWorkspace = await attachWorkspace(
    client,
    sessionId,
    sourceId,
    machineId,
    HOSTNAME,
    '/e2e/apply-to-machine/source'
  );
  await saveRoleConfig(
    client,
    sessionId,
    sourceId,
    sourceWorkspace,
    machineId,
    '/e2e/apply-to-machine/source',
    'planner',
    SOURCE_PLANNER_MODEL
  );
  await saveRoleConfig(
    client,
    sessionId,
    sourceId,
    sourceWorkspace,
    machineId,
    '/e2e/apply-to-machine/source',
    'builder',
    SOURCE_BUILDER_MODEL
  );

  // Target 1: a different team on the same machine, with no saved settings.
  const switchTargetId = await createRoom(client, sessionId, 'solo@1', SWITCH_TARGET_NAME);
  await attachWorkspace(
    client,
    sessionId,
    switchTargetId,
    machineId,
    HOSTNAME,
    '/e2e/apply-to-machine/alpha'
  );

  // Target 2: the same team, but the planner model differs. Builder already matches.
  const updateTargetId = await createRoom(client, sessionId, 'duo@1', UPDATE_TARGET_NAME);
  const updateWorkspace = await attachWorkspace(
    client,
    sessionId,
    updateTargetId,
    machineId,
    HOSTNAME,
    '/e2e/apply-to-machine/beta'
  );
  await saveRoleConfig(
    client,
    sessionId,
    updateTargetId,
    updateWorkspace,
    machineId,
    '/e2e/apply-to-machine/beta',
    'planner',
    DIFFERENT_PLANNER_MODEL
  );
  await saveRoleConfig(
    client,
    sessionId,
    updateTargetId,
    updateWorkspace,
    machineId,
    '/e2e/apply-to-machine/beta',
    'builder',
    SOURCE_BUILDER_MODEL
  );

  // Target 3: the same team and the same saved settings, so it already matches.
  const matchingTargetId = await createRoom(client, sessionId, 'duo@1', MATCHING_TARGET_NAME);
  const matchingWorkspace = await attachWorkspace(
    client,
    sessionId,
    matchingTargetId,
    machineId,
    HOSTNAME,
    '/e2e/apply-to-machine/gamma'
  );
  await saveRoleConfig(
    client,
    sessionId,
    matchingTargetId,
    matchingWorkspace,
    machineId,
    '/e2e/apply-to-machine/gamma',
    'planner',
    SOURCE_PLANNER_MODEL
  );
  await saveRoleConfig(
    client,
    sessionId,
    matchingTargetId,
    matchingWorkspace,
    machineId,
    '/e2e/apply-to-machine/gamma',
    'builder',
    SOURCE_BUILDER_MODEL
  );

  // Completed chatroom on the same machine: excluded by status.
  const completedId = await createRoom(client, sessionId, 'solo@1', COMPLETED_NAME);
  await attachWorkspace(
    client,
    sessionId,
    completedId,
    machineId,
    HOSTNAME,
    '/e2e/apply-to-machine/completed'
  );
  await client.mutation(api.chatrooms.archive, { sessionId, chatroomId: completedId });

  // Ephemeral chatroom on the same machine: excluded by type.
  const seeded = await client.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId: sourceId,
    children: [{ phase: 'ready', name: EPHEMERAL_NAME }],
  });
  const [ephemeralId] = seeded.childChatroomIds;
  if (!ephemeralId) throw new Error('Expected one seeded ephemeral child');
  await attachWorkspace(
    client,
    sessionId,
    ephemeralId,
    machineId,
    HOSTNAME,
    '/e2e/apply-to-machine/ephemeral'
  );

  // Active chatroom on another machine: excluded by machine.
  const otherMachineRoomId = await createRoom(client, sessionId, 'solo@1', OTHER_MACHINE_NAME);
  await attachWorkspace(
    client,
    sessionId,
    otherMachineRoomId,
    otherMachineId,
    OTHER_HOSTNAME,
    '/e2e/apply-to-machine/other'
  );

  return {
    client,
    sessionId,
    sourceId,
    switchTargetId,
    updateTargetId,
    matchingTargetId,
    completedId,
    ephemeralId,
    otherMachineRoomId,
  };
}

/** Opens the room, closes the setup checklist, and waits for the Agents sidebar controls. */
async function openRoom(page: Page, chatroomId: Id<'chatroom_rooms'>) {
  await page.goto(`/app/chatroom?id=${chatroomId}`);
  await dismissSetupChecklistIfShown(page);
  await expect(page.getByTestId('preset-trigger')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('apply-to-machine-trigger')).toBeVisible({ timeout: 15_000 });
}

const triggerOf = (page: Page) => page.getByTestId('apply-to-machine-trigger');

async function openPopover(page: Page) {
  await expect(triggerOf(page)).toBeEnabled({ timeout: 15_000 });
  await triggerOf(page).click();
  await expect(page.getByRole('option')).toBeVisible();
}

async function openDialog(page: Page) {
  await openPopover(page);
  await page.getByRole('option').click();
  await expect(page.getByTestId('apply-to-machine-dialog')).toBeVisible();
}

test.describe('Apply to machine', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('copies the team and saved role settings to the other active chatrooms on the machine', async ({
    authenticatedPage: page,
  }) => {
    test.setTimeout(120_000);
    const rooms = await seedRooms(page);
    const {
      client,
      sessionId,
      sourceId,
      switchTargetId,
      updateTargetId,
      matchingTargetId,
      completedId,
      ephemeralId,
      otherMachineRoomId,
    } = rooms;

    const matchingBefore = await client.query(api.agents.listLastSentLaunchRequests, {
      sessionId,
      chatroomId: matchingTargetId,
    });

    await openRoom(page, sourceId);
    await openPopover(page);

    // Popover title, option copy, and the single enabled option.
    const popover = page.locator('[data-slot="popover-content"]');
    await expect(popover).toContainText('Apply to machine');
    const option = page.getByTestId('apply-to-machine-option');
    await expect(option).toContainText('Apply to machine');
    await expect(option).toContainText(
      "Copy this chatroom's team, harness and model settings to the other active chatrooms on this machine."
    );
    await expect(page.getByRole('option')).toBeEnabled();

    await page.getByRole('option').click();
    const dialog = page.getByTestId('apply-to-machine-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Apply to other chatrooms on this machine?');
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(page.getByTestId('apply-to-machine-unavailable')).toHaveCount(0);

    // The dialog is static: source rows, run note, consequences, and confirm label only.
    const source = page.getByTestId('apply-to-machine-source');
    await expect(source).toContainText('Team');
    await expect(source).toContainText('Duo');
    await expect(source).toContainText('Workspace');
    await expect(source).toContainText(SOURCE_WORKSPACE_LABEL);
    await expect(dialog).toContainText(RUN_NOTE);
    await expect(dialog).toContainText(SWITCH_CONSEQUENCE);
    await expect(dialog).toContainText(SAME_TEAM_CONSEQUENCE);
    await expect(page.getByTestId('apply-to-machine-confirm')).toHaveText(CONFIRM_LABEL);
    await expect(page.getByTestId('apply-to-machine-counts')).toHaveCount(0);
    await expect(page.getByTestId('apply-to-machine-target')).toHaveCount(0);

    // Cancel writes nothing and returns to the trigger.
    await expect(page.getByTestId('apply-to-machine-cancel')).toBeFocused();
    await page.getByTestId('apply-to-machine-cancel').click();
    await expect(page.getByTestId('apply-to-machine-dialog')).toHaveCount(0);
    await expect(triggerOf(page)).toBeFocused();

    expect(await teamStructureId(client, sessionId, switchTargetId)).toBe('solo@1');
    expect(await savedSettings(client, sessionId, switchTargetId)).toEqual({});
    expect(await savedSettings(client, sessionId, updateTargetId)).toEqual({
      planner: { agentHarness: HARNESS, model: DIFFERENT_PLANNER_MODEL },
      builder: { agentHarness: HARNESS, model: SOURCE_BUILDER_MODEL },
    });
    expect(
      await client.query(api.agents.listLastSentLaunchRequests, {
        sessionId,
        chatroomId: matchingTargetId,
      })
    ).toEqual(matchingBefore);
    expect(await teamStructureId(client, sessionId, completedId)).toBe('solo@1');
    expect(await savedSettings(client, sessionId, completedId)).toEqual({});
    expect(await savedSettings(client, sessionId, ephemeralId)).toEqual({});
    expect(await teamStructureId(client, sessionId, otherMachineRoomId)).toBe('solo@1');
    expect(await savedSettings(client, sessionId, otherMachineRoomId)).toEqual({});

    // Reopen, confirm, and wait for the async run to reach its terminal state.
    await openDialog(page);
    await page.getByTestId('apply-to-machine-confirm').click();
    await expect(page.getByTestId('apply-to-machine-dialog')).toHaveCount(0);
    await expect(page.getByTestId('apply-to-machine-unavailable')).toHaveCount(0);

    const runPanel = page.getByTestId('apply-to-machine-run');
    await expect(runPanel).toBeVisible({ timeout: 15_000 });
    await expect(runPanel).toHaveAttribute('data-status', 'complete', { timeout: 30_000 });
    await expect(runPanel).toHaveAttribute('role', 'status');
    await expect(runPanel).toHaveAttribute('data-tone', 'success');
    await expect(page.getByTestId('apply-to-machine-run-header')).toContainText(
      'Applied to chatrooms on this machine'
    );
    await expect(page.getByTestId('apply-to-machine-run-counts')).toContainText(
      '2 chatrooms changed · 1 already matched'
    );
    await expect(page.getByTestId(`apply-to-machine-summary-row-${switchTargetId}`)).toContainText(
      'TEAM SWITCHED'
    );
    await expect(page.getByTestId(`apply-to-machine-summary-row-${updateTargetId}`)).toContainText(
      'UPDATED'
    );
    await expect(
      page.getByTestId(`apply-to-machine-summary-row-${matchingTargetId}`)
    ).toContainText('UNCHANGED');
    await expect(page.getByTestId(`apply-to-machine-summary-row-${completedId}`)).toHaveCount(0);
    await expect(page.getByTestId(`apply-to-machine-summary-row-${ephemeralId}`)).toHaveCount(0);
    await expect(
      page.getByTestId(`apply-to-machine-summary-row-${otherMachineRoomId}`)
    ).toHaveCount(0);

    // Changed targets carry the source team and every saved source role setting.
    expect(await teamStructureId(client, sessionId, switchTargetId)).toBe('duo@1');
    expect(await savedSettings(client, sessionId, switchTargetId)).toEqual(SOURCE_SAVED_SETTINGS);
    expect(await teamStructureId(client, sessionId, updateTargetId)).toBe('duo@1');
    expect(await savedSettings(client, sessionId, updateTargetId)).toEqual(SOURCE_SAVED_SETTINGS);

    // The matching target receives no write.
    expect(
      await client.query(api.agents.listLastSentLaunchRequests, {
        sessionId,
        chatroomId: matchingTargetId,
      })
    ).toEqual(matchingBefore);

    // Completed, ephemeral, and other-machine chatrooms never change.
    expect(await teamStructureId(client, sessionId, completedId)).toBe('solo@1');
    expect(await savedSettings(client, sessionId, completedId)).toEqual({});
    expect(await savedSettings(client, sessionId, ephemeralId)).toEqual({});
    expect(await teamStructureId(client, sessionId, otherMachineRoomId)).toBe('solo@1');
    expect(await savedSettings(client, sessionId, otherMachineRoomId)).toEqual({});

    // Reload before dismiss: the terminal run persists with the same counts.
    await openRoom(page, sourceId);
    await expect(page.getByTestId('apply-to-machine-run')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('apply-to-machine-run')).toHaveAttribute(
      'data-status',
      'complete'
    );
    await expect(page.getByTestId('apply-to-machine-run-counts')).toContainText(
      '2 chatrooms changed · 1 already matched'
    );
    await expect(page.getByTestId('apply-to-machine-unavailable')).toHaveCount(0);

    // Dismiss hides the panel, returns focus to the trigger, and persists across a reload.
    await page.getByTestId('apply-to-machine-summary-dismiss').click();
    await expect(page.getByTestId('apply-to-machine-run')).toHaveCount(0);
    await expect(triggerOf(page)).toBeFocused();

    await openRoom(page, sourceId);
    await expect(page.getByTestId('apply-to-machine-run')).toHaveCount(0);
    await expect(page.getByTestId('apply-to-machine-unavailable')).toHaveCount(0);
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    await expect(page.locator('[data-testid*="toast"]')).toHaveCount(0);
  });
});
