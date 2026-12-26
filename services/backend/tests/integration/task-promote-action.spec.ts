/**
 * Queue promotion — Integration Tests
 *
 * The daemon owns promotion for a placed room: the webapp
 * `promoteNextTask` mutation routes a placed room through the action stream
 * (`task_promote`), and the daemon-callable ingress mutation calls the shared
 * guarded usecase. An unplaced (custom) room keeps the guarded synchronous
 * path and runs the backend automatic triggers.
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

  test('daemon ingress promote returns active_task_exists when the room holds an active task on another machine', async () => {
    const { sessionId } = await createTestSession('task-promote-daemon-other-machine');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-daemon-other-machine-a';
    const otherMachineId = 'task-promote-daemon-other-machine-b';
    await registerMachineWithDaemon(sessionId, machineId);
    await registerMachineWithDaemon(sessionId, otherMachineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    await setupRemoteAgentConfig(sessionId, chatroomId, otherMachineId, 'builder');
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'active task on another machine',
        status: 'pending',
        assignedTo: 'builder',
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

    expect(result).toEqual({ promoted: false, reason: 'active_task_exists', taskId: null });
    expect(await tasksInRoom(chatroomId)).toHaveLength(1);
    expect(
      (await t.query(api.messages.listQueued, { sessionId, chatroomId })).map((row) => row.content)
    ).toEqual(['queued message']);
  });

  test('two daemon promote calls with two queued messages create one pending task and leave the second queued', async () => {
    const { sessionId } = await createTestSession('task-promote-daemon-serialized');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-daemon-serialized-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    await seedQueuedMessage(chatroomId, 'second in order', 2);
    await seedQueuedMessage(chatroomId, 'oldest queued message', 1);

    const first = await t.mutation(api.tasks.promoteNextTaskForDaemon, {
      sessionId,
      machineId,
      chatroomId,
    });
    expect(first).toMatchObject({ promoted: true, reason: 'success' });

    const second = await t.mutation(api.tasks.promoteNextTaskForDaemon, {
      sessionId,
      machineId,
      chatroomId,
    });
    expect(second).toEqual({ promoted: false, reason: 'active_task_exists', taskId: null });

    const tasks = await tasksInRoom(chatroomId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: 'pending', content: 'oldest queued message' });
    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((row) => row.content)).toEqual(['second in order']);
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

    // An active task guards the shared unplaced path from a second promotion.
    await seedQueuedMessage(chatroomId, 'blocked message', 2);
    expect(await t.mutation(api.tasks.promoteNextTask, { sessionId, chatroomId })).toMatchObject({
      promoted: false,
      reason: 'active_task_exists',
      taskId: null,
    });
  });

  test('an unplaced room promotes on entry-point join when no active task exists', async () => {
    const { sessionId } = await createTestSession('task-promote-unplaced-join');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await seedQueuedMessage(chatroomId, 'queued for custom room', 1);
    await seedQueuedMessage(chatroomId, 'later message', 2);

    // A non-entry-point join does not promote.
    await t.mutation(api.participants.join, { sessionId, chatroomId, role: 'builder' });
    expect(await tasksInRoom(chatroomId)).toHaveLength(0);
    expect(
      (await t.query(api.messages.listQueued, { sessionId, chatroomId })).map((row) => row.content)
    ).toEqual(['queued for custom room', 'later message']);

    await t.mutation(api.participants.join, { sessionId, chatroomId, role: 'planner' });

    const tasks = await tasksInRoom(chatroomId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: 'pending', content: 'queued for custom room' });
    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((row) => row.content)).toEqual(['later message']);
  });

  test('an unplaced room promotes on custom completion of a user-origin task', async () => {
    const { sessionId } = await createTestSession('task-promote-unplaced-complete');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'user-origin active task',
      createdBy: 'user',
    });
    await seedQueuedMessage(chatroomId, 'queued after completion', 1);

    await t.mutation(api.tasks.completeTaskById, { sessionId, taskId, force: true });

    const pending = (await tasksInRoom(chatroomId)).filter((task) => task.status === 'pending');
    expect(pending.map((task) => task.content)).toEqual(['queued after completion']);
    expect(await t.query(api.messages.listQueued, { sessionId, chatroomId })).toHaveLength(0);
  });

  test('an unplaced room promotes on deleting an active task', async () => {
    const { sessionId } = await createTestSession('task-promote-unplaced-delete');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'active task to delete',
      createdBy: 'user',
    });
    await seedQueuedMessage(chatroomId, 'queued after delete', 1);

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
    });

    const pending = (await tasksInRoom(chatroomId)).filter((task) => task.status === 'pending');
    expect(pending.map((task) => task.content)).toEqual(['queued after delete']);
  });

  test('an unplaced room stays blocked while another active task exists', async () => {
    const { sessionId } = await createTestSession('task-promote-unplaced-blocked');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'active task',
        status: 'pending',
        assignedTo: 'planner',
        queuePosition: 0,
        createdAt: now,
        updatedAt: now,
      });
    });
    await seedQueuedMessage(chatroomId, 'must stay queued', 1);

    await t.mutation(api.participants.join, { sessionId, chatroomId, role: 'planner' });

    expect(
      (await tasksInRoom(chatroomId)).filter((task) => task.status === 'pending')
    ).toHaveLength(1);
    expect(
      (await t.query(api.messages.listQueued, { sessionId, chatroomId })).map((row) => row.content)
    ).toEqual(['must stay queued']);
  });

  test('a placed room triggers no backend automatic promotion on join, custom completion, or delete', async () => {
    const { sessionId } = await createTestSession('task-promote-placed-triggers');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-promote-placed-triggers-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    await seedQueuedMessage(chatroomId, 'queued for placed room', 1);

    // Entry-point join.
    await t.mutation(api.participants.join, { sessionId, chatroomId, role: 'planner' });

    // Custom-path terminal transition for a task on an unplaced role.
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'builder task',
      createdBy: 'user',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
    await t.mutation(api.tasks.completeTaskById, { sessionId, taskId, force: true });

    // Ingress delete of an active task.
    const { taskId: deleteTaskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'task to delete',
      createdBy: 'user',
    });
    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId: deleteTaskId,
    });

    const pending = (await tasksInRoom(chatroomId)).filter((task) => task.status === 'pending');
    expect(pending).toHaveLength(0);
    expect(
      (await t.query(api.messages.listQueued, { sessionId, chatroomId })).map((row) => row.content)
    ).toEqual(['queued for placed room']);
  });
});
