/**
 * Handoff-to-user unread notification — Integration Tests
 *
 * Completion is daemon-owned, so a handoff-to-user writes a pending marker on
 * the owner's unread row while work remains. The task projection writer turns
 * that marker into `hasUnreadHandoff` when a completion empties the work queue.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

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
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
    });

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
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
    });
  });

  test('an emptying completion with no pending handoff leaves hasUnreadHandoff false', async () => {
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

    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
  });

  test('markAsRead before the emptying completion clears the pending marker', async () => {
    const { sessionId, chatroomId, machineId } = await seedPlacedRoom('read-before-complete');
    const taskId = await seedInProgressTask(sessionId, machineId, chatroomId);

    await handoffToUser(sessionId, chatroomId);
    expect((await readUnreadRow(chatroomId))?.hasPendingHandoff).toBe(true);

    await t.mutation(api.chatrooms.markAsRead, { sessionId, chatroomId });
    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: false,
      hasUnreadHandoff: false,
      hasPendingHandoff: false,
    });

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'builder',
    });

    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: false,
      hasUnreadHandoff: false,
      hasPendingHandoff: false,
    });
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

    expect(await readUnreadRow(chatroomId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
      hasPendingHandoff: false,
    });
    expect(await listUnread(chatroomId, sessionId)).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: true,
    });
  });
});
