/**
 * Breakout backlog deploy: one `createBreakoutRoom` call that claims a parent backlog item and
 * seeds the new room's first message.
 *
 * Real DB (`services/backend/test.setup.ts`). Everything is driven through public Convex
 * functions except the machine purge, which runs `runMachinePurgeBatch` (the scheduled batch's
 * body).
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { seedMessageRefusal } from '../src/domain/usecase/breakout/create-breakout-room';
import { insertChatroomWithTeam } from '../src/domain/usecase/chatroom/create-chatroom';
import { runMachinePurgeBatch } from '../src/domain/usecase/machine/delete-machine';
import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id, TableNames } from './_generated/dataModel';
import {
  createDuoTeamChatroom,
  createTestSession,
  getCommandEvents,
  registerMachineWithDaemon,
} from '../tests/helpers/integration';
import { getInboxCommandsForMachine } from '../tests/helpers/machine-command-inbox';

/** A daemon-only lifecycle failure code. It is stored on the room, never thrown. */
const daemonFailureCode = 'BREAKOUT_IMAGE_UNAVAILABLE';

interface ConvexErrorData {
  code?: string;
  message?: string;
  fields?: string[];
}

type DockerState = 'not_installed' | 'engine_down' | 'ready' | 'unknown';

/** Assert the call rejects with `code` and return its payload. */
async function expectCode(promise: Promise<unknown>, code: string): Promise<ConvexErrorData> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: ConvexErrorData }).data;
    expect(data?.code).toBe(code);
    return data ?? {};
  }
  throw new Error(`Expected ${code}, but the call succeeded`);
}

/** Row counts for every table a deploy or a refused deploy could write to. */
const WRITE_TABLES: TableNames[] = [
  'chatroom_rooms',
  'chatroom_breakoutRooms',
  'chatroom_breakoutAttention',
  'chatroom_activeTeamStructures',
  'chatroom_machineCommandInbox',
  'chatroom_messages',
  'chatroom_tasks',
  'chatroom_taskCounts',
  'chatroom_backlog',
];

async function snapshotWrites(): Promise<Record<string, number>> {
  return t.run(async (ctx) => {
    const counts: Record<string, number> = {};
    for (const table of WRITE_TABLES) {
      counts[table] = (await ctx.db.query(table).collect()).length;
    }
    return counts;
  });
}

interface ReadyParent {
  parentId: Id<'chatroom_rooms'>;
  machineId: string;
  workspaceId: Id<'chatroom_workspaces'>;
}

/**
 * Parent with one registered machine and its primary workspace. The machine is online and its
 * breakout capability is reported as `ready` with a stored credential unless overridden.
 */
async function seedReadyParent(input: {
  sessionId: SessionId;
  suffix: string;
  dockerState?: DockerState;
  credentialConfigured?: boolean;
}): Promise<ReadyParent> {
  const { sessionId, suffix } = input;
  const machineId = `machine-bd-${suffix}`;
  await registerMachineWithDaemon(sessionId, machineId);
  const parentId = await createDuoTeamChatroom(sessionId);
  await t.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId: parentId,
    machineId,
    workingDir: `/work/${suffix}`,
    hostname: 'test-host',
    registeredBy: 'user',
  });
  const workspaceId = await t.run(async (ctx) => {
    const row = await ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', parentId))
      .first();
    if (!row) throw new Error('parent workspace not registered');
    return row._id;
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId,
    chatroomId: parentId,
    workspaceId,
  });
  await t.mutation(api.machines.refreshCapabilities, {
    sessionId,
    machineId,
    availableHarnesses: ['claude-sdk'],
    breakout: {
      docker: { state: input.dockerState ?? 'ready' },
      claudeCredential: { configured: input.credentialConfigured ?? true },
    },
  });
  return { parentId, machineId, workspaceId };
}

async function createItem(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_backlog'>> {
  return await t.mutation(api.backlog.createBacklogItem, {
    sessionId,
    chatroomId,
    content,
    createdBy: 'user',
  });
}

async function deploy(input: {
  sessionId: SessionId;
  parentChatroomId: Id<'chatroom_rooms'>;
  clientRequestId: string;
  backlogItemId: Id<'chatroom_backlog'>;
  teamStructureId?: string;
}): Promise<Id<'chatroom_rooms'>> {
  const { chatroomId } = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
    sessionId: input.sessionId,
    parentChatroomId: input.parentChatroomId,
    clientRequestId: input.clientRequestId,
    backlogItemId: input.backlogItemId,
    ...(input.teamStructureId !== undefined ? { teamStructureId: input.teamStructureId } : {}),
  });
  return chatroomId;
}

async function itemRow(itemId: Id<'chatroom_backlog'>): Promise<Doc<'chatroom_backlog'>> {
  const row = await t.run((ctx) => ctx.db.get('chatroom_backlog', itemId));
  if (!row) throw new Error(`missing backlog item ${itemId}`);
  return row;
}

async function breakoutRowsFor(
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_breakoutRooms'>[]> {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_parent_active', (q) => q.eq('parentChatroomId', parentChatroomId))
      .collect()
  );
}

async function breakoutRowFor(
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_breakoutRooms'>> {
  const row = await t.run((ctx) =>
    ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
  if (!row) throw new Error(`missing breakout row for ${chatroomId}`);
  return row;
}

async function attentionRowFor(
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_breakoutAttention'> | null> {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_breakoutAttention')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function messagesFor(chatroomId: Id<'chatroom_rooms'>): Promise<Doc<'chatroom_messages'>[]> {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function tasksFor(chatroomId: Id<'chatroom_rooms'>): Promise<Doc<'chatroom_tasks'>[]> {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

/** Daemon inbox rows of one type. The helper ignores its session argument, so none is passed. */
async function commandsOfType(machineId: string, type: string) {
  const events = await getCommandEvents('' as SessionId, machineId);
  return events.filter((event) => event.type === type);
}

async function activeTeamFor(chatroomId: Id<'chatroom_rooms'>) {
  const team = await t.run((ctx) =>
    ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
  if (!team) throw new Error(`missing active team for ${chatroomId}`);
  return team;
}

async function ownerOf(chatroomId: Id<'chatroom_rooms'>): Promise<Id<'users'>> {
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  if (!room) throw new Error(`missing chatroom ${chatroomId}`);
  return room.ownerId;
}

/** A breakout room that is running: the running report creates its workspace and generation. */
async function provisionRunningRoom(input: {
  sessionId: SessionId;
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
  workingDir: string;
}): Promise<void> {
  await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
    sessionId: input.sessionId,
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    generation: 1,
    report: { kind: 'running', workingDir: input.workingDir, imageRef: 'img:1' },
  });
}

async function reportRuntime(input: {
  sessionId: SessionId;
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
  report:
    | { kind: 'running'; workingDir: string; imageRef: string }
    | { kind: 'failed'; code: string; message: string };
}): Promise<void> {
  await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
    sessionId: input.sessionId,
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    generation: 1,
    report: input.report,
  });
}

/**
 * The launch snapshot the wake resolves for the duo planner of one room. Without it the wake has
 * nothing to restart, so the test isolates the pending-task condition.
 */
async function insertPlannerLaunchSnapshot(input: {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  requestedBy: Id<'users'>;
  workingDir: string;
}): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
      requestKey: `${input.chatroomId}:duo@1:planner`,
      requestId: crypto.randomUUID(),
      commandId: crypto.randomUUID(),
      chatroomId: input.chatroomId,
      teamStructureId: 'duo@1',
      role: 'planner',
      agentType: 'remote',
      machineId: input.machineId,
      agentHarness: 'claude-sdk',
      model: 'claude-sonnet-4-20250514',
      workingDir: input.workingDir,
      reason: 'test-seed',
      wantResume: false,
      requestedBy: input.requestedBy,
      requestedAt: Date.now(),
    });
  });
}

// ─── Deploy ──────────────────────────────────────────────────────────────────

describe('deploy', () => {
  test('one call creates the room, claims the item and seeds its first message and task', async () => {
    const { sessionId } = await createTestSession('deploy-ok');
    const { parentId, machineId, workspaceId } = await seedReadyParent({
      sessionId,
      suffix: 'deploy-ok',
    });
    const itemId = await createItem(sessionId, parentId, 'Ship the deploy flow');
    const itemBefore = await itemRow(itemId);

    const chatroomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-deploy',
      backlogItemId: itemId,
    });

    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room).toMatchObject({
      breakoutParentId: parentId,
      name: 'Breakout 1',
      status: 'active',
    });

    const rows = await breakoutRowsFor(parentId);
    expect(rows).toHaveLength(1);
    expect(await breakoutRowFor(chatroomId)).toMatchObject({
      lifecycle: 'provisioning',
      isActive: true,
      runtimeGeneration: 1,
      machineId,
      seedWorkspaceId: workspaceId,
    });

    const attention = await attentionRowFor(chatroomId);
    expect(attention).toMatchObject({ isActive: true, parentChatroomId: parentId });
    expect(attention?.handoffToUserAt).toBeUndefined();
    expect(attention?.backlogReviewAt).toBeUndefined();
    expect(attention?.agentErrorAt).toBeUndefined();

    const ensures = (await commandsOfType(machineId, 'daemon.breakoutEnsure')).filter(
      (event) => event.breakoutChatroomId === chatroomId
    );
    expect(ensures).toHaveLength(1);

    const messages = await messagesFor(chatroomId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      senderRole: 'user',
      type: 'message',
      content: 'Ship the deploy flow',
      targetRole: 'planner',
      attachedBacklogItemIds: [itemId],
    });

    const tasks = await tasksFor(chatroomId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      status: 'pending',
      assignedTo: 'planner',
      content: 'Ship the deploy flow',
      sourceMessageId: messages[0]?._id,
    });

    const itemAfter = await itemRow(itemId);
    expect(itemAfter).toMatchObject({
      status: 'backlog',
      breakoutClaimChatroomId: chatroomId,
      updatedAt: itemBefore.updatedAt,
    });
    expect(typeof itemAfter.breakoutClaimedAt).toBe('number');
  });

  test('without a team the room inherits the parent team; an explicit team overrides it', async () => {
    const { sessionId } = await createTestSession('deploy-team');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'deploy-team' });
    const inheritedItem = await createItem(sessionId, parentId, 'Inherit the team');
    const inheritedRoom = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-inherit',
      backlogItemId: inheritedItem,
    });
    expect((await activeTeamFor(inheritedRoom)).teamStructureId).toBe('duo@1');

    const second = await seedReadyParent({ sessionId, suffix: 'deploy-solo' });
    const overrideItem = await createItem(sessionId, second.parentId, 'Override the team');
    const overrideRoom = await deploy({
      sessionId,
      parentChatroomId: second.parentId,
      clientRequestId: 'req-override',
      backlogItemId: overrideItem,
      teamStructureId: 'solo',
    });
    expect((await activeTeamFor(overrideRoom)).teamStructureId).toBe('solo@1');
    const overrideTasks = await tasksFor(overrideRoom);
    expect(overrideTasks).toHaveLength(1);
    expect(overrideTasks[0]?.assignedTo).toBe('solo');
  });

  test('a duplicate click with the same clientRequestId returns the same room and writes nothing new', async () => {
    const { sessionId } = await createTestSession('deploy-dup');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'deploy-dup' });
    const itemId = await createItem(sessionId, parentId, 'Dedupe me');

    const first = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-dup-deploy',
      backlogItemId: itemId,
    });
    const before = await snapshotWrites();
    const second = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-dup-deploy',
      backlogItemId: itemId,
    });

    expect(second).toBe(first);
    expect(await snapshotWrites()).toEqual(before);
    expect(await breakoutRowsFor(parentId)).toHaveLength(1);
    expect(await messagesFor(first)).toHaveLength(1);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBe(first);
  });

  test('a repeated clientRequestId returns the room only when it holds that item claim', async () => {
    const { sessionId } = await createTestSession('deploy-dedupe');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'deploy-dedupe' });
    const firstItem = await createItem(sessionId, parentId, 'The first item');
    const secondItem = await createItem(sessionId, parentId, 'A different item');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-dedupe',
      backlogItemId: firstItem,
    });

    const duplicate = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-dedupe',
      backlogItemId: firstItem,
    });
    expect(duplicate.chatroomId).toBe(roomId);

    const before = await snapshotWrites();
    const data = await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-dedupe',
        backlogItemId: secondItem,
      }),
      'VALIDATION_ERROR'
    );
    expect(data.fields).toBeUndefined();
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(secondItem)).breakoutClaimChatroomId).toBeUndefined();
  });
});

// ─── Second deploy ───────────────────────────────────────────────────────────

describe('second deploy', () => {
  test('a fresh clientRequestId for a claimed item refuses with no writes', async () => {
    const { sessionId } = await createTestSession('deploy-second');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'deploy-second' });
    const itemId = await createItem(sessionId, parentId, 'Only one room');
    const firstRoomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-first',
      backlogItemId: itemId,
    });
    const before = await snapshotWrites();

    const data = await expectCode(
      deploy({
        sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-second',
        backlogItemId: itemId,
      }),
      'BACKLOG_ITEM_ALREADY_CLAIMED'
    );
    expect(data.fields).toEqual([firstRoomId]);
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBe(firstRoomId);
  });
});

// ─── Refusals ────────────────────────────────────────────────────────────────

describe('refusals', () => {
  let session: { sessionId: SessionId };
  beforeEach(async () => {
    session = await createTestSession(`deploy-refuse-${Math.random().toString(36).slice(2)}`);
  });

  test('an item in pending_user_review is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `review-${Math.random().toString(36).slice(2)}`,
    });
    const itemId = await createItem(session.sessionId, parentId, 'Under review');
    await t.mutation(api.backlog.markBacklogItemForReview, {
      sessionId: session.sessionId,
      chatroomId: parentId,
      itemId,
    });
    const before = await snapshotWrites();

    const data = await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-review',
        backlogItemId: itemId,
      }),
      'INVALID_ITEM_STATUS'
    );
    expect(data.fields).toEqual(['pending_user_review']);
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('a closed item is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `closed-${Math.random().toString(36).slice(2)}`,
    });
    const itemId = await createItem(session.sessionId, parentId, 'Already done');
    await t.mutation(api.backlog.completeBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: parentId,
      itemId,
    });
    const before = await snapshotWrites();

    await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-closed',
        backlogItemId: itemId,
      }),
      'INVALID_ITEM_STATUS'
    );
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('a deleted item is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `deleted-${Math.random().toString(36).slice(2)}`,
    });
    const itemId = await createItem(session.sessionId, parentId, 'Removed');
    await t.mutation(api.backlog.deleteBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: parentId,
      itemId,
    });
    const before = await snapshotWrites();

    await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-deleted',
        backlogItemId: itemId,
      }),
      'INVALID_ITEM_STATUS'
    );
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('an item from another chatroom is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `wrong-${Math.random().toString(36).slice(2)}`,
    });
    const otherParentId = await createDuoTeamChatroom(session.sessionId);
    const itemId = await createItem(session.sessionId, parentId, 'Belongs to the first room');
    const before = await snapshotWrites();

    const data = await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: otherParentId,
        clientRequestId: 'req-wrong-parent',
        backlogItemId: itemId,
      }),
      'BACKLOG_ITEM_NOT_FOUND'
    );
    expect(data.fields).toBeUndefined();
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('an unknown item is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `unknown-${Math.random().toString(36).slice(2)}`,
    });
    const itemId = await createItem(session.sessionId, parentId, 'Hard deleted');
    await t.run((ctx) => ctx.db.delete('chatroom_backlog', itemId));
    const before = await snapshotWrites();

    const data = await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-unknown',
        backlogItemId: itemId,
      }),
      'BACKLOG_ITEM_NOT_FOUND'
    );
    expect(data.fields).toBeUndefined();
    expect(await snapshotWrites()).toEqual(before);
  });

  test('an archived parent is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `archived-${Math.random().toString(36).slice(2)}`,
    });
    const itemId = await createItem(session.sessionId, parentId, 'Parent is gone');
    await t.mutation(api.chatrooms.archive, { sessionId: session.sessionId, chatroomId: parentId });
    const before = await snapshotWrites();

    await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-archived',
        backlogItemId: itemId,
      }),
      'BREAKOUT_PARENT_ARCHIVED'
    );
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('Docker not ready is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `docker-${Math.random().toString(36).slice(2)}`,
      dockerState: 'engine_down',
    });
    const itemId = await createItem(session.sessionId, parentId, 'Docker is down');
    const before = await snapshotWrites();

    const data = await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-docker',
        backlogItemId: itemId,
      }),
      'BREAKOUT_DOCKER_NOT_READY'
    );
    expect(data.fields).toEqual(['engine_down']);
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('a missing breakout credential is refused with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `cred-${Math.random().toString(36).slice(2)}`,
      credentialConfigured: false,
    });
    const itemId = await createItem(session.sessionId, parentId, 'No credential');
    const before = await snapshotWrites();

    await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-cred',
        backlogItemId: itemId,
      }),
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING'
    );
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('the running cap refuses the deploy with no writes', async () => {
    const { parentId, machineId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `running-${Math.random().toString(36).slice(2)}`,
    });
    for (let i = 0; i < 3; i += 1) {
      const { chatroomId } = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: `req-running-${i}`,
      });
      await provisionRunningRoom({
        sessionId: session.sessionId,
        machineId,
        chatroomId,
        workingDir: `/work/running-${i}`,
      });
    }
    const itemId = await createItem(session.sessionId, parentId, 'Machine is full');
    const before = await snapshotWrites();

    await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-running-cap',
        backlogItemId: itemId,
      }),
      'BREAKOUT_RUNNING_CAP_REACHED'
    );
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('the active cap refuses the deploy with no writes', async () => {
    const { parentId, machineId, workspaceId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `active-${Math.random().toString(36).slice(2)}`,
    });
    const ownerId = await ownerOf(parentId);
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < 20; i += 1) {
        const chatroomId = await insertChatroomWithTeam(ctx, {
          ownerId,
          teamStructureId: 'duo',
          name: `Stopped ${i}`,
          breakoutParentId: parentId,
        });
        await ctx.db.insert('chatroom_breakoutRooms', {
          chatroomId,
          parentChatroomId: parentId,
          ownerId,
          machineId,
          clientRequestId: `deploy-seed-${i}`,
          seedWorkspaceId: workspaceId,
          containerName: `chatroom-breakout-${chatroomId}`,
          lifecycle: 'stopped',
          isActive: true,
          runtimeGeneration: 1,
          createdAt: now,
          lifecycleUpdatedAt: now,
        });
        await ctx.db.insert('chatroom_breakoutAttention', {
          chatroomId,
          parentChatroomId: parentId,
          isActive: true,
        });
      }
    });
    const itemId = await createItem(session.sessionId, parentId, 'Too many rooms');
    const before = await snapshotWrites();

    await expectCode(
      deploy({
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-active-cap',
        backlogItemId: itemId,
      }),
      'BREAKOUT_ACTIVE_CAP_REACHED'
    );
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });

  test('a non-owner cannot deploy into another owner parent', async () => {
    const owner = await createTestSession('deploy-owner');
    const other = await createTestSession('deploy-other-user');
    const { parentId } = await seedReadyParent({
      sessionId: owner.sessionId,
      suffix: 'deploy-owner',
    });
    const itemId = await createItem(owner.sessionId, parentId, 'Not yours');
    const before = await snapshotWrites();

    const data = await expectCode(
      deploy({
        sessionId: other.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-not-owner',
        backlogItemId: itemId,
      }),
      'ACCESS_DENIED'
    );
    expect(data.fields).toBeUndefined();
    expect(await snapshotWrites()).toEqual(before);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBeUndefined();
  });
});

describe('claim lifetime', () => {
  test('completing, closing or deleting a claimed item keeps the claim', async () => {
    const { sessionId } = await createTestSession('claim-survives-status');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'claim-survives-status' });
    const completeItem = await createItem(sessionId, parentId, 'Complete me');
    const closeItem = await createItem(sessionId, parentId, 'Close me');
    const deleteItem = await createItem(sessionId, parentId, 'Delete me');
    const completeRoom = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-survive-complete',
      backlogItemId: completeItem,
    });
    const closeRoom = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-survive-close',
      backlogItemId: closeItem,
    });
    const deleteRoom = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-survive-delete',
      backlogItemId: deleteItem,
    });

    await t.mutation(api.backlog.completeBacklogItem, {
      sessionId,
      chatroomId: parentId,
      itemId: completeItem,
    });
    await t.mutation(api.backlog.closeBacklogItem, {
      sessionId,
      chatroomId: parentId,
      itemId: closeItem,
      reason: 'done',
    });
    await t.mutation(api.backlog.deleteBacklogItem, {
      sessionId,
      chatroomId: parentId,
      itemId: deleteItem,
    });

    expect(await itemRow(completeItem)).toMatchObject({
      status: 'closed',
      breakoutClaimChatroomId: completeRoom,
      breakoutClaimedAt: expect.any(Number),
    });
    expect(await itemRow(closeItem)).toMatchObject({
      status: 'closed',
      breakoutClaimChatroomId: closeRoom,
      breakoutClaimedAt: expect.any(Number),
    });
    expect(await itemRow(deleteItem)).toMatchObject({
      status: 'deleted',
      breakoutClaimChatroomId: deleteRoom,
      breakoutClaimedAt: expect.any(Number),
    });
  });
});

// ─── Release ─────────────────────────────────────────────────────────────────

/** The claim pair must be cleared together: a partial pair would read as a live claim. */
function expectNoClaim(item: Doc<'chatroom_backlog'>): void {
  expect(item.breakoutClaimChatroomId).toBeUndefined();
  expect(item.breakoutClaimedAt).toBeUndefined();
}

describe('release on retire', () => {
  test('a user retire clears the claim, and the item can be deployed again', async () => {
    const { sessionId } = await createTestSession('release-retire');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'release-retire' });
    const itemId = await createItem(sessionId, parentId, 'Release me on retire');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-release-retire',
      backlogItemId: itemId,
    });

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId: roomId });

    const item = await itemRow(itemId);
    expectNoClaim(item);
    expect(item.status).toBe('backlog');

    const redeployed = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-release-redeploy',
      backlogItemId: itemId,
    });
    expect(redeployed).not.toBe(roomId);
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBe(redeployed);
  });

  test('retiring keeps the item status untouched', async () => {
    const { sessionId } = await createTestSession('release-status');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'release-status' });
    const itemId = await createItem(sessionId, parentId, 'Waiting for review');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-release-status',
      backlogItemId: itemId,
    });
    await t.mutation(api.backlog.markBacklogItemForReview, {
      sessionId,
      chatroomId: parentId,
      itemId,
    });

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId: roomId });

    const item = await itemRow(itemId);
    expectNoClaim(item);
    expect(item.status).toBe('pending_user_review');
  });
});

describe('release on machine deletion', () => {
  test('deleting the machine clears the claim and leaves the item in the backlog', async () => {
    const { sessionId } = await createTestSession('release-purge');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'release-purge' });
    const itemId = await createItem(sessionId, parentId, 'Purge releases the claim');
    await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-release-purge',
      backlogItemId: itemId,
    });

    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });
    await t.mutation(api.machines.deleteMachine, { sessionId, machineId });
    let done = false;
    for (let i = 0; i < 5 && !done; i += 1) {
      const result = await t.run((ctx) => runMachinePurgeBatch(ctx, machineId));
      done = result.done;
    }
    expect(done).toBe(true);

    const item = await itemRow(itemId);
    expectNoClaim(item);
    expect(item.status).toBe('backlog');
  });
});

// ─── No release on a non-terminal exit ───────────────────────────────────────

describe('no release', () => {
  test('a failed runtime report keeps the claim', async () => {
    const { sessionId } = await createTestSession('keep-failed');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'keep-failed' });
    const itemId = await createItem(sessionId, parentId, 'Failure is not terminal');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-keep-failed',
      backlogItemId: itemId,
    });

    await reportRuntime({
      sessionId,
      machineId,
      chatroomId: roomId,
      report: { kind: 'failed', code: daemonFailureCode, message: 'boom' },
    });

    expect((await breakoutRowFor(roomId)).lifecycle).toBe('failed');
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBe(roomId);
    expect((await itemRow(itemId)).status).toBe('backlog');
  });

  test('a restart after a failure keeps the claim', async () => {
    const { sessionId } = await createTestSession('keep-restart');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'keep-restart' });
    const itemId = await createItem(sessionId, parentId, 'Restart keeps the claim');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-keep-restart',
      backlogItemId: itemId,
    });
    await reportRuntime({
      sessionId,
      machineId,
      chatroomId: roomId,
      report: { kind: 'failed', code: daemonFailureCode, message: 'boom' },
    });

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, {
      sessionId,
      chatroomId: roomId,
    });

    expect((await breakoutRowFor(roomId)).lifecycle).toBe('provisioning');
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBe(roomId);
  });

  test('archiving the parent keeps the room active and the claim in place', async () => {
    const { sessionId } = await createTestSession('keep-archive');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'keep-archive' });
    const itemId = await createItem(sessionId, parentId, 'Parent archive is not terminal');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-keep-archive',
      backlogItemId: itemId,
    });

    await t.mutation(api.chatrooms.archive, { sessionId, chatroomId: parentId });

    expect(await breakoutRowFor(roomId)).toMatchObject({ lifecycle: 'stopped', isActive: true });
    expect((await itemRow(itemId)).breakoutClaimChatroomId).toBe(roomId);
  });
});

// ─── Wake on running ─────────────────────────────────────────────────────────

describe('starts without a second prompt', () => {
  test('a seeded room wakes its planner when the container reports running', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('wake-seed');
      const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'wake-seed' });
      const itemId = await createItem(sessionId, parentId, 'Wake the planner');
      const roomId = await deploy({
        sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-wake-seed',
        backlogItemId: itemId,
      });
      await insertPlannerLaunchSnapshot({
        chatroomId: roomId,
        machineId,
        requestedBy: await ownerOf(parentId),
        workingDir: '/work/wake-seed',
      });

      await reportRuntime({
        sessionId,
        machineId,
        chatroomId: roomId,
        report: { kind: 'running', workingDir: '/work/wake-seed', imageRef: 'img:1' },
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const starts = (await getInboxCommandsForMachine(machineId, 'agent.requestStart')).filter(
        (row) => row.command.chatroomId === roomId
      );
      expect(starts).toHaveLength(1);
      expect(starts[0]?.command).toMatchObject({ chatroomId: roomId, role: 'planner' });
    } finally {
      vi.useRealTimers();
    }
  });

  test('an unseeded room does not wake when its container reports running', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('wake-plain');
      const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'wake-plain' });
      const { chatroomId: roomId } = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-wake-plain',
      });
      await insertPlannerLaunchSnapshot({
        chatroomId: roomId,
        machineId,
        requestedBy: await ownerOf(parentId),
        workingDir: '/work/wake-plain',
      });

      await reportRuntime({
        sessionId,
        machineId,
        chatroomId: roomId,
        report: { kind: 'running', workingDir: '/work/wake-plain', imageRef: 'img:1' },
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const starts = (await getInboxCommandsForMachine(machineId, 'agent.requestStart')).filter(
        (row) => row.command.chatroomId === roomId
      );
      expect(starts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── Read model ──────────────────────────────────────────────────────────────

describe('listBacklogItems claim projection', () => {
  test('returns the claiming room name for a claimed item and omits the key when unclaimed', async () => {
    const { sessionId } = await createTestSession('read-claim');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'read-claim' });
    const unclaimedId = await createItem(sessionId, parentId, 'Still open');
    const claimedId = await createItem(sessionId, parentId, 'In a room');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-read-claim',
      backlogItemId: claimedId,
    });

    const items = await t.query(api.backlog.listBacklogItems, {
      sessionId,
      chatroomId: parentId,
      statusFilter: 'backlog',
    });

    const claimed = items.find((item) => item._id === claimedId);
    const unclaimed = items.find((item) => item._id === unclaimedId);
    expect(claimed?.breakoutClaim).toEqual({ chatroomId: roomId, roomName: 'Breakout 1' });
    expect(unclaimed).toBeDefined();
    expect(unclaimed !== undefined && 'breakoutClaim' in unclaimed).toBe(false);
  });

  test('omits breakoutClaim when the claiming room row is gone', async () => {
    const { sessionId } = await createTestSession('read-claim-missing-room');
    const { parentId } = await seedReadyParent({
      sessionId,
      suffix: 'read-claim-missing-room',
    });
    const itemId = await createItem(sessionId, parentId, 'Room is gone');
    const roomId = await deploy({
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-read-claim-missing',
      backlogItemId: itemId,
    });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', roomId));

    const items = await t.query(api.backlog.listBacklogItems, {
      sessionId,
      chatroomId: parentId,
      statusFilter: 'backlog',
    });
    const item = items.find((candidate) => candidate._id === itemId);
    expect(item).toBeDefined();
    expect(item !== undefined && 'breakoutClaim' in item).toBe(false);
  });
});

// ─── Seed refusal ────────────────────────────────────────────────────────────

describe('seed refusal', () => {
  test('maps an inactive room to CHATROOM_NOT_ACTIVE, not CONTENT_EMPTY', () => {
    expect(seedMessageRefusal('chatroom_not_active').data).toMatchObject({
      code: 'CHATROOM_NOT_ACTIVE',
    });
    expect(seedMessageRefusal('empty_content').data).toMatchObject({ code: 'CONTENT_EMPTY' });
  });
});
