/**
 * PR 6 daemon task projection: single task status writer and daemon-owned claim.
 *
 * A daemon projection fact is the single writer of a task's status and its
 * derived read models (`chatroom_tasks`, the active header, counts, timeline
 * signals, and the source message link). Apply is monotonic and idempotent by
 * `(journalId, sequence)`. `claimTask` stays only for the custom role path.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import type { TaskProjectionFact } from '../../src/domain/entities/task-projection';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

type TestSessionId = Awaited<ReturnType<typeof createTestSession>>['sessionId'];

// Later than any ingress write in the test, so the projected revision is the newest.
const TASK_TIME = Date.now() + 60_000;

async function seed(tag: string) {
  const { sessionId } = await createTestSession(`task-projection-${tag}`);
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  const machineId = `task-projection-${tag}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
  return { sessionId, chatroomId, machineId };
}

/** Creates a pending entry-point task through the user message ingress path. */
async function createEntryPointTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const before = await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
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
  const created = after.find((task) => !before.some((row) => row._id === task._id));
  if (!created) throw new Error('task was not created');
  return created._id;
}

function claimFact(
  machineId: string,
  taskId: Id<'chatroom_tasks'>,
  overrides: Partial<TaskProjectionFact> = {}
): TaskProjectionFact {
  return {
    machineId,
    taskId,
    status: 'acknowledged',
    occurredAt: TASK_TIME + 10,
    order: { journalId: 'journal-a', sequence: 1 },
    assignedTo: 'builder',
    ...overrides,
  };
}

async function applyFacts(
  sessionId: TestSessionId,
  machineId: string,
  facts: TaskProjectionFact[]
) {
  return await t.mutation(api.daemon.taskProjection.apply, {
    sessionId,
    machineId,
    facts,
  });
}

/** Acknowledges then completes a task through the public projection mutation. */
async function completeTaskByProjection(
  sessionId: TestSessionId,
  machineId: string,
  taskId: Id<'chatroom_tasks'>
) {
  return await applyFacts(sessionId, machineId, [
    claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: 1 } }),
    claimFact(machineId, taskId, {
      status: 'completed',
      occurredAt: TASK_TIME + 20,
      completedAt: TASK_TIME + 20,
      order: { journalId: 'journal-a', sequence: 2 },
    }),
  ]);
}

/** Everything a guarded terminal projection fact must leave unchanged. */
async function readTaskProjectionSnapshot(
  taskId: Id<'chatroom_tasks'>,
  chatroomId: Id<'chatroom_rooms'>
) {
  return await t.run(async (ctx) => {
    const task = await ctx.db.get('chatroom_tasks', taskId);
    const header = await ctx.db
      .query('chatroom_activeTaskHeaders')
      .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
      .first();
    const counts = await ctx.db
      .query('chatroom_taskCounts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first();
    const signals = await ctx.db
      .query('chatroom_timelineTaskStatusSignals')
      .withIndex('by_chatroom_signalKey', (q) => q.eq('chatroomId', chatroomId))
      .collect();
    const changes = await ctx.db
      .query('chatroom_machineTaskChanges')
      .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
      .collect();
    const message =
      task?.sourceMessageId === undefined
        ? null
        : await ctx.db.get('chatroom_messages', task.sourceMessageId);
    return {
      task,
      header,
      counts,
      signals: signals.filter((row) => row.taskId === taskId),
      changes,
      message,
    };
  });
}

describe('daemon task projection apply', () => {
  test('a claim fact writes the task status, active header, counts, signal, and message link', async () => {
    const { sessionId, chatroomId, machineId } = await seed('claim');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    const taskBefore = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    if (!taskBefore?.sourceMessageId) throw new Error('task has no source message');

    const result = await applyFacts(sessionId, machineId, [claimFact(machineId, taskId)]);

    expect(result.results).toEqual(['applied']);

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({
      status: 'acknowledged',
      assignedTo: 'builder',
      updatedAt: TASK_TIME + 10,
      acknowledgedAt: TASK_TIME + 10,
      projectionOrder: { journalId: 'journal-a', sequence: 1 },
    });

    const header = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTaskHeaders')
        .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
        .first()
    );
    expect(header).toMatchObject({ status: 'acknowledged', assignedTo: 'builder' });

    // The webapp list query reflects the projected status.
    const listed = await t.query(api.tasks.listTasks, {
      sessionId,
      chatroomId,
      statusFilter: 'active',
    });
    expect(listed.find((row) => row._id === taskId)).toMatchObject({ status: 'acknowledged' });

    const counts = await t.run((ctx) =>
      ctx.db
        .query('chatroom_taskCounts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(counts).toMatchObject({ pending: 0, acknowledged: 1, inProgress: 0 });

    const signals = await t.run((ctx) =>
      ctx.db
        .query('chatroom_timelineTaskStatusSignals')
        .withIndex('by_chatroom_signalKey', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    const taskSignals = signals
      .filter((row) => row.taskId === taskId)
      .sort((a, b) => a.taskUpdatedAt - b.taskUpdatedAt);
    expect(taskSignals.at(-1)).toMatchObject({ taskStatus: 'acknowledged' });

    const message = await t.run((ctx) =>
      ctx.db.get('chatroom_messages', taskBefore.sourceMessageId!)
    );
    expect(message?.acknowledgedAt).toBe(TASK_TIME + 10);

    const changes = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineTaskChanges')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
        .order('desc')
        .collect()
    );
    expect(changes[0]).toMatchObject({
      taskId,
      op: 'upsert',
      origin: 'daemon_projection',
      task: { status: 'acknowledged' },
    });
  });

  test('a duplicate fact is ignored without a second write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('duplicate');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    const fact = claimFact(machineId, taskId);

    await applyFacts(sessionId, machineId, [fact]);
    const result = await applyFacts(sessionId, machineId, [fact]);

    expect(result.results).toEqual(['duplicate']);
    const changes = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineTaskChanges')
        .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
        .collect()
    );
    // One ingress create and one projection write; no duplicate projection entry.
    expect(changes.filter((row) => row.origin === 'daemon_projection')).toHaveLength(1);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.projectionOrder).toEqual({ journalId: 'journal-a', sequence: 1 });
  });

  test('a stale sequence in the same journal is rejected', async () => {
    const { sessionId, chatroomId, machineId } = await seed('stale');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: 5 } }),
    ]);
    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'in_progress',
        startedAt: TASK_TIME + 20,
        occurredAt: TASK_TIME + 20,
        order: { journalId: 'journal-a', sequence: 4 },
      }),
    ]);

    expect(result.results).toEqual(['stale']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({
      status: 'acknowledged',
      projectionOrder: { journalId: 'journal-a', sequence: 5 },
    });
  });

  test('a new journal is accepted as a new generation', async () => {
    const { sessionId, chatroomId, machineId } = await seed('generation');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: 9 } }),
    ]);
    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'in_progress',
        startedAt: TASK_TIME + 20,
        occurredAt: TASK_TIME + 20,
        order: { journalId: 'journal-b', sequence: 1 },
      }),
    ]);

    expect(result.results).toEqual(['applied']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({
      status: 'in_progress',
      projectionOrder: { journalId: 'journal-b', sequence: 1 },
    });
  });

  test('a fact from a machine that does not own the placement is rejected', async () => {
    const { sessionId, chatroomId } = await seed('foreign');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    const otherMachineId = 'task-projection-foreign-other-machine';
    await registerMachineWithDaemon(sessionId, otherMachineId);

    const result = await applyFacts(sessionId, otherMachineId, [claimFact(otherMachineId, taskId)]);

    expect(result.results).toEqual(['rejected']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({ status: 'pending' });
    expect(task?.projectionOrder).toBeUndefined();
    // The authorized machine still has no placement write from the rejected call.
    const changes = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineTaskChanges')
        .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
        .collect()
    );
    expect(changes.filter((row) => row.origin === 'daemon_projection')).toHaveLength(0);
  });

  test('a machine owning the task current role may reassign it to an unplaced role', async () => {
    const { sessionId, chatroomId, machineId } = await seed('reassign-unplaced');
    const taskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'builder task',
        status: 'in_progress',
        assignedTo: 'builder',
        queuePosition: 0,
        createdAt: now,
        updatedAt: now,
      });
    });

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'pending',
        assignedTo: 'planner',
        order: { journalId: 'journal-a', sequence: 1 },
      }),
    ]);

    expect(result.results).toEqual(['applied']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({ status: 'pending', assignedTo: 'planner' });
  });

  test('a pending release projection clears the attempt timestamps and keeps assignedTo', async () => {
    const { sessionId, chatroomId, machineId } = await seed('pending-release');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: 1 } }),
      claimFact(machineId, taskId, {
        status: 'in_progress',
        occurredAt: TASK_TIME + 20,
        startedAt: TASK_TIME + 20,
        order: { journalId: 'journal-a', sequence: 2 },
      }),
    ]);
    const beforeRelease = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(beforeRelease).toMatchObject({
      status: 'in_progress',
      acknowledgedAt: TASK_TIME + 10,
      startedAt: TASK_TIME + 20,
    });

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'pending',
        occurredAt: TASK_TIME + 30,
        order: { journalId: 'journal-a', sequence: 3 },
      }),
    ]);

    expect(result.results).toEqual(['applied']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: TASK_TIME + 30,
      projectionOrder: { journalId: 'journal-a', sequence: 3 },
    });
    // The attempt timestamps are cleared by the pending projection.
    expect(task?.acknowledgedAt).toBeUndefined();
    expect(task?.startedAt).toBeUndefined();
    const listed = await t.query(api.tasks.listTasks, {
      sessionId,
      chatroomId,
      statusFilter: 'active',
    });
    expect(listed.find((row) => row._id === taskId)).toMatchObject({ status: 'pending' });
  });

  test('applies acknowledged, in_progress, and completed in one batch and links the message', async () => {
    const { sessionId, chatroomId, machineId } = await seed('progress');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    const taskBefore = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    if (!taskBefore?.sourceMessageId) throw new Error('task has no source message');

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: 1 } }),
      claimFact(machineId, taskId, {
        status: 'in_progress',
        occurredAt: TASK_TIME + 20,
        startedAt: TASK_TIME + 20,
        order: { journalId: 'journal-a', sequence: 2 },
      }),
      claimFact(machineId, taskId, {
        status: 'completed',
        occurredAt: TASK_TIME + 30,
        completedAt: TASK_TIME + 30,
        order: { journalId: 'journal-a', sequence: 3 },
      }),
    ]);

    expect(result.results).toEqual(['applied', 'applied', 'applied']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({
      status: 'completed',
      acknowledgedAt: TASK_TIME + 10,
      startedAt: TASK_TIME + 20,
      completedAt: TASK_TIME + 30,
      projectionOrder: { journalId: 'journal-a', sequence: 3 },
    });
    const message = await t.run((ctx) =>
      ctx.db.get('chatroom_messages', taskBefore.sourceMessageId!)
    );
    expect(message).toMatchObject({
      acknowledgedAt: TASK_TIME + 10,
      completedAt: TASK_TIME + 30,
    });
  });

  test('rejects a fact with an invalid order without a write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('invalid-order');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: -1 } }),
      claimFact(machineId, taskId, { order: { journalId: 'journal-a', sequence: 1.5 } }),
    ]);

    expect(result.results).toEqual(['rejected', 'rejected']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({ status: 'pending' });
    expect(task?.projectionOrder).toBeUndefined();
  });

  test('rejects a fact that names another machine than the authorized one', async () => {
    const { sessionId, chatroomId, machineId } = await seed('foreign-fact');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const result = await applyFacts(sessionId, machineId, [
      claimFact('task-projection-foreign-fact-other', taskId),
    ]);

    expect(result.results).toEqual(['rejected']);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toMatchObject({ status: 'pending' });
    expect(task?.projectionOrder).toBeUndefined();
  });

  test('a fact for a missing task reports task_missing without a write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('missing');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
    });

    const result = await applyFacts(sessionId, machineId, [claimFact(machineId, taskId)]);

    expect(result.results).toEqual(['task_missing']);
  });

  test('a late fact in the same journal after completion returns stale without a write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('terminal-late-same-journal');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    const completion = await completeTaskByProjection(sessionId, machineId, taskId);
    expect(completion.results).toEqual(['applied', 'applied']);
    const before = await readTaskProjectionSnapshot(taskId, chatroomId);

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'in_progress',
        occurredAt: TASK_TIME + 30,
        startedAt: TASK_TIME + 30,
        order: { journalId: 'journal-a', sequence: 3 },
      }),
    ]);

    expect(result.results).toEqual(['stale']);
    const after = await readTaskProjectionSnapshot(taskId, chatroomId);
    expect(after).toEqual(before);
    expect(after.task).toMatchObject({
      status: 'completed',
      completedAt: TASK_TIME + 20,
      projectionOrder: { journalId: 'journal-a', sequence: 2 },
    });
    expect(after.task?.startedAt).toBeUndefined();
    expect(after.header).toBeNull();
    expect(after.counts).toMatchObject({
      pending: 0,
      acknowledged: 0,
      inProgress: 0,
      completed: 1,
    });
    expect(after.signals.map((row) => row.taskStatus)).toEqual([
      'pending',
      'acknowledged',
      'completed',
    ]);
    expect(
      after.changes.filter((row) => row.origin === 'daemon_projection').map((row) => row.op)
    ).toEqual(['upsert', 'delete']);
    expect(after.message).toMatchObject({
      acknowledgedAt: TASK_TIME + 10,
      completedAt: TASK_TIME + 20,
    });
    const listed = await t.query(api.tasks.listTasks, {
      sessionId,
      chatroomId,
      statusFilter: 'active',
    });
    expect(listed.find((row) => row._id === taskId)).toBeUndefined();
  });

  test('a fact in a new journal after completion returns stale without a write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('terminal-late-new-journal');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await completeTaskByProjection(sessionId, machineId, taskId);
    const before = await readTaskProjectionSnapshot(taskId, chatroomId);

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'acknowledged',
        occurredAt: TASK_TIME + 30,
        order: { journalId: 'journal-b', sequence: 1 },
      }),
    ]);

    expect(result.results).toEqual(['stale']);
    const after = await readTaskProjectionSnapshot(taskId, chatroomId);
    expect(after).toEqual(before);
    expect(after.task).toMatchObject({
      status: 'completed',
      projectionOrder: { journalId: 'journal-a', sequence: 2 },
    });
    expect(after.header).toBeNull();
  });

  test('a late completed fact does not resolve a pending handoff after completion', async () => {
    const { sessionId, chatroomId, machineId } = await seed('terminal-late-handoff');
    const taskId = await createEntryPointTask(sessionId, chatroomId);
    await completeTaskByProjection(sessionId, machineId, taskId);
    const before = await readTaskProjectionSnapshot(taskId, chatroomId);
    const ownerId = await t.run(async (ctx) => {
      const room = await ctx.db.get('chatroom_rooms', chatroomId);
      if (room === null) throw new Error('room missing');
      const existing = await ctx.db
        .query('chatroom_unreadStatus')
        .withIndex('by_userId_chatroomId', (q) =>
          q.eq('userId', room.ownerId).eq('chatroomId', chatroomId)
        )
        .first();
      const pending = { hasUnread: true, hasUnreadHandoff: false, hasPendingHandoff: true };
      if (existing === null) {
        await ctx.db.insert('chatroom_unreadStatus', {
          chatroomId,
          userId: room.ownerId,
          ...pending,
        });
      } else {
        await ctx.db.patch('chatroom_unreadStatus', existing._id, pending);
      }
      return room.ownerId;
    });

    const result = await applyFacts(sessionId, machineId, [
      claimFact(machineId, taskId, {
        status: 'completed',
        occurredAt: TASK_TIME + 30,
        completedAt: TASK_TIME + 30,
        order: { journalId: 'journal-b', sequence: 1 },
      }),
    ]);

    expect(result.results).toEqual(['stale']);
    expect(await readTaskProjectionSnapshot(taskId, chatroomId)).toEqual(before);
    const unread = await t.run((ctx) =>
      ctx.db
        .query('chatroom_unreadStatus')
        .withIndex('by_userId_chatroomId', (q) =>
          q.eq('userId', ownerId).eq('chatroomId', chatroomId)
        )
        .first()
    );
    expect(unread).toMatchObject({
      hasUnread: true,
      hasUnreadHandoff: false,
      hasPendingHandoff: true,
    });
  });
});

describe('claimTask custom-only path', () => {
  test('rejects a role with a machine placement', async () => {
    const { sessionId, chatroomId } = await seed('placed-claim');
    const taskId = await createEntryPointTask(sessionId, chatroomId);

    await expect(
      t.mutation(api.tasks.claimTask, {
        sessionId,
        chatroomId,
        role: 'builder',
        taskId,
      })
    ).rejects.toMatchObject({ data: { code: 'TASK_CLAIM_DAEMON_OWNED' } });

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('pending');
  });

  test('still claims for a role without a placement', async () => {
    const { sessionId } = await createTestSession('task-projection-custom-claim');
    const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Custom role task',
      createdBy: 'user',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));

    const claimed = await t.mutation(api.tasks.claimTask, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId,
    });

    expect(claimed.taskId).toBe(taskId);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('acknowledged');
  });
});
