/**
 * Terminal handoff idempotency — Integration Tests
 *
 * Verifies repeated handoff-to-user for the same originating user message
 * returns the original message ID without duplicating side effects. The daemon
 * supplies `hasActiveSenderWork` from its local task store: a terminal handoff
 * is deduped only when the sender holds no active work.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
  joinParticipant,
} from '../helpers/integration';

async function createUserOriginPlannerTask(
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_messages'>> {
  return await t.run(async (ctx) => {
    const userMessageId = await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: 'user',
      content,
      targetRole: 'planner',
      type: 'message',
      acknowledgedAt: Date.now(),
    });
    await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content,
      status: 'in_progress',
      assignedTo: 'planner',
      sourceMessageId: userMessageId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    });
    return userMessageId;
  });
}

describe('Terminal handoff idempotency', () => {
  test('repeated handoff-to-user returns same messageId without duplicate side effects', async () => {
    const { sessionId } = await createTestSession('terminal-handoff-idempotent');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    await joinParticipant(sessionId, chatroomId, 'builder');

    const userMessageId = await createUserOriginPlannerTask(chatroomId, 'Build feature X');

    const plannerToBuilder = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'builder',
      content: 'Delegating to builder.',
    });
    expect(plannerToBuilder.success).toBe(true);

    const handoffContent = 'Done — handing back to user.';
    const first = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'user',
      content: handoffContent,
      hasActiveSenderWork: true,
    });
    expect(first.success).toBe(true);
    expect(first.messageId).toBeTruthy();
    expect(first.completedTaskIds).toEqual([]);

    const second = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'user',
      content: handoffContent,
      hasActiveSenderWork: false,
    });
    expect(second.success).toBe(true);
    expect(second.messageId).toBe(first.messageId);
    expect(second.completedTaskIds).toEqual([]);
    expect(second.newTaskId).toBeNull();
    expect(second.promotedTaskId).toBeNull();

    const terminalHandoffKey = `${chatroomId}:${userMessageId}:builder:user`;
    const handoffs = await t.run(async (ctx) => {
      const messages = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom_terminalHandoffKey', (q) =>
          q.eq('chatroomId', chatroomId).eq('terminalHandoffKey', terminalHandoffKey)
        )
        .collect();
      return messages;
    });
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]!._id).toBe(first.messageId);
    expect(handoffs[0]!.content).toBe(handoffContent);
    expect(handoffs[0]!.taskOriginMessageId).toBe(userMessageId);

    const tasks = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    // The handoff writes no task status: the builder task stays pending.
    const builderTasks = tasks.filter((task) => task.assignedTo === 'builder');
    expect(builderTasks).toHaveLength(1);
    expect(builderTasks[0]!.status).toBe('pending');
    // The handoff writes no message link field; the daemon projection does.
    const handoffMessage = await t.run((ctx) => ctx.db.get('chatroom_messages', first.messageId!));
    expect(handoffMessage?.completedAt).toBeUndefined();
  });

  test('a daemon-supplied hasActiveSenderWork false dedups even when the sender still holds active work', async () => {
    const { sessionId } = await createTestSession('terminal-handoff-flag-false');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    await createUserOriginPlannerTask(chatroomId, 'Build feature Y');
    const first = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done.',
      hasActiveSenderWork: true,
    });
    expect(first.success).toBe(true);

    const duplicate = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done.',
      hasActiveSenderWork: false,
    });

    expect(duplicate.success).toBe(true);
    expect(duplicate.messageId).toBe(first.messageId);
    expect(duplicate.completedTaskIds).toEqual([]);
  });

  test('a daemon-supplied hasActiveSenderWork true skips the dedup even when the sender holds no active task', async () => {
    const { sessionId } = await createTestSession('terminal-handoff-flag-true');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    // An acknowledged user message resolves the origin without an active
    // sender task, so the backend sees no active sender work.
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'Build feature Z',
        targetRole: 'planner',
        type: 'message',
        acknowledgedAt: Date.now(),
      });
    });

    const first = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done.',
    });
    expect(first.success).toBe(true);
    const originMessageId = await t.run(async (ctx) => {
      const message = await ctx.db.get('chatroom_messages', first.messageId!);
      return message?.taskOriginMessageId;
    });
    expect(originMessageId).toBeTruthy();

    const later = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done again.',
      hasActiveSenderWork: true,
    });

    expect(later.success).toBe(true);
    expect(later.messageId).not.toBe(first.messageId);
  });

  test('handoff-to-user without resolved origin remains successful and is not deduped', async () => {
    const { sessionId } = await createTestSession('terminal-handoff-no-origin');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Planner pending work without user origin',
      createdBy: 'user',
    });

    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'planner' });
    });

    const first = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done — handing back to user.',
    });
    expect(first.success).toBe(true);
    expect(first.messageId).toBeTruthy();

    const second = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Done — handing back to user.',
    });
    expect(second.success).toBe(true);
    expect(second.messageId).not.toBe(first.messageId);

    const handoffsWithoutKey = await t.run(async (ctx) => {
      const messages = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
      return messages.filter(
        (message) => message.type === 'handoff' && message.targetRole === 'user'
      );
    });
    expect(handoffsWithoutKey).toHaveLength(2);
    expect(handoffsWithoutKey.every((message) => message.terminalHandoffKey === undefined)).toBe(
      true
    );
  });

  test('later active work for the same origin creates a new terminal handoff', async () => {
    const { sessionId } = await createTestSession('terminal-handoff-later-active-work');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const userMessageId = await createUserOriginPlannerTask(chatroomId, 'Build and review X');
    const first = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Initial result.',
      hasActiveSenderWork: true,
    });
    expect(first.success).toBe(true);

    const laterTaskId = await t.run(async (ctx) => {
      const sourceMessageId = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'builder',
        targetRole: 'planner',
        type: 'handoff',
        content: 'Follow-up review for planner.',
        taskOriginMessageId: userMessageId,
      });
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'builder',
        content: 'Review follow-up.',
        status: 'in_progress',
        assignedTo: 'planner',
        sourceMessageId,
        createdAt: now,
        updatedAt: now,
        queuePosition: 2,
      });
    });

    const second = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Follow-up review complete.',
      hasActiveSenderWork: true,
    });

    expect(second.success).toBe(true);
    expect(second.messageId).not.toBe(first.messageId);
    expect(second.completedTaskIds).toEqual([]);
    // The handoff writes no task status: the later task stays in_progress.
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', laterTaskId)))?.status).toBe(
      'in_progress'
    );

    const retry = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'Follow-up review complete.',
      hasActiveSenderWork: false,
    });
    expect(retry.messageId).toBe(second.messageId);
    expect(retry.completedTaskIds).toEqual([]);
  });
});
