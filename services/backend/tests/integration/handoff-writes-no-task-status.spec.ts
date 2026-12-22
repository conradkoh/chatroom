/**
 * Handoff writes no task status — Integration Tests
 *
 * Completion is daemon-owned. A handoff-to-user leaves the sender's task
 * status untouched, returns no completed task ids, and writes no message link
 * field. The daemon completes the task locally and the projection links the
 * message.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
  joinParticipant,
} from '../helpers/integration';

describe('Handoff writes no task status', () => {
  test('handoff-to-user leaves the sender pending task pending', async () => {
    const { sessionId } = await createTestSession('test-handoff-pending-complete');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Planner pending work',
      createdBy: 'user',
    });

    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'planner' });
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done — handing back to user.',
    });

    expect(result.success).toBe(true);
    expect(result.completedTaskIds).toEqual([]);

    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('pending');
  });

  test('handoff-to-user leaves an in_progress task untouched and sets no message completedAt', async () => {
    const { sessionId } = await createTestSession('test-handoff-active-untouched');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const seeded = await t.run(async (ctx) => {
      const now = Date.now();
      const sourceMessageId = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'Planner work',
        targetRole: 'planner',
        type: 'message',
        acknowledgedAt: now,
      });
      const taskId = await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'Planner work',
        status: 'in_progress',
        assignedTo: 'planner',
        sourceMessageId,
        queuePosition: 1,
        createdAt: now,
        updatedAt: now,
      });
      return { taskId, sourceMessageId };
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done — handing back to user.',
    });

    expect(result.success).toBe(true);
    expect(result.completedTaskIds).toEqual([]);

    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', seeded.taskId));
    expect(task?.status).toBe('in_progress');
    const sourceMessage = await t.run(async (ctx) =>
      ctx.db.get('chatroom_messages', seeded.sourceMessageId)
    );
    expect(sourceMessage?.completedAt).toBeUndefined();
  });
});
