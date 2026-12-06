/**
 * Migration: breakout rooms retirement (phase 1)
 *
 * Unsets the deprecated breakout fields and deletes queued breakout commands, so a later release
 * can narrow the schema again. Each migration is idempotent and skips rows without the shape.
 *
 * The spec runs on the real schema from `../test.setup`, so every insert below also proves that
 * phase 1 accepts the legacy shapes.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { beforeAll, describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';

let ownerId: Id<'users'>;

beforeAll(async () => {
  const sessionId = 'migration-breakout-retirement' as SessionId;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  const user = await t.run((ctx) => ctx.db.query('users').first());
  if (!user) throw new Error('owner user not found');
  ownerId = user._id;
});

function insertRoom(name: string) {
  return t.run((ctx) => ctx.db.insert('chatroom_rooms', { status: 'active', ownerId, name }));
}

describe('migration: unsetRoomBreakoutParent', () => {
  test('unsets breakoutParentId and keeps every other room field', async () => {
    const parentId = await insertRoom('breakout-retirement-parent');
    const childName = 'breakout-retirement-child';
    const childId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'completed',
        ownerId,
        name: childName,
        breakoutParentId: parentId,
      })
    );
    const controlId = await insertRoom('breakout-retirement-plain-room');
    const controlBefore = await t.run((ctx) => ctx.db.get('chatroom_rooms', controlId));
    expect(controlBefore).not.toBeNull();

    await t.mutation(internal.migrations.unsetRoomBreakoutParent, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run((ctx) => ctx.db.get('chatroom_rooms', childId));
    expect(after).not.toHaveProperty('breakoutParentId');
    expect(after).toMatchObject({ status: 'completed', ownerId, name: childName });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', controlId))).toEqual(controlBefore);

    // A second full pass changes nothing.
    await t.mutation(internal.migrations.unsetRoomBreakoutParent, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', childId))).toEqual(after);
  });
});

describe('migration: unsetBacklogBreakoutClaim', () => {
  test('unsets both claim fields and keeps the backlog item', async () => {
    const chatroomId = await insertRoom('breakout-retirement-backlog');
    const claimedId = await t.run((ctx) =>
      ctx.db.insert('chatroom_backlog', {
        chatroomId,
        createdBy: 'user',
        content: 'Retired breakout claim',
        status: 'backlog',
        createdAt: 1,
        updatedAt: 1,
        breakoutClaimChatroomId: chatroomId,
        breakoutClaimedAt: 2,
      })
    );
    const controlId = await t.run((ctx) =>
      ctx.db.insert('chatroom_backlog', {
        chatroomId,
        createdBy: 'user',
        content: 'Ordinary backlog item',
        status: 'backlog',
        createdAt: 3,
        updatedAt: 3,
      })
    );
    const controlBefore = await t.run((ctx) => ctx.db.get('chatroom_backlog', controlId));
    expect(controlBefore).not.toBeNull();

    await t.mutation(internal.migrations.unsetBacklogBreakoutClaim, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run((ctx) => ctx.db.get('chatroom_backlog', claimedId));
    expect(after).not.toHaveProperty('breakoutClaimChatroomId');
    expect(after).not.toHaveProperty('breakoutClaimedAt');
    expect(after).toMatchObject({
      chatroomId,
      createdBy: 'user',
      content: 'Retired breakout claim',
      status: 'backlog',
      createdAt: 1,
      updatedAt: 1,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_backlog', controlId))).toEqual(controlBefore);

    await t.mutation(internal.migrations.unsetBacklogBreakoutClaim, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_backlog', claimedId))).toEqual(after);
  });
});

describe('migration: unsetWorkspaceBreakoutScope', () => {
  test('unsets scope and keeps the workspace row', async () => {
    const chatroomId = await insertRoom('breakout-retirement-workspace');
    const machineId = 'migration-breakout-workspace';
    const breakoutId = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId,
        machineId,
        workingDir: '/work/breakout',
        hostname: 'retirement-host',
        registeredAt: 1,
        registeredBy: 'builder',
        scope: 'breakout',
      })
    );
    const controlId = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId,
        machineId,
        workingDir: '/work/plain',
        hostname: 'retirement-host',
        registeredAt: 2,
        registeredBy: 'builder',
      })
    );
    const controlBefore = await t.run((ctx) => ctx.db.get('chatroom_workspaces', controlId));
    expect(controlBefore).not.toBeNull();

    await t.mutation(internal.migrations.unsetWorkspaceBreakoutScope, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run((ctx) => ctx.db.get('chatroom_workspaces', breakoutId));
    expect(after).not.toHaveProperty('scope');
    expect(after).toMatchObject({
      chatroomId,
      machineId,
      workingDir: '/work/breakout',
      hostname: 'retirement-host',
      registeredAt: 1,
      registeredBy: 'builder',
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_workspaces', controlId))).toEqual(
      controlBefore
    );

    await t.mutation(internal.migrations.unsetWorkspaceBreakoutScope, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_workspaces', breakoutId))).toEqual(after);
  });
});

describe('migration: purgeBreakoutMachineCommands', () => {
  test('deletes both breakout command types and keeps other commands', async () => {
    const chatroomId = await insertRoom('breakout-retirement-inbox');
    const base = {
      machineId: 'migration-breakout-inbox',
      createdAt: 1,
      deadline: 2,
      attemptCount: 0,
      status: 'pending',
    } as const;
    const { ensureId, stopId, pingId, agentStopId } = await t.run(async (ctx) => ({
      ensureId: await ctx.db.insert('chatroom_machineCommandInbox', {
        ...base,
        command: { type: 'daemon.breakoutEnsure', breakoutChatroomId: chatroomId, generation: 1 },
      }),
      stopId: await ctx.db.insert('chatroom_machineCommandInbox', {
        ...base,
        command: {
          type: 'daemon.breakoutStop',
          breakoutChatroomId: chatroomId,
          generation: 1,
          reason: 'retire',
        },
      }),
      pingId: await ctx.db.insert('chatroom_machineCommandInbox', {
        ...base,
        command: { type: 'daemon.ping' },
      }),
      agentStopId: await ctx.db.insert('chatroom_machineCommandInbox', {
        ...base,
        command: { type: 'agent.stop', chatroomId },
      }),
    }));
    const pingBefore = await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', pingId));
    const agentStopBefore = await t.run((ctx) =>
      ctx.db.get('chatroom_machineCommandInbox', agentStopId)
    );
    expect(pingBefore).not.toBeNull();
    expect(agentStopBefore).not.toBeNull();

    await t.mutation(internal.migrations.purgeBreakoutMachineCommands, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run(async (ctx) => ({
      ensure: await ctx.db.get('chatroom_machineCommandInbox', ensureId),
      stop: await ctx.db.get('chatroom_machineCommandInbox', stopId),
      ping: await ctx.db.get('chatroom_machineCommandInbox', pingId),
      agentStop: await ctx.db.get('chatroom_machineCommandInbox', agentStopId),
    }));
    expect(after.ensure).toBeNull();
    expect(after.stop).toBeNull();
    expect(after.ping).toEqual(pingBefore);
    expect(after.agentStop).toEqual(agentStopBefore);

    await t.mutation(internal.migrations.purgeBreakoutMachineCommands, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    const secondPass = await t.run(async (ctx) => ({
      ensure: await ctx.db.get('chatroom_machineCommandInbox', ensureId),
      ping: await ctx.db.get('chatroom_machineCommandInbox', pingId),
    }));
    expect(secondPass.ensure).toBeNull();
    expect(secondPass.ping).toEqual(pingBefore);
  });
});
