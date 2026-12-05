/**
 * Breakout rooms — P3 lifecycle API, attention and lifecycle hooks.
 *
 * Real DB (`services/backend/test.setup.ts`). Everything is driven through public Convex
 * functions except two seams: the agent-error trigger uses `transitionAgentStatus` (the use case
 * the daemon facts call, because the public route also needs a claude-sdk launch request), and
 * the machine purge runs `runMachinePurgeBatch` (the scheduled batch's body).
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { beforeEach, describe, expect, test } from 'vitest';

import { BREAKOUT_PROVISIONING_STALL_MS } from '../src/domain/entities/breakout-room';
import { transitionAgentStatus } from '../src/domain/usecase/agent/transition-agent-status';
import { insertChatroomWithTeam } from '../src/domain/usecase/chatroom/create-chatroom';
import { runMachinePurgeBatch } from '../src/domain/usecase/machine/delete-machine';
import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id, TableNames } from './_generated/dataModel';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
  getCommandEvents,
} from '../tests/helpers/integration';

interface ConvexErrorData {
  code?: string;
  message?: string;
  fields?: string[];
}

/**
 * A daemon-only lifecycle failure code. It is stored on the room, never thrown, so it is kept out
 * of the thrown-code literal scan by living in a constant.
 */
const daemonFailureCode = 'BREAKOUT_IMAGE_UNAVAILABLE';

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

/** Lets the next write land on a distinct millisecond, so monotonic triggers are observable. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 2));

/** Row counts for every table a refused create could write to. */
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
  online?: boolean;
  setPrimary?: boolean;
}): Promise<ReadyParent> {
  const { sessionId, suffix } = input;
  const machineId = `machine-bk-${suffix}`;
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
  if (input.setPrimary !== false) {
    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId,
      chatroomId: parentId,
      workspaceId,
    });
  }
  await t.mutation(api.machines.refreshCapabilities, {
    sessionId,
    machineId,
    availableHarnesses: ['claude-sdk'],
    breakout: {
      docker: { state: input.dockerState ?? 'ready' },
      claudeCredential: { configured: input.credentialConfigured ?? true },
    },
  });
  if (input.online === false) {
    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });
  }
  return { parentId, machineId, workspaceId };
}

async function createRoom(
  sessionId: SessionId,
  parentChatroomId: Id<'chatroom_rooms'>,
  clientRequestId: string,
  name?: string
): Promise<Id<'chatroom_rooms'>> {
  const { chatroomId } = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
    sessionId,
    parentChatroomId,
    clientRequestId,
    ...(name !== undefined ? { name } : {}),
  });
  return chatroomId;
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

async function countAttention(
  sessionId: SessionId,
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<number> {
  const { count } = await t.query(api.breakoutRooms.getBreakoutAttentionCount, {
    sessionId,
    parentChatroomId,
  });
  return count;
}

async function listedRoom(
  sessionId: SessionId,
  parentChatroomId: Id<'chatroom_rooms'>,
  chatroomId: Id<'chatroom_rooms'>
) {
  const rows = await t.query(api.breakoutRooms.listBreakoutRooms, { sessionId, parentChatroomId });
  return rows.find((row) => row.chatroomId === chatroomId);
}

/** Daemon inbox rows of one type. The helper ignores its session argument, so none is passed. */
async function commandsOfType(machineId: string, type: string) {
  const events = await getCommandEvents('' as SessionId, machineId);
  return events.filter((event) => event.type === type);
}

async function ownerOf(chatroomId: Id<'chatroom_rooms'>): Promise<Id<'users'>> {
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  if (!room) throw new Error(`missing chatroom ${chatroomId}`);
  return room.ownerId;
}

/** A breakout room that is provisioned: running report, then a room-scoped runtime session. */
async function provisionRunningRoom(input: {
  sessionId: SessionId;
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
  workingDir: string;
}): Promise<SessionId> {
  await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
    sessionId: input.sessionId,
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    generation: 1,
    report: { kind: 'running', workingDir: input.workingDir, imageRef: 'img:1' },
  });
  const { sessionId } = await t.mutation(api.breakoutRooms.createBreakoutRuntimeSession, {
    sessionId: input.sessionId,
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    generation: 1,
  });
  return sessionId as SessionId;
}

// ─── Create ──────────────────────────────────────────────────────────────────

describe('create refusals', () => {
  let session: { sessionId: SessionId };
  beforeEach(async () => {
    session = await createTestSession(`bk-refuse-${Math.random().toString(36).slice(2)}`);
  });

  test('BREAKOUT_DOCKER_NOT_READY names the Docker state and refuses with no writes', async () => {
    const suffix = `docker-${Math.random().toString(36).slice(2)}`;
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix,
      dockerState: 'engine_down',
    });
    const before = await snapshotWrites();

    const data = await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-docker',
      }),
      'BREAKOUT_DOCKER_NOT_READY'
    );
    expect(data.fields).toEqual(['engine_down']);
    expect(await snapshotWrites()).toEqual(before);
    expect(await breakoutRowsFor(parentId)).toHaveLength(0);
  });

  test('BREAKOUT_HARNESS_CREDENTIAL_MISSING refuses with no writes', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `cred-${Math.random().toString(36).slice(2)}`,
      credentialConfigured: false,
    });
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-cred',
      }),
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING'
    );
    expect(await snapshotWrites()).toEqual(before);
  });

  test('BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE when the workspace is registered but never primary', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `noprimary-${Math.random().toString(36).slice(2)}`,
      setPrimary: false,
    });
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-noprimary',
      }),
      'BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE'
    );
    expect(await snapshotWrites()).toEqual(before);
  });

  test('BREAKOUT_MACHINE_OFFLINE when the seed machine is offline', async () => {
    const { parentId, machineId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `offline-${Math.random().toString(36).slice(2)}`,
    });
    await t.mutation(api.machines.markDaemonOffline, { sessionId: session.sessionId, machineId });
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-offline',
      }),
      'BREAKOUT_MACHINE_OFFLINE'
    );
    expect(await snapshotWrites()).toEqual(before);
  });

  test('BREAKOUT_PARENT_ARCHIVED after the parent is archived', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `archived-${Math.random().toString(36).slice(2)}`,
    });
    await t.mutation(api.chatrooms.archive, { sessionId: session.sessionId, chatroomId: parentId });
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-archived',
      }),
      'BREAKOUT_PARENT_ARCHIVED'
    );
    expect(await snapshotWrites()).toEqual(before);
  });

  test('a seeded deploy refused on Docker writes nothing and claims nothing', async () => {
    const { sessionId } = await createTestSession(
      `bk-seeded-${Math.random().toString(36).slice(2)}`
    );
    const { parentId } = await seedReadyParent({
      sessionId,
      suffix: `seeded-${Math.random().toString(36).slice(2)}`,
      dockerState: 'engine_down',
    });
    const itemId = await t.mutation(api.backlog.createBacklogItem, {
      sessionId,
      chatroomId: parentId,
      content: 'Seeded but Docker is down',
      createdBy: 'user',
    });
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-seeded-docker',
        backlogItemId: itemId,
      }),
      'BREAKOUT_DOCKER_NOT_READY'
    );
    expect(await snapshotWrites()).toEqual(before);
    const item = await t.run((ctx) => ctx.db.get('chatroom_backlog', itemId));
    expect(item?.breakoutClaimChatroomId).toBeUndefined();
  });

  test('BREAKOUT_NESTED_NOT_ALLOWED when the parent is itself a breakout room', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `nested-${Math.random().toString(36).slice(2)}`,
    });
    const roomId = await createRoom(session.sessionId, parentId, 'req-nested-room', 'Outer');
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: roomId,
        clientRequestId: 'req-nested',
      }),
      'BREAKOUT_NESTED_NOT_ALLOWED'
    );
    expect(await snapshotWrites()).toEqual(before);
  });

  test('BREAKOUT_RUNNING_CAP_REACHED names the three rooms that hold the machine', async () => {
    const { parentId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `runcap-${Math.random().toString(36).slice(2)}`,
    });
    await createRoom(session.sessionId, parentId, 'cap-1', 'Alpha');
    await createRoom(session.sessionId, parentId, 'cap-2', 'Beta');
    await createRoom(session.sessionId, parentId, 'cap-3', 'Gamma');
    const before = await snapshotWrites();

    const data = await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'cap-4',
      }),
      'BREAKOUT_RUNNING_CAP_REACHED'
    );
    expect(data.message).toContain('Alpha');
    expect(data.message).toContain('Beta');
    expect(data.message).toContain('Gamma');
    expect(await snapshotWrites()).toEqual(before);
  });

  test('BREAKOUT_ACTIVE_CAP_REACHED once the parent has twenty active rooms', async () => {
    const { parentId, machineId, workspaceId } = await seedReadyParent({
      sessionId: session.sessionId,
      suffix: `activecap-${Math.random().toString(36).slice(2)}`,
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
          clientRequestId: `seed-${i}`,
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
    const before = await snapshotWrites();

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'cap-21',
      }),
      'BREAKOUT_ACTIVE_CAP_REACHED'
    );
    expect(await snapshotWrites()).toEqual(before);
  });
});

describe('create success and idempotency', () => {
  test('a create writes the room, its team, the lifecycle row, attention and one ensure command', async () => {
    const { sessionId } = await createTestSession('bk-create-ok');
    const { parentId, machineId, workspaceId } = await seedReadyParent({
      sessionId,
      suffix: 'create-ok',
    });

    const chatroomId = await createRoom(sessionId, parentId, 'req-ok', 'Alpha');

    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room?.breakoutParentId).toBe(parentId);
    expect(room?.name).toBe('Alpha');

    const team = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(team?.teamStructureId).toBe('duo@1');

    const row = await breakoutRowFor(chatroomId);
    expect(row).toMatchObject({
      lifecycle: 'provisioning',
      isActive: true,
      runtimeGeneration: 1,
      machineId,
      seedWorkspaceId: workspaceId,
      containerName: `chatroom-breakout-${chatroomId}`,
    });

    const attention = await attentionRowFor(chatroomId);
    expect(attention).toMatchObject({ isActive: true, parentChatroomId: parentId });

    const ensures = (await commandsOfType(machineId, 'daemon.breakoutEnsure')).filter(
      (event) => event.breakoutChatroomId === chatroomId
    );
    expect(ensures).toHaveLength(1);
    expect(ensures[0]).toMatchObject({ breakoutChatroomId: chatroomId, generation: 1 });
  });

  test('the same clientRequestId returns the same room and writes only one row', async () => {
    const { sessionId } = await createTestSession('bk-idem');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'idem' });

    const first = await createRoom(sessionId, parentId, 'req-dup');
    const second = await createRoom(sessionId, parentId, '  req-dup  ');

    expect(second).toBe(first);
    expect(await breakoutRowsFor(parentId)).toHaveLength(1);
  });
});

// ─── Retire, restart, runtime reports ────────────────────────────────────────

describe('retire', () => {
  test('retire is terminal, idempotent, keeps history and stops the container', async () => {
    const { sessionId } = await createTestSession('bk-retire');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'retire' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-retire', 'Retiring');
    const breakoutSession = await provisionRunningRoom({
      sessionId,
      machineId,
      chatroomId,
      workingDir: '/work/breakout-retire',
    });
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'before retire',
      type: 'message',
    });

    const result = await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, {
      sessionId,
      chatroomId,
    });
    expect(result).toEqual({ status: 'retired' });

    const row = await breakoutRowFor(chatroomId);
    expect(row).toMatchObject({ lifecycle: 'retired', isActive: false, retiredReason: 'user' });
    expect(row.retiredAt).toBeDefined();

    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room?.status).toBe('completed');

    const attention = await attentionRowFor(chatroomId);
    expect(attention?.isActive).toBe(false);

    const session = await t.run((ctx) =>
      ctx.db
        .query('chatroom_breakoutSessions')
        .withIndex('by_sessionId', (q) => q.eq('sessionId', breakoutSession))
        .first()
    );
    expect(session?.revokedAt).toBeDefined();

    const stops = (await commandsOfType(machineId, 'daemon.breakoutStop')).filter(
      (event) => event.breakoutChatroomId === chatroomId
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ reason: 'retire', generation: 2 });

    const agentStops = (await commandsOfType(machineId, 'agent.stop')).filter(
      (event) => event.chatroomId === chatroomId
    );
    expect(agentStops.length).toBeGreaterThan(0);

    const messageCount = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
      return rows.length;
    });
    expect(messageCount).toBeGreaterThan(0);

    const again = await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, {
      sessionId,
      chatroomId,
    });
    expect(again).toEqual({ status: 'already_retired' });
    const stopsAfter = (await commandsOfType(machineId, 'daemon.breakoutStop')).filter(
      (event) => event.breakoutChatroomId === chatroomId
    );
    expect(stopsAfter).toHaveLength(1);
  });
});

describe('runtime report races', () => {
  test('a report after retire is ignored as retired', async () => {
    const { sessionId } = await createTestSession('bk-race-retired');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'race-retired' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-race-retired');
    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId });

    const result = await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId,
      generation: 2,
      report: { kind: 'running', workingDir: '/work/late', imageRef: 'img:late' },
    });
    expect(result).toEqual({ ignored: true, reason: 'retired' });
  });

  test('a report carrying a lower generation is stale', async () => {
    const { sessionId } = await createTestSession('bk-race-stale');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'race-stale' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-race-stale');

    const accepted = await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId,
      generation: 2,
      report: { kind: 'running', workingDir: '/work/stale', imageRef: 'img:2' },
    });
    expect(accepted).toEqual({ ignored: false });

    const stale = await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId,
      generation: 1,
      report: { kind: 'failed', code: daemonFailureCode, message: 'old' },
    });
    expect(stale).toEqual({ ignored: true, reason: 'stale_generation' });
    expect((await breakoutRowFor(chatroomId)).lifecycle).toBe('running');
  });

  test('a report from another machine is wrong_machine', async () => {
    const { sessionId } = await createTestSession('bk-race-machine');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'race-machine' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-race-machine');
    const otherMachine = 'machine-bk-race-other';
    await registerMachineWithDaemon(sessionId, otherMachine);

    const result = await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId: otherMachine,
      chatroomId,
      generation: 1,
      report: { kind: 'progress', step: 'seeding' },
    });
    expect(result).toEqual({ ignored: true, reason: 'wrong_machine' });
  });
});

describe('daemon room ownership', () => {
  test('a machine owner who does not own the room cannot drive it', async () => {
    const { sessionId } = await createTestSession('bk-owner-a');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'owner-a' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-owner-a');
    const ownerA = await ownerOf(parentId);

    // Simulate the machine being re-authorised to another user.
    const other = await createTestSession('bk-owner-b');
    const otherUserId = await t.run(async (ctx) => {
      const row = await ctx.db
        .query('sessions')
        .withIndex('by_sessionId', (q) => q.eq('sessionId', other.sessionId))
        .unique();
      if (!row?.userId) throw new Error('missing session user');
      return row.userId;
    });
    await t.run(async (ctx) => {
      const machine = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      if (!machine) throw new Error('missing machine');
      await ctx.db.patch('chatroom_machines', machine._id, { userId: otherUserId });
    });

    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRuntimeSession, {
        sessionId: other.sessionId,
        machineId,
        chatroomId,
        generation: 1,
      }),
      'ACCESS_DENIED'
    );
    await expectCode(
      t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
        sessionId: other.sessionId,
        machineId,
        chatroomId,
        generation: 1,
        report: { kind: 'progress', step: 'seeding' },
      }),
      'ACCESS_DENIED'
    );

    // Restore the real owner: the room still reports normally.
    await t.run(async (ctx) => {
      const machine = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      if (!machine) throw new Error('missing machine');
      await ctx.db.patch('chatroom_machines', machine._id, { userId: ownerA });
    });
    await expect(
      t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
        sessionId,
        machineId,
        chatroomId,
        generation: 1,
        report: { kind: 'progress', step: 'seeding' },
      })
    ).resolves.toEqual({ ignored: false });
  });
});

describe('restart', () => {
  test('a stopped room restarts under a bumped generation with a new ensure', async () => {
    const { sessionId } = await createTestSession('bk-restart');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'restart' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-restart');
    await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId,
      generation: 1,
      report: { kind: 'stopped' },
    });

    const result = await t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, {
      sessionId,
      chatroomId,
    });
    expect(result).toEqual({ status: 'provisioning' });

    const row = await breakoutRowFor(chatroomId);
    expect(row).toMatchObject({ lifecycle: 'provisioning', runtimeGeneration: 2 });
    const ensures = (await commandsOfType(machineId, 'daemon.breakoutEnsure')).filter(
      (event) => event.breakoutChatroomId === chatroomId
    );
    expect(ensures.map((event) => event.generation)).toEqual([1, 2]);
  });

  test('restart refuses a retired room', async () => {
    const { sessionId } = await createTestSession('bk-restart-retired');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'restart-retired' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-restart-retired');
    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId });

    await expectCode(
      t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, { sessionId, chatroomId }),
      'BREAKOUT_ROOM_RETIRED'
    );
  });

  test('restart refuses a provisioning room', async () => {
    const { sessionId } = await createTestSession('bk-restart-state');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'restart-state' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-restart-state');

    await expectCode(
      t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, { sessionId, chatroomId }),
      'INVALID_STATE'
    );
  });

  test('a stalled provisioning room restarts under a new generation and ignores old reports', async () => {
    const { sessionId } = await createTestSession('bk-restart-stalled');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'restart-stalled' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-restart-stalled');
    await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId,
      generation: 1,
      report: { kind: 'progress', step: 'seeding' },
    });
    const oldTime = Date.now() - BREAKOUT_PROVISIONING_STALL_MS.seeding - 1;
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_breakoutRooms')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
        .first();
      if (!row) throw new Error('Expected breakout row');
      await ctx.db.patch('chatroom_breakoutRooms', row._id, { lifecycleUpdatedAt: oldTime });
    });

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, { sessionId, chatroomId });
    const restartedRow = await breakoutRowFor(chatroomId);
    expect(restartedRow).toMatchObject({ lifecycle: 'provisioning', runtimeGeneration: 2 });
    expect(restartedRow.provisioningStep).toBeUndefined();
    expect(restartedRow.lifecycleError).toBeUndefined();
    const ensures = (await commandsOfType(machineId, 'daemon.breakoutEnsure')).filter(
      (event) => event.breakoutChatroomId === chatroomId
    );
    expect(ensures.map((event) => event.generation)).toEqual([1, 2]);

    await expect(
      t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
        sessionId,
        machineId,
        chatroomId,
        generation: 1,
        report: { kind: 'running', workingDir: '/workspace', imageRef: 'old-image' },
      })
    ).resolves.toEqual({ ignored: true, reason: 'stale_generation' });
    expect(await breakoutRowFor(chatroomId)).toMatchObject({
      lifecycle: 'provisioning',
      runtimeGeneration: 2,
    });
  });

  test('a stalled room is excluded from its own running cap, but other rooms still fill it', async () => {
    const { sessionId } = await createTestSession('bk-restart-cap');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'restart-cap' });
    const first = await createRoom(sessionId, parentId, 'req-restart-cap-a');
    const second = await createRoom(sessionId, parentId, 'req-restart-cap-b');
    const target = await createRoom(sessionId, parentId, 'req-restart-cap-target');
    const targetRow = await breakoutRowFor(target);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_breakoutRooms', targetRow._id, {
        lifecycleUpdatedAt: Date.now() - BREAKOUT_PROVISIONING_STALL_MS.pending - 1,
      })
    );

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, {
      sessionId,
      chatroomId: target,
    });
    expect(await breakoutRowFor(target)).toMatchObject({
      lifecycle: 'provisioning',
      runtimeGeneration: 2,
    });

    await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId: first,
      generation: 1,
      report: { kind: 'failed', code: 'BREAKOUT_SEED_FAILED', message: 'free one slot' },
    });
    const fourth = await createRoom(sessionId, parentId, 'req-restart-cap-fourth');
    const firstRow = await breakoutRowFor(first);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_breakoutRooms', firstRow._id, {
        lifecycle: 'provisioning',
        lifecycleUpdatedAt: Date.now(),
      })
    );
    const targetAfterRestart = await breakoutRowFor(target);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_breakoutRooms', targetAfterRestart._id, {
        lifecycleUpdatedAt: Date.now() - BREAKOUT_PROVISIONING_STALL_MS.pending - 1,
      })
    );
    await expectCode(
      t.mutation(api.breakoutRooms.updateBreakoutRoomRestart, { sessionId, chatroomId: target }),
      'BREAKOUT_RUNNING_CAP_REACHED'
    );
    expect(await breakoutRowFor(second)).toMatchObject({ lifecycle: 'provisioning' });
    expect(await breakoutRowFor(fourth)).toMatchObject({ lifecycle: 'provisioning' });
  });
});

// ─── Parent archive and machine deletion ─────────────────────────────────────

describe('parent archive', () => {
  test('archiving the parent stops its live rooms and blocks user sends', async () => {
    const { sessionId } = await createTestSession('bk-archive');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'archive' });
    const provisioning = await createRoom(sessionId, parentId, 'req-arch-a', 'Provisioning');
    const running = await createRoom(sessionId, parentId, 'req-arch-b', 'Running');
    await provisionRunningRoom({
      sessionId,
      machineId,
      chatroomId: running,
      workingDir: '/work/arch',
    });

    await t.mutation(api.chatrooms.archive, { sessionId, chatroomId: parentId });

    for (const chatroomId of [provisioning, running]) {
      const row = await breakoutRowFor(chatroomId);
      expect(row).toMatchObject({ lifecycle: 'stopped', isActive: true });
      const stops = (await commandsOfType(machineId, 'daemon.breakoutStop')).filter(
        (event) => event.breakoutChatroomId === chatroomId
      );
      expect(stops.map((event) => event.reason)).toEqual(['parent_archived']);
      const readable = await t.query(api.chatrooms.get, { sessionId, chatroomId });
      expect(readable?._id).toBe(chatroomId);
    }

    await expectCode(
      t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId: running,
        senderRole: 'user',
        content: 'still there?',
        type: 'message',
      }),
      'BREAKOUT_PARENT_ARCHIVED'
    );
  });

  test('a breakout room cannot be archived on its own', async () => {
    const { sessionId } = await createTestSession('bk-archive-own');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'archive-own' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-archive-own');

    await expectCode(
      t.mutation(api.chatrooms.archive, { sessionId, chatroomId }),
      'BREAKOUT_FEATURE_UNAVAILABLE'
    );
  });
});

describe('machine purge', () => {
  test('deleting the machine retires its rooms and keeps their messages', async () => {
    const { sessionId } = await createTestSession('bk-purge');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'purge' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-purge', 'Purged');
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'keep me',
      type: 'message',
    });

    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });
    await t.mutation(api.machines.deleteMachine, { sessionId, machineId });

    let done = false;
    for (let i = 0; i < 5 && !done; i += 1) {
      const result = await t.run((ctx) => runMachinePurgeBatch(ctx, machineId));
      done = result.done;
    }
    expect(done).toBe(true);

    const row = await breakoutRowFor(chatroomId);
    expect(row).toMatchObject({
      lifecycle: 'retired',
      isActive: false,
      retiredReason: 'machine_deleted',
    });

    const messages = await t.run((ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(messages.length).toBeGreaterThan(0);
  });
});

// ─── Attention ───────────────────────────────────────────────────────────────

describe('attention', () => {
  /** A running room with its room-scoped session, on a parent that has been seen to be quiet. */
  async function quietRunningRoom(suffix: string) {
    const { sessionId } = await createTestSession(`bk-att-${suffix}`);
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: `att-${suffix}` });
    const chatroomId = await createRoom(sessionId, parentId, `req-att-${suffix}`, 'Attention');
    const breakoutSession = await provisionRunningRoom({
      sessionId,
      machineId,
      chatroomId,
      workingDir: `/work/att-${suffix}`,
    });
    expect(await countAttention(sessionId, parentId)).toBe(0);
    return { sessionId, parentId, chatroomId, breakoutSession };
  }

  test('a handoff to the user raises, seen clears, and a later handoff raises again', async () => {
    const { sessionId, parentId, chatroomId, breakoutSession } = await quietRunningRoom('handoff');

    await t.mutation(api.messages.handoff, {
      sessionId: breakoutSession,
      chatroomId,
      senderRole: 'builder',
      content: 'ready for you',
      targetRole: 'user',
    });
    expect(await countAttention(sessionId, parentId)).toBe(1);
    expect(await listedRoom(sessionId, parentId, chatroomId)).toMatchObject({
      needsUser: true,
      attentionReasons: ['handoff_to_user'],
    });

    await t.mutation(api.breakoutRooms.updateBreakoutAttentionSeen, { sessionId, chatroomId });
    expect(await countAttention(sessionId, parentId)).toBe(0);
    expect(await listedRoom(sessionId, parentId, chatroomId)).toMatchObject({ needsUser: false });

    await settle();
    await t.mutation(api.messages.handoff, {
      sessionId: breakoutSession,
      chatroomId,
      senderRole: 'builder',
      content: 'again',
      targetRole: 'user',
    });
    expect(await countAttention(sessionId, parentId)).toBe(1);
  });

  test('marking a backlog item for review from the room raises the same indicator', async () => {
    const { sessionId, parentId, chatroomId, breakoutSession } = await quietRunningRoom('backlog');
    const itemId = await t.mutation(api.backlog.createBacklogItem, {
      sessionId,
      chatroomId: parentId,
      content: 'Review this',
      createdBy: 'user',
    });

    await t.mutation(api.backlog.markBacklogItemForReview, {
      sessionId: breakoutSession,
      chatroomId,
      itemId,
    });
    expect(await countAttention(sessionId, parentId)).toBe(1);
    expect(await listedRoom(sessionId, parentId, chatroomId)).toMatchObject({
      needsUser: true,
      attentionReasons: ['backlog_review'],
    });

    await t.mutation(api.breakoutRooms.updateBreakoutAttentionSeen, { sessionId, chatroomId });
    expect(await countAttention(sessionId, parentId)).toBe(0);

    await settle();
    const second = await t.mutation(api.backlog.createBacklogItem, {
      sessionId,
      chatroomId: parentId,
      content: 'Review that too',
      createdBy: 'user',
    });
    await t.mutation(api.backlog.markBacklogItemForReview, {
      sessionId: breakoutSession,
      chatroomId,
      itemId: second,
    });
    expect(await countAttention(sessionId, parentId)).toBe(1);
  });

  test('an agent role entering error raises the indicator with its role', async () => {
    const { sessionId, parentId, chatroomId } = await quietRunningRoom('error');

    await t.run((ctx) => transitionAgentStatus(ctx, chatroomId, 'builder', 'agent.startFailed'));
    expect(await countAttention(sessionId, parentId)).toBe(1);
    expect(await listedRoom(sessionId, parentId, chatroomId)).toMatchObject({
      needsUser: true,
      attentionReasons: ['agent_error'],
    });
    expect((await attentionRowFor(chatroomId))?.agentErrorRole).toBe('builder');

    await t.mutation(api.breakoutRooms.updateBreakoutAttentionSeen, { sessionId, chatroomId });
    expect(await countAttention(sessionId, parentId)).toBe(0);
  });

  test('a retired room never counts and drops out of the active list', async () => {
    const { sessionId, parentId, chatroomId, breakoutSession } = await quietRunningRoom('retired');
    await t.mutation(api.messages.handoff, {
      sessionId: breakoutSession,
      chatroomId,
      senderRole: 'builder',
      content: 'done',
      targetRole: 'user',
    });
    expect(await countAttention(sessionId, parentId)).toBe(1);

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId });

    expect(await countAttention(sessionId, parentId)).toBe(0);
    expect(await listedRoom(sessionId, parentId, chatroomId)).toBeUndefined();
  });
});

// ─── Read models ─────────────────────────────────────────────────────────────

describe('display status', () => {
  /**
   * The precedence table is the spec. Each row is (lifecycle, machine online, in-progress task,
   * needs the user) → the status the list must show. Retired rooms are checked via the context,
   * because the active list never contains them.
   */
  const DISPLAY_MATRIX: readonly (readonly [
    lifecycle: string,
    online: boolean,
    busy: boolean,
    review: boolean,
    expected: string,
  ])[] = [
    ['provisioning', false, false, false, 'machine_offline'],
    ['provisioning', false, false, true, 'machine_offline'],
    ['provisioning', false, true, false, 'machine_offline'],
    ['provisioning', false, true, true, 'machine_offline'],
    ['provisioning', true, false, false, 'starting'],
    ['provisioning', true, false, true, 'starting'],
    ['provisioning', true, true, false, 'starting'],
    ['provisioning', true, true, true, 'starting'],
    ['running', false, false, false, 'machine_offline'],
    ['running', false, false, true, 'machine_offline'],
    ['running', false, true, false, 'machine_offline'],
    ['running', false, true, true, 'machine_offline'],
    ['running', true, false, false, 'idle'],
    ['running', true, false, true, 'waiting_for_you'],
    ['running', true, true, false, 'running'],
    ['running', true, true, true, 'waiting_for_you'],
    ['stopped', false, false, false, 'machine_offline'],
    ['stopped', false, false, true, 'machine_offline'],
    ['stopped', false, true, false, 'machine_offline'],
    ['stopped', false, true, true, 'machine_offline'],
    ['stopped', true, false, false, 'stopped'],
    ['stopped', true, false, true, 'stopped'],
    ['stopped', true, true, false, 'stopped'],
    ['stopped', true, true, true, 'stopped'],
    ['failed', false, false, false, 'machine_offline'],
    ['failed', false, false, true, 'machine_offline'],
    ['failed', false, true, false, 'machine_offline'],
    ['failed', false, true, true, 'machine_offline'],
    ['failed', true, false, false, 'failed'],
    ['failed', true, false, true, 'failed'],
    ['failed', true, true, false, 'failed'],
    ['failed', true, true, true, 'failed'],
  ];

  function roomName(lifecycle: string, online: boolean, busy: boolean, review: boolean): string {
    return `${lifecycle}|${online ? 'on' : 'off'}|${busy ? 'busy' : 'quiet'}|${review ? 'review' : 'calm'}`;
  }

  test('every lifecycle × machine × task × attention combination shows the matrix status', async () => {
    const { sessionId } = await createTestSession('bk-matrix');
    const lifecycles = ['provisioning', 'running', 'stopped', 'failed'] as const;
    const expected: Record<string, string> = {};
    const actual: Record<string, string> = {};

    for (const lifecycle of lifecycles) {
      const parent = await seedReadyParent({ sessionId, suffix: `matrix-${lifecycle}` });
      const offlineMachine = `machine-bk-matrix-off-${lifecycle}`;
      await registerMachineWithDaemon(sessionId, offlineMachine);
      await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId: offlineMachine });
      const ownerId = await ownerOf(parent.parentId);

      await t.run(async (ctx) => {
        const now = Date.now();
        for (const online of [true, false]) {
          for (const busy of [true, false]) {
            for (const review of [true, false]) {
              const name = roomName(lifecycle, online, busy, review);
              const chatroomId = await insertChatroomWithTeam(ctx, {
                ownerId,
                teamStructureId: 'duo',
                name,
                breakoutParentId: parent.parentId,
              });
              await ctx.db.insert('chatroom_breakoutRooms', {
                chatroomId,
                parentChatroomId: parent.parentId,
                ownerId,
                machineId: online ? parent.machineId : offlineMachine,
                clientRequestId: `matrix-${name}`,
                seedWorkspaceId: parent.workspaceId,
                containerName: `chatroom-breakout-${chatroomId}`,
                lifecycle,
                isActive: true,
                runtimeGeneration: 1,
                createdAt: now,
                lifecycleUpdatedAt: now,
              });
              await ctx.db.insert('chatroom_breakoutAttention', {
                chatroomId,
                parentChatroomId: parent.parentId,
                isActive: true,
                ...(review ? { handoffToUserAt: now } : {}),
              });
              if (busy) {
                await ctx.db.insert('chatroom_tasks', {
                  chatroomId,
                  createdBy: 'user',
                  content: 'busy',
                  status: 'in_progress',
                  createdAt: now,
                  updatedAt: now,
                  queuePosition: 1,
                });
              }
            }
          }
        }
      });

      const rows = await t.query(api.breakoutRooms.listBreakoutRooms, {
        sessionId,
        parentChatroomId: parent.parentId,
      });
      for (const row of rows) actual[row.name] = row.displayStatus;
    }

    for (const [lifecycle, online, busy, review, status] of DISPLAY_MATRIX) {
      expected[roomName(lifecycle, online, busy, review)] = status;
    }
    expect(actual).toEqual(expected);
  });

  test('retired rooms read as retired in the room context', async () => {
    const { sessionId } = await createTestSession('bk-retired-context');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'retired-context' });
    const chatroomId = await createRoom(sessionId, parentId, 'req-retired-context');
    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId });

    const context = await t.query(api.breakoutRooms.getBreakoutRoomContext, {
      sessionId,
      chatroomId,
    });
    expect(context?.displayStatus).toBe('retired');
  });
});

describe('listRetiredBreakoutRooms', () => {
  test('pages the retired history with the retirement metadata', async () => {
    const { sessionId } = await createTestSession('bk-retired-page');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'retired-page' });
    for (const name of ['One', 'Two', 'Three']) {
      const chatroomId = await createRoom(sessionId, parentId, `req-page-${name}`, name);
      await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId });
    }

    const first = await t.query(api.breakoutRooms.listRetiredBreakoutRooms, {
      sessionId,
      parentChatroomId: parentId,
      paginationOpts: { numItems: 2, cursor: null },
    });
    expect(first.page).toHaveLength(2);
    expect(first.isDone).toBe(false);
    expect(first.page[0]).toMatchObject({ retiredReason: 'user' });
    expect(typeof first.page[0]?.retiredAt).toBe('number');

    const second = await t.query(api.breakoutRooms.listRetiredBreakoutRooms, {
      sessionId,
      parentChatroomId: parentId,
      paginationOpts: { numItems: 2, cursor: first.continueCursor },
    });
    expect(second.page).toHaveLength(1);
    expect(second.isDone).toBe(true);
  });
});

describe('getBreakoutAvailability reasons', () => {
  async function availabilityOf(sessionId: SessionId, parentId: Id<'chatroom_rooms'>) {
    return t.query(api.breakoutRooms.getBreakoutAvailability, {
      sessionId,
      parentChatroomId: parentId,
    });
  }

  test('a ready parent can create with the documented caps', async () => {
    const { sessionId } = await createTestSession('bk-avail-ready');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'avail-ready' });

    const availability = await availabilityOf(sessionId, parentId);
    expect(availability).toMatchObject({
      canCreate: true,
      dockerState: 'ready',
      machineOnline: true,
      runningCap: 3,
      activeCap: 20,
      credentials: {
        anthropic: { configured: true },
        opencode: { configured: false },
      },
      credentialCommands: {
        anthropic: 'chatroom machine breakout-credential set',
        opencode: 'chatroom machine breakout-credential set --provider opencode',
      },
    });
    expect(availability.blockedReason).toBeUndefined();
  });

  test('parent_archived', async () => {
    const { sessionId } = await createTestSession('bk-avail-archived');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'avail-archived' });
    await t.mutation(api.chatrooms.archive, { sessionId, chatroomId: parentId });

    expect((await availabilityOf(sessionId, parentId)).blockedReason).toBe('parent_archived');
  });

  test('parent_no_primary_workspace', async () => {
    const { sessionId } = await createTestSession('bk-avail-noprimary');
    const { parentId } = await seedReadyParent({
      sessionId,
      suffix: 'avail-noprimary',
      setPrimary: false,
    });

    expect((await availabilityOf(sessionId, parentId)).blockedReason).toBe(
      'parent_no_primary_workspace'
    );
  });

  test('machine_offline', async () => {
    const { sessionId } = await createTestSession('bk-avail-offline');
    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'avail-offline' });
    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });

    expect((await availabilityOf(sessionId, parentId)).blockedReason).toBe('machine_offline');
  });

  test.each([
    ['not_installed', 'docker_not_installed'],
    ['engine_down', 'docker_engine_down'],
    ['unknown', 'docker_unknown'],
  ] as const)('docker %s is %s', async (dockerState, reason) => {
    const { sessionId } = await createTestSession(`bk-avail-${dockerState}`);
    const { parentId } = await seedReadyParent({
      sessionId,
      suffix: `avail-${dockerState}`,
      dockerState,
    });

    const availability = await availabilityOf(sessionId, parentId);
    expect(availability.blockedReason).toBe(reason);
    expect(availability.dockerState).toBe(dockerState);
  });

  test('no_breakout_credential', async () => {
    const { sessionId } = await createTestSession('bk-avail-cred');
    const { parentId } = await seedReadyParent({
      sessionId,
      suffix: 'avail-cred',
      credentialConfigured: false,
    });

    expect((await availabilityOf(sessionId, parentId)).blockedReason).toBe(
      'no_breakout_credential'
    );
  });

  test('running_cap_reached after three real creates', async () => {
    const { sessionId } = await createTestSession('bk-avail-running');
    const { parentId } = await seedReadyParent({ sessionId, suffix: 'avail-running' });
    await createRoom(sessionId, parentId, 'run-1', 'One');
    await createRoom(sessionId, parentId, 'run-2', 'Two');
    await createRoom(sessionId, parentId, 'run-3', 'Three');

    const availability = await availabilityOf(sessionId, parentId);
    expect(availability.blockedReason).toBe('running_cap_reached');
    expect(availability.runningCount).toBe(3);
    expect(availability.runningRoomNames.sort()).toEqual(['One', 'Three', 'Two']);
  });

  test('active_cap_reached with twenty seeded stopped rooms', async () => {
    const { sessionId } = await createTestSession('bk-avail-active');
    const { parentId, machineId, workspaceId } = await seedReadyParent({
      sessionId,
      suffix: 'avail-active',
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
          clientRequestId: `avail-seed-${i}`,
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

    const availability = await availabilityOf(sessionId, parentId);
    expect(availability.blockedReason).toBe('active_cap_reached');
    expect(availability.activeCount).toBeGreaterThanOrEqual(20);
  });
});

describe('getBreakoutRoomContext', () => {
  test('null for a main room; a live room can send; retired, archived and offline cannot', async () => {
    const { sessionId } = await createTestSession('bk-context');
    const mainRoom = await createDuoTeamChatroom(sessionId);
    expect(
      await t.query(api.breakoutRooms.getBreakoutRoomContext, { sessionId, chatroomId: mainRoom })
    ).toBeNull();

    const { parentId, machineId } = await seedReadyParent({ sessionId, suffix: 'context' });
    const parentRoom = await t.run((ctx) => ctx.db.get('chatroom_rooms', parentId));
    const live = await createRoom(sessionId, parentId, 'ctx-live', 'Live');
    // Created while the machine is still online: a later offline machine refuses new rooms.
    const other = await createRoom(sessionId, parentId, 'ctx-archived', 'Archived');

    const liveContext = await t.query(api.breakoutRooms.getBreakoutRoomContext, {
      sessionId,
      chatroomId: live,
    });
    expect(liveContext).toMatchObject({
      chatroomId: live,
      parentChatroomId: parentId,
      parentName: parentRoom?.name ?? 'Untitled chatroom',
      isReadOnly: false,
      canSend: true,
      supportedHarnesses: ['claude-sdk', 'opencode-sdk', 'pi-sdk'],
      machineId,
      machineName: expect.any(String),
      lifecycleUpdatedAt: expect.any(Number),
    });
    expect(liveContext?.provisioningStep).toBeUndefined();
    expect(liveContext?.lifecycleError).toBeUndefined();
    expect(liveContext?.cannotSendReason).toBeUndefined();

    await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId: live,
      generation: 1,
      report: { kind: 'progress', step: 'pulling_image' },
    });
    expect(
      await t.query(api.breakoutRooms.getBreakoutRoomContext, { sessionId, chatroomId: live })
    ).toMatchObject({ lifecycle: 'provisioning', provisioningStep: 'pulling_image' });

    await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId: live,
      generation: 1,
      report: {
        kind: 'failed',
        code: 'BREAKOUT_DOCKER_NOT_READY',
        message: 'Docker is down',
      },
    });
    expect(
      await t.query(api.breakoutRooms.getBreakoutRoomContext, { sessionId, chatroomId: live })
    ).toMatchObject({
      lifecycle: 'failed',
      provisioningStep: 'pulling_image',
      lifecycleError: { code: 'BREAKOUT_DOCKER_NOT_READY', message: 'Docker is down' },
    });

    await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
      sessionId,
      machineId,
      chatroomId: live,
      generation: 1,
      report: { kind: 'running', workingDir: '/workspace', imageRef: 'test-image' },
    });
    const runningContext = await t.query(api.breakoutRooms.getBreakoutRoomContext, {
      sessionId,
      chatroomId: live,
    });
    expect(runningContext?.provisioningStep).toBeUndefined();
    expect(runningContext?.lifecycleError).toBeUndefined();

    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });
    const offline = await t.query(api.breakoutRooms.getBreakoutRoomContext, {
      sessionId,
      chatroomId: live,
    });
    expect(offline).toMatchObject({ canSend: false, cannotSendReason: 'machine_offline' });

    await t.mutation(api.breakoutRooms.updateBreakoutRoomRetire, { sessionId, chatroomId: live });
    const retired = await t.query(api.breakoutRooms.getBreakoutRoomContext, {
      sessionId,
      chatroomId: live,
    });
    expect(retired).toMatchObject({
      isReadOnly: true,
      canSend: false,
      cannotSendReason: 'retired',
    });

    await t.mutation(api.chatrooms.archive, { sessionId, chatroomId: parentId });
    const archived = await t.query(api.breakoutRooms.getBreakoutRoomContext, {
      sessionId,
      chatroomId: other,
    });
    expect(archived).toMatchObject({ canSend: false, cannotSendReason: 'parent_archived' });
  });
});

// ─── Capability report ───────────────────────────────────────────────────────

describe('refreshCapabilities breakout report', () => {
  test('writes once, leaves an unchanged report alone, and rewrites when docker changes', async () => {
    const { sessionId } = await createTestSession('bk-capability');
    const machineId = 'machine-bk-capability';
    await registerMachineWithDaemon(sessionId, machineId);
    const report = (state: DockerState) => ({
      availableHarnesses: ['claude-sdk'] as const,
      breakout: {
        docker: { state },
        claudeCredential: { configured: true },
      },
    });
    const capability = () =>
      t.run((ctx) =>
        ctx.db
          .query('chatroom_machineBreakoutCapabilities')
          .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
          .first()
      );

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      ...report('ready'),
    });
    const first = await capability();
    expect(first).toMatchObject({
      docker: { state: 'ready' },
      claudeCredential: { configured: true },
    });

    await settle();
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      ...report('ready'),
    });
    const second = await capability();
    expect(second?.checkedAt).toBe(first?.checkedAt);
    expect(second?.updatedAt).toBe(first?.updatedAt);

    await settle();
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      ...report('engine_down'),
    });
    expect((await capability())?.docker.state).toBe('engine_down');
  });
});
