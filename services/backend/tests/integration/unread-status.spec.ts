/**
 * Unread Status Integration Tests
 *
 * Tests that message sends update chatroom_unreadStatus and
 * markAsRead clears it.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test, vi } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import {
  createTestSession,
  createBuilderEntryDuoChatroom,
  joinParticipant,
  projectTaskStatus,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

describe('Unread Status Tracking', () => {
  test('non-user message marks chatroom as unread', async () => {
    const { sessionId } = await createTestSession('test-unread-1');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);

    // Join as builder
    await joinParticipant(sessionId, chatroomId, 'planner');

    // Send message from builder (non-user) role
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'hello from builder',
      type: 'message',
    });

    // Check unread status
    const status = await t.run(async (ctx) => {
      const userId = (await ctx.db.query('users').first())!._id;
      return await ctx.db
        .query('chatroom_unreadStatus')
        .withIndex('by_userId_chatroomId', (q: any) =>
          q.eq('userId', userId).eq('chatroomId', chatroomId)
        )
        .first();
    });

    expect(status).not.toBeNull();
    expect(status!.hasUnread).toBe(true);
  });

  test('markAsRead clears unread status', async () => {
    const { sessionId } = await createTestSession('test-unread-2');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);

    // Join as builder and send message
    await joinParticipant(sessionId, chatroomId, 'builder');
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'hello',
      type: 'message',
    });

    // Mark as read
    await t.mutation(api.chatrooms.markAsRead, {
      sessionId,
      chatroomId,
    });

    // Check unread is cleared
    const status = await t.run(async (ctx) => {
      const userId = (await ctx.db.query('users').first())!._id;
      return await ctx.db
        .query('chatroom_unreadStatus')
        .withIndex('by_userId_chatroomId', (q: any) =>
          q.eq('userId', userId).eq('chatroomId', chatroomId)
        )
        .first();
    });

    if (status) {
      expect(status.hasUnread).toBe(false);
      expect(status.hasUnreadHandoff).toBe(false);
    }
  });

  test('markAsRead skips redundant cursor patch within freshness window', async () => {
    const sessionKey = 'test-unread-3';
    const login = await t.mutation(api.auth.loginAnon, { sessionId: sessionKey as SessionId });
    const sessionId = sessionKey as SessionId;
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'builder');

    await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });
    const afterFirst = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_read_cursors')
        .withIndex('by_userId_chatroomId', (q) =>
          q.eq('userId', login.userId!).eq('chatroomId', chatroomId)
        )
        .first();
    });
    expect(afterFirst).not.toBeNull();

    await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });

    const afterSecond = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_read_cursors')
        .withIndex('by_userId_chatroomId', (q) =>
          q.eq('userId', login.userId!).eq('chatroomId', chatroomId)
        )
        .first();
    });

    expect(afterSecond?.updatedAt).toBe(afterFirst?.updatedAt);
  });

  test('markAsRead clears pending unread state and advances a fresh cursor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const now = Date.now();
      vi.setSystemTime(now);
      const { sessionId, userId } = await createTestSession('test-unread-fresh-cursor');
      const chatroomId = await createBuilderEntryDuoChatroom(sessionId);

      await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });
      vi.setSystemTime(now + 1_000);
      await t.mutation(api.chatrooms.markAsUnread, { sessionId, chatroomId });
      expect(await t.query(api.chatrooms.listUnreadStatus, { sessionId })).toContainEqual({
        chatroomId,
        hasUnread: true,
        hasUnreadHandoff: false,
      });

      await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });

      expect(await t.query(api.chatrooms.listUnreadStatus, { sessionId })).toContainEqual({
        chatroomId,
        hasUnread: false,
        hasUnreadHandoff: false,
      });
      const cursor = await t.run(async (ctx) =>
        ctx.db
          .query('chatroom_read_cursors')
          .withIndex('by_userId_chatroomId', (q) =>
            q.eq('userId', userId).eq('chatroomId', chatroomId)
          )
          .unique()
      );
      expect(cursor).toMatchObject({ lastSeenAt: now + 1_000, updatedAt: now + 1_000 });

      vi.setSystemTime(now + 2_000);
      await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });
      const redundantCursor = await t.run(async (ctx) =>
        ctx.db
          .query('chatroom_read_cursors')
          .withIndex('by_userId_chatroomId', (q) =>
            q.eq('userId', userId).eq('chatroomId', chatroomId)
          )
          .unique()
      );
      expect(redundantCursor).toEqual(cursor);
    } finally {
      vi.useRealTimers();
    }
  });

  test('handoff-to-user with queued messages sets a pending marker and does not set hasUnreadHandoff', async () => {
    const { sessionId } = await createTestSession('test-unread-handoff-queue');
    const machineId = 'test-unread-handoff-queue-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
    await joinParticipant(sessionId, chatroomId, 'builder');

    // The first user message creates the entry-point task; the second queues.
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'first message',
      type: 'message',
    });
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'second message',
      type: 'message',
    });

    const task = await t.run((ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(task).not.toBeNull();
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: task!._id,
      status: 'acknowledged',
      assignedTo: 'builder',
    });
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: task!._id,
      status: 'in_progress',
      assignedTo: 'builder',
    });

    await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'user',
      content: 'Done with first — more queued',
    });

    const readRow = async () =>
      await t.run(async (ctx) => {
        const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
        return await ctx.db
          .query('chatroom_unreadStatus')
          .withIndex('by_userId_chatroomId', (q) =>
            q.eq('userId', chatroom!.ownerId).eq('chatroomId', chatroomId)
          )
          .first();
      });

    expect(await readRow()).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });

    // The completion projection leaves the queued message, so the handoff stays pending.
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: task!._id,
      status: 'completed',
      assignedTo: 'builder',
    });

    expect(await readRow()).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
  });

  test('markAsUnread sets hasUnread without changing read cursor', async () => {
    const sessionKey = 'test-mark-unread';
    const login = await t.mutation(api.auth.loginAnon, { sessionId: sessionKey as SessionId });
    const sessionId = sessionKey as SessionId;
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);

    // Mark as read first (establishes cursor)
    await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });

    const cursorBefore = await t.run(async (ctx) => {
      return ctx.db
        .query('chatroom_read_cursors')
        .withIndex('by_userId_chatroomId', (q: any) =>
          q.eq('userId', login.userId!).eq('chatroomId', chatroomId)
        )
        .first();
    });
    expect(cursorBefore).not.toBeNull();

    // Mark as unread
    await t.mutation(api.chatrooms.markAsUnread, { sessionId, chatroomId });

    const status = await t.run(async (ctx) => {
      return ctx.db
        .query('chatroom_unreadStatus')
        .withIndex('by_userId_chatroomId', (q: any) =>
          q.eq('userId', login.userId!).eq('chatroomId', chatroomId)
        )
        .first();
    });
    expect(status?.hasUnread).toBe(true);

    const cursorAfter = await t.run(async (ctx) => {
      return ctx.db
        .query('chatroom_read_cursors')
        .withIndex('by_userId_chatroomId', (q: any) =>
          q.eq('userId', login.userId!).eq('chatroomId', chatroomId)
        )
        .first();
    });
    expect(cursorAfter?.lastSeenAt).toBe(cursorBefore?.lastSeenAt);
  });

  test('handoff-to-user with empty queue sets hasUnreadHandoff', async () => {
    const { sessionId } = await createTestSession('test-unread-handoff-empty');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    // No active task and no queued message: the daemon owns completion, so the
    // handoff itself leaves the empty room unchanged.
    await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'user',
      content: 'All done',
    });

    const status = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      return await ctx.db
        .query('chatroom_unreadStatus')
        .withIndex('by_userId_chatroomId', (q: any) =>
          q.eq('userId', chatroom!.ownerId).eq('chatroomId', chatroomId)
        )
        .first();
    });

    expect(status).not.toBeNull();
    expect(status!.hasUnread).toBe(true);
    expect(status!.hasUnreadHandoff).toBe(true);
    expect(status!.hasPendingHandoff).toBe(false);
  });
});
