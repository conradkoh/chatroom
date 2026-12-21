/**
 * Trio migration offer: server-computed eligibility and durable dismissal.
 *
 * The offer is eligible only for an owned active room whose active team
 * resolves to the Trio preset and whose answered record is absent. One query
 * settles the result, so the web never flashes the prompt while loading.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { t } from './test.setup';
import { buildMachineFavoriteScopeKey } from './utils/machineFavoriteScopeKey';
import { upsertActiveTeamStructure } from '../src/domain/usecase/team/active-team-structure';
import { createTestSession } from '../tests/helpers/integration';

async function createTrioRoom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
}

async function offer(sessionId: SessionId, chatroomId: Id<'chatroom_rooms'>) {
  return await t.query(api.chatrooms.getTrioMigrationOffer, { sessionId, chatroomId });
}

async function answeredAt(chatroomId: Id<'chatroom_rooms'>): Promise<number | null> {
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  return room?.trioMigrationAnsweredAt ?? null;
}

async function activeTeamId(chatroomId: Id<'chatroom_rooms'>): Promise<string | null> {
  return await t.run(async (ctx) => {
    const active = await ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first();
    return active?.teamStructureId ?? null;
  });
}

describe('getTrioMigrationOffer eligibility', () => {
  test('an active owned room on trio@1 is eligible', async () => {
    const { sessionId } = await createTestSession('trio-offer-basic');
    const chatroomId = await createTrioRoom(sessionId);

    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: true });
  });

  test('a legacy active assignment seeded as trio is eligible', async () => {
    const { sessionId, userId } = await createTestSession('trio-offer-legacy');
    const chatroomId = await createTrioRoom(sessionId);
    await t.run((ctx) =>
      upsertActiveTeamStructure(ctx, {
        chatroomId,
        teamStructureId: 'trio',
        updatedBy: userId,
      })
    );

    expect(await activeTeamId(chatroomId)).toBe('trio');
    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: true });
  });

  test('an active ephemeral child on Trio is eligible', async () => {
    const { sessionId, userId } = await createTestSession('trio-offer-ephemeral');
    const parentId = await createTrioRoom(sessionId);
    const childId = await t.run(async (ctx) => {
      const child = await ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: userId,
        type: 'ephemeral',
        parentChatroomId: parentId,
      });
      await upsertActiveTeamStructure(ctx, {
        chatroomId: child,
        teamStructureId: 'trio@1',
        updatedBy: userId,
      });
      return child;
    });

    expect(await offer(sessionId, childId)).toEqual({ eligible: true });
  });

  test('a completed Trio room is ineligible', async () => {
    const { sessionId } = await createTestSession('trio-offer-completed');
    const chatroomId = await createTrioRoom(sessionId);
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', chatroomId, { status: 'completed' }));

    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
  });

  test.each([
    ['trio-v2@1', 'trio-v2@1'],
    ['duo@1', 'duo@1'],
    ['solo@1', 'solo@1'],
  ])('a room on %s is ineligible', async (label, teamStructureId) => {
    const { sessionId } = await createTestSession(`trio-offer-${label}`);
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId,
    });

    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
  });

  test('a custom structure is ineligible', async () => {
    const { sessionId } = await createTestSession('trio-offer-custom');
    const chatroomId = await createTrioRoom(sessionId);
    await t.run(async (ctx) => {
      const active = await ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
      if (!active) throw new Error('missing active team structure');
      await ctx.db.patch('chatroom_activeTeamStructures', active._id, {
        teamStructureId: 'custom-team@1',
      });
    });

    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
  });

  test('a room with no active team is ineligible', async () => {
    const { sessionId, userId } = await createTestSession('trio-offer-unassigned');
    const chatroomId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', { status: 'active', ownerId: userId })
    );

    expect(await activeTeamId(chatroomId)).toBeNull();
    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
  });

  test('an answered Trio room is ineligible', async () => {
    const { sessionId } = await createTestSession('trio-offer-answered');
    const chatroomId = await createTrioRoom(sessionId);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', chatroomId, { trioMigrationAnsweredAt: 123 })
    );

    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
  });
});

describe('dismissTrioMigrationPrompt', () => {
  test('writes the answer once, keeps the room on Trio, and scopes the answer to the room', async () => {
    const { sessionId } = await createTestSession('trio-dismiss-once');
    const chatroomId = await createTrioRoom(sessionId);
    const otherRoomId = await createTrioRoom(sessionId);
    const teamBefore = await activeTeamId(chatroomId);

    expect(
      await t.mutation(api.chatrooms.dismissTrioMigrationPrompt, { sessionId, chatroomId })
    ).toEqual({ answered: true });

    const firstAnswer = await answeredAt(chatroomId);
    expect(firstAnswer).toEqual(expect.any(Number));
    expect(await activeTeamId(chatroomId)).toBe(teamBefore);
    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
    expect(await offer(sessionId, otherRoomId)).toEqual({ eligible: true });

    // A repeat call is idempotent: the stored timestamp does not move.
    expect(
      await t.mutation(api.chatrooms.dismissTrioMigrationPrompt, { sessionId, chatroomId })
    ).toEqual({ answered: true });
    expect(await answeredAt(chatroomId)).toBe(firstAnswer);
  });

  test('rejects a non-owner session with ACCESS_DENIED and writes nothing', async () => {
    const { sessionId } = await createTestSession('trio-dismiss-owner');
    const { sessionId: intruderSession } = await createTestSession('trio-dismiss-intruder');
    const chatroomId = await createTrioRoom(sessionId);

    await expect(
      t.mutation(api.chatrooms.dismissTrioMigrationPrompt, {
        sessionId: intruderSession,
        chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
    expect(await answeredAt(chatroomId)).toBeNull();
    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: true });
  });
});

describe('Trio to Trio v2 switch answer and favourite copy', () => {
  test('a public if-idle switch writes favourites and the answer, and a return to Trio stays ineligible', async () => {
    const { sessionId, userId } = await createTestSession('trio-offer-switch');
    const chatroomId = await createTrioRoom(sessionId);
    const machineId = 'machine-switch';
    const favorites = [
      { agentHarness: 'opencode-sdk' as const, model: 'trio-builder-top' },
      { agentHarness: 'codex-sdk' as const, model: 'trio-builder-second' },
    ];
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineConfigFavorites', {
        userId,
        machineId,
        teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
        favorites,
        updatedAt: Date.now(),
      })
    );

    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId,
      chatroomId,
      teamStructureId: 'trio-v2@1',
      confirmation: 'if-idle',
    });
    expect(switched).toMatchObject({ outcome: 'switched' });

    const target = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineConfigFavorites')
        .withIndex('by_user_machine_teamRole', (q) =>
          q
            .eq('userId', userId)
            .eq('machineId', machineId)
            .eq('teamRoleKey', buildMachineFavoriteScopeKey('trio-v2', 'prime'))
        )
        .first()
    );
    expect(target?.favorites).toEqual(favorites);
    expect(await answeredAt(chatroomId)).toEqual(expect.any(Number));
    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });

    const backToTrio = await t.mutation(api.chatrooms.updateTeam, {
      sessionId,
      chatroomId,
      teamStructureId: 'trio@1',
      confirmation: 'if-idle',
    });
    expect(backToTrio).toMatchObject({ outcome: 'switched' });
    expect(await activeTeamId(chatroomId)).toBe('trio@1');
    expect(await offer(sessionId, chatroomId)).toEqual({ eligible: false });
  });

  test('a 513-row owner favourite collection rejects with AGENT_OPERATION_LIMIT and rolls back', async () => {
    const { sessionId, userId } = await createTestSession('trio-offer-budget');
    const chatroomId = await createTrioRoom(sessionId);
    const machineId = 'machine-budget';
    const sourceFavorites = [{ agentHarness: 'opencode-sdk', model: 'trio-builder-top' }];
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_machineConfigFavorites', {
        userId,
        machineId,
        teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
        favorites: sourceFavorites,
        updatedAt: Date.now(),
      });
      for (let index = 0; index < 512; index += 1) {
        await ctx.db.insert('chatroom_machineConfigFavorites', {
          userId,
          machineId,
          teamRoleKey: `team_trio#role_filler-${index}`,
          favorites: [{ agentHarness: 'opencode-sdk', model: `filler-${index}` }],
          updatedAt: Date.now(),
        });
      }
    });
    const sourcesBefore = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineConfigFavorites')
        .withIndex('by_user_machine_teamRole', (q) => q.eq('userId', userId))
        .collect()
    );
    expect(sourcesBefore).toHaveLength(513);

    await expect(
      t.mutation(api.chatrooms.updateTeam, {
        sessionId,
        chatroomId,
        teamStructureId: 'trio-v2@1',
        confirmation: 'if-idle',
      })
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });

    expect(await activeTeamId(chatroomId)).toBe('trio@1');
    expect(await answeredAt(chatroomId)).toBeNull();
    const sourcesAfter = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineConfigFavorites')
        .withIndex('by_user_machine_teamRole', (q) => q.eq('userId', userId))
        .collect()
    );
    expect(sourcesAfter).toEqual(sourcesBefore);
    expect(sourcesAfter.filter((row) => row.teamRoleKey.startsWith('team_trio-v2#role_'))).toEqual(
      []
    );
  });
});
