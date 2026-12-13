/**
 * Migration: backfillEphemeralChatroomTeams
 *
 * Gives each existing ephemeral child the team a new child inherits: the
 * parent's active assignment, else the default preset. A child with an
 * assignment is skipped, so a rerun changes nothing.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { upsertActiveTeamStructure } from '../src/domain/usecase/team/active-team-structure';
import { createTestSession } from '../tests/helpers/machine-credentials';

type ChatroomId = Id<'chatroom_rooms'>;

/** Force a fresh pass so each test exercises migrateOne for the rows it seeds. */
async function runMigration() {
  return await t.mutation(internal.migrations.backfillEphemeralChatroomTeams, {
    cursor: null,
    batchSize: 100,
    reset: true,
  });
}

async function assignTeam(
  chatroomId: ChatroomId,
  userId: Id<'users'>,
  teamStructureId: string,
  now = 1
): Promise<void> {
  await t.run((ctx) =>
    upsertActiveTeamStructure(ctx, { chatroomId, teamStructureId, updatedBy: userId, now })
  );
}

async function seedRoom(
  userId: Id<'users'>,
  fields: {
    name: string;
    type?: 'main' | 'ephemeral';
    parentChatroomId?: ChatroomId;
    teamRoles?: string[];
    teamEntryPoint?: string;
  }
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name: fields.name,
      ...(fields.type === undefined ? {} : { type: fields.type }),
      ...(fields.parentChatroomId === undefined
        ? {}
        : { parentChatroomId: fields.parentChatroomId }),
      ...(fields.teamRoles === undefined ? {} : { teamRoles: fields.teamRoles }),
      ...(fields.teamEntryPoint === undefined ? {} : { teamEntryPoint: fields.teamEntryPoint }),
    })
  );
}

async function teamRow(chatroomId: ChatroomId) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function readStructure(sessionId: SessionId, chatroomId: ChatroomId) {
  return await t.query(api.chatrooms.getTeamStructureForChatroom, {
    sessionId,
    chatroomId,
  });
}

describe('migration: backfillEphemeralChatroomTeams', () => {
  test('assigns the parent team to an unassigned ephemeral child', async () => {
    const { sessionId, userId } = await createTestSession('mig-ephemeral-inherit');
    const parentId = await t.mutation(api.chatrooms.create, { sessionId, teamId: 'duo' });
    const childId = await seedRoom(userId, {
      name: 'child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    await runMigration();

    expect(await teamRow(childId)).toMatchObject({
      teamStructureId: 'duo@1',
      updatedBy: userId,
    });
    const childStructure = await readStructure(sessionId, childId);
    const parentStructure = await readStructure(sessionId, parentId);
    expect(childStructure).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });
    expect(childStructure?.roles).toEqual(parentStructure?.roles);
  });

  test('skips a main room and a child that already has an assignment', async () => {
    const { userId } = await createTestSession('mig-ephemeral-skip');
    const mainId = await seedRoom(userId, { name: 'main', type: 'main' });
    const assignedParentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const assignedChildId = await seedRoom(userId, {
      name: 'assigned-child',
      type: 'ephemeral',
      parentChatroomId: assignedParentId,
    });
    await assignTeam(assignedChildId, userId, 'solo@1', 1234);

    await runMigration();

    expect(await teamRow(mainId)).toBeNull();
    const assigned = await teamRow(assignedChildId);
    expect(assigned?.teamStructureId).toBe('solo@1');
    expect(assigned?.updatedAt).toBe(1234);
  });

  test('gives the default preset when the parent row is absent', async () => {
    const { sessionId, userId } = await createTestSession('mig-ephemeral-orphan');
    const parentId = await seedRoom(userId, { name: 'deleted-parent', type: 'main' });
    const childId = await seedRoom(userId, {
      name: 'orphan-child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));

    await runMigration();

    expect(await teamRow(childId)).toMatchObject({ teamStructureId: 'trio-v2@1' });
    const structure = await readStructure(sessionId, childId);
    expect(structure).toMatchObject({ teamId: 'trio-v2', teamStructureId: 'trio-v2@1' });
    expect(structure?.roles.length).toBeGreaterThan(0);
  });

  test('copies the parent persisted roles and entry point', async () => {
    const { sessionId, userId } = await createTestSession('mig-ephemeral-custom');
    const parentId = await seedRoom(userId, {
      name: 'custom-parent',
      type: 'main',
      teamRoles: ['alpha', 'beta'],
      teamEntryPoint: 'beta',
    });
    await assignTeam(parentId, userId, 'acme-team');
    const childId = await seedRoom(userId, {
      name: 'custom-child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    await runMigration();

    const childRoom = await t.run((ctx) => ctx.db.get('chatroom_rooms', childId));
    expect(childRoom).toMatchObject({ teamRoles: ['alpha', 'beta'], teamEntryPoint: 'beta' });
    const structure = await readStructure(sessionId, childId);
    expect(structure).toMatchObject({ teamStructureId: 'acme-team', entryPoint: 'beta' });
    expect(structure?.roles.map(({ role }) => role)).toEqual(['alpha', 'beta']);
  });

  test('treats a room that names a parent but has no type as ephemeral', async () => {
    const { userId } = await createTestSession('mig-ephemeral-notype');
    const parentId = await seedRoom(userId, { name: 'notype-parent', type: 'main' });
    await assignTeam(parentId, userId, 'duo@1');
    const childId = await seedRoom(userId, {
      name: 'notype-child',
      parentChatroomId: parentId,
    });

    await runMigration();

    expect(await teamRow(childId)).toMatchObject({ teamStructureId: 'duo@1' });
  });

  test('a second run changes no row count and no updatedAt', async () => {
    const { userId } = await createTestSession('mig-ephemeral-rerun');
    const parentId = await seedRoom(userId, { name: 'rerun-parent', type: 'main' });
    await assignTeam(parentId, userId, 'duo@1');
    const childId = await seedRoom(userId, {
      name: 'rerun-child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    const snapshot = () =>
      t.run(async (ctx) => {
        const rows = await ctx.db.query('chatroom_activeTeamStructures').collect();
        return rows
          .map((row: Doc<'chatroom_activeTeamStructures'>) => ({
            chatroomId: row.chatroomId,
            teamStructureId: row.teamStructureId,
            updatedAt: row.updatedAt,
          }))
          .sort((left, right) => String(left.chatroomId).localeCompare(String(right.chatroomId)));
      });

    await runMigration();
    const afterFirst = await snapshot();
    expect(afterFirst.some((row) => row.chatroomId === childId)).toBe(true);
    await runMigration();
    expect(await snapshot()).toEqual(afterFirst);
  });
});
