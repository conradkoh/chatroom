/**
 * Breakout rooms — P1 data model, listings, workspace guards and export contract.
 *
 * Breakout rows are seeded through `t.run` because room creation lands in P3; every
 * assertion is made through a public Convex function or the single chatroom writer.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { insertChatroomWithTeam } from '../src/domain/usecase/chatroom/create-chatroom';
import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../tests/helpers/integration';

interface ConvexErrorData {
  code?: string;
  message?: string;
}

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

/**
 * Seed one breakout room: the child room row, its `scope: 'breakout'` workspace, its primary
 * pointer and a fresh observation. The observation proves the listings exclude the room for
 * its scope, not merely for never having been observed.
 */
async function seedBreakoutRoom(input: {
  parentChatroomId: Id<'chatroom_rooms'>;
  ownerId: Id<'users'>;
  machineId: string;
  workingDir: string;
}): Promise<{ chatroomId: Id<'chatroom_rooms'>; workspaceId: Id<'chatroom_workspaces'> }> {
  return t.run(async (ctx) => {
    const now = Date.now();
    const chatroomId = await ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: input.ownerId,
      name: 'Breakout 1',
      breakoutParentId: input.parentChatroomId,
    });
    const workspaceId = await ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId: input.machineId,
      workingDir: input.workingDir,
      hostname: 'test-host',
      registeredAt: now,
      registeredBy: 'breakout-runtime',
      scope: 'breakout',
    });
    await ctx.db.insert('chatroom_primaryWorkspaces', { chatroomId, workspaceId, updatedAt: now });
    await ctx.db.insert('chatroom_observation', { chatroomId, lastObservedAt: now });
    return { chatroomId, workspaceId };
  });
}

async function seedParent(
  sessionId: SessionId,
  machineId: string,
  workingDir: string
): Promise<Id<'chatroom_rooms'>> {
  const chatroomId = await createDuoTeamChatroom(sessionId);
  await t.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'user',
  });
  await t.mutation(api.chatrooms.recordChatroomObservation, { sessionId, chatroomId });
  return chatroomId;
}

async function ownerOf(chatroomId: Id<'chatroom_rooms'>): Promise<Id<'users'>> {
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  if (!room) throw new Error(`missing chatroom ${chatroomId}`);
  return room.ownerId;
}

describe('breakout rooms in main listings', () => {
  test('listByUser and listByUserWithStatus omit a room with breakoutParentId', async () => {
    const { sessionId } = await createTestSession('breakout-listings');
    const parentId = await createDuoTeamChatroom(sessionId);
    await seedBreakoutRoom({
      parentChatroomId: parentId,
      ownerId: await ownerOf(parentId),
      machineId: 'machine-breakout-listings',
      workingDir: '/work/breakout-listings',
    });

    const list = await t.query(api.chatrooms.listByUser, { sessionId });
    expect(list.map((room) => room._id)).toEqual([parentId]);

    const withStatus = await t.query(api.chatrooms.listByUserWithStatus, { sessionId });
    expect(withStatus.map((room) => room._id)).toEqual([parentId]);
  });

  test('insertChatroomWithTeam writes breakoutParentId and the room stays out of the listing', async () => {
    const { sessionId } = await createTestSession('breakout-writer');
    const parentId = await createDuoTeamChatroom(sessionId);
    const ownerId = await ownerOf(parentId);

    const breakoutId = await t.run((ctx) =>
      insertChatroomWithTeam(ctx, {
        ownerId,
        teamStructureId: 'duo',
        name: 'Breakout via writer',
        breakoutParentId: parentId,
      })
    );

    const row = await t.run((ctx) => ctx.db.get('chatroom_rooms', breakoutId));
    expect(row?.breakoutParentId).toBe(parentId);

    const list = await t.query(api.chatrooms.listByUser, { sessionId });
    expect(list.map((room) => room._id)).toEqual([parentId]);
  });
});

describe('machine-wide workspace listings', () => {
  test('omit breakout workspaces and the dirs they own', async () => {
    const { sessionId } = await createTestSession('breakout-workspaces');
    const machineId = 'machine-breakout-workspaces';
    await registerMachineWithDaemon(sessionId, machineId);

    const parentId = await seedParent(sessionId, machineId, '/work/parent');
    await seedBreakoutRoom({
      parentChatroomId: parentId,
      ownerId: await ownerOf(parentId),
      machineId,
      workingDir: '/work/breakout',
    });

    // A legacy/imported row on another chatroom claims the breakout dir. It must stay hidden
    // even though its own row is not scope-tagged and its room is observed.
    const otherId = await createDuoTeamChatroom(sessionId);
    await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: otherId,
        machineId,
        workingDir: '/work/breakout',
        hostname: 'test-host',
        registeredAt: Date.now(),
        registeredBy: 'import',
      })
    );
    await t.mutation(api.chatrooms.recordChatroomObservation, {
      sessionId,
      chatroomId: otherId,
    });

    const observed = await t.query(api.workspaces.listRecentlyObservedWorkspacesForMachine, {
      sessionId,
      machineId,
    });
    expect(observed).toEqual(['/work/parent']);

    const forMachine = await t.query(api.workspaces.listWorkspacesForMachine, {
      sessionId,
      machineId,
    });
    expect(forMachine.map((workspace) => workspace.workingDir)).toEqual(['/work/parent']);

    const registered = await t.query(api.workspaces.listRegisteredWorkingDirsForMachine, {
      sessionId,
      machineId,
    });
    expect(registered).toEqual(['/work/parent']);
  });
});

describe('breakout workspaces are reserved', () => {
  test('a breakout workspace never becomes another chatroom primary workspace', async () => {
    const { sessionId } = await createTestSession('breakout-primary');
    const machineId = 'machine-breakout-primary';
    await registerMachineWithDaemon(sessionId, machineId);

    const parentId = await seedParent(sessionId, machineId, '/work/primary-parent');
    const breakout = await seedBreakoutRoom({
      parentChatroomId: parentId,
      ownerId: await ownerOf(parentId),
      machineId,
      workingDir: '/work/primary-breakout',
    });

    await expectCode(
      t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
        sessionId,
        chatroomId: parentId,
        workspaceId: breakout.workspaceId,
      }),
      'BREAKOUT_WORKSPACE_RESERVED'
    );

    // The room itself may still select its own workspace: the guard is targeted, not blanket.
    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId,
      chatroomId: breakout.chatroomId,
      workspaceId: breakout.workspaceId,
    });
  });

  test('registerWorkspace and switchWorkspace refuse a breakout working dir without writing', async () => {
    const { sessionId } = await createTestSession('breakout-register');
    const machineId = 'machine-breakout-register';
    await registerMachineWithDaemon(sessionId, machineId);

    const parentId = await seedParent(sessionId, machineId, '/work/register-parent');
    await seedBreakoutRoom({
      parentChatroomId: parentId,
      ownerId: await ownerOf(parentId),
      machineId,
      workingDir: '/work/register-breakout',
    });

    const otherId = await createDuoTeamChatroom(sessionId);

    await expectCode(
      t.mutation(api.workspaces.registerWorkspace, {
        sessionId,
        chatroomId: otherId,
        machineId,
        workingDir: '/work/register-breakout',
        hostname: 'test-host',
        registeredBy: 'user',
      }),
      'BREAKOUT_WORKSPACE_RESERVED'
    );

    await expectCode(
      t.mutation(api.workspaces.switchWorkspace, {
        sessionId,
        chatroomId: otherId,
        machineId,
        workingDir: '/work/register-breakout',
      }),
      'BREAKOUT_WORKSPACE_RESERVED'
    );

    const written = await t.run((ctx) =>
      ctx.db
        .query('chatroom_workspaces')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', otherId))
        .collect()
    );
    expect(written).toEqual([]);
  });
});

describe('breakout rooms and export', () => {
  test('a breakout room is refused and omitted from the machine export list', async () => {
    const { sessionId } = await createTestSession('breakout-export');
    const machineId = 'machine-breakout-export';
    await registerMachineWithDaemon(sessionId, machineId);

    const parentId = await seedParent(sessionId, machineId, '/work/export-parent');
    const breakout = await seedBreakoutRoom({
      parentChatroomId: parentId,
      ownerId: await ownerOf(parentId),
      machineId,
      workingDir: '/work/export-breakout',
    });

    await expectCode(
      t.query(api.chatroomExport.getStamp, {
        sessionId,
        chatroomId: breakout.chatroomId,
      }),
      'BREAKOUT_ROOM_EXPORT_UNSUPPORTED'
    );

    await expectCode(
      t.query(api.chatroomExport.readPage, {
        sessionId,
        chatroomId: breakout.chatroomId,
        category: 'room',
        cursor: null,
      }),
      'BREAKOUT_ROOM_EXPORT_UNSUPPORTED'
    );

    const listed = await t.query(api.chatroomExport.listForMachine, { sessionId, machineId });
    expect(listed.map((room) => room.chatroomId)).toEqual([parentId]);
  });
});
