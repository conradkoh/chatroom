/**
 * Delivery-failure projection (`chatroom_taskDeliveryFailures`).
 *
 * Behaviour-first coverage of the slim projection behind
 * `daemon/taskStatus:clearDeliveryFailure`. Every write goes through the public mutations
 * (the projection's only production writers); `t.run` reads the resulting rows.
 *
 * Invariant F1: a row for task T exists iff `T.deliveryFailure` is set, and its `reason`
 * equals that failure's reason. Absence means "no delivery failure".
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api, internal } from '../../../../convex/_generated/api';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../../../../tests/helpers/integration';

type FailureReason = Doc<'chatroom_taskDeliveryFailures'>['reason'];

/** A task assigned to the routed role; the tests patch `assignedTo` the way delivery tests do. */
async function createAssignedTask(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content = 'Projected task'
): Promise<Id<'chatroom_tasks'>> {
  const { taskId } = await t.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    content,
    createdBy: 'user',
  });
  await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
  return taskId;
}

async function setupRoutedChatroom(name: string, machineId: string) {
  const { sessionId } = await createTestSession(name);
  await registerMachineWithDaemon(sessionId, machineId);
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
  return { sessionId, machineId, chatroomId };
}

async function getTask(taskId: Id<'chatroom_tasks'>) {
  const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
  if (!task) throw new Error(`task ${taskId} is missing`);
  return task;
}

function projectionRows(taskId: Id<'chatroom_tasks'>) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_taskDeliveryFailures')
      .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
      .collect()
  );
}

async function readProjection(taskId: Id<'chatroom_tasks'>) {
  const rows = await projectionRows(taskId);
  return rows[0] ?? null;
}

/** Sets a task failure directly, modelling a row that predates the projection (legacy window). */
function seedTaskFailure(taskId: Id<'chatroom_tasks'>, reason: FailureReason) {
  return t.run((ctx) =>
    ctx.db.patch('chatroom_tasks', taskId, { deliveryFailure: { reason, occurredAt: 1_000 } })
  );
}

/** Inserts a projection row directly, modelling drift between the projection and the task. */
function seedProjectionRow(taskId: Id<'chatroom_tasks'>, reason: FailureReason) {
  return t.run((ctx) => ctx.db.insert('chatroom_taskDeliveryFailures', { taskId, reason }));
}

const runBackfill = () =>
  t.mutation(internal.migrations.backfillTaskDeliveryFailures, {
    cursor: null,
    batchSize: 25,
    reset: true,
  });

describe('chatroom_taskDeliveryFailures projection', () => {
  test('records one projection row and keeps its reason in step', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-record',
      'machine-projection-record'
    );
    const taskId = await createAssignedTask(sessionId, chatroomId);

    const first = await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'injection_not_confirmed',
    });
    expect(first.recorded).toBe(true);
    const rows = await projectionRows(taskId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe('injection_not_confirmed');

    const repeat = await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'injection_not_confirmed',
    });
    expect(repeat.recorded).toBe(false);
    const afterRepeat = await projectionRows(taskId);
    expect(afterRepeat).toHaveLength(1);
    expect(afterRepeat[0]?._id).toBe(rows[0]?._id);

    const different = await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'unsupported_harness',
    });
    expect(different.recorded).toBe(true);
    const afterDifferent = await projectionRows(taskId);
    expect(afterDifferent).toHaveLength(1);
    expect(afterDifferent[0]?._id).toBe(rows[0]?._id);
    expect(afterDifferent[0]?.reason).toBe('unsupported_harness');
  });

  test('a real clear deletes the row and the task failure', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-clear',
      'machine-projection-clear'
    );
    const taskId = await createAssignedTask(sessionId, chatroomId);
    await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'delivery_retrying',
    });
    expect((await readProjection(taskId))?.reason).toBe('delivery_retrying');

    const cleared = await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      expectedReason: 'delivery_retrying',
    });

    expect(cleared.cleared).toBe(true);
    expect((await getTask(taskId)).deliveryFailure).toBeUndefined();
    expect(await readProjection(taskId)).toBeNull();
  });

  test('recording the same reason self-heals a missing row', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-self-heal',
      'machine-projection-self-heal'
    );
    const taskId = await createAssignedTask(sessionId, chatroomId);
    // Legacy shape: the task carries the failure, the projection has no row.
    await seedTaskFailure(taskId, 'injection_not_confirmed');
    expect(await readProjection(taskId)).toBeNull();

    const result = await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'injection_not_confirmed',
    });

    expect(result.recorded).toBe(false);
    expect((await readProjection(taskId))?.reason).toBe('injection_not_confirmed');
    // The self-heal must not touch task truth.
    expect((await getTask(taskId)).deliveryFailure?.occurredAt).toBe(1_000);
  });

  test('a clear with nothing to clear leaves the task and the projection untouched', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-noop',
      'machine-projection-noop'
    );
    const taskId = await createAssignedTask(sessionId, chatroomId);
    const before = await getTask(taskId);

    const result = await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
    });

    expect(result.cleared).toBe(false);
    expect(await getTask(taskId)).toEqual(before);
    expect(await readProjection(taskId)).toBeNull();
  });

  test('a legacy failure without a row survives clear until the backfill runs', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-legacy',
      'machine-projection-legacy'
    );
    const taskId = await createAssignedTask(sessionId, chatroomId);
    // Written through the source of truth only, as a pre-projection row would be.
    await seedTaskFailure(taskId, 'task_not_deliverable');
    const before = await getTask(taskId);

    const beforeBackfill = await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      expectedReason: 'task_not_deliverable',
    });

    expect(beforeBackfill.cleared).toBe(false);
    expect(await getTask(taskId)).toEqual(before);
    expect(await readProjection(taskId)).toBeNull();

    await runBackfill();

    expect((await readProjection(taskId))?.reason).toBe('task_not_deliverable');
    const afterBackfill = await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      expectedReason: 'task_not_deliverable',
    });
    expect(afterBackfill.cleared).toBe(true);
    expect((await getTask(taskId)).deliveryFailure).toBeUndefined();
    expect(await readProjection(taskId)).toBeNull();
  });

  test('clear repairs projection drift and never clears on the projection alone', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-drift',
      'machine-projection-drift'
    );

    // (a) row present, task has no failure
    const orphan = await createAssignedTask(sessionId, chatroomId);
    await seedProjectionRow(orphan, 'injection_not_confirmed');
    expect(
      (
        await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
          sessionId,
          machineId,
          taskId: orphan,
        })
      ).cleared
    ).toBe(false);
    expect(await readProjection(orphan)).toBeNull();
    expect((await getTask(orphan)).deliveryFailure).toBeUndefined();

    // (b) row present, task deleted
    const deleted = await createAssignedTask(sessionId, chatroomId);
    await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId: deleted,
      reason: 'injection_not_confirmed',
    });
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', deleted));
    expect(
      (
        await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
          sessionId,
          machineId,
          taskId: deleted,
        })
      ).cleared
    ).toBe(false);
    expect(await readProjection(deleted)).toBeNull();

    // (c) row reason disagrees with task truth: repaired to the task's reason
    const mismatched = await createAssignedTask(sessionId, chatroomId);
    await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId: mismatched,
      reason: 'injection_not_confirmed',
    });
    const row = await readProjection(mismatched);
    if (!row) throw new Error('projection row missing after record');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_taskDeliveryFailures', row._id, { reason: 'task_not_deliverable' })
    );

    const repaired = await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
      sessionId,
      machineId,
      taskId: mismatched,
      expectedReason: 'task_not_deliverable',
    });

    expect(repaired.cleared).toBe(false);
    expect((await readProjection(mismatched))?.reason).toBe('injection_not_confirmed');
    expect((await getTask(mismatched)).deliveryFailure?.reason).toBe('injection_not_confirmed');
  });

  test('a matching row does not clear when the machine is not routed', async () => {
    const { sessionId, machineId, chatroomId } = await setupRoutedChatroom(
      'projection-unrouted',
      'machine-projection-unrouted'
    );
    const otherMachineId = 'machine-projection-unrouted-other';
    await registerMachineWithDaemon(sessionId, otherMachineId);

    const taskId = await createAssignedTask(sessionId, chatroomId);
    await t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
      sessionId,
      machineId,
      taskId,
      reason: 'injection_not_confirmed',
    });

    const result = await t.mutation(api.daemon.taskStatus.clearDeliveryFailure, {
      sessionId,
      machineId: otherMachineId,
      taskId,
    });

    expect(result.cleared).toBe(false);
    expect((await getTask(taskId)).deliveryFailure?.reason).toBe('injection_not_confirmed');
    expect((await readProjection(taskId))?.reason).toBe('injection_not_confirmed');
  });
});
