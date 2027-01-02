/**
 * Main chatroom branch projection — the `chatrooms.listByUser` contract.
 *
 * Each main row carries the live head branch of its own primary workspace when
 * known. The field is absent when unknown, the raw `'HEAD'` means detached, and
 * `listByUserWithStatus` and the child queries stay unchanged.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;

type ChatroomId = Id<'chatroom_rooms'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

async function seedRoom(
  userId: Id<'users'>,
  name: string,
  status: 'active' | 'completed' = 'active'
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status,
      ownerId: userId,
      name,
      type: 'main' as const,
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
}

async function seedWorkspace(
  chatroomId: ChatroomId,
  machineId: string,
  workingDir = '/Users/proof/repo'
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

/** An active workspace row with no primary selection row. */
async function seedUnselectedWorkspace(
  chatroomId: ChatroomId,
  machineId: string,
  workingDir: string,
  registeredAt = T0
): Promise<Id<'chatroom_workspaces'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'proof-host',
      registeredAt,
      registeredBy: 'user',
    })
  );
}

async function seedHeadRow(input: {
  machineId: string;
  workingDir: string;
  status?: 'available' | 'not_found' | 'error';
  branch?: string;
  rememberedBranch?: string;
  defaultBranch?: string;
}): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaceGitHead', {
      machineId: input.machineId,
      workingDir: input.workingDir,
      status: input.status ?? 'available',
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.rememberedBranch === undefined ? {} : { rememberedBranch: input.rememberedBranch }),
      ...(input.defaultBranch === undefined ? {} : { defaultBranch: input.defaultBranch }),
      updatedAt: T0,
    })
  );
}

async function listByUser(session: Owner) {
  return await t.query(api.chatrooms.listByUser, { sessionId: session.sessionId });
}

async function listedRoom(session: Owner, chatroomId: ChatroomId) {
  const rooms = await listByUser(session);
  const room = rooms.find((entry) => entry._id === chatroomId);
  if (room === undefined) throw new Error('missing listed room');
  return room;
}

describe('main chatroom branch projection', () => {
  test('listByUser returns the live branch of a main chatroom primary workspace and updates on a head change', async () => {
    const session = await owner('main-branch-live');
    const roomId = await seedRoom(session.userId, 'Main live');
    await seedMachine('machine-main-live', session.userId);
    await seedWorkspace(roomId, 'machine-main-live', '/main/live/repo');
    await seedHeadRow({
      machineId: 'machine-main-live',
      workingDir: '/main/live/repo',
      branch: 'feat/invoices',
    });

    expect((await listedRoom(session, roomId)).branch).toBe('feat/invoices');

    const result = await t.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: session.sessionId,
      machineId: 'machine-main-live',
      workingDir: '/main/live/repo',
      unit: { kind: 'head', status: 'available', branch: 'feat/late' },
    });
    expect(result).toEqual({ applied: true });
    expect((await listedRoom(session, roomId)).branch).toBe('feat/late');

    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_workspaceGitHead')
        .withIndex('by_machine_workingDir', (q) =>
          q.eq('machineId', 'machine-main-live').eq('workingDir', '/main/live/repo')
        )
        .first();
      if (row !== null) await ctx.db.delete('chatroom_workspaceGitHead', row._id);
    });
    expect(await listedRoom(session, roomId)).not.toHaveProperty('branch');
  });

  test('a completed main chatroom shows its branch', async () => {
    const session = await owner('main-branch-completed');
    const roomId = await seedRoom(session.userId, 'Main completed', 'completed');
    await seedMachine('machine-main-completed', session.userId);
    await seedWorkspace(roomId, 'machine-main-completed', '/main/completed/repo');
    await seedHeadRow({
      machineId: 'machine-main-completed',
      workingDir: '/main/completed/repo',
      branch: 'feat/archive',
    });

    expect((await listedRoom(session, roomId)).branch).toBe('feat/archive');
  });

  test('two active workspaces use the primary selection and one unselected workspace still resolves', async () => {
    const session = await owner('main-branch-primary');
    const selectedId = await seedRoom(session.userId, 'Main selected');
    await seedWorkspace(selectedId, 'machine-chosen', '/main/chosen/repo');
    await seedUnselectedWorkspace(selectedId, 'machine-other', '/main/other/repo');
    await seedHeadRow({
      machineId: 'machine-chosen',
      workingDir: '/main/chosen/repo',
      branch: 'feat/chosen',
    });
    await seedHeadRow({
      machineId: 'machine-other',
      workingDir: '/main/other/repo',
      branch: 'feat/other',
    });

    expect((await listedRoom(session, selectedId)).branch).toBe('feat/chosen');

    const fallbackId = await seedRoom(session.userId, 'Main fallback');
    await seedUnselectedWorkspace(fallbackId, 'machine-fallback', '/main/fallback/repo');
    await seedHeadRow({
      machineId: 'machine-fallback',
      workingDir: '/main/fallback/repo',
      branch: 'feat/fallback',
    });

    expect((await listedRoom(session, fallbackId)).branch).toBe('feat/fallback');
  });

  test('the branch is absent when the primary workspace, head row or branch is not usable', async () => {
    const session = await owner('main-branch-absent');

    const noWorkspaceId = await seedRoom(session.userId, 'No workspace');
    expect(await listedRoom(session, noWorkspaceId)).not.toHaveProperty('branch');

    const noHeadId = await seedRoom(session.userId, 'No head');
    await seedWorkspace(noHeadId, 'machine-no-head', '/main/no-head/repo');
    expect(await listedRoom(session, noHeadId)).not.toHaveProperty('branch');

    const notFoundId = await seedRoom(session.userId, 'Not found');
    await seedWorkspace(notFoundId, 'machine-not-found', '/main/not-found/repo');
    await seedHeadRow({
      machineId: 'machine-not-found',
      workingDir: '/main/not-found/repo',
      status: 'not_found',
    });
    expect(await listedRoom(session, notFoundId)).not.toHaveProperty('branch');

    const errorId = await seedRoom(session.userId, 'Error');
    await seedWorkspace(errorId, 'machine-error', '/main/error/repo');
    await seedHeadRow({
      machineId: 'machine-error',
      workingDir: '/main/error/repo',
      status: 'error',
    });
    expect(await listedRoom(session, errorId)).not.toHaveProperty('branch');

    const blankId = await seedRoom(session.userId, 'Blank');
    await seedWorkspace(blankId, 'machine-blank', '/main/blank/repo');
    await seedHeadRow({
      machineId: 'machine-blank',
      workingDir: '/main/blank/repo',
      branch: '',
    });
    expect(await listedRoom(session, blankId)).not.toHaveProperty('branch');

    await t.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: session.sessionId,
      machineId: 'machine-blank',
      workingDir: '/main/blank/repo',
      unit: { kind: 'head', status: 'available', branch: '   ' },
    });
    expect(await listedRoom(session, blankId)).not.toHaveProperty('branch');
  });

  test('a detached head keeps the raw HEAD branch', async () => {
    const session = await owner('main-branch-detached');
    const roomId = await seedRoom(session.userId, 'Main detached');
    await seedWorkspace(roomId, 'machine-main-detached', '/main/detached/repo');
    await seedHeadRow({
      machineId: 'machine-main-detached',
      workingDir: '/main/detached/repo',
      branch: 'HEAD',
    });

    expect((await listedRoom(session, roomId)).branch).toBe('HEAD');
  });

  test('listByUser returns branch, rememberedBranch and defaultBranch after a switch to a resting branch', async () => {
    const session = await owner('main-branch-remembered');
    const roomId = await seedRoom(session.userId, 'Main remembered');
    await seedWorkspace(roomId, 'machine-main-remembered', '/main/remembered/repo');
    await seedHeadRow({
      machineId: 'machine-main-remembered',
      workingDir: '/main/remembered/repo',
      branch: 'feat/invoices',
    });

    const result = await t.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: session.sessionId,
      machineId: 'machine-main-remembered',
      workingDir: '/main/remembered/repo',
      unit: {
        kind: 'head',
        status: 'available',
        branch: 'main',
        defaultBranch: 'main',
      },
    });
    expect(result).toEqual({ applied: true });

    const room = await listedRoom(session, roomId);
    expect(room).toMatchObject({
      branch: 'main',
      rememberedBranch: 'feat/invoices',
      defaultBranch: 'main',
    });
  });

  test('rememberedBranch and defaultBranch are absent when unknown', async () => {
    const session = await owner('main-branch-memory-absent');
    const roomId = await seedRoom(session.userId, 'Main memory absent');
    await seedWorkspace(roomId, 'machine-memory-absent', '/main/memory-absent/repo');
    await seedHeadRow({
      machineId: 'machine-memory-absent',
      workingDir: '/main/memory-absent/repo',
      branch: 'feat/invoices',
    });

    const room = await listedRoom(session, roomId);
    expect(room.branch).toBe('feat/invoices');
    expect(room).not.toHaveProperty('rememberedBranch');
    expect(room).not.toHaveProperty('defaultBranch');
  });

  test('listByUserWithStatus rows do not carry the branch fields', async () => {
    const session = await owner('main-branch-with-status');
    const roomId = await seedRoom(session.userId, 'Main with status');
    await seedWorkspace(roomId, 'machine-with-status', '/main/with-status/repo');
    await seedHeadRow({
      machineId: 'machine-with-status',
      workingDir: '/main/with-status/repo',
      branch: 'feat/invoices',
      rememberedBranch: 'feat/old',
      defaultBranch: 'main',
    });

    const listed = await t.query(api.chatrooms.listByUserWithStatus, {
      sessionId: session.sessionId,
    });
    const room = listed.find((entry) => entry._id === roomId);
    expect(room).toBeDefined();
    expect(room).not.toHaveProperty('branch');
    expect(room).not.toHaveProperty('rememberedBranch');
    expect(room).not.toHaveProperty('defaultBranch');
  });
});
