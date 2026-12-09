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

/** Insert one user message into `chatroomId`. */
async function seedUserMessage(
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_messages'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: 'user',
      content,
      targetRole: 'solo',
      type: 'message',
    });
  });
}

/** Insert a pending solo task into `chatroomId` with an optional source link. */
async function seedTask(
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  sourceMessageId?: Id<'chatroom_messages'>
): Promise<Id<'chatroom_tasks'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content,
      status: 'pending',
      assignedTo: 'solo',
      ...(sourceMessageId !== undefined ? { sourceMessageId } : {}),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    });
  });
}

/** Insert one queued user message into `chatroomId`. */
async function seedQueuedMessage(
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_messageQueue'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_messageQueue', {
      chatroomId,
      senderRole: 'user',
      content,
      targetRole: 'solo',
      type: 'message',
      queuePosition: 1,
    });
  });
}

function requestDeliveryPrompt(input: {
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  taskId: Id<'chatroom_tasks'>;
  messageId?: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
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

describe('getTaskDeliveryPrompt — chatroom scope guard', () => {
  test('rejects a task id from another chatroom even when the caller owns the addressed room', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-task');
    const foreignChatroomId = await createSoloTeamChatroom(sessionId);
    const foreignMessageId = await seedUserMessage(foreignChatroomId, 'Foreign task content');
    const foreignTaskId = await seedTask(
      foreignChatroomId,
      'Foreign task content',
      foreignMessageId
    );

    await expect(
      requestDeliveryPrompt({
        sessionId,
        chatroomId,
        taskId: foreignTaskId,
        messageId: foreignMessageId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_TASK' } });
  });

  test('rejects an explicit message id from another chatroom for a task in the addressed room', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-message');
    const ownMessageId = await seedUserMessage(chatroomId, 'Owned task content');
    const ownTaskId = await seedTask(chatroomId, 'Owned task content', ownMessageId);
    const foreignChatroomId = await createSoloTeamChatroom(sessionId);
    const foreignMessageId = await seedUserMessage(foreignChatroomId, 'Foreign message content');

    await expect(
      requestDeliveryPrompt({
        sessionId,
        chatroomId,
        taskId: ownTaskId,
        messageId: foreignMessageId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_MESSAGE' } });
  });

  test('rejects a queued message id from another chatroom', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-queue');
    const ownMessageId = await seedUserMessage(chatroomId, 'Owned task content');
    const ownTaskId = await seedTask(chatroomId, 'Owned task content', ownMessageId);
    const foreignChatroomId = await createSoloTeamChatroom(sessionId);
    const foreignQueueId = await seedQueuedMessage(foreignChatroomId, 'Foreign queued content');

    await expect(
      requestDeliveryPrompt({
        sessionId,
        chatroomId,
        taskId: ownTaskId,
        messageId: foreignQueueId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_MESSAGE' } });
  });

  test('rejects a task whose source message link points at another chatroom', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-source-link');
    const foreignChatroomId = await createSoloTeamChatroom(sessionId);
    const foreignMessageId = await seedUserMessage(foreignChatroomId, 'Foreign source content');
    const ownTaskId = await seedTask(chatroomId, 'Owned task content', foreignMessageId);

    await expect(
      requestDeliveryPrompt({ sessionId, chatroomId, taskId: ownTaskId })
    ).rejects.toMatchObject({ data: { code: 'INVALID_MESSAGE' } });
  });

  test('returns the full prompt for a task and message in the addressed chatroom', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('scope-happy');
    const ownMessageId = await seedUserMessage(chatroomId, 'Owned happy-path content');
    const ownTaskId = await seedTask(chatroomId, 'Owned happy-path content', ownMessageId);

    const { fullCliOutput } = await requestDeliveryPrompt({
      sessionId,
      chatroomId,
      taskId: ownTaskId,
      messageId: ownMessageId,
    });

    expect(fullCliOutput).toContain('Owned happy-path content');
  });
});
