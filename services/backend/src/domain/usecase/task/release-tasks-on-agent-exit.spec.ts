/**
 * Tests for in-flight task transitions — tasks retain role assignment when released.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { transitionInFlightTasksToPending } from './release-tasks-on-agent-exit';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

async function createBuilderEntryThreeRoleChatroom(
  sessionId: SessionId
): Promise<Id<'chatroom_rooms'>> {
  // Pinned to duo@1: the legacy teamId/teamRoles args were ignored and this room was always duo.
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
}

async function seedAcknowledgedBuilderTask(
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'builder task',
      status: 'acknowledged',
      assignedTo: 'builder',
      acknowledgedAt: now,
      queuePosition: 0,
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function joinBuilderParticipant(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  await t.mutation(api.participants.join, {
    sessionId,
    chatroomId,
    role: 'builder',
  });
}

async function seedParticipantWithStatus(
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  lastStatus: string
): Promise<void> {
  await t.run(async (ctx) => {
    const participant = await ctx.db
      .query('chatroom_participants')
      .withIndex('by_chatroom_and_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
      .unique();
    if (participant) {
      await ctx.db.patch(participant._id, { lastStatus });
    }
  });
}

async function getParticipantLastStatus(
  chatroomId: Id<'chatroom_rooms'>,
  role: string
): Promise<string | undefined> {
  return await t.run(async (ctx) => {
    const participant = await ctx.db
      .query('chatroom_participants')
      .withIndex('by_chatroom_and_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
      .unique();
    return participant?.lastStatus ?? undefined;
  });
}

async function seedInProgressBuilderTask(
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'in-progress builder task',
      status: 'in_progress',
      assignedTo: 'builder',
      acknowledgedAt: now,
      startedAt: now,
      queuePosition: 0,
      createdAt: now,
      updatedAt: now,
    });
  });
}

describe('transitionInFlightTasksToPending', () => {
  test('retains assignedTo, sets pending, clears acknowledgedAt and startedAt', async () => {
    const { sessionId } = await createTestSession('release-exit-1');
    const chatroomId = await createBuilderEntryThreeRoleChatroom(sessionId);
    const taskId = await seedAcknowledgedBuilderTask(chatroomId);

    const released = await t.run(async (ctx) =>
      transitionInFlightTasksToPending(ctx, {
        chatroomId,
        trigger: 'releaseTaskOnAgentExit',
        assignedTo: 'builder',
      })
    );

    expect(released).toBe(1);

    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBe('builder');
    expect(task?.acknowledgedAt).toBeUndefined();
    expect(task?.startedAt).toBeUndefined();
  });

  test('planner cannot claim task released for builder', async () => {
    const { sessionId } = await createTestSession('release-exit-2');
    const chatroomId = await createBuilderEntryThreeRoleChatroom(sessionId);
    const taskId = await seedAcknowledgedBuilderTask(chatroomId);

    await t.run(async (ctx) => {
      await transitionInFlightTasksToPending(ctx, {
        chatroomId,
        trigger: 'releaseTaskOnAgentExit',
        assignedTo: 'builder',
      });
    });

    await expect(
      t.mutation(api.tasks.claimTask, {
        sessionId,
        chatroomId,
        role: 'planner',
        taskId,
      })
    ).rejects.toThrow(/not claimable by role planner/i);
  });

  test('does not infer agent lifecycle status from task release', async () => {
    const { sessionId } = await createTestSession('release-exit-stale-inprogress');
    const chatroomId = await createBuilderEntryThreeRoleChatroom(sessionId);
    await joinBuilderParticipant(sessionId, chatroomId);
    await seedInProgressBuilderTask(chatroomId);
    await seedParticipantWithStatus(chatroomId, 'builder', 'task.inProgress');

    await t.run(async (ctx) => {
      await transitionInFlightTasksToPending(ctx, {
        chatroomId,
        trigger: 'releaseTaskOnAgentExit',
        assignedTo: 'builder',
      });
    });

    expect(await getParticipantLastStatus(chatroomId, 'builder')).toBe('task.inProgress');
  });

  test('does not overwrite agent.exited participant status', async () => {
    const { sessionId } = await createTestSession('release-exit-already-exited');
    const chatroomId = await createBuilderEntryThreeRoleChatroom(sessionId);
    await joinBuilderParticipant(sessionId, chatroomId);
    await seedAcknowledgedBuilderTask(chatroomId);
    await seedParticipantWithStatus(chatroomId, 'builder', 'agent.exited');

    await t.run(async (ctx) => {
      await transitionInFlightTasksToPending(ctx, {
        chatroomId,
        trigger: 'releaseTaskOnAgentExit',
        assignedTo: 'builder',
      });
    });

    expect(await getParticipantLastStatus(chatroomId, 'builder')).toBe('agent.exited');
  });
});
