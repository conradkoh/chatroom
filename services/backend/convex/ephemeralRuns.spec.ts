/**
 * Ephemeral runs and the pending first message — the auto-send contract.
 *
 * Covers the one-message dispatch, the pending marker, idempotency across a
 * repeat call, a repeated `complete` and a sweep rescue, inherited agent starts,
 * skip reasons, the existing-child mutation, and the first message that settles
 * before the run.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import {
  EPHEMERAL_RUN_DISPATCH_GRACE_MS,
  EPHEMERAL_RUN_MESSAGE,
  EPHEMERAL_RUN_PENDING_TTL_MS,
} from '../src/domain/entities/ephemeral-run';
import { EPHEMERAL_START_STEPS } from '../src/domain/entities/ephemeral-start';
import { getTeamStructure } from '../src/domain/entities/team-presets';
import { upsertActiveTeamStructure } from '../src/domain/usecase/team/active-team-structure';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;
const TEAM_STRUCTURE_ID = 'duo@1';
const MODEL = 'anthropic/claude-sonnet-4';
const CHILD_MODEL = 'anthropic/claude-opus-4';
const HARNESS = 'opencode-sdk';
const PARENT_WORKING_DIR = '/Users/proof/repo';
const CHILD_WORKING_DIR = '/tmp/chatroom-copies/child';

type ChatroomId = Id<'chatroom_rooms'>;
type SetupRow = Doc<'chatroom_ephemeralSetups'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

const TEAM_ROLES = getTeamStructure({ teamId: TEAM_STRUCTURE_ID })
  .roles.map(({ role }) => role)
  .filter((role) => role.trim().toLowerCase() !== 'user');

const SOLO_ROLES = getTeamStructure({ teamId: 'solo' })
  .roles.map(({ role }) => role)
  .filter((role) => role.trim().toLowerCase() !== 'user');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

function at(offsetMs: number): void {
  vi.setSystemTime(T0 + offsetMs);
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

async function seedRoom(
  userId: Id<'users'>,
  name: string,
  type: 'main' | 'ephemeral'
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name,
      type,
    })
  );
}

async function seedMachine(
  machineId: string,
  userId: Id<'users'>,
  models: readonly string[] = [MODEL]
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId,
      userId,
      hostname: 'proof-host',
      os: 'darwin',
      registeredAt: T0,
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machineCapabilities', {
      machineId,
      availableHarnesses: [HARNESS],
      availableModels: { [HARNESS]: [...models] },
      updatedAt: T0,
    })
  );
}

async function seedWorkspace(
  chatroomId: ChatroomId,
  machineId: string,
  workingDir = PARENT_WORKING_DIR
): Promise<Id<'chatroom_workspaces'>> {
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'proof-host',
      registeredAt: T0,
      registeredBy: 'user',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId,
      workspaceId,
      updatedAt: T0,
    })
  );
  return workspaceId;
}

async function seedHost(
  userId: Id<'users'>,
  hostId: string,
  servedMachineId: string
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_fleetHosts', {
      userId,
      fleetHostId: hostId,
      hostName: `${hostId}-name`,
      servedMachineId,
      lastSeenAt: T0,
      createdAt: T0,
    })
  );
}

async function assignTeam(chatroomId: ChatroomId, userId: Id<'users'>): Promise<void> {
  await t.run((ctx) =>
    upsertActiveTeamStructure(ctx, {
      chatroomId,
      teamStructureId: TEAM_STRUCTURE_ID,
      updatedBy: userId,
      now: T0,
    })
  );
}

/** A parent with one workspace and a fresh host bound to it. */
async function seedEligibleParent(
  session: Owner,
  label: string,
  models: readonly string[] = [MODEL]
): Promise<{
  parentId: ChatroomId;
  machineId: string;
  hostId: string;
  workspaceId: Id<'chatroom_workspaces'>;
}> {
  const parentId = await seedRoom(session.userId, label, 'main');
  const machineId = `machine-${label}`;
  const hostId = `host-${label}`;
  await seedMachine(machineId, session.userId, models);
  const workspaceId = await seedWorkspace(parentId, machineId);
  await seedHost(session.userId, hostId, machineId);
  await assignTeam(parentId, session.userId);
  return { parentId, machineId, hostId, workspaceId };
}

async function seedParentSnapshots(
  session: Owner,
  parentId: ChatroomId,
  parentWorkspaceId: Id<'chatroom_workspaces'>,
  machineId: string,
  roles: readonly string[]
): Promise<void> {
  for (const role of roles) {
    await t.run((ctx) =>
      ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
        requestKey: `${parentId}:${TEAM_STRUCTURE_ID}:${parentWorkspaceId}:${role.toLowerCase()}`,
        requestId: `request-${role}`,
        commandId: `command-${role}`,
        chatroomId: parentId,
        teamStructureId: TEAM_STRUCTURE_ID,
        role,
        agentType: 'remote',
        machineId,
        workspaceId: parentWorkspaceId,
        agentHarness: HARNESS,
        model: MODEL,
        workingDir: PARENT_WORKING_DIR,
        reason: 'user.start',
        wantResume: false,
        requestedBy: session.userId,
        requestedAt: T0,
      })
    );
  }
}

async function seedItem(session: Owner, parentId: ChatroomId): Promise<Id<'chatroom_backlog'>> {
  return await t.mutation(api.backlog.createBacklogItem, {
    sessionId: session.sessionId,
    chatroomId: parentId,
    content: 'Raise a PR for this item',
    createdBy: 'user',
  });
}

async function createChild(
  session: Owner,
  parentId: ChatroomId,
  key: string,
  runBacklogItemId?: Id<'chatroom_backlog'>,
  firstMessage?: string
): Promise<{ chatroomId: ChatroomId; startRequestId: Id<'chatroom_ephemeralStartRequests'> }> {
  return await t.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: session.sessionId,
    parentChatroomId: parentId,
    idempotencyKey: key,
    ...(runBacklogItemId === undefined ? {} : { runBacklogItemId }),
    ...(firstMessage === undefined ? {} : { firstMessage }),
  });
}

async function setupFor(chatroomId: ChatroomId): Promise<SetupRow> {
  const setup = await t.run((ctx) =>
    ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
  expect(setup).not.toBeNull();
  return setup as SetupRow;
}

async function copyChildWorkspace(
  session: Owner,
  chatroomId: ChatroomId
): Promise<Id<'chatroom_workspaces'>> {
  await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
    sessionId: session.sessionId,
    chatroomId,
    workingDir: CHILD_WORKING_DIR,
  });
  const workspace = await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
  expect(workspace).not.toBeNull();
  return (workspace as Doc<'chatroom_workspaces'>)._id;
}

async function claim(
  session: Owner,
  hostId: string
): Promise<{ requestId: Id<'chatroom_ephemeralStartRequests'> } | null> {
  return await t.mutation(api.ephemeralStarts.claimNext, {
    sessionId: session.sessionId,
    hostId,
    hostName: `${hostId}-e2e`,
  });
}

async function completeReady(
  session: Owner,
  requestId: Id<'chatroom_ephemeralStartRequests'>
): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId,
    status: 'ready',
  });
}

/** Create a child, copy its workspace, and complete the start request ready. */
async function readyChild(
  session: Owner,
  parentId: ChatroomId,
  hostId: string,
  key: string,
  runBacklogItemId?: Id<'chatroom_backlog'>
): Promise<ChatroomId> {
  const child = await createChild(session, parentId, key, runBacklogItemId);
  await copyChildWorkspace(session, child.chatroomId);
  const claimed = await claim(session, hostId);
  expect(claimed?.requestId).toBe(child.startRequestId);
  await completeReady(session, child.startRequestId);
  return child.chatroomId;
}

/** Send one user message from the composer path, through the real session. */
async function sendUserMessage(
  session: Owner,
  chatroomId: ChatroomId,
  content: string
): Promise<void> {
  await t.mutation(api.messages.sendMessage, {
    sessionId: session.sessionId,
    chatroomId,
    senderRole: 'user',
    content,
    type: 'message',
  });
}

async function messagesFor(chatroomId: ChatroomId): Promise<Doc<'chatroom_messages'>[]> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function queuedMessagesFor(chatroomId: ChatroomId): Promise<Doc<'chatroom_messageQueue'>[]> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_messageQueue')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function startCommandsFor(
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_machineCommandInbox'>[]> {
  const rows = await t.run((ctx) => ctx.db.query('chatroom_machineCommandInbox').collect());
  return rows.filter(
    (row) => row.command.type === 'agent.requestStart' && row.command.chatroomId === chatroomId
  );
}

async function startModelsFor(chatroomId: ChatroomId): Promise<string[]> {
  const commands = await startCommandsFor(chatroomId);
  return commands.map((row) =>
    row.command.type === 'agent.requestStart' ? row.command.model : ''
  );
}

async function seedPreset(
  session: Owner,
  machineId: string,
  args: {
    name: string;
    teamId: string;
    roles: readonly string[];
    model: string | ((role: string) => string);
  }
): Promise<Id<'chatroom_agentModelPresets'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_agentModelPresets', {
      userId: session.userId,
      machineId,
      teamId: args.teamId,
      name: args.name,
      nameKey: args.name.trim().toLowerCase(),
      entries: args.roles.map((role) => ({
        role,
        agentHarness: HARNESS,
        model: typeof args.model === 'function' ? args.model(role) : args.model,
      })),
      createdAt: T0,
      updatedAt: T0,
    })
  );
}

async function childSnapshotsFor(
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'>[]> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function finishScheduled(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

describe('ephemeral run dispatch', () => {
  test('the ready transition sends exactly one message and clears the pending marker', async () => {
    const session = await owner('run-dispatch');
    const parent = await seedEligibleParent(session, 'run-dispatch');
    const itemId = await seedItem(session, parent.parentId);
    const childId = await readyChild(
      session,
      parent.parentId,
      parent.hostId,
      'run-dispatch',
      itemId
    );

    await finishScheduled();

    const messages = await messagesFor(childId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      senderRole: 'user',
      content: EPHEMERAL_RUN_MESSAGE,
      sourcePlatform: 'ephemeral-run',
      attachedBacklogItemIds: [itemId],
    });

    const setup = await setupFor(childId);
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runDispatchedAt).toBe(T0);
    expect(setup.runMessageId).toBe(messages[0]!._id);
    expect(setup.runBacklogItemId).toBe(itemId);
  });

  test('a second internal dispatch sends nothing', async () => {
    const session = await owner('run-repeat-dispatch');
    const parent = await seedEligibleParent(session, 'run-repeat-dispatch');
    const itemId = await seedItem(session, parent.parentId);
    const childId = await readyChild(
      session,
      parent.parentId,
      parent.hostId,
      'run-repeat-dispatch',
      itemId
    );
    await finishScheduled();
    expect(await messagesFor(childId)).toHaveLength(1);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, { chatroomId: childId });
    await finishScheduled();

    expect(result).toEqual({
      firstMessage: { status: 'no-pending-first-message' },
      run: { status: 'no-pending-run' },
      messageWake: { status: 'no-pending-message-wake' },
    });
    expect(await messagesFor(childId)).toHaveLength(1);
  });

  test('a repeated terminal complete sends nothing', async () => {
    const session = await owner('run-repeat-complete');
    const parent = await seedEligibleParent(session, 'run-repeat-complete');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-repeat-complete', itemId);
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);

    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      status: 'ready',
    });
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });
});

describe('ephemeral run inherited agent start', () => {
  test('starts every parent-configured role on the child workspace without resuming', async () => {
    const session = await owner('run-agents');
    const parent = await seedEligibleParent(session, 'run-agents');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-agents', itemId);
    const childWorkspaceId = await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    const commands = await startCommandsFor(child.chatroomId);
    expect(commands).toHaveLength(TEAM_ROLES.length);
    for (const row of commands) {
      expect(row.machineId).toBe(parent.machineId);
      expect(row.command).toMatchObject({
        type: 'agent.requestStart',
        agentHarness: HARNESS,
        model: MODEL,
        workingDir: CHILD_WORKING_DIR,
        wantResume: false,
        reason: 'user.start',
      });
    }
    expect(commands.map((row) => row.command.role).sort()).toEqual([...TEAM_ROLES].sort());

    const snapshots = await childSnapshotsFor(child.chatroomId);
    expect(snapshots).toHaveLength(TEAM_ROLES.length);
    expect(snapshots.every((row) => row.workspaceId === childWorkspaceId)).toBe(true);
    expect(snapshots.every((row) => row.model === MODEL)).toBe(true);
    expect(snapshots.every((row) => row.agentHarness === HARNESS)).toBe(true);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a parent with no snapshot still sends the message and skips every role', async () => {
    const session = await owner('run-no-parent-snapshot');
    const parent = await seedEligibleParent(session, 'run-no-parent-snapshot');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-no-parent-snapshot', itemId);
    await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.run.status).toBe('dispatched');
    if (result.run.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.run.startedRoles).toEqual([]);
    expect(result.run.skippedRoles).toHaveLength(TEAM_ROLES.length);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });
});

describe('ephemeral child preset choice at start', () => {
  test('a preset applied in the child starts every role with the preset model', async () => {
    const session = await owner('preset-child-apply');
    const parent = await seedEligibleParent(session, 'preset-child-apply', [MODEL, CHILD_MODEL]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'preset-child-apply', itemId);
    const childWorkspaceId = await copyChildWorkspace(session, child.chatroomId);
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Child applied',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: CHILD_MODEL,
    });

    const applied = await t.mutation(api.agentModelPresets.applyAgentModelPreset, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workspaceId: childWorkspaceId,
      presetId,
      expectedTeam: { teamStructureId: TEAM_STRUCTURE_ID, updatedAt: T0 },
      expectedPresetUpdatedAt: T0,
    });
    expect(applied.outcome).toBe('complete');

    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    const commands = await startCommandsFor(child.chatroomId);
    expect(commands).toHaveLength(TEAM_ROLES.length);
    for (const row of commands) {
      expect(row.command).toMatchObject({ agentHarness: HARNESS, model: CHILD_MODEL });
    }
  });

  test('a preset chosen at create starts every role with the preset model', async () => {
    const session = await owner('preset-chosen-at-create');
    const parent = await seedEligibleParent(session, 'preset-chosen-at-create', [
      MODEL,
      CHILD_MODEL,
    ]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Chosen at create',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: CHILD_MODEL,
    });
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-chosen-at-create',
      runBacklogItemId: itemId,
      agentModelPresetId: presetId,
    });
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await startModelsFor(child.chatroomId)).toEqual(TEAM_ROLES.map(() => CHILD_MODEL));
  });

  test('a none child starts no role, skips every role, and still sends the message', async () => {
    const session = await owner('preset-none-child');
    const parent = await seedEligibleParent(session, 'preset-none-child');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-none-child',
      runBacklogItemId: itemId,
      agentModelPresetId: 'none',
    });
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.run.status).toBe('dispatched');
    if (result.run.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.run.startedRoles).toEqual([]);
    expect(result.run.skippedRoles).toHaveLength(TEAM_ROLES.length);
    expect(
      result.run.skippedRoles.every((entry) => entry.reason === 'No child preset selected')
    ).toBe(true);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('an inherit child uses parent rows even when the child copied a parent selection', async () => {
    const session = await owner('preset-inherit-stable');
    const parent = await seedEligibleParent(session, 'preset-inherit-stable', [MODEL, CHILD_MODEL]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const parentPresetId = await seedPreset(session, parent.machineId, {
      name: 'Parent preset',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: CHILD_MODEL,
    });
    const replacementPresetId = await seedPreset(session, parent.machineId, {
      name: 'Replacement preset',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: MODEL,
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_agentModelPresetSelections', {
        chatroomId: parent.parentId,
        userId: session.userId,
        presetId: parentPresetId,
        updatedAt: T0 - 1_000,
      })
    );
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'preset-inherit-stable', itemId);

    const copied = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentModelPresetSelections')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', child.chatroomId))
        .first()
    );
    expect(copied?.presetId).toBe(parentPresetId);
    const parentSelection = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentModelPresetSelections')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', parent.parentId))
        .first()
    );
    expect(parentSelection).not.toBeNull();
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentModelPresetSelections', parentSelection!._id, {
        presetId: replacementPresetId,
        updatedAt: T0 + 1_000,
      })
    );

    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await startModelsFor(child.chatroomId)).toEqual(TEAM_ROLES.map(() => MODEL));
  });

  test('a changed team preset starts the child team roles from the chosen preset', async () => {
    const session = await owner('preset-team-change-chosen');
    const parent = await seedEligibleParent(session, 'preset-team-change-chosen', [
      MODEL,
      CHILD_MODEL,
    ]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Solo preset',
      teamId: 'solo',
      roles: SOLO_ROLES,
      model: CHILD_MODEL,
    });
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-team-change-chosen',
      runBacklogItemId: itemId,
      teamPresetId: 'solo',
      agentModelPresetId: presetId,
    });
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    const commands = await startCommandsFor(child.chatroomId);
    expect(commands.map((row) => row.command.role).sort()).toEqual([...SOLO_ROLES].sort());
    for (const row of commands) {
      expect(row.command).toMatchObject({ agentHarness: HARNESS, model: CHILD_MODEL });
    }
  });

  test('a changed team preset with inherit starts no role', async () => {
    const session = await owner('preset-team-change-inherit');
    const parent = await seedEligibleParent(session, 'preset-team-change-inherit');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-team-change-inherit',
      runBacklogItemId: itemId,
      teamPresetId: 'solo',
    });
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.run.status).toBe('dispatched');
    if (result.run.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.run.startedRoles).toEqual([]);
    expect(result.run.skippedRoles).toHaveLength(SOLO_ROLES.length);
    expect(
      result.run.skippedRoles.every((entry) => entry.reason === 'No saved parent configuration')
    ).toBe(true);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('an unusable chosen preset entry skips only that role and still sends the message', async () => {
    const session = await owner('preset-unusable-entry');
    const parent = await seedEligibleParent(session, 'preset-unusable-entry', [MODEL, CHILD_MODEL]);
    const brokenRole = 'planner';
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Partly unavailable',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: (role) => (role === brokenRole ? 'anthropic/not-installed' : CHILD_MODEL),
    });
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-unusable-entry',
      runBacklogItemId: itemId,
      agentModelPresetId: presetId,
    });
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.run.status).toBe('dispatched');
    if (result.run.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.run.startedRoles).toHaveLength(TEAM_ROLES.length - 1);
    expect(result.run.startedRoles).not.toContain(brokenRole);
    expect(result.run.skippedRoles).toEqual([
      { role: brokenRole, reason: 'favourite_model_unavailable' },
    ]);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length - 1);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a saved child launch row wins over the chosen preset entry', async () => {
    const session = await owner('preset-child-row-wins');
    const parent = await seedEligibleParent(session, 'preset-child-row-wins', [MODEL, CHILD_MODEL]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Applied then edited',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: CHILD_MODEL,
    });
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-child-row-wins',
      runBacklogItemId: itemId,
      agentModelPresetId: presetId,
    });
    const childWorkspaceId = await copyChildWorkspace(session, child.chatroomId);

    const applied = await t.mutation(api.agentModelPresets.applyAgentModelPreset, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workspaceId: childWorkspaceId,
      presetId,
      expectedTeam: { teamStructureId: TEAM_STRUCTURE_ID, updatedAt: T0 },
      expectedPresetUpdatedAt: T0,
    });
    expect(applied.outcome).toBe('complete');
    const edited = await t.mutation(api.agentModelPresets.writeAgentModelPreset, {
      sessionId: session.sessionId,
      chatroomId: parent.parentId,
      workspaceId: parent.workspaceId,
      name: 'Applied then edited',
      entries: TEAM_ROLES.map((role) => ({ role, agentHarness: HARNESS, model: MODEL })),
      edit: { presetId, expectedUpdatedAt: T0 },
    });
    expect(edited.outcome).toBe('saved');

    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await startModelsFor(child.chatroomId)).toEqual(TEAM_ROLES.map(() => CHILD_MODEL));
  });

  test('a chosen preset with no entry for a role skips only that role', async () => {
    const session = await owner('preset-missing-role');
    const parent = await seedEligibleParent(session, 'preset-missing-role', [MODEL, CHILD_MODEL]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const missingRole = TEAM_ROLES[0]!;
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Missing first role',
      teamId: 'duo',
      roles: TEAM_ROLES.filter((role) => role !== missingRole),
      model: CHILD_MODEL,
    });
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-missing-role',
      runBacklogItemId: itemId,
      agentModelPresetId: presetId,
    });
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.run.status).toBe('dispatched');
    if (result.run.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.run.startedRoles).toHaveLength(TEAM_ROLES.length - 1);
    expect(result.run.skippedRoles).toEqual([
      { role: missingRole, reason: 'No preset entry for role' },
    ]);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length - 1);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a chosen child after a team switch starts no role', async () => {
    const session = await owner('preset-team-switch-after-create');
    const parent = await seedEligibleParent(session, 'preset-team-switch-after-create', [
      MODEL,
      CHILD_MODEL,
    ]);
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const presetId = await seedPreset(session, parent.machineId, {
      name: 'Duo choice',
      teamId: 'duo',
      roles: TEAM_ROLES,
      model: CHILD_MODEL,
    });
    const itemId = await seedItem(session, parent.parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parent.parentId,
      idempotencyKey: 'preset-team-switch-after-create',
      runBacklogItemId: itemId,
      agentModelPresetId: presetId,
    });
    await copyChildWorkspace(session, child.chatroomId);
    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      teamStructureId: 'solo@1',
    });
    expect(switched.outcome).toBe('switched');

    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.run.status).toBe('dispatched');
    if (result.run.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.run.startedRoles).toEqual([]);
    expect(result.run.skippedRoles).toHaveLength(SOLO_ROLES.length);
    expect(
      result.run.skippedRoles.every((entry) => entry.reason === 'No child preset selected')
    ).toBe(true);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });
});

describe('ephemeral run skip reasons', () => {
  test('a closed item is skipped with item-unavailable and no message', async () => {
    const session = await owner('run-closed-item');
    const parent = await seedEligibleParent(session, 'run-closed-item');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-closed-item', itemId);
    await copyChildWorkspace(session, child.chatroomId);
    await t.mutation(api.backlog.closeBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: parent.parentId,
      itemId,
      reason: 'test',
    });
    await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    const setup = await setupFor(child.chatroomId);
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runSkipReason).toBe('item-unavailable');
  });

  test('a completed child is settled by the sweep with chatroom-not-active', async () => {
    const session = await owner('run-completed-child');
    const parent = await seedEligibleParent(session, 'run-completed-child');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-completed-child', itemId);
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', child.chatroomId, { status: 'completed' }));

    at(EPHEMERAL_RUN_DISPATCH_GRACE_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    const setup = await setupFor(child.chatroomId);
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runSkipReason).toBe('chatroom-not-active');
  });

  test('an abandoned pending run expires with a stored reason and no message', async () => {
    const session = await owner('run-expired-pending');
    const parent = await seedEligibleParent(session, 'run-expired-pending');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-expired-pending', itemId);
    // A claimed host that never reports the copy leaves the child preparing.
    await claim(session, parent.hostId);

    at(EPHEMERAL_RUN_PENDING_TTL_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    const setup = await setupFor(child.chatroomId);
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runSkipReason).toBe('expired');
  });
});

describe('ephemeral run sweep rescue', () => {
  test('rescues a ready pending run whose scheduled dispatch never ran', async () => {
    const session = await owner('run-sweep-rescue');
    const parent = await seedEligibleParent(session, 'run-sweep-rescue');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-sweep-rescue', itemId);
    await copyChildWorkspace(session, child.chatroomId);

    // Simulate a ready write whose scheduled dispatch was lost: no `complete`
    // call, so nothing is queued. The stored facts already read as ready.
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_ephemeralStartRequests', child.startRequestId, {
        status: 'ready',
        completedAt: T0,
        updatedAt: T0,
      });
      const setup = await ctx.db
        .query('chatroom_ephemeralSetups')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', child.chatroomId))
        .first();
      await ctx.db.patch('chatroom_ephemeralSetups', setup!._id, {
        copyCompletedAt: T0,
        copyHostId: parent.hostId,
      });
    });

    at(EPHEMERAL_RUN_DISPATCH_GRACE_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    const messages = await messagesFor(child.chatroomId);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(EPHEMERAL_RUN_MESSAGE);
    const setup = await setupFor(child.chatroomId);
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runDispatchedAt).not.toBeUndefined();
  });
});

describe('runBacklogItemInEphemeralChatroom', () => {
  test('a ready child sends at once, and a repeat answers already-sent', async () => {
    const session = await owner('run-existing-ready');
    const parent = await seedEligibleParent(session, 'run-existing-ready');
    const itemId = await seedItem(session, parent.parentId);
    const childId = await readyChild(session, parent.parentId, parent.hostId, 'run-existing-ready');
    await finishScheduled();

    const sent = await t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: childId,
      backlogItemId: itemId,
    });
    await finishScheduled();
    expect(sent).toEqual({ status: 'sent' });
    expect(await messagesFor(childId)).toHaveLength(1);

    const repeated = await t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: childId,
      backlogItemId: itemId,
    });
    await finishScheduled();
    expect(repeated).toEqual({ status: 'already-sent' });
    expect(await messagesFor(childId)).toHaveLength(1);
  });

  test('a preparing child queues the run and sends after the ready transition', async () => {
    const session = await owner('run-existing-preparing');
    const parent = await seedEligibleParent(session, 'run-existing-preparing');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-existing-preparing');
    const claimed = await claim(session, parent.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);

    const queued = await t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      backlogItemId: itemId,
    });
    expect(queued).toEqual({ status: 'queued' });
    expect((await setupFor(child.chatroomId)).runRequestedAt).toBe(T0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(0);

    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a different item while another run is pending is refused with CONFLICT', async () => {
    const session = await owner('run-pending-refusal');
    const parent = await seedEligibleParent(session, 'run-pending-refusal');
    const firstItem = await seedItem(session, parent.parentId);
    const secondItem = await seedItem(session, parent.parentId);
    const pendingChild = await createChild(session, parent.parentId, 'run-pending-child');
    await claim(session, parent.hostId);
    await t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: pendingChild.chatroomId,
      backlogItemId: firstItem,
    });

    await expect(
      t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: pendingChild.chatroomId,
        backlogItemId: secondItem,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    expect(await setupFor(pendingChild.chatroomId)).toMatchObject({
      runBacklogItemId: firstItem,
      runRequestedAt: T0,
    });
    expect(await messagesFor(pendingChild.chatroomId)).toHaveLength(0);
  });

  test('a deleting child is refused with CONFLICT', async () => {
    const session = await owner('run-deleting-refusal');
    const parent = await seedEligibleParent(session, 'run-deleting-refusal');
    const itemId = await seedItem(session, parent.parentId);
    const deletingChild = await createChild(session, parent.parentId, 'run-deleting-child');
    await claim(session, parent.hostId);
    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: deletingChild.chatroomId,
    });

    await expect(
      t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: deletingChild.chatroomId,
        backlogItemId: itemId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    expect(await messagesFor(deletingChild.chatroomId)).toHaveLength(0);
  });

  test('a foreign or missing item is refused with INVALID_ITEM and sends nothing', async () => {
    const session = await owner('run-unavailable-target');
    const other = await owner('run-unavailable-target-other');
    const parent = await seedEligibleParent(session, 'run-unavailable-target');
    const childId = await readyChild(
      session,
      parent.parentId,
      parent.hostId,
      'run-unavailable-target'
    );
    await finishScheduled();
    const foreignParent = await seedRoom(other.userId, 'foreign-run-parent', 'main');
    const foreignItem = await seedItem(other, foreignParent);
    const missingItem = await seedItem(session, parent.parentId);
    await t.run((ctx) => ctx.db.delete('chatroom_backlog', missingItem));

    for (const backlogItemId of [foreignItem, missingItem]) {
      await expect(
        t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
          sessionId: session.sessionId,
          chatroomId: childId,
          backlogItemId,
        })
      ).rejects.toMatchObject({ data: { code: 'INVALID_ITEM' } });
    }
    expect(await messagesFor(childId)).toHaveLength(0);
  });

  test('a closed item is refused with INVALID_ITEM and sends nothing', async () => {
    const session = await owner('run-closed-target');
    const parent = await seedEligibleParent(session, 'run-closed-target');
    const itemId = await seedItem(session, parent.parentId);
    const childId = await readyChild(session, parent.parentId, parent.hostId, 'run-closed-target');
    await finishScheduled();
    await t.mutation(api.backlog.closeBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: parent.parentId,
      itemId,
      reason: 'test',
    });

    await expect(
      t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: childId,
        backlogItemId: itemId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_ITEM' } });
    expect(await messagesFor(childId)).toHaveLength(0);
  });

  test('a retry after a setup failure keeps the pending run and dispatches on the next ready', async () => {
    const session = await owner('run-retry-keeps-run');
    const parent = await seedEligibleParent(session, 'run-retry-keeps-run');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-retry-keeps-run', itemId);
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    at(100);
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    const afterRetry = await setupFor(child.chatroomId);
    expect(afterRetry.runBacklogItemId).toBe(itemId);
    expect(afterRetry.runRequestedAt).toBe(T0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(0);

    const secondClaim = await claim(session, parent.hostId);
    expect(secondClaim?.requestId).not.toBe(child.startRequestId);
    // The retry clears the copy fact; the host reports the copy again.
    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, secondClaim!.requestId);
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });
});

describe('ephemeral first message dispatch', () => {
  const FIRST_MESSAGE = 'Review the diff';

  async function firstMessageChild(
    session: Owner,
    parentId: ChatroomId,
    key: string
  ): Promise<{ chatroomId: ChatroomId; startRequestId: Id<'chatroom_ephemeralStartRequests'> }> {
    return await createChild(session, parentId, key, undefined, FIRST_MESSAGE);
  }

  test('the ready transition writes the first message once and clears the pending marker', async () => {
    const session = await owner('first-message-ready');
    const parent = await seedEligibleParent(session, 'first-message-ready');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-ready');
    await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    const messages = await messagesFor(child.chatroomId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      senderRole: 'user',
      content: FIRST_MESSAGE,
      sourcePlatform: 'ephemeral-first-message',
      type: 'message',
      startInNewSession: true,
    });

    const setup = await setupFor(child.chatroomId);
    expect(setup.firstMessageRequestedAt).toBeUndefined();
    expect(setup.firstMessageContent).toBeUndefined();
    expect(setup.firstMessageDispatchedAt).toBe(T0);
    expect(setup.firstMessageMessageId).toBe(messages[0]!._id);
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runDispatchedAt).toBeUndefined();
  });

  test('a repeated dispatch and a repeated ready complete send nothing', async () => {
    const session = await owner('first-message-repeat');
    const parent = await seedEligibleParent(session, 'first-message-repeat');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-repeat');
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      status: 'ready',
    });
    await finishScheduled();

    expect(result).toEqual({
      firstMessage: { status: 'no-pending-first-message' },
      run: { status: 'no-pending-run' },
      messageWake: { status: 'no-pending-message-wake' },
    });
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a failed setup retry keeps the pending first message and sends it once', async () => {
    const session = await owner('first-message-retry');
    const parent = await seedEligibleParent(session, 'first-message-retry');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-retry');
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    at(100);
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      firstMessageContent: FIRST_MESSAGE,
      firstMessageRequestedAt: T0,
    });
    expect(await messagesFor(child.chatroomId)).toHaveLength(0);

    const secondClaim = await claim(session, parent.hostId);
    expect(secondClaim?.requestId).not.toBe(child.startRequestId);
    // The retry clears the copy fact; the host reports the copy again.
    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, secondClaim!.requestId);
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a later Run in Chatroom delivers its own run after the first message', async () => {
    const session = await owner('first-message-then-run');
    const parent = await seedEligibleParent(session, 'first-message-then-run');
    const itemId = await seedItem(session, parent.parentId);
    const child = await firstMessageChild(session, parent.parentId, 'first-message-then-run');
    await claim(session, parent.hostId);

    const queued = await t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      backlogItemId: itemId,
    });
    expect(queued).toEqual({ status: 'queued' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      firstMessageRequestedAt: T0,
      firstMessageContent: FIRST_MESSAGE,
      runRequestedAt: T0,
      runBacklogItemId: itemId,
    });

    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    const messages = await messagesFor(child.chatroomId);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(FIRST_MESSAGE);
    const queuedMessages = await queuedMessagesFor(child.chatroomId);
    expect(queuedMessages).toHaveLength(1);
    expect(queuedMessages[0]).toMatchObject({
      content: EPHEMERAL_RUN_MESSAGE,
      attachedBacklogItemIds: [itemId],
    });
    const setup = await setupFor(child.chatroomId);
    expect(setup.firstMessageDispatchedAt).not.toBeUndefined();
    expect(setup.runDispatchedAt).not.toBeUndefined();
  });

  test('a ready child with a pending first message sends it before a run requested at once', async () => {
    const session = await owner('first-message-then-ready-run');
    const parent = await seedEligibleParent(session, 'first-message-then-ready-run');
    const itemId = await seedItem(session, parent.parentId);
    const child = await firstMessageChild(session, parent.parentId, 'first-message-then-ready-run');
    await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);
    // The ready write schedules one dispatch. It has not run yet, so the pending
    // first message is still stored when the run is requested.
    await completeReady(session, child.startRequestId);

    const sent = await t.mutation(api.chatrooms.runBacklogItemInEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      backlogItemId: itemId,
    });
    await finishScheduled();

    expect(sent).toEqual({ status: 'sent' });
    const messages = await messagesFor(child.chatroomId);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(FIRST_MESSAGE);
    const queuedMessages = await queuedMessagesFor(child.chatroomId);
    expect(queuedMessages).toHaveLength(1);
    expect(queuedMessages[0]).toMatchObject({
      content: EPHEMERAL_RUN_MESSAGE,
      attachedBacklogItemIds: [itemId],
    });
  });

  test('a dispatch on a preparing child keeps the pending first message', async () => {
    const session = await owner('first-message-prepare-dispatch');
    const parent = await seedEligibleParent(session, 'first-message-prepare-dispatch');
    const child = await firstMessageChild(
      session,
      parent.parentId,
      'first-message-prepare-dispatch'
    );
    // A claimed host that has not reported the copy leaves the child preparing.
    await claim(session, parent.hostId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.firstMessage).toEqual({ status: 'not-ready', phase: 'preparing' });
    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    expect(await setupFor(child.chatroomId)).toMatchObject({
      firstMessageRequestedAt: T0,
      firstMessageContent: FIRST_MESSAGE,
    });
  });

  test('a completed child settles a pending first message and a pending run together', async () => {
    const session = await owner('first-message-completed-both');
    const parent = await seedEligibleParent(session, 'first-message-completed-both');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(
      session,
      parent.parentId,
      'first-message-completed-both',
      itemId,
      FIRST_MESSAGE
    );
    await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', child.chatroomId, { status: 'completed' }));

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result).toEqual({
      firstMessage: { status: 'skipped', reason: 'chatroom-not-active' },
      run: { status: 'skipped', reason: 'chatroom-not-active' },
      messageWake: { status: 'no-pending-message-wake' },
    });
    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    expect(await queuedMessagesFor(child.chatroomId)).toHaveLength(0);
    const setup = await setupFor(child.chatroomId);
    expect(setup.firstMessageRequestedAt).toBeUndefined();
    expect(setup.firstMessageContent).toBeUndefined();
    expect(setup.firstMessageSkipReason).toBe('chatroom-not-active');
    expect(setup.runRequestedAt).toBeUndefined();
    expect(setup.runSkipReason).toBe('chatroom-not-active');
  });

  test('a parent with no saved configuration writes the message and starts no agent', async () => {
    const session = await owner('first-message-no-snapshot');
    const parent = await seedEligibleParent(session, 'first-message-no-snapshot');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-no-snapshot');
    await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);
    await completeReady(session, child.startRequestId);

    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await finishScheduled();

    expect(result.firstMessage.status).toBe('dispatched');
    if (result.firstMessage.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.firstMessage.startedRoles).toEqual([]);
    expect(result.firstMessage.skippedRoles).toHaveLength(TEAM_ROLES.length);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
  });

  test('a completed child settles the first message with chatroom-not-active', async () => {
    const session = await owner('first-message-completed');
    const parent = await seedEligibleParent(session, 'first-message-completed');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-completed');
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', child.chatroomId, { status: 'completed' }));

    at(EPHEMERAL_RUN_DISPATCH_GRACE_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    const setup = await setupFor(child.chatroomId);
    expect(setup.firstMessageRequestedAt).toBeUndefined();
    expect(setup.firstMessageContent).toBeUndefined();
    expect(setup.firstMessageSkipReason).toBe('chatroom-not-active');
  });

  test('an abandoned pending first message expires with a stored reason', async () => {
    const session = await owner('first-message-expired');
    const parent = await seedEligibleParent(session, 'first-message-expired');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-expired');
    // A claimed host that never reports the copy leaves the child preparing.
    await claim(session, parent.hostId);

    at(EPHEMERAL_RUN_PENDING_TTL_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect(await messagesFor(child.chatroomId)).toHaveLength(0);
    const setup = await setupFor(child.chatroomId);
    expect(setup.firstMessageRequestedAt).toBeUndefined();
    expect(setup.firstMessageContent).toBeUndefined();
    expect(setup.firstMessageSkipReason).toBe('expired');
  });

  test('the sweep rescues a ready pending first message whose dispatch never ran', async () => {
    const session = await owner('first-message-sweep-rescue');
    const parent = await seedEligibleParent(session, 'first-message-sweep-rescue');
    const child = await firstMessageChild(session, parent.parentId, 'first-message-sweep-rescue');
    await copyChildWorkspace(session, child.chatroomId);

    // Simulate a ready write whose scheduled dispatch was lost: no `complete`
    // call, so nothing is queued. The stored facts already read as ready.
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_ephemeralStartRequests', child.startRequestId, {
        status: 'ready',
        completedAt: T0,
        updatedAt: T0,
      });
      const setup = await ctx.db
        .query('chatroom_ephemeralSetups')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', child.chatroomId))
        .first();
      await ctx.db.patch('chatroom_ephemeralSetups', setup!._id, {
        copyCompletedAt: T0,
        copyHostId: parent.hostId,
      });
    });

    at(EPHEMERAL_RUN_DISPATCH_GRACE_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    const messages = await messagesFor(child.chatroomId);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(FIRST_MESSAGE);
    expect((await setupFor(child.chatroomId)).firstMessageDispatchedAt).not.toBeUndefined();
  });
});

describe('ephemeral message wake', () => {
  test('a message sent while preparing stores in the timeline and wakes inherited agents on ready', async () => {
    const session = await owner('wake-preparing');
    const parent = await seedEligibleParent(session, 'wake-preparing');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const child = await createChild(session, parent.parentId, 'wake-preparing');
    await claim(session, parent.hostId);

    await sendUserMessage(session, child.chatroomId, 'Start without me');
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBe(T0);

    // A later send while preparing follows the busy-chatroom queue rule and
    // keeps the one marker already set.
    at(1_000);
    await sendUserMessage(session, child.chatroomId, 'Also check the tests');
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBe(T0);

    const timeline = await messagesFor(child.chatroomId);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ senderRole: 'user', content: 'Start without me' });
    const queued = await queuedMessagesFor(child.chatroomId);
    expect(queued.map((row) => row.content)).toEqual(['Also check the tests']);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);

    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length);
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);
    expect((await queuedMessagesFor(child.chatroomId)).map((row) => row.content)).toEqual([
      'Also check the tests',
    ]);
  });

  test('a message sent while starting stores and wakes on ready', async () => {
    const session = await owner('wake-starting');
    const parent = await seedEligibleParent(session, 'wake-starting');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const child = await createChild(session, parent.parentId, 'wake-starting');
    await copyChildWorkspace(session, child.chatroomId);
    await claim(session, parent.hostId);

    await sendUserMessage(session, child.chatroomId, 'Check the diff');

    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBe(T0);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);

    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length);
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBeUndefined();
  });

  test('a message sent while failed survives retry and wakes on the next ready', async () => {
    const session = await owner('wake-failed-retry');
    const parent = await seedEligibleParent(session, 'wake-failed-retry');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const child = await createChild(session, parent.parentId, 'wake-failed-retry');
    await copyChildWorkspace(session, child.chatroomId);
    const claimed = await claim(session, parent.hostId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    await sendUserMessage(session, child.chatroomId, 'Try again please');
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBe(T0);
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);

    at(100);
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBe(T0);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(0);

    const secondClaim = await claim(session, parent.hostId);
    expect(secondClaim?.requestId).not.toBe(child.startRequestId);
    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, secondClaim!.requestId);
    await finishScheduled();

    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length);
  });

  test('a setup-period message settles before the create-time first message and the pending run with one start command per role', async () => {
    const session = await owner('wake-order');
    const parent = await seedEligibleParent(session, 'wake-order');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(
      session,
      parent.parentId,
      'wake-order',
      itemId,
      'First message'
    );
    await claim(session, parent.hostId);

    await sendUserMessage(session, child.chatroomId, 'Setup period message');
    expect(await messagesFor(child.chatroomId)).toHaveLength(1);

    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    const timeline = await messagesFor(child.chatroomId);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]?.content).toBe('Setup period message');

    // One active pending task stays: the setup-period message holds it.
    const activeTasks = await t.run((ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', child.chatroomId).eq('status', 'pending')
        )
        .collect()
    );
    expect(activeTasks).toHaveLength(1);
    expect(activeTasks[0]?.content).toBe('Setup period message');

    const queued = (await queuedMessagesFor(child.chatroomId)).sort(
      (first, second) => first.queuePosition - second.queuePosition
    );
    expect(queued.map((row) => row.content)).toEqual(['First message', EPHEMERAL_RUN_MESSAGE]);

    const commands = await startCommandsFor(child.chatroomId);
    expect(commands).toHaveLength(TEAM_ROLES.length);
    expect(commands.map((row) => row.command.role).sort()).toEqual([...TEAM_ROLES].sort());

    const setup = await setupFor(child.chatroomId);
    expect(setup.messageWakeRequestedAt).toBeUndefined();
    expect(setup.firstMessageDispatchedAt).not.toBeUndefined();
    expect(setup.runDispatchedAt).not.toBeUndefined();
  });

  test('a repeated dispatch after a message wake starts nothing more and clears no other marker', async () => {
    const session = await owner('wake-repeat-dispatch');
    const parent = await seedEligibleParent(session, 'wake-repeat-dispatch');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const child = await createChild(session, parent.parentId, 'wake-repeat-dispatch');
    await claim(session, parent.hostId);
    await sendUserMessage(session, child.chatroomId, 'Hello there');
    await copyChildWorkspace(session, child.chatroomId);
    await completeReady(session, child.startRequestId);
    await finishScheduled();

    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length);
    const settled = await setupFor(child.chatroomId);
    expect(settled.messageWakeRequestedAt).toBeUndefined();
    expect(settled.updatedAt).toBe(T0);

    at(60_000);
    const result = await t.mutation(internal.ephemeralRuns.dispatch, {
      chatroomId: child.chatroomId,
    });
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'ready',
    });
    await finishScheduled();

    expect(result).toEqual({
      firstMessage: { status: 'no-pending-first-message' },
      run: { status: 'no-pending-run' },
      messageWake: { status: 'no-pending-message-wake' },
    });
    expect(await setupFor(child.chatroomId)).toEqual(settled);
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length);
  });

  test('the sweep rescues a ready message wake whose scheduled dispatch never ran', async () => {
    const session = await owner('wake-sweep-rescue');
    const parent = await seedEligibleParent(session, 'wake-sweep-rescue');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );
    const child = await createChild(session, parent.parentId, 'wake-sweep-rescue');
    await claim(session, parent.hostId);
    await sendUserMessage(session, child.chatroomId, 'Queued while preparing');
    await copyChildWorkspace(session, child.chatroomId);

    // Simulate a ready write whose scheduled dispatch was lost: no `complete`
    // call, so nothing is queued. The stored facts already read as ready.
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralStartRequests', child.startRequestId, {
        status: 'ready',
        completedAt: T0,
        updatedAt: T0,
      })
    );

    at(EPHEMERAL_RUN_DISPATCH_GRACE_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect(await startCommandsFor(child.chatroomId)).toHaveLength(TEAM_ROLES.length);
  });

  test('the sweep clears a message wake on a completed child and on a deleting child without starting agents', async () => {
    const session = await owner('wake-sweep-settle');
    const parent = await seedEligibleParent(session, 'wake-sweep-settle');
    await seedParentSnapshots(
      session,
      parent.parentId,
      parent.workspaceId,
      parent.machineId,
      TEAM_ROLES
    );

    const completed = await createChild(session, parent.parentId, 'wake-completed');
    await claim(session, parent.hostId);
    await sendUserMessage(session, completed.chatroomId, 'Message before completion');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', completed.chatroomId, { status: 'completed' })
    );

    const deleting = await createChild(session, parent.parentId, 'wake-deleting');
    await claim(session, parent.hostId);
    await sendUserMessage(session, deleting.chatroomId, 'Message before delete');
    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: deleting.chatroomId,
    });

    expect((await setupFor(completed.chatroomId)).messageWakeRequestedAt).toBe(T0);
    expect((await setupFor(deleting.chatroomId)).messageWakeRequestedAt).toBe(T0);

    at(EPHEMERAL_RUN_DISPATCH_GRACE_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect((await setupFor(completed.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect((await setupFor(deleting.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect(await startCommandsFor(completed.chatroomId)).toHaveLength(0);
    expect(await startCommandsFor(deleting.chatroomId)).toHaveLength(0);
    expect(await messagesFor(completed.chatroomId)).toHaveLength(1);
    expect(await messagesFor(deleting.chatroomId)).toHaveLength(1);
  });

  test('a message wake past the pending window clears without deleting the stored message', async () => {
    const session = await owner('wake-expired');
    const parent = await seedEligibleParent(session, 'wake-expired');
    const child = await createChild(session, parent.parentId, 'wake-expired');
    await claim(session, parent.hostId);
    await sendUserMessage(session, child.chatroomId, 'Still here after seven days');
    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBe(T0);

    at(EPHEMERAL_RUN_PENDING_TTL_MS + 1);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await finishScheduled();

    expect((await setupFor(child.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    const timeline = await messagesFor(child.chatroomId);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]?.content).toBe('Still here after seven days');
  });

  test('a message sent on a ready child sets no pending marker', async () => {
    const session = await owner('wake-ready');
    const parent = await seedEligibleParent(session, 'wake-ready');
    const childId = await readyChild(session, parent.parentId, parent.hostId, 'wake-ready');
    await finishScheduled();

    await sendUserMessage(session, childId, 'Sent after ready');
    await finishScheduled();

    expect((await setupFor(childId)).messageWakeRequestedAt).toBeUndefined();
    const timeline = await messagesFor(childId);
    expect(timeline.map((row) => row.content)).toEqual(['Sent after ready']);
  });

  test('a message sent while deleting or delete-failed sets no pending marker', async () => {
    const session = await owner('wake-non-ready');
    const parent = await seedEligibleParent(session, 'wake-non-ready');

    const deleting = await createChild(session, parent.parentId, 'wake-deleting-message');
    await claim(session, parent.hostId);
    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: deleting.chatroomId,
    });
    await sendUserMessage(session, deleting.chatroomId, 'Too late');
    expect((await setupFor(deleting.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect(await messagesFor(deleting.chatroomId)).toHaveLength(1);

    const deleteFailed = await createChild(session, parent.parentId, 'wake-delete-failed-message');
    await claim(session, parent.hostId);
    const deleteFailedSetup = await setupFor(deleteFailed.chatroomId);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', deleteFailedSetup._id, { deleteState: 'failed' })
    );
    await sendUserMessage(session, deleteFailed.chatroomId, 'Never mind');
    expect((await setupFor(deleteFailed.chatroomId)).messageWakeRequestedAt).toBeUndefined();
    expect(await messagesFor(deleteFailed.chatroomId)).toHaveLength(1);
  });
});
