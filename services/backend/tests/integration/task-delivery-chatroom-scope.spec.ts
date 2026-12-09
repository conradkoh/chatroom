/**
 * Task delivery — chatroom scope guard — Integration Tests
 *
 * `getTaskDeliveryPrompt` authorizes only the supplied `chatroomId`. The task
 * and message ids are supplied separately, so the guard must reject ids that
 * belong to another chatroom even when the caller owns the addressed room.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { setupSoloWorkspaceForSession } from './harness-fixtures';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createSoloTeamChatroom } from '../helpers/integration';

interface SeededTask {
  taskId: Id<'chatroom_tasks'>;
  messageId: Id<'chatroom_messages'>;
}

/** Seed a pending solo task and its source message in one chatroom. */
async function seedTaskWithSourceMessage(
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<SeededTask> {
  return await t.run(async (ctx) => {
    const messageId = await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: 'user',
      content,
      targetRole: 'solo',
      type: 'message',
    });
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content,
      status: 'pending',
      assignedTo: 'solo',
      sourceMessageId: messageId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    });
    return { taskId, messageId };
  });
}

function requestDeliveryPrompt(input: {
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  taskId: Id<'chatroom_tasks'>;
  messageId?: Id<'chatroom_messages'>;
}) {
  return t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId: input.sessionId,
    chatroomId: input.chatroomId,
    role: 'solo',
    taskId: input.taskId,
    ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
    convexUrl: 'http://127.0.0.1:3210',
  });
}

/** A second chatroom owned by the same session, so access to it also passes. */
async function createForeignChatroom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
  return await createSoloTeamChatroom(sessionId);
}

describe('getTaskDeliveryPrompt — chatroom scope guard', () => {
  test('rejects a task id from another chatroom even when the caller owns the addressed room', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-task');
    const foreignChatroomId = await createForeignChatroom(sessionId);
    const foreign = await seedTaskWithSourceMessage(foreignChatroomId, 'Foreign task content');

    await expect(
      requestDeliveryPrompt({
        sessionId,
        chatroomId,
        taskId: foreign.taskId,
        messageId: foreign.messageId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_TASK' } });
  });

  test('rejects a message id from another chatroom for a task in the addressed room', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-message');
    const own = await seedTaskWithSourceMessage(chatroomId, 'Owned task content');
    const foreignChatroomId = await createForeignChatroom(sessionId);
    const foreign = await seedTaskWithSourceMessage(foreignChatroomId, 'Foreign message content');

    await expect(
      requestDeliveryPrompt({
        sessionId,
        chatroomId,
        taskId: own.taskId,
        messageId: foreign.messageId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_MESSAGE' } });
  });

  test('returns the full prompt for a task and message in the addressed chatroom', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-happy');
    const own = await seedTaskWithSourceMessage(chatroomId, 'Owned happy-path content');

    const { fullCliOutput } = await requestDeliveryPrompt({
      sessionId,
      chatroomId,
      taskId: own.taskId,
      messageId: own.messageId,
    });

    expect(fullCliOutput).toContain('Owned happy-path content');
  });
});
