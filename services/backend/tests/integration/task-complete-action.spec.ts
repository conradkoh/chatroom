/**
 * Force-complete routing — Integration Tests
 *
 * A force-complete for a role with a machine placement and an online machine
 * appends one `task_complete` action to the machine action stream and writes
 * no task status. A placed role whose machine is offline or has no status row
 * completes directly and emits a `task_change` delete. The custom-role path
 * with no placement still completes directly.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

async function createEntryPointTask(
  sessionId: Awaited<ReturnType<typeof createTestSession>>['sessionId'],
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const before = await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
  const beforeIds = new Set(before.map((task) => task._id));
  await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Task from user',
    type: 'message',
  });
  const after = await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
  const created = after.find((task) => !beforeIds.has(task._id));
  if (!created) throw new Error('task was not created');
  return created._id;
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

async function taskChanges(machineId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineTaskChanges')
      .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
      .order('asc')
      .collect()
  );
}

describe('task_complete action routing', () => {
  test('force-complete for a placed role appends one task_complete action and writes no status', async () => {
    const { sessionId } = await createTestSession('task-complete-placed');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-complete-placed-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });

    expect(result).toMatchObject({ success: true, taskId, wasForced: true });
    // The daemon owns completion: the row keeps its status until the projection.
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.status).toBe('pending');

    const commands = (await taskCommands(machineId)).filter(
      (row) => row.command.type === 'task_complete'
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      machineId,
      status: 'pending',
      command: {
        type: 'task_complete',
        chatroomId,
        role: 'planner',
        taskId,
      },
    });
    expect(typeof commands[0]?.seq).toBe('number');

    const afterSeq = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 100,
    });
    const entry = afterSeq.entries.find(
      (row) => row.kind === 'agent_command' && row.command.type === 'task_complete'
    );
    expect(entry).toMatchObject({
      seq: commands[0]?.seq,
      kind: 'agent_command',
      command: { type: 'task_complete', chatroomId, role: 'planner', taskId },
    });
  });

  test('force-complete for a placed role with an offline machine completes directly', async () => {
    const { sessionId } = await createTestSession('task-complete-offline');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-complete-offline-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });

    expect(result).toMatchObject({ success: true, taskId, wasForced: true });
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.status).toBe('completed');
    expect(
      (await taskCommands(machineId)).filter((row) => row.command.type === 'task_complete')
    ).toEqual([]);
    const deleteEntry = (await taskChanges(machineId))
      .filter((row) => row.taskId === taskId)
      .at(-1);
    expect(deleteEntry).toMatchObject({ op: 'delete', origin: 'legacy_transition', task: null });
  });

  test('force-complete for a placed role with no machine status row completes directly', async () => {
    const { sessionId } = await createTestSession('task-complete-no-status');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const machineId = 'task-complete-no-status-machine';
    // Same register args as registerMachineWithDaemon, without markDaemonOnline.
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: { 'opencode-sdk': [TEST_MODEL_OPENCODE] },
    });
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });

    expect(result).toMatchObject({ success: true, taskId, wasForced: true });
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.status).toBe('completed');
  });

  test('force-complete for a custom role with no placement still completes directly', async () => {
    const { sessionId } = await createTestSession('task-complete-custom');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });

    expect(result).toMatchObject({ success: true, taskId, wasForced: true });
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.status).toBe('completed');
  });
});
