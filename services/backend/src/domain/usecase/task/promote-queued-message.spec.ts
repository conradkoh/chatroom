/**
 * Tests for promote-queued-message use case.
 * Verifies that queued messages are correctly promoted:
 * - message copied from chatroom_messageQueue to chatroom_messages
 * - a new task created with status 'pending'
 * - queue record deleted
 */

import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { promoteQueuedMessage } from './promote-queued-message';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../../../../tests/helpers/integration';
import { getInboxCommandsForChatroom } from '../../../../tests/helpers/machine-command-inbox';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId as Id<'users'> };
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

async function createQueueRecord(
  chatroomId: Id<'chatroom_rooms'>,
  content = 'queued message content',
  extra?: {
    sourcePlatform?: string | undefined;
    scheduledPromptId?: Id<'chatroom_scheduledPrompts'> | undefined;
  }
): Promise<Id<'chatroom_messageQueue'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_messageQueue', {
      chatroomId,
      senderRole: 'user',
      targetRole: 'planner',
      content,
      type: 'message',
      queuePosition: 1,
      ...(extra?.sourcePlatform ? { sourcePlatform: extra.sourcePlatform } : {}),
      ...(extra?.scheduledPromptId ? { scheduledPromptId: extra.scheduledPromptId } : {}),
    });
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('promoteQueuedMessage', () => {
  test('does not schedule agent restarts when a queued message is promoted', async () => {
    const { sessionId } = await createTestSession('promote-no-restart');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'machine-promote-no-restart';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');

    const queuedMessageId = await createQueueRecord(chatroomId);
    const result = await t.run((ctx) => promoteQueuedMessage(ctx, queuedMessageId));

    // Promotion still creates the pending task; pickup is assignment-driven
    // (daemon), never presence-driven restarts.
    expect(result?.taskId).toBeDefined();
    const restartCommands = await getInboxCommandsForChatroom(chatroomId, 'agent.restart');
    expect(restartCommands).toHaveLength(0);
  });

  test('creates a chatroom_messages record from queue data', async () => {
    const { sessionId } = await createTestSession('promote-msg-1');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId);

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result).toBeDefined();
    expect(result).not.toBeNull();
    expect(result?.messageId).toBeDefined();

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', result!.messageId);
    });

    expect(message).toBeDefined();
    expect(message?.content).toBe('queued message content');
    expect(message?.senderRole).toBe('user');
    expect(message?.targetRole).toBe('planner');
  });

  test('creates a new task with status pending', async () => {
    const { sessionId } = await createTestSession('promote-msg-2');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId);

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result?.taskId).toBeDefined();

    const task = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_tasks', result!.taskId);
    });

    expect(task).toBeDefined();
    expect(task?.status).toBe('pending');
    expect(task?.content).toBe('queued message content');
  });

  test('promotes conversationMode from queue record to task for each explicit mode', async () => {
    const { sessionId } = await createTestSession('promote-conv-mode');
    const chatroomId = await createChatroom(sessionId);

    const modes = ['chat', 'code'] as const;
    for (const mode of modes) {
      const queuedMessageId = await t.run(async (ctx) => {
        return await ctx.db.insert('chatroom_messageQueue', {
          chatroomId,
          senderRole: 'user',
          targetRole: 'planner',
          content: `mode-${mode}`,
          type: 'message',
          queuePosition: 10,
          conversationMode: mode,
        });
      });

      const result = await t.run(async (ctx) => {
        return await promoteQueuedMessage(ctx, queuedMessageId);
      });

      expect(result).toBeDefined();
      const task = await t.run(async (ctx) => {
        return await ctx.db.get('chatroom_tasks', result!.taskId);
      });
      expect(task?.conversationMode).toBe(mode);
      expect(task?.taskEnvelope?.conversationMode).toBe(mode);
    }
  });

  test('legacy queue row without conversationMode promotes with the derived mode', async () => {
    const { sessionId } = await createTestSession('promote-legacy-row');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'legacy task',
        type: 'message',
        queuePosition: 11,
        // No conversationMode — simulates legacy row
      });
    });

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result).toBeDefined();
    const task = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_tasks', result!.taskId);
    });
    // Canonical persistence derives the historical default mode for a legacy row.
    expect(task?.conversationMode).toBe('code');
    expect(task?.taskEnvelope?.conversationMode).toBe('code');
  });

  test('promotes startInNewSession from queue record to task', async () => {
    const { sessionId } = await createTestSession('promote-new-session-flag');
    const chatroomId = await createChatroom(sessionId);
    const queuedMessageId = await t.run(
      async (ctx) =>
        await ctx.db.insert('chatroom_messageQueue', {
          chatroomId,
          senderRole: 'user',
          targetRole: 'planner',
          content: 'cold-start task',
          type: 'message',
          queuePosition: 6,
          startInNewSession: true,
        })
    );

    const result = await t.run(async (ctx) => promoteQueuedMessage(ctx, queuedMessageId));
    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', result!.taskId));

    expect(task?.startInNewSession).toBe(true);
  });

  test('sets assignedTo to team entry point', async () => {
    const { sessionId } = await createTestSession('promote-msg-assigned');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId);

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    const task = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_tasks', result!.taskId);
    });

    expect(task?.assignedTo).toBe('planner');
  });

  test('links message and task bidirectionally', async () => {
    const { sessionId } = await createTestSession('promote-msg-3');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId);

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', result!.messageId);
    });
    const task = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_tasks', result!.taskId);
    });

    expect(message?.taskId).toBe(result!.taskId);
    expect(task?.sourceMessageId).toBe(result!.messageId);
  });

  test('deletes queue record after successful promotion', async () => {
    const { sessionId } = await createTestSession('promote-msg-4');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId);

    // Verify queue record exists before promotion
    const queueRecordBefore = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', queuedMessageId);
    });
    expect(queueRecordBefore).toBeDefined();

    // Promote
    await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    // Verify queue record is deleted
    const queueRecordAfter = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', queuedMessageId);
    });
    expect(queueRecordAfter).toBeNull();
  });

  test('propagates sourcePlatform from queue record to promoted message', async () => {
    const { sessionId } = await createTestSession('promote-source-platform');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId, 'scheduled msg', {
      sourcePlatform: 'scheduled',
    });

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result).toBeDefined();
    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', result!.messageId);
    });
    expect(message?.sourcePlatform).toBe('scheduled');
  });

  test('propagates scheduledPromptId from queue record to promoted message', async () => {
    const { sessionId, userId } = await createTestSession('promote-sp-id');
    const chatroomId = await createChatroom(sessionId);

    const promptId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'test',
        scheduleKind: 'interval',
        intervalMinutes: 30,
        disabledReason: undefined,
        isRunnable: true,
        createdBy: userId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });

    const queuedMessageId = await createQueueRecord(chatroomId, 'scheduled msg', {
      scheduledPromptId: promptId as Id<'chatroom_scheduledPrompts'>,
    });

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result).toBeDefined();
    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', result!.messageId);
    });
    expect(message?.scheduledPromptId).toBe(promptId);
  });

  test('returns null if queue record does not exist', async () => {
    const { sessionId } = await createTestSession('promote-msg-5');
    const chatroomId = await createChatroom(sessionId);

    // Create a queue record, then delete it so we have a valid-format ID that no longer exists
    const deletedId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'temp',
        type: 'message',
        queuePosition: 0,
      });
      await ctx.db.delete('chatroom_messageQueue', id);
      return id;
    });

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, deletedId);
    });

    expect(result).toBeNull();
  });
});

describe('promoteQueuedMessage — TaskEnvelopeV1', () => {
  test('copies an explicit queue envelope intact to the promoted task', async () => {
    const { sessionId } = await createTestSession('promote-env-explicit');
    const chatroomId = await createChatroom(sessionId);

    const explicitEnvelope = {
      version: 1 as const,
      conversationMode: 'code' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'team' as const, phase: 'implementation' as const },
    };
    const queuedMessageId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'explicit envelope task',
        type: 'message',
        queuePosition: 20,
        taskEnvelope: explicitEnvelope,
      });
    });

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result).toBeDefined();
    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', result!.taskId));
    // The full snapshot is copied, including session policy and workflow phase.
    expect(task?.taskEnvelope).toEqual(explicitEnvelope);
    expect(task?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(task?.taskEnvelope?.handoffWorkflow).toEqual({
      preset: 'team',
      phase: 'implementation',
    });
  });

  test('normalizes a legacy queue row without taskEnvelope into a complete envelope on the task', async () => {
    const { sessionId } = await createTestSession('promote-env-legacy');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'legacy envelope task',
        type: 'message',
        queuePosition: 21,
        conversationMode: 'chat',
      });
    });

    const result = await t.run(async (ctx) => {
      return await promoteQueuedMessage(ctx, queuedMessageId);
    });

    expect(result).toBeDefined();
    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', result!.taskId));
    expect(task?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    });
    // Temporary scalar projections are preserved for existing readers.
    expect(task?.conversationMode).toBe('chat');
  });
});

describe('promoteQueuedMessage — message-level New Session marker', () => {
  test('marks the promoted row when the queue envelope requests a new session', async () => {
    const { sessionId } = await createTestSession('promote-marker-new');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'promote a fresh session',
        type: 'message',
        queuePosition: 30,
        taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
      });
    });

    const result = await t.run(async (ctx) => promoteQueuedMessage(ctx, queuedMessageId));
    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', result!.messageId));

    expect(message?.startInNewSession).toBe(true);
  });

  test('leaves the promoted row unmarked when the queue envelope continues', async () => {
    const { sessionId } = await createTestSession('promote-marker-continue');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'promote a continuing session',
        type: 'message',
        queuePosition: 31,
        taskEnvelope: createTaskEnvelope({ sessionPolicy: 'continue' }),
      });
    });

    const result = await t.run(async (ctx) => promoteQueuedMessage(ctx, queuedMessageId));
    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', result!.messageId));

    expect(message?.startInNewSession).toBeUndefined();
  });

  test('marks a legacy queue row whose startInNewSession scalar is true', async () => {
    const { sessionId } = await createTestSession('promote-marker-legacy');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await t.run(async (ctx) => {
      return await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'planner',
        content: 'legacy fresh session',
        type: 'message',
        queuePosition: 32,
        startInNewSession: true,
      });
    });

    const result = await t.run(async (ctx) => promoteQueuedMessage(ctx, queuedMessageId));
    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', result!.messageId));

    expect(message?.startInNewSession).toBe(true);
  });

  test('leaves a Telegram-sourced user message unmarked', async () => {
    const { sessionId } = await createTestSession('promote-marker-telegram');
    const chatroomId = await createChatroom(sessionId);

    const queuedMessageId = await createQueueRecord(chatroomId, 'from telegram', {
      sourcePlatform: 'telegram',
    });

    const result = await t.run(async (ctx) => promoteQueuedMessage(ctx, queuedMessageId));
    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', result!.messageId));

    expect(message?.sourcePlatform).toBe('telegram');
    expect(message?.startInNewSession).toBeUndefined();
  });
});
