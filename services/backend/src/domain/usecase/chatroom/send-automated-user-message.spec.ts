/**
 * Tests for sendAutomatedUserMessage use case.
 * Verifies that explicit conversationMode snapshots are persisted correctly
 * on both direct (non-queued) and queued message/task paths, and that
 * legacy/no-mode callers use the fresh-write chat compatibility value.
 */

import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';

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

async function seedActiveTask(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'active task',
      status: 'in_progress',
      createdAt: now,
      updatedAt: now,
      queuePosition: 0,
    });
    await ctx.db.insert('chatroom_taskCounts', {
      chatroomId,
      pending: 0,
      acknowledged: 0,
      inProgress: 1,
      completed: 0,
      queueSize: 0,
      backlogCount: 0,
      pendingReviewCount: 0,
    });
    return taskId;
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('sendAutomatedUserMessage — explicit conversationMode', () => {
  test('direct send with mode=chat persists conversationMode', async () => {
    const { sessionId } = await createTestSession('auto-chat-direct');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'chat mode message',
      type: 'message',
      conversationMode: 'chat',
    });

    // Verify the message was written to chatroom_messages (not queued)
    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message).toBeDefined();
    expect(message?.content).toBe('chat mode message');

    // Verify the task has the mode snapshot
    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    expect(task?.conversationMode).toBe('chat');
  });

  test('direct send with mode=code persists conversationMode', async () => {
    const { sessionId } = await createTestSession('auto-code-direct');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'code mode message',
      type: 'message',
      conversationMode: 'code',
    });

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message).toBeDefined();

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    expect(task?.conversationMode).toBe('code');
  });

  test('queued send with explicit mode persists conversationMode on queue row', async () => {
    const { sessionId } = await createTestSession('auto-chat-queued');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    const returnedId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued chat mode',
      type: 'message',
      conversationMode: 'chat',
    });

    // Verify queued message has conversationMode
    const queuedMsg = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', returnedId as Id<'chatroom_messageQueue'>);
    });
    expect(queuedMsg).toBeDefined();
    expect(queuedMsg?.conversationMode).toBe('chat');
  });

  test('legacy send without mode uses the fresh-write default', async () => {
    const { sessionId } = await createTestSession('auto-legacy-direct');
    const chatroomId = await createChatroom(sessionId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'legacy mode message',
      type: 'message',
      // No conversationMode — use the shared fresh-write default.
    });

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    // Canonical persistence stores the shared chat compatibility projection.
    expect(task?.conversationMode).toBe('chat');
  });
});

describe('sendAutomatedUserMessage — persisted taskEnvelope', () => {
  test('direct send with mode=chat persists a complete envelope on the created task', async () => {
    const { sessionId } = await createTestSession('auto-env-chat-direct');
    const chatroomId = await createChatroom(sessionId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'chat envelope',
      type: 'message',
      conversationMode: 'chat',
    });

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    expect(task?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    });
  });

  test('direct send with mode=code persists a complete envelope on the created task', async () => {
    const { sessionId } = await createTestSession('auto-env-code-direct');
    const chatroomId = await createChatroom(sessionId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'code envelope',
      type: 'message',
      conversationMode: 'code',
    });

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    expect(task?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'team', phase: 'entry' },
    });
  });

  test('queued explicit mode send persists a complete envelope on the queue row', async () => {
    const { sessionId } = await createTestSession('auto-env-queued');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    const returnedId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued envelope',
      type: 'message',
      conversationMode: 'chat',
    });

    const queuedMsg = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', returnedId as Id<'chatroom_messageQueue'>);
    });
    expect(queuedMsg?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    });
  });

  test('startInNewSession true maps to sessionPolicy new; false/omitted map to continue', async () => {
    const { sessionId } = await createTestSession('auto-env-session-new');

    async function sendAndGetTask(content: string, startInNewSession?: boolean) {
      const chatroomId = await createChatroom(sessionId);
      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content,
        type: 'message',
        conversationMode: 'chat',
        ...(startInNewSession !== undefined ? { startInNewSession } : {}),
      });
      const task = await t.run(async (ctx) => {
        return await ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .first();
      });
      return task;
    }

    const newSessionTask = await sendAndGetTask('new session', true);
    const sameSessionTask = await sendAndGetTask('same session', false);
    const omittedSessionTask = await sendAndGetTask('omitted session');

    expect(newSessionTask?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(sameSessionTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(omittedSessionTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    // The scalar projection is derived from the envelope session policy.
    expect(newSessionTask?.startInNewSession).toBe(true);
    expect(sameSessionTask?.startInNewSession).toBe(false);
    expect(omittedSessionTask?.startInNewSession).toBe(false);
  });

  test('legacy no-mode send yields a complete fresh-write envelope', async () => {
    const { sessionId } = await createTestSession('auto-env-legacy');
    const chatroomId = await createChatroom(sessionId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'legacy envelope',
      type: 'message',
      // No envelope and no mode → a complete default envelope is persisted.
    });

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    // No explicit user mode means the shared fresh-write default.
    expect(task?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    });
    expect(task?.conversationMode).toBe('chat');
  });

  test('supplied explicit taskEnvelope wins over stale mode/enhancer/session scalars', async () => {
    const { sessionId } = await createTestSession('auto-env-explicit');
    const chatroomId = await createChatroom(sessionId);

    const explicitEnvelope = {
      version: 1 as const,
      conversationMode: 'chat' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'direct' as const, phase: 'entry' as const },
    };

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'explicit envelope wins',
      type: 'message',
      conversationMode: 'code', // stale — envelope wins
      startInNewSession: false, // stale for the envelope — sessionPolicy stays new
      taskEnvelope: explicitEnvelope,
    });

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    expect(task?.taskEnvelope).toEqual(explicitEnvelope);
    // Derived compatibility projections follow the envelope mode.
    expect(task?.conversationMode).toBe('chat');
    // The session projection follows the envelope (new), not the stale scalar false.
    expect(task?.startInNewSession).toBe(true);
  });

  test('listQueued returns a complete normalized envelope for a legacy queue row and an envelope row', async () => {
    const { sessionId } = await createTestSession('auto-env-list-queued');
    const chatroomId = await createChatroom(sessionId);

    // Legacy queue row: no taskEnvelope, only scalar policy fields.
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'legacy queued',
        type: 'message' as const,
        queuePosition: 1,
        conversationMode: 'chat',
        startInNewSession: true,
      });
      // New envelope queue row.
      await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'envelope queued',
        type: 'message' as const,
        queuePosition: 2,
        taskEnvelope: {
          version: 1,
          conversationMode: 'code',
          sessionPolicy: 'continue',
          handoffWorkflow: { preset: 'team', phase: 'entry' },
        },
      });
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((row) => row.content)).toEqual(['legacy queued', 'envelope queued']);

    // Legacy row is normalized to a complete envelope from its scalars.
    expect(queued[0]?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'new',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    });
    // New envelope row is returned as a complete, intact envelope.
    expect(queued[1]?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'team', phase: 'entry' },
    });
  });
});

describe('sendAutomatedUserMessage — message-level New Session marker', () => {
  test('direct send with sessionPolicy new marks the message row', async () => {
    const { sessionId } = await createTestSession('auto-marker-direct-new');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'fresh session please',
      type: 'message',
      taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
    });

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message?.startInNewSession).toBe(true);
  });

  test('direct send with sessionPolicy continue leaves the marker absent', async () => {
    const { sessionId } = await createTestSession('auto-marker-direct-continue');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'carry on',
      type: 'message',
      taskEnvelope: createTaskEnvelope({ sessionPolicy: 'continue' }),
    });

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message?.startInNewSession).toBeUndefined();
  });

  test('a legacy startInNewSession true request marks the message row', async () => {
    const { sessionId } = await createTestSession('auto-marker-legacy-true');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'legacy fresh session',
      type: 'message',
      startInNewSession: true,
    });

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message?.startInNewSession).toBe(true);
  });

  test('no policy leaves the marker absent', async () => {
    const { sessionId } = await createTestSession('auto-marker-none');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'no policy',
      type: 'message',
    });

    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message?.startInNewSession).toBeUndefined();
  });

  test('a queued new-session message stays unmarked until promotion', async () => {
    const { sessionId } = await createTestSession('auto-marker-queued');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    const returnedId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued fresh session',
      type: 'message',
      taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
    });

    const queued = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', returnedId as Id<'chatroom_messageQueue'>);
    });
    expect(queued?.taskEnvelope?.sessionPolicy).toBe('new');
    // Only a promoted row can carry the message marker.
    const messages = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });
    expect(messages).toHaveLength(0);
  });
});
