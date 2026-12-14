/**
 * Ephemeral runs — the auto-send contract.
 *
 * Covers the one-message dispatch, the pending marker, idempotency across a
 * repeat call, a repeated `complete` and a sweep rescue, inherited agent starts,
 * skip reasons, and the existing-child mutation.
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

async function seedMachine(machineId: string, userId: Id<'users'>): Promise<void> {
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
      availableModels: { [HARNESS]: [MODEL] },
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

async function seedDocker(machineId: string): Promise<void> {
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query('chatroom_machineCapabilities')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    if (row === null) throw new Error('seed the machine before its Docker report');
    await ctx.db.patch('chatroom_machineCapabilities', row._id, {
      dockerAvailable: true,
      dockerCheckedAt: T0,
      updatedAt: T0,
    });
  });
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

/** A parent with one workspace, a fresh host bound to it, and Docker reported. */
async function seedEligibleParent(
  session: Owner,
  label: string
): Promise<{
  parentId: ChatroomId;
  machineId: string;
  hostId: string;
  workspaceId: Id<'chatroom_workspaces'>;
}> {
  const parentId = await seedRoom(session.userId, label, 'main');
  const machineId = `machine-${label}`;
  const hostId = `host-${label}`;
  await seedMachine(machineId, session.userId);
  const workspaceId = await seedWorkspace(parentId, machineId);
  await seedHost(session.userId, hostId, machineId);
  await seedDocker(machineId);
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
  runBacklogItemId?: Id<'chatroom_backlog'>
): Promise<{ chatroomId: ChatroomId; startRequestId: Id<'chatroom_ephemeralStartRequests'> }> {
  return await t.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: session.sessionId,
    parentChatroomId: parentId,
    idempotencyKey: key,
    ...(runBacklogItemId === undefined ? {} : { runBacklogItemId }),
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
    machineId: 'machine-child',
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
    machineId: 'machine-child',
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

async function messagesFor(chatroomId: ChatroomId): Promise<Doc<'chatroom_messages'>[]> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_messages')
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

    expect(result).toEqual({ status: 'no-pending-run' });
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
      machineId: 'machine-child',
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

    expect(result.status).toBe('dispatched');
    if (result.status !== 'dispatched') throw new Error('expected a dispatch');
    expect(result.startedRoles).toEqual([]);
    expect(result.skippedRoles).toHaveLength(TEAM_ROLES.length);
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

  test('an archived child is settled by the sweep with chatroom-not-active', async () => {
    const session = await owner('run-archived-child');
    const parent = await seedEligibleParent(session, 'run-archived-child');
    const itemId = await seedItem(session, parent.parentId);
    const child = await createChild(session, parent.parentId, 'run-archived-child', itemId);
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
        machineId: 'machine-child',
        completedAt: T0,
        updatedAt: T0,
      });
      const setup = await ctx.db
        .query('chatroom_ephemeralSetups')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', child.chatroomId))
        .first();
      await ctx.db.patch('chatroom_ephemeralSetups', setup!._id, {
        copyCompletedAt: T0,
        machineId: 'machine-child',
        updatedAt: T0,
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
