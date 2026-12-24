/**
 * Direct completion for the Close All Acknowledged action — Integration Tests
 *
 * A direct close writes `completed` with `completedAt` for an acknowledged
 * task, emits no machine command, and keeps the machine mirror projections
 * consistent. Default force-complete routing stays covered by
 * task-complete-action.spec.ts.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
  projectTaskStatus,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

type TestSessionId = Awaited<ReturnType<typeof createTestSession>>['sessionId'];

/** Creates a duo room whose entry-point role (planner) is placed on a machine. */
async function setupPlacedRoom(id: string) {
  const { sessionId } = await createTestSession(`close-ack-${id}`);
  const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
  const machineId = `close-ack-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
  return { sessionId, chatroomId, machineId };
}

/** Projects an acknowledged status for the placed planner role. */
async function acknowledgeForPlanner(
  sessionId: TestSessionId,
  machineId: string,
  taskId: Id<'chatroom_tasks'>
) {
  await projectTaskStatus({
    sessionId,
    machineId,
    taskId,
    status: 'acknowledged',
    assignedTo: 'planner',
  });
}

async function tasksInChatroom(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function readTask(taskId: Id<'chatroom_tasks'>) {
  return await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
}

async function activeHeaders(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_activeTaskHeaders')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function timelineSignals(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_timelineTaskStatusSignals')
      .withIndex('by_chatroom_signalKey', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function queuedMessages(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_messageQueue')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function listCommands(machineId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
      .order('asc')
      .collect()
  );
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

/** Creates a pending task through the user message ingress path. */
async function createUserTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const before = await tasksInChatroom(chatroomId);
  const beforeIds = new Set(before.map((task) => task._id));
  await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Task from user',
    type: 'message',
  });
  const created = (await tasksInChatroom(chatroomId)).find((task) => !beforeIds.has(task._id));
  if (!created) throw new Error('task was not created');
  return created._id;
}

/** Creates a pending task directly, bypassing the message queue. */
async function createPendingTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  createdBy = 'user'
): Promise<Id<'chatroom_tasks'>> {
  const { taskId } = await t.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    content,
    createdBy,
  });
  return taskId;
}

/** Rows present in `after` that were not in `before`, by document id. */
function addedRows<T extends { _id: unknown }>(before: T[], after: T[]): T[] {
  const beforeIds = new Set(before.map((row) => row._id));
  return after.filter((row) => !beforeIds.has(row._id));
}

/** Full task, mirror, signal, and command state for one room and machine. */
async function readState(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string
) {
  const tasks = await tasksInChatroom(chatroomId);
  const headers = await activeHeaders(chatroomId);
  const signals = await timelineSignals(chatroomId);
  const changes = await listTaskChanges(machineId);
  const commands = await listCommands(machineId);
  const head = await t.query(api.daemon.machineActionStream.getHead, {
    sessionId,
    machineId,
  });
  return { tasks, headers, signals, changes, commands, head };
}

describe('direct completion for acknowledged tasks', () => {
  test('placed acknowledged task completes directly with projections and no machine command', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('placed');
    const taskId = await createUserTask(sessionId, chatroomId);
    await expect(
      projectTaskStatus({
        sessionId,
        machineId,
        taskId,
        status: 'acknowledged',
        assignedTo: 'planner',
      })
    ).resolves.toBe('applied');

    // Baseline before the close.
    const commandsBefore = await listCommands(machineId);
    const changesBefore = await listTaskChanges(machineId);
    const signalsBefore = await timelineSignals(chatroomId);
    const headBefore = await t.query(api.daemon.machineActionStream.getHead, {
      sessionId,
      machineId,
    });

    // Sanity: the mirror carries the acknowledged task before the close.
    expect((await activeHeaders(chatroomId)).map((row) => row.taskId)).toContain(taskId);
    expect(
      (await t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })).map(
        (row) => row.taskId
      )
    ).toContain(taskId);

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });
    expect(result).toMatchObject({ success: true, taskId, wasForced: true });

    const task = await readTask(taskId);
    expect(task?.status).toBe('completed');
    expect(typeof task?.completedAt).toBe('number');

    const active = await t.query(api.tasks.listTasks, {
      sessionId,
      chatroomId,
      statusFilter: 'active',
    });
    expect(active.map((row) => row._id)).not.toContain(taskId);

    // No daemon command: no new inbox row, and no task_complete or task_promote row.
    const commandsAfter = await listCommands(machineId);
    expect(commandsAfter.map((row) => row._id)).toEqual(commandsBefore.map((row) => row._id));
    expect(
      commandsAfter.filter(
        (row) => row.command.type === 'task_complete' || row.command.type === 'task_promote'
      )
    ).toEqual([]);

    // Exactly one new stream entry: a legacy_transition task_change delete.
    const headAfter = await t.query(api.daemon.machineActionStream.getHead, {
      sessionId,
      machineId,
    });
    expect(headAfter.seq).toBe(headBefore.seq + 1);

    const newChanges = addedRows(changesBefore, await listTaskChanges(machineId));
    expect(newChanges).toHaveLength(1);
    expect(newChanges[0]).toMatchObject({
      machineId,
      chatroomId,
      taskId,
      role: 'planner',
      op: 'delete',
      task: null,
      origin: 'legacy_transition',
    });
    expect(newChanges[0]?.seq).toBe(headAfter.seq);

    const stream = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: headBefore.seq,
      limit: 100,
    });
    expect(stream.entries).toHaveLength(1);
    expect(stream.entries[0]).toMatchObject({
      seq: headAfter.seq,
      kind: 'task_change',
      chatroomId,
      taskId,
      role: 'planner',
      op: 'delete',
      task: null,
      origin: 'legacy_transition',
    });
    expect(stream.entries.some((entry) => entry.kind === 'agent_command')).toBe(false);

    // The active header is removed and the daemon listActive query excludes the task.
    expect((await activeHeaders(chatroomId)).filter((row) => row.taskId === taskId)).toEqual([]);
    expect(
      (await t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })).map(
        (row) => row.taskId
      )
    ).not.toContain(taskId);

    // One new timeline signal for the completed transition.
    const newSignals = addedRows(signalsBefore, await timelineSignals(chatroomId));
    expect(newSignals).toHaveLength(1);
    expect(newSignals[0]).toMatchObject({
      chatroomId,
      taskId,
      taskStatus: 'completed',
    });
  });

  test('direct completion rejects pending and in_progress tasks and writes nothing', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('status-gate');

    // One acknowledged, one pending, and one in_progress task in the same room.
    const acknowledgedTaskId = await createUserTask(sessionId, chatroomId);
    await acknowledgeForPlanner(sessionId, machineId, acknowledgedTaskId);
    const pendingTaskId = await createPendingTask(sessionId, chatroomId, 'pending task');
    const inProgressTaskId = await createPendingTask(sessionId, chatroomId, 'in progress task');
    await acknowledgeForPlanner(sessionId, machineId, inProgressTaskId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: inProgressTaskId,
      status: 'in_progress',
      assignedTo: 'planner',
    });

    const beforePending = await readState(sessionId, chatroomId, machineId);
    await expect(
      t.mutation(api.tasks.completeTaskById, {
        sessionId,
        taskId: pendingTaskId,
        force: true,
        direct: true,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_TASK_STATUS' } });
    expect(await readState(sessionId, chatroomId, machineId)).toEqual(beforePending);

    const beforeInProgress = await readState(sessionId, chatroomId, machineId);
    await expect(
      t.mutation(api.tasks.completeTaskById, {
        sessionId,
        taskId: inProgressTaskId,
        force: true,
        direct: true,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_TASK_STATUS' } });
    expect(await readState(sessionId, chatroomId, machineId)).toEqual(beforeInProgress);

    // Both rejections left every task unchanged, including the acknowledged one.
    expect((await readTask(acknowledgedTaskId))?.status).toBe('acknowledged');
    expect((await readTask(pendingTaskId))?.status).toBe('pending');
    expect((await readTask(inProgressTaskId))?.status).toBe('in_progress');
    expect(
      (await listCommands(machineId)).filter((row) => row.command.type === 'task_complete')
    ).toEqual([]);
  });

  test('direct completion still requires force and writes nothing without it', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('force-gate');
    const taskId = await createUserTask(sessionId, chatroomId);
    await acknowledgeForPlanner(sessionId, machineId, taskId);

    const before = await readState(sessionId, chatroomId, machineId);
    await expect(
      t.mutation(api.tasks.completeTaskById, { sessionId, taskId, direct: true })
    ).rejects.toThrow(/Use --force to complete an active task/);
    expect(await readState(sessionId, chatroomId, machineId)).toEqual(before);
  });

  test('direct completion of the acknowledged task leaves the other active tasks untouched', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('isolation');
    const acknowledgedTaskId = await createUserTask(sessionId, chatroomId);
    await acknowledgeForPlanner(sessionId, machineId, acknowledgedTaskId);
    const pendingTaskId = await createPendingTask(sessionId, chatroomId, 'pending task');
    const inProgressTaskId = await createPendingTask(sessionId, chatroomId, 'in progress task');
    await acknowledgeForPlanner(sessionId, machineId, inProgressTaskId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: inProgressTaskId,
      status: 'in_progress',
      assignedTo: 'planner',
    });

    const completed = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId: acknowledgedTaskId,
      force: true,
      direct: true,
    });

    expect(completed).toMatchObject({
      success: true,
      taskId: acknowledgedTaskId,
      wasForced: true,
    });
    const acknowledgedTask = await readTask(acknowledgedTaskId);
    expect(acknowledgedTask?.status).toBe('completed');
    expect(typeof acknowledgedTask?.completedAt).toBe('number');
    expect((await readTask(pendingTaskId))?.status).toBe('pending');
    expect((await readTask(pendingTaskId))?.completedAt).toBeUndefined();
    expect((await readTask(inProgressTaskId))?.status).toBe('in_progress');
    expect((await readTask(inProgressTaskId))?.completedAt).toBeUndefined();
    expect(
      (await listCommands(machineId)).filter((row) => row.command.type === 'task_complete')
    ).toEqual([]);
  });

  test('direct completion rejects a completed task with the existing error and writes nothing', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('already-completed');
    const taskId = await createUserTask(sessionId, chatroomId);
    await acknowledgeForPlanner(sessionId, machineId, taskId);
    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });

    const beforeCompleted = await readState(sessionId, chatroomId, machineId);
    await expect(
      t.mutation(api.tasks.completeTaskById, {
        sessionId,
        taskId,
        force: true,
        direct: true,
      })
    ).rejects.toThrow(/Cannot complete task with status: completed/);
    expect(await readState(sessionId, chatroomId, machineId)).toEqual(beforeCompleted);
  });

  test('omitting direct keeps daemon routing for an acknowledged placed task', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('default-route');
    const taskId = await createUserTask(sessionId, chatroomId);
    await acknowledgeForPlanner(sessionId, machineId, taskId);
    const commandsBefore = await listCommands(machineId);

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
    });

    expect(result).toMatchObject({ success: true, taskId, wasForced: true });
    expect((await readTask(taskId))?.status).toBe('acknowledged');
    const addedCommands = addedRows(commandsBefore, await listCommands(machineId));
    expect(addedCommands).toHaveLength(1);
    expect(addedCommands[0]).toMatchObject({
      machineId,
      command: {
        type: 'task_complete',
        chatroomId,
        role: 'planner',
        taskId,
      },
    });
  });

  test('one failed direct close does not block the other acknowledged task', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('batch');
    const firstTaskId = await createUserTask(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: firstTaskId,
      status: 'acknowledged',
      assignedTo: 'planner',
    });
    const secondTaskId = await createPendingTask(sessionId, chatroomId, 'second acknowledged task');
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId: secondTaskId,
      status: 'acknowledged',
      assignedTo: 'planner',
    });

    // Another client already completed the first task.
    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId: firstTaskId,
      force: true,
      direct: true,
    });
    const commandsBefore = await listCommands(machineId);

    const results = await Promise.allSettled([
      t.mutation(api.tasks.completeTaskById, {
        sessionId,
        taskId: firstTaskId,
        force: true,
        direct: true,
      }),
      t.mutation(api.tasks.completeTaskById, {
        sessionId,
        taskId: secondTaskId,
        force: true,
        direct: true,
      }),
    ]);

    expect(results[0]?.status).toBe('rejected');
    if (results[0]?.status === 'rejected') {
      expect(String(results[0].reason)).toContain('Cannot complete task with status: completed');
    }
    expect(results[1]?.status).toBe('fulfilled');

    const second = await readTask(secondTaskId);
    expect(second?.status).toBe('completed');
    expect(typeof second?.completedAt).toBe('number');

    const commandsAfter = await listCommands(machineId);
    expect(commandsAfter.map((row) => row._id)).toEqual(commandsBefore.map((row) => row._id));
    expect(commandsAfter.filter((row) => row.command.type === 'task_complete')).toEqual([]);
  });

  test('direct close does not promote queued work in a placed room', async () => {
    const { sessionId, chatroomId, machineId } = await setupPlacedRoom('no-promote');
    const taskId = await createUserTask(sessionId, chatroomId);
    await projectTaskStatus({
      sessionId,
      machineId,
      taskId,
      status: 'acknowledged',
      assignedTo: 'planner',
    });
    await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'queued after close',
    });
    const tasksBefore = await tasksInChatroom(chatroomId);
    const commandsBefore = await listCommands(machineId);

    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });

    expect((await readTask(taskId))?.status).toBe('completed');
    // The queued message stays queued and no pending task appears.
    expect((await queuedMessages(chatroomId)).map((row) => row.content)).toEqual([
      'queued after close',
    ]);
    const tasksAfter = await tasksInChatroom(chatroomId);
    expect(tasksAfter).toHaveLength(tasksBefore.length);
    expect(tasksAfter.filter((row) => row.status === 'pending')).toEqual([]);

    const commandsAfter = await listCommands(machineId);
    expect(commandsAfter.map((row) => row._id)).toEqual(commandsBefore.map((row) => row._id));
    expect(
      commandsAfter.filter(
        (row) => row.command.type === 'task_complete' || row.command.type === 'task_promote'
      )
    ).toEqual([]);

    expect(await t.query(api.tasks.checkQueueHealth, { sessionId, chatroomId })).toMatchObject({
      hasActiveTask: false,
      needsPromotion: true,
    });

    // The existing manual recovery still requests promotion from the daemon.
    expect(await t.mutation(api.tasks.promoteNextTask, { sessionId, chatroomId })).toMatchObject({
      promoted: false,
      reason: 'promotion_requested',
      taskId: null,
    });
  });

  test('direct close keeps unplaced-room promotion for a user-origin acknowledged task', async () => {
    const { sessionId } = await createTestSession('close-ack-unplaced-user');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'user-origin acknowledged task',
      createdBy: 'user',
    });
    await t.mutation(api.tasks.claimTask, { sessionId, chatroomId, role: 'planner', taskId });
    await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'queued message after close',
    });
    expect((await readTask(taskId))?.status).toBe('acknowledged');

    const result = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });
    expect(result).toMatchObject({ success: true, taskId, wasForced: true });

    const tasks = await tasksInChatroom(chatroomId);
    expect(tasks.find((row) => row._id === taskId)).toMatchObject({ status: 'completed' });
    const pending = tasks.filter((row) => row.status === 'pending');
    expect(pending.map((row) => row.content)).toEqual(['queued message after close']);
    expect(await queuedMessages(chatroomId)).toHaveLength(0);

    // No machine placement exists, so no command row names this room.
    const commands = await t.run((ctx) => ctx.db.query('chatroom_machineCommandInbox').collect());
    expect(
      commands.filter((row) => 'chatroomId' in row.command && row.command.chatroomId === chatroomId)
    ).toEqual([]);
  });

  test('direct close does not promote for an agent-origin acknowledged task in an unplaced room', async () => {
    const { sessionId } = await createTestSession('close-ack-unplaced-agent');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'agent-origin acknowledged task',
      createdBy: 'planner',
    });
    await t.mutation(api.tasks.claimTask, { sessionId, chatroomId, role: 'planner', taskId });
    await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'queued message stays',
    });
    expect((await readTask(taskId))?.status).toBe('acknowledged');

    await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId,
      force: true,
      direct: true,
    });

    expect((await readTask(taskId))?.status).toBe('completed');
    expect((await tasksInChatroom(chatroomId)).filter((row) => row.status === 'pending')).toEqual(
      []
    );
    expect((await queuedMessages(chatroomId)).map((row) => row.content)).toEqual([
      'queued message stays',
    ]);
  });
});
