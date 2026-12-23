/**
 * Daemon shutdown task release integration tests.
 *
 * When a daemon shuts down, every non-pending task its roles hold must move
 * back to `pending` so the next daemon boot re-delivers them — no agent on the
 * machine can be processing anything after the daemon exits.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createTestSession,
  projectTaskStatus,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

async function createAssignedTask(
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  assignedTo: string
): Promise<Id<'chatroom_tasks'>> {
  const { taskId } = await t.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    content,
    createdBy: 'user',
  });
  await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo }));
  return taskId;
}

describe('releaseMachineTasks (daemon shutdown)', () => {
  test('records redelivery exhausted delivery failures', async () => {
    const { sessionId } = await createTestSession('record-delivery-failure-redelivery');
    const machineId = 'machine-delivery-failure-redelivery';
    await registerMachineWithDaemon(sessionId, machineId);
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
    const taskId = await createAssignedTask(
      sessionId,
      chatroomId,
      'Redelivery exhausted task',
      'builder'
    );

    const result = await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'redelivery_exhausted',
    });

    expect(result.recorded).toBe(true);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.deliveryFailure?.reason).toBe('redelivery_exhausted');
  });

  test('releases acknowledged and in_progress tasks to pending, leaves pending untouched', async () => {
    const { sessionId } = await createTestSession('release-shutdown-1');
    const machineId = 'machine-release-1';
    await registerMachineWithDaemon(sessionId, machineId);
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');

    const acknowledgedTaskId = await createAssignedTask(
      sessionId,
      chatroomId,
      'Acknowledged task',
      'builder'
    );
    const inProgressTaskId = await createAssignedTask(
      sessionId,
      chatroomId,
      'In-progress task',
      'builder'
    );
    const pendingTaskId = await createAssignedTask(
      sessionId,
      chatroomId,
      'Pending task',
      'builder'
    );

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: acknowledgedTaskId,
      status: 'acknowledged',
      assignedTo: 'builder',
    });
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: inProgressTaskId,
      status: 'acknowledged',
      assignedTo: 'builder',
    });
    // Mark in_progress the same way the daemon projects a local start.
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: inProgressTaskId,
      status: 'in_progress',
      assignedTo: 'builder',
    });

    const released = await t.mutation(api.daemon.taskStatus.releaseMachineTasks, {
      sessionId,
      machineId,
    });
    expect(released).toBe(2);

    const statusOf = async (taskId: Id<'chatroom_tasks'>) =>
      (await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.status;
    expect(await statusOf(acknowledgedTaskId)).toBe('pending');
    expect(await statusOf(inProgressTaskId)).toBe('pending');
    expect(await statusOf(pendingTaskId)).toBe('pending');
  });

  test('only releases tasks assigned to roles launched on this machine', async () => {
    const { sessionId } = await createTestSession('release-shutdown-2');
    const machineId = 'machine-release-2';
    await registerMachineWithDaemon(sessionId, machineId);
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');

    // Task assigned to another role on the same chatroom must be untouched.
    const otherRoleTaskId = await createAssignedTask(
      sessionId,
      chatroomId,
      'Planner task',
      'planner'
    );
    await t.mutation(api.tasks.claimTask, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId: otherRoleTaskId,
    });

    const released = await t.mutation(api.daemon.taskStatus.releaseMachineTasks, {
      sessionId,
      machineId,
    });
    expect(released).toBe(0);

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', otherRoleTaskId));
    expect(task?.status).toBe('acknowledged');
  });

  test('does not release tasks when a legacy launch request has no placement', async () => {
    const { sessionId } = await createTestSession('release-shutdown-legacy');
    const machineId = 'machine-release-legacy';
    await registerMachineWithDaemon(sessionId, machineId);
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
    // Drop the placement: the legacy launch request no longer routes the role.
    await t.run(async (ctx) => {
      for (const row of await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect())
        await ctx.db.delete('chatroom_agentRolePlacements', row._id);
    });
    const taskId = await createAssignedTask(sessionId, chatroomId, 'Legacy task', 'builder');
    await t.mutation(api.tasks.claimTask, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId,
    });

    const released = await t.mutation(api.daemon.taskStatus.releaseMachineTasks, {
      sessionId,
      machineId,
    });
    expect(released).toBe(0);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('acknowledged');
  });

  test('does not release tasks when the placement routes the role to another machine', async () => {
    const { sessionId } = await createTestSession('release-shutdown-placement-other');
    const machineId = 'machine-release-placement-1';
    const otherMachineId = 'machine-release-placement-2';
    await registerMachineWithDaemon(sessionId, machineId);
    await registerMachineWithDaemon(sessionId, otherMachineId);
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
    // The placement routes the role to the other machine. The legacy launch
    // request on this machine must not release its tasks.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'builder'))
        .first();
      if (!row) throw new Error('placement missing');
      await ctx.db.patch('chatroom_agentRolePlacements', row._id, { machineId: otherMachineId });
    });
    const taskId = await createAssignedTask(sessionId, chatroomId, 'Other machine task', 'builder');
    await projectTaskStatus({
      sessionId,
      machineId: otherMachineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'builder',
    });

    const released = await t.mutation(api.daemon.taskStatus.releaseMachineTasks, {
      sessionId,
      machineId,
    });
    expect(released).toBe(0);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('acknowledged');
  });

  test('rejects callers that do not own the machine', async () => {
    const { sessionId } = await createTestSession('release-shutdown-3');
    await expect(
      t.mutation(api.daemon.taskStatus.releaseMachineTasks, {
        sessionId,
        machineId: 'machine-not-owned',
      })
    ).rejects.toThrow();
  });
});
