/**
 * Task change ingress on the machine action stream.
 *
 * Task creates, legacy status transitions, deletions, and reassignments append
 * ordered `task_change` rows at the shared per-machine `seq`. A reassignment
 * writes a delete to the old machine and an upsert to the new machine, and a
 * daemon that was offline replays every change in `seq` order on reconnect.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createPlannerBuilderDuoChatroom,
  createTestSession,
  projectTaskStatus,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

type TestSessionId = Awaited<ReturnType<typeof createTestSession>>['sessionId'];

/** Creates a duo room with the entry-point role placement on a registered machine. */
async function seed(id: string) {
  const { sessionId } = await createTestSession(`task-change-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `task-change-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
  return { sessionId, chatroomId, machineId };
}

async function listTaskChanges(machineId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineTaskChanges')
      .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
      .order('asc')
      .collect()
  );
}

async function taskIdsInChatroom(
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>[]> {
  const tasks = await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
  return tasks.map((task) => task._id);
}

/** Creates a pending task routed to the room entry point through the user ingress path. */
async function createEntryPointTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const before = await taskIdsInChatroom(chatroomId);
  await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Task from user',
    type: 'message',
  });
  const createdId = (await taskIdsInChatroom(chatroomId)).find((id) => !before.includes(id));
  if (!createdId) throw new Error('task was not created');
  return createdId;
}

/** Creates a pending task assigned to a target role through the handoff ingress path. */
async function createHandoffTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>,
  fromRole: string,
  toRole: string
): Promise<Id<'chatroom_tasks'>> {
  const before = await taskIdsInChatroom(chatroomId);
  await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: fromRole,
    targetRole: toRole,
    content: `Task for ${toRole}`,
    type: 'handoff',
  });
  const createdId = (await taskIdsInChatroom(chatroomId)).find((id) => !before.includes(id));
  if (!createdId) throw new Error('task was not created');
  return createdId;
}

async function listAfterSeq(sessionId: TestSessionId, machineId: string, afterSeq = 0) {
  return await t.query(api.daemon.machineActionStream.listAfterSeq, {
    sessionId,
    machineId,
    afterSeq,
    limit: 100,
  });
}

describe('machine task change stream', () => {
  test('a created task emits one routable upsert with the assigned-task row view and shared seq', async () => {
    const { sessionId, chatroomId, machineId } = await seed('create');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const rows = await listTaskChanges(machineId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      machineId,
      chatroomId,
      taskId,
      role: 'planner',
      op: 'upsert',
      origin: 'ingress',
      task: {
        taskId,
        chatroomId,
        status: 'pending',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId },
      },
    });
    expect(rows[0]?.task).not.toHaveProperty('content');

    const page = await listAfterSeq(sessionId, machineId);
    const taskChange = page.entries.find((entry) => entry.kind === 'task_change');
    expect(taskChange).toMatchObject({
      seq: rows[0]?.seq,
      kind: 'task_change',
      taskId,
      role: 'planner',
      op: 'upsert',
      origin: 'ingress',
      task: { taskId, status: 'pending' },
    });
  });

  test('task transitions emit ordered upserts and a delete on completion', async () => {
    const { sessionId, chatroomId, machineId } = await seed('transition');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'planner',
    });
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'in_progress',
      assignedTo: 'planner',
    });
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'completed',
      assignedTo: 'planner',
    });

    const rows = await listTaskChanges(machineId);
    expect(rows.map((row) => [row.op, row.origin, row.task?.status ?? null])).toEqual([
      ['upsert', 'ingress', 'pending'],
      ['upsert', 'daemon_projection', 'acknowledged'],
      ['upsert', 'daemon_projection', 'in_progress'],
      ['delete', 'daemon_projection', null],
    ]);
    const seqs = rows.map((row) => row.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  test('deleting a task writes a delete entry with a null task view', async () => {
    const { sessionId, chatroomId, machineId } = await seed('delete');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
    });

    const rows = await listTaskChanges(machineId);
    const last = rows.at(-1);
    expect(last).toMatchObject({
      chatroomId,
      taskId,
      role: 'planner',
      op: 'delete',
      task: null,
      origin: 'ingress',
    });
  });

  test('a reassignment projection writes a delete to the old machine and an upsert to the new machine', async () => {
    const { sessionId } = await createTestSession('task-change-reassign');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const oldMachineId = 'task-change-reassign-old-machine';
    const newMachineId = 'task-change-reassign-new-machine';
    await registerMachineWithDaemon(sessionId, oldMachineId);
    await registerMachineWithDaemon(sessionId, newMachineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, oldMachineId, 'builder');
    await setupRemoteAgentConfig(sessionId, chatroomId, newMachineId, 'planner');

    const taskId = await createHandoffTask(sessionId, chatroomId, 'planner', 'builder');
    await projectTaskStatus({
      sessionId,
      machineId: oldMachineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'builder',
    });

    // The daemon that owns builder reassigns the task to the new entry point.
    await expect(
      projectTaskStatus({
        sessionId,
        machineId: oldMachineId,
        taskId,
        status: 'pending',
        assignedTo: 'planner',
      })
    ).resolves.toBe('applied');

    const oldMachineRows = await listTaskChanges(oldMachineId);
    expect(oldMachineRows.at(-1)).toMatchObject({
      machineId: oldMachineId,
      taskId,
      role: 'builder',
      op: 'delete',
      task: null,
      origin: 'daemon_projection',
    });

    const newMachineRows = await listTaskChanges(newMachineId);
    expect(newMachineRows.at(-1)).toMatchObject({
      machineId: newMachineId,
      taskId,
      role: 'planner',
      op: 'upsert',
      origin: 'daemon_projection',
      task: {
        taskId,
        status: 'pending',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: newMachineId },
      },
    });
  });

  test('reconnect replays offline task changes in shared seq order across kinds', async () => {
    const { sessionId, chatroomId, machineId } = await seed('offline');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'planner',
    });
    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
    });

    // No daemon acknowledged anything: the cursor is zero, so reconnect reads
    // every entry, including the configuration writes from setup.
    const fromZero = await listAfterSeq(sessionId, machineId, 0);
    const seqs = fromZero.entries.map((entry) => entry.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);

    const taskChanges = fromZero.entries.filter((entry) => entry.kind === 'task_change');
    expect(
      taskChanges.map((entry) => [entry.op, entry.origin, entry.task?.status ?? null])
    ).toEqual([
      ['upsert', 'ingress', 'pending'],
      ['upsert', 'daemon_projection', 'acknowledged'],
      ['delete', 'ingress', null],
    ]);

    // After the cursor advances past the applied entries, nothing is replayed.
    const head = await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId });
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      streamId: head.streamId,
      appliedSeq: head.seq,
    });
    const afterCursor = await listAfterSeq(sessionId, machineId, head.seq);
    expect(afterCursor.entries).toEqual([]);
  });

  test('a task assigned to a role without a placement writes no machine change', async () => {
    const { sessionId } = await createTestSession('task-change-custom');
    const chatroomId = await createDuoTeamChatroom(sessionId);

    await createEntryPointTask(sessionId, chatroomId);

    const rows = await t.run(async (ctx) =>
      (await ctx.db.query('chatroom_machineTaskChanges').collect()).filter(
        (row) => row.chatroomId === chatroomId
      )
    );
    expect(rows).toEqual([]);
  });
});
