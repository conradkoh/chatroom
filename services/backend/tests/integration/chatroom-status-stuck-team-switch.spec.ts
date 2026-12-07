/**
 * Regression evidence: after a team switch, an in-flight task is rerouted to the
 * new (offline) entry point, but the chatroom status stays grey (`idle`).
 *
 * Reproduces the reported symptom on master `36a0f6db2`: the task row is
 * reassigned to `solo` while `chatroom_activeTaskHeaders` still points at the
 * departed `builder` role, so `getChatroomStatus` filters the header out of the
 * stuck rule. The expected verdict is `stuck` (state `attention`): a persistent
 * role with an active assigned task and no online row cannot act.
 */
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import { createDuoTeamChatroom, createTestSession } from '../helpers/integration';

const STUCK = 'stuck';

async function seedInFlightBuilderTask(chatroomId: any): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'In-flight work',
      queuePosition: 0,
      status: 'in_progress',
      assignedTo: 'builder',
      createdAt: now,
      updatedAt: now,
    } as any);
    // Valid projection state: the row mirrors the active assigned task.
    await ctx.db.insert('chatroom_activeTaskHeaders', {
      taskId,
      chatroomId,
      status: 'in_progress',
      assignedTo: 'builder',
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function seedPendingBuilderTask(chatroomId: any): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'Queued work',
      queuePosition: 1,
      status: 'pending',
      assignedTo: 'builder',
      createdAt: now,
      updatedAt: now,
    } as any);
    // Valid projection state: the row mirrors the pending assigned task.
    await ctx.db.insert('chatroom_activeTaskHeaders', {
      taskId,
      chatroomId,
      status: 'pending',
      assignedTo: 'builder',
      createdAt: now,
      updatedAt: now,
    });
  });
}

describe('agents.getChatroomStatus — stuck task after team switch', () => {
  test('duo -> solo switch keeps an active assigned task and reports stuck', async () => {
    const { sessionId } = await createTestSession('stuck-team-switch');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    await seedInFlightBuilderTask(chatroomId);

    const before = await t.query(api.agents.getChatroomStatus, {
      sessionId: sessionId as any,
      chatroomId,
    });
    expect(before.activityStatus).toBe(STUCK);

    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: sessionId as any,
      chatroomId,
      teamStructureId: 'solo@1',
      confirmation: 'explicit',
    });

    const task = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBe('solo');

    // Observed on master 36a0f6db2: { activityStatus: 'idle', state: 'offline' }.
    const after = await t.query(api.agents.getChatroomStatus, {
      sessionId: sessionId as any,
      chatroomId,
    });
    expect(after.activityStatus).toBe(STUCK);
    expect(after.state).toBe('attention');

    // The projection invariant: the header must equal the active assigned task.
    const headers = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_activeTaskHeaders')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({ status: 'pending', assignedTo: 'solo' });
  });

  // Second reroute path: the task is already `pending`, so updateTeam patches
  // `assignedTo` directly instead of going through the state machine.
  test('duo -> solo switch reroutes an already-pending task and reports stuck', async () => {
    const { sessionId } = await createTestSession('stuck-team-switch-pending');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    await seedPendingBuilderTask(chatroomId);

    const before = await t.query(api.agents.getChatroomStatus, {
      sessionId: sessionId as any,
      chatroomId,
    });
    expect(before.activityStatus).toBe(STUCK);

    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: sessionId as any,
      chatroomId,
      teamStructureId: 'solo@1',
      confirmation: 'explicit',
    });

    const task = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBe('solo');

    const after = await t.query(api.agents.getChatroomStatus, {
      sessionId: sessionId as any,
      chatroomId,
    });
    expect(after.activityStatus).toBe(STUCK);
    expect(after.state).toBe('attention');

    // The projection invariant: the header must equal the rerouted task.
    const headers = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_activeTaskHeaders')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({ status: 'pending', assignedTo: 'solo' });
  });
});
