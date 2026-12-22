/**
 * Queue promotion — Integration Tests
 *
 * The daemon owns the promotion decision. The webapp `promoteNextTask` mutation
 * routes a placed room through the action stream (`task_promote`), and the
 * daemon-callable ingress mutation promotes the oldest queued message without
 * an active-task guard. A custom room with no placement keeps the legacy
 * guarded synchronous path.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createPlannerBuilderDuoChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

async function seedQueuedMessage(
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  queuePosition: number
): Promise<Id<'chatroom_messageQueue'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_messageQueue', {
      chatroomId,
      senderRole: 'user',
      content,
      type: 'message',
      queuePosition,
    });
  });
}

async function taskCommands(machineId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
      .order('asc')
      .collect()
  );
}

async function tasksInRoom(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

describe('task_promote action routing', () => {
  test('manual promote for a placed room appends one task_promote action and promotes nothing', async () => {
    const { sessionId } = await createTestSession('task-promote-placed');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-placed-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    const queuedId = await seedQueuedMessage(chatroomId, 'queued message', 1);

    const result = await t.mutation(api.tasks.promoteNextTask, { sessionId, chatroomId });

    expect(result).toMatchObject({ promoted: false, reason: 'promotion_requested', taskId: null });
    // The daemon owns the promotion decision: no task is created synchronously.
    expect(await tasksInRoom(chatroomId)).toHaveLength(0);
    expect((await t.run((ctx) => ctx.db.get('chatroom_messageQueue', queuedId)))?.content).toBe(
      'queued message'
    );

    const commands = (await taskCommands(machineId)).filter(
      (row) => row.command.type === 'task_promote'
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      machineId,
      status: 'pending',
      command: { type: 'task_promote', chatroomId },
    });
    expect(typeof commands[0]?.seq).toBe('number');

    const afterSeq = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 100,
    });
    expect(
      afterSeq.entries.find(
        (entry) => entry.kind === 'agent_command' && entry.command.type === 'task_promote'
      )
    ).toMatchObject({
      seq: commands[0]?.seq,
      kind: 'agent_command',
      command: { type: 'task_promote', chatroomId },
    });
  });

  test('daemon ingress promote creates one pending task for the oldest queued message', async () => {
    const { sessionId } = await createTestSession('task-promote-daemon');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-daemon-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    await seedQueuedMessage(chatroomId, 'second in order', 2);
    await seedQueuedMessage(chatroomId, 'oldest queued message', 1);

    const result = await t.mutation(api.tasks.promoteNextTaskForDaemon, {
      sessionId,
      machineId,
      chatroomId,
    });

    expect(result).toMatchObject({ promoted: true, reason: 'success' });
    expect(result.taskId).toBeTruthy();
    const promoted = await t.run((ctx) => ctx.db.get('chatroom_tasks', result.taskId!));
    expect(promoted).toMatchObject({
      status: 'pending',
      content: 'oldest queued message',
      assignedTo: 'planner',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((row) => row.content)).toEqual(['second in order']);
  });

  test('daemon ingress promote has no active-task guard (the daemon owns the guard)', async () => {
    const { sessionId } = await createTestSession('task-promote-daemon-no-guard');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-daemon-no-guard-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'already active task',
        status: 'pending',
        assignedTo: 'planner',
        queuePosition: 0,
        createdAt: now,
        updatedAt: now,
      });
    });
    await seedQueuedMessage(chatroomId, 'queued message', 1);

    const result = await t.mutation(api.tasks.promoteNextTaskForDaemon, {
      sessionId,
      machineId,
      chatroomId,
    });

    expect(result).toMatchObject({ promoted: true, reason: 'success' });
    const tasks = await tasksInRoom(chatroomId);
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => task.content)).toEqual(
      expect.arrayContaining(['already active task', 'queued message'])
    );
  });

  test('daemon ingress promote rejects a machine the room owner does not own', async () => {
    const { sessionId } = await createTestSession('task-promote-daemon-owner');
    const { sessionId: otherSessionId } = await createTestSession('task-promote-daemon-other');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-daemon-owner-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    await seedQueuedMessage(chatroomId, 'queued message', 1);

    await expect(
      t.mutation(api.tasks.promoteNextTaskForDaemon, {
        sessionId: otherSessionId,
        machineId,
        chatroomId,
      })
    ).rejects.toThrow();
    expect(await tasksInRoom(chatroomId)).toHaveLength(0);
  });

  test('manual promote for a custom room with no placement keeps the guarded synchronous path', async () => {
    const { sessionId } = await createTestSession('task-promote-custom');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await seedQueuedMessage(chatroomId, 'custom queued message', 1);

    const promoted = await t.mutation(api.tasks.promoteNextTask, { sessionId, chatroomId });

    expect(promoted).toMatchObject({ promoted: true, reason: 'success' });
    expect(promoted.taskId).toBeTruthy();
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', promoted.taskId!)))?.content).toBe(
      'custom queued message'
    );

    // An active task guards the legacy path from a second promotion.
    await seedQueuedMessage(chatroomId, 'blocked message', 2);
    expect(await t.mutation(api.tasks.promoteNextTask, { sessionId, chatroomId })).toMatchObject({
      promoted: false,
      reason: 'active_task_exists',
      taskId: null,
    });
  });
});
