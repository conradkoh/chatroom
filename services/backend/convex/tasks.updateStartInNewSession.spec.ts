/**
 * `tasks.updateTaskStartInNewSession` — message-level marker mirror.
 *
 * The pending-task toggle is the only post-insert writer of the message marker.
 * These cases prove the linked page-start user message follows the task policy
 * and that other source messages are left untouched.
 */

import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

async function createChatroom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
}

async function sendUserMessage(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<{ messageId: Id<'chatroom_messages'>; taskId: Id<'chatroom_tasks'> }> {
  const messageId = await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content,
    type: 'message',
    conversationMode: 'code',
  });
  const task = await t.run(async (ctx) => {
    return await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .filter((q) => q.eq(q.field('sourceMessageId'), messageId))
      .first();
  });
  if (!task) throw new Error('missing task for the user message');
  return { messageId, taskId: task._id };
}

describe('tasks.updateTaskStartInNewSession — message marker', () => {
  test('sets the marker on the linked user message when the task becomes new', async () => {
    const { sessionId } = await createTestSession('toggle-marker-on');
    const chatroomId = await createChatroom(sessionId);
    const { messageId, taskId } = await sendUserMessage(sessionId, chatroomId, 'toggle on');

    await t.mutation(api.tasks.updateTaskStartInNewSession, {
      sessionId,
      taskId,
      startInNewSession: true,
    });

    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(message?.startInNewSession).toBe(true);
  });

  test('clears the marker when the task becomes continue', async () => {
    const { sessionId } = await createTestSession('toggle-marker-off');
    const chatroomId = await createChatroom(sessionId);
    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'toggle off',
      type: 'message',
      taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
    });
    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('sourceMessageId'), messageId))
        .first();
    });

    await t.mutation(api.tasks.updateTaskStartInNewSession, {
      sessionId,
      taskId: task!._id,
      startInNewSession: false,
    });

    const message = await t.run(async (ctx) =>
      ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>)
    );
    expect(message?.startInNewSession).toBeUndefined();
  });

  test('leaves a handoff source message untouched', async () => {
    const { sessionId } = await createTestSession('toggle-marker-handoff');
    const chatroomId = await createChatroom(sessionId);
    const { messageId, taskId } = await t.run(async (ctx) => {
      const now = Date.now();
      const handoffId = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'planner',
        targetRole: 'builder',
        type: 'handoff',
        content: 'Handoff body',
      });
      const insertedTaskId = await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'planner',
        content: 'Handoff body',
        status: 'pending',
        assignedTo: 'builder',
        sourceMessageId: handoffId,
        createdAt: now,
        updatedAt: now,
        queuePosition: 1,
      });
      return { messageId: handoffId, taskId: insertedTaskId };
    });

    await t.mutation(api.tasks.updateTaskStartInNewSession, {
      sessionId,
      taskId,
      startInNewSession: true,
    });

    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(message?.startInNewSession).toBeUndefined();
  });

  test('rejects a task that is not pending without touching the message', async () => {
    const { sessionId } = await createTestSession('toggle-marker-not-pending');
    const chatroomId = await createChatroom(sessionId);
    const { messageId, taskId } = await sendUserMessage(sessionId, chatroomId, 'not pending task');
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_tasks', taskId, { status: 'in_progress' });
    });

    await expect(
      t.mutation(api.tasks.updateTaskStartInNewSession, {
        sessionId,
        taskId,
        startInNewSession: true,
      })
    ).rejects.toThrow('Only pending tasks can be updated');

    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(message?.startInNewSession).toBeUndefined();
  });
});
