/**
 * Done-event notification — Integration Tests
 *
 * A chatroom is done when it has no current task and no queued message.
 * Completion is daemon-owned, so a handoff-to-user writes a pending marker on
 * the owner's unread row while work remains. Agent work that empties the queue
 * records a done event and advances `handoffEventAt`; an owner action that
 * empties the queue resolves a pending handoff only.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test, vi } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createTestSession,
  joinParticipant,
  projectTaskStatus,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

/** Builder-entry duo room with the builder role placed on a registered machine. */
async function seedPlacedRoom(id: string) {
  const { sessionId } = await createTestSession(`handoff-unread-${id}`);
  const machineId = `handoff-unread-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
  await joinParticipant(sessionId, chatroomId, 'builder');
  return { sessionId, chatroomId, machineId };
}

/** Creates a pending builder task, then projects it to `in_progress`. */
async function seedInProgressTask(
  sessionId: SessionId,
  machineId: string,
  chatroomId: Id<'chatroom_rooms'>,
  content = 'Build the feature'
): Promise<Id<'chatroom_tasks'>> {
  const { taskId } = await t.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    content,
    createdBy: 'user',
  });
  await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
  await projectTaskStatus({
    sessionId,
    machineId,
    taskId,
    status: 'acknowledged',
    assignedTo: 'builder',
  });
  await projectTaskStatus({
    sessionId,
    machineId,
    taskId,
    status: 'in_progress',
    assignedTo: 'builder',
  });
  return taskId;
}

/** Reads the owner's unread row for one chatroom. */
async function readUnreadRow(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const room = await ctx.db.get('chatroom_rooms', chatroomId);
    return await ctx.db
      .query('chatroom_unreadStatus')
      .withIndex('by_userId_chatroomId', (q) =>
        q.eq('userId', room!.ownerId).eq('chatroomId', chatroomId)
      )
      .first();
  });
}

/** Reads one chatroom entry from `api.chatrooms.listUnreadStatus`. */
async function listUnread(chatroomId: Id<'chatroom_rooms'>, sessionId: SessionId) {
  const rows = await t.query(api.chatrooms.listUnreadStatus, { sessionId });
  return rows.find((row) => row.chatroomId === chatroomId);
}

/** Hands the builder role back to the user. */
async function handoffToUser(sessionId: SessionId, chatroomId: Id<'chatroom_rooms'>) {
  const result = await t.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'builder',
    targetRole: 'user',
    content: 'Done — handing back to user.',
  });
  expect(result.success).toBe(true);
}

describe('handoff-to-user unread notification', () => {
  test('active sender task writes a pending marker and the completion projection flags the handoff', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('active-task');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);

    const pendingRow = await readUnreadRow(chatroomId);
    expect(pendingRow).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
    expect(pendingRow?.handoffEventAt).toBeUndefined();
    const pendingList = await listUnread(chatroomId, sessionId);
    expect(pendingList).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
    });
    expect(pendingList).not.toHaveProperty('handoffEventAt');

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const resolvedRow = await readUnreadRow(chatroomId);
    expect(resolvedRow).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof resolvedRow?.handoffEventAt).toBe('number');
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      handoffEventAt: resolvedRow!.handoffEventAt,
    });
  });

  test('an emptying completion with no pending handoff advances the done marker and leaves hasUnreadHandoff false', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('no-handoff');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    // A plain agent message marks the row unread without a pending handoff.
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'Progress note — no handoff yet.',
      type: 'message',
    });

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const row = await readUnreadRow(chatroomId);
    expect(row).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: false,
    });
    expect(typeof row?.handoffEventAt).toBe('number');
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      handoffEventAt: row!.handoffEventAt,
    });
  });

  test('a queued message keeps the pending handoff unresolved after the sender completion', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('queued-message');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    // The active sender task routes the next user message to the queue.
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Follow-up that must wait.',
      type: 'message',
    });
    const queued = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(queued).not.toBeNull();

    await handoffToUser(sessionId, chatroomId);
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const unresolved = await readUnreadRow(chatroomId);
    expect(unresolved).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
    expect(unresolved?.handoffEventAt).toBeUndefined();
  });

  test('markAsRead before the emptying completion keeps the pending marker, then the completion resolves it', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('read-before-complete');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });

    await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });
    const afterRead = await readUnreadRow(chatroomId);
    expect(afterRead).toMatchObject({
      hasUnread: false,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
    expect(afterRead?.handoffEventAt).toBeUndefined();

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const afterCompletion = await readUnreadRow(chatroomId);
    expect(afterCompletion).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof afterCompletion?.handoffEventAt).toBe('number');
  });

  test('a notice, a message send, and markAsUnread between handoff and completion keep the pending marker', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('interleaved-writes');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);

    await t.mutation(api.messages.notifyUser, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'Still finishing up.',
    });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'One more note.',
      type: 'message',
    });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasPendingHandoff: true,
    });

    await t.mutation(api.chatrooms.markAsUnread, { sessionId, chatroomId });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasPendingHandoff: true,
    });

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
  });

  test('two active tasks: only the completion that empties the room sets hasUnreadHandoff', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('two-active-tasks');
    const firstTaskId = await seedInProgressTask(sessionId, machineId, chatroomId, 'First task');
    const secondTaskId = await seedInProgressTask(sessionId, machineId, chatroomId, 'Second task');

    await handoffToUser(sessionId, chatroomId);

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: firstTaskId,
      status: 'completed',
      assignedTo: 'builder',
    });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: secondTaskId,
      status: 'completed',
      assignedTo: 'builder',
    });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
  });

  test('an empty-room handoff sets hasUnreadHandoff immediately and clears a stale pending marker', async () => {
    const { sessionId, chatroomId } = await seedPlacedRoom('empty-room');
    await t.run(async (ctx) => {
      const room = await ctx.db.get('chatroom_rooms', chatroomId);
      await ctx.db.insert('chatroom_unreadStatus', {
        chatroomId,
        userId: room!.ownerId,
        hasUnread: true,
        hasUnreadHandoff: false,
        hasPendingHandoff: true,
      });
    });

    await handoffToUser(sessionId, chatroomId);

    const row = await readUnreadRow(chatroomId);
    expect(row).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof row?.handoffEventAt).toBe('number');
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      handoffEventAt: row!.handoffEventAt,
    });
  });

  test('a second completed handoff advances the event marker while hasUnreadHandoff stays true', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('second-handoff');
    const firstTaskId = await seedInProgressTask(sessionId, machineId, chatroomId, 'First task');

    await handoffToUser(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: firstTaskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const first = await readUnreadRow(chatroomId);
    expect(first).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof first?.handoffEventAt).toBe('number');
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      handoffEventAt: first!.handoffEventAt,
    });

    const secondTaskId = await seedInProgressTask(sessionId, machineId, chatroomId, 'Second task');
    await handoffToUser(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: secondTaskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const second = await readUnreadRow(chatroomId);
    expect(second).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(second!.handoffEventAt!).toBeGreaterThan(first!.handoffEventAt!);
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      handoffEventAt: second!.handoffEventAt,
    });
  });

  test('two empty-queue handoffs in one millisecond advance the event marker', async () => {
    const { sessionId, chatroomId } = await seedPlacedRoom('same-ms-handoffs');
    const fixedNow = new Date('2026-01-01T00:00:00.000Z').getTime();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(fixedNow);

      await handoffToUser(sessionId, chatroomId);
      const first = await readUnreadRow(chatroomId);
      expect(first).toMatchObject({
        hasUnread: true,
        hasUnreadHandoff: true,
        hasPendingHandoff: false,
      });
      expect(first?.handoffEventAt).toBe(fixedNow);

      await handoffToUser(sessionId, chatroomId);
      const second = await readUnreadRow(chatroomId);
      expect(second).toMatchObject({
        hasUnread: true,
        hasUnreadHandoff: true,
        hasPendingHandoff: false,
      });
      expect(second?.handoffEventAt).toBe(fixedNow + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('deleting the last active task resolves the pending handoff', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('delete-active-task');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);
    const pending = await readUnreadRow(chatroomId);
    expect(pending).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
    expect(pending?.handoffEventAt).toBeUndefined();

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
    });

    const resolved = await readUnreadRow(chatroomId);
    expect(resolved).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof resolved?.handoffEventAt).toBe('number');
  });

  test('deleting the last queued message resolves the pending handoff', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('delete-queued-message');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Follow-up that must wait.',
      type: 'message',
    });
    const queued = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(queued).not.toBeNull();

    await handoffToUser(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const pending = await readUnreadRow(chatroomId);
    expect(pending).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
    expect(pending?.handoffEventAt).toBeUndefined();

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'message',
      messageId: queued!._id,
    });

    const resolved = await readUnreadRow(chatroomId);
    expect(resolved).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof resolved?.handoffEventAt).toBe('number');
  });

  test('a queue-empty delete after a resolved handoff keeps the event marker', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('resolved-then-delete');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);
    await handoffToUser(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });
    const resolved = await readUnreadRow(chatroomId);
    expect(typeof resolved?.handoffEventAt).toBe('number');

    const { taskId: nextTaskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Task to delete',
      createdBy: 'user',
    });
    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId: nextTaskId,
    });

    const afterDelete = await readUnreadRow(chatroomId);
    expect(afterDelete).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
      handoffEventAt: resolved!.handoffEventAt,
    });
  });

  test('a direct completion through completeTaskById resolves the pending handoff', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('direct-completion');
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Close the acknowledged task',
      createdBy: 'user',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'builder',
    });

    await handoffToUser(sessionId, chatroomId);
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });

    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });

    const resolved = await readUnreadRow(chatroomId);
    expect(resolved).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof resolved?.handoffEventAt).toBe('number');
  });

  test('markAsRead after the completion keeps the event marker', async () => {
    const { sessionId, chatroomId } = await seedPlacedRoom('read-after-completion');

    await handoffToUser(sessionId, chatroomId);
    const completed = await readUnreadRow(chatroomId);
    expect(completed).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof completed?.handoffEventAt).toBe('number');

    await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });

    const read = await readUnreadRow(chatroomId);
    expect(read).toMatchObject({
      hasUnread: false,
      hasUnreadHandoff: false,
      hasPendingHandoff: false,
    });
    expect(read?.handoffEventAt).toBe(completed!.handoffEventAt);
  });

  test('an empty room with no done event records no done marker', async () => {
    const { sessionId, chatroomId } = await seedPlacedRoom('empty-room-no-event');

    expect(await readUnreadRow(chatroomId)).toBeNull();
    expect((await listUnread(chatroomId, sessionId))?.handoffEventAt).toBeUndefined();
  });

  test('a daemon completion with no handoff-to-user message inserts the row and advances the done marker', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('agent-done-insert');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);
    expect(await readUnreadRow(chatroomId)).toBeNull();

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const row = await readUnreadRow(chatroomId);
    expect(row).toMatchObject({
      hasUnread: false,
      hasUnreadHandoff: false,
      hasPendingHandoff: false,
    });
    expect(typeof row?.handoffEventAt).toBe('number');
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: false,
      hasUnreadHandoff: false,
      handoffEventAt: row!.handoffEventAt,
    });
  });

  test('a daemon completion while a queued message exists records no done event', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('agent-done-queued');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Follow-up that must wait.',
      type: 'message',
    });

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    expect(await readUnreadRow(chatroomId)).toBeNull();
  });

  test('a pending handoff resolved on the same completion advances the marker once', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('one-advance');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);
    const fixedNow = new Date('2026-01-01T00:00:00.000Z').getTime();

    await handoffToUser(sessionId, chatroomId);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(fixedNow);
      await projectTaskStatus({
        sessionId,
        machineId,
        taskId,
        status: 'completed',
        assignedTo: 'builder',
      });
    } finally {
      vi.useRealTimers();
    }

    const row = await readUnreadRow(chatroomId);
    expect(row).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(row?.handoffEventAt).toBe(fixedNow);
  });

  test('a user force-complete with no pending handoff records no done event', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('user-direct-complete');
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Close the acknowledged task',
      createdBy: 'user',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'builder',
    });

    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });

    expect(await readUnreadRow(chatroomId)).toBeNull();
    expect((await listUnread(chatroomId, sessionId))?.handoffEventAt).toBeUndefined();
  });

  test('a routed force-complete records no done event when the daemon projects the completion', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('user-routed-complete');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });

    const requested = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(requested?.status).toBe('in_progress');
    expect(typeof requested?.userCompletionRequestedAt).toBe('number');

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const completed = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(completed?.status).toBe('completed');
    expect(await readUnreadRow(chatroomId)).toBeNull();
    expect((await listUnread(chatroomId, sessionId))?.handoffEventAt).toBeUndefined();
  });

  test('a routed force-complete resolves a pending handoff', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('user-routed-resolve');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);
    const pending = await readUnreadRow(chatroomId);
    expect(pending).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
    expect(pending?.handoffEventAt).toBeUndefined();

    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const resolved = await readUnreadRow(chatroomId);
    expect(resolved).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof resolved?.handoffEventAt).toBe('number');
  });

  test('deleting the last active task with no pending handoff records no done event', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('delete-no-pending');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
    });

    expect(await readUnreadRow(chatroomId)).toBeNull();
  });

  test('deleting the last queued message with no active task and no pending handoff records no done event', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('delete-queue-no-pending');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Follow-up that must wait.',
      type: 'message',
    });
    const queued = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(queued).not.toBeNull();

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });
    expect(await readUnreadRow(chatroomId)).toBeNull();

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'message',
      messageId: queued!._id,
    });

    expect(await readUnreadRow(chatroomId)).toBeNull();
  });

  test('an agent completion after a resolved handoff advances the marker and keeps hasUnreadHandoff true', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('agent-done-after-handoff');
    const firstTaskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: firstTaskId,
      status: 'completed',
      assignedTo: 'builder',
    });
    const first = await readUnreadRow(chatroomId);
    expect(first).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(typeof first?.handoffEventAt).toBe('number');

    const secondTaskId = await seedInProgressTask(sessionId, machineId, chatroomId, 'Final task');
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: secondTaskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    const second = await readUnreadRow(chatroomId);
    expect(second).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(second!.handoffEventAt!).toBeGreaterThan(first!.handoffEventAt!);
  });
});
