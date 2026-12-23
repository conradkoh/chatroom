/**
 * Task change stream apply into the durable task store.
 *
 * The real task-change applier and the real TaskService show that an upsert
 * applies, a delete tombstones, the daemon ignores its own projection echo, and
 * a stream rebind clears the mirror so a rebound stream replays from zero.
 */
import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type {
  TaskChangeOrigin,
  TaskChangeStreamEntry,
} from '../../../domain/entities/machine-action-stream.js';
import { createTaskChangeStreamApplier } from '../../../inbound/action-stream/task-change-stream-applier.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';

function task(overrides: Partial<AssignedTask> = {}): AssignedTask {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'pending',
    assignedTo: 'builder',
    updatedAt: 2_000,
    createdAt: 1_000,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
    ...overrides,
  };
}

function upsertChange(
  change: { task?: AssignedTask; seq?: number; origin?: TaskChangeOrigin } = {}
): TaskChangeStreamEntry {
  const changedTask = change.task ?? task();
  return {
    seq: change.seq ?? 1,
    kind: 'task_change',
    chatroomId: changedTask.chatroomId,
    taskId: changedTask.taskId,
    role: changedTask.agentConfig.role,
    origin: change.origin ?? 'ingress',
    op: 'upsert',
    task: changedTask,
  };
}

function deleteChange(
  change: { taskId?: string; seq?: number; origin?: TaskChangeOrigin } = {}
): TaskChangeStreamEntry {
  return {
    seq: change.seq ?? 2,
    kind: 'task_change',
    chatroomId: 'room-1',
    taskId: change.taskId ?? 'task-1',
    role: 'builder',
    origin: change.origin ?? 'ingress',
    op: 'delete',
    task: null,
  };
}

async function createHarness() {
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
    backend: { mutation: vi.fn(), query: vi.fn(async () => []) } as never,
  });
  await service.startTaskInbox();
  return { service, applier: createTaskChangeStreamApplier(service) };
}

describe('task change stream apply', () => {
  test('an upsert applies the task to the durable store', async () => {
    const { service, applier } = await createHarness();

    await applier.apply(upsertChange({ seq: 1 }));

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending', updatedAt: 2_000 },
    ]);
    service.stopTaskInbox();
  });

  test('a delete removes the task and tombstones it against a stale upsert', async () => {
    const { service, applier } = await createHarness();
    await applier.apply(upsertChange({ seq: 1 }));

    await applier.apply(deleteChange({ seq: 2 }));

    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    // A replayed upsert at or below the tombstoned revision does not resurrect it.
    await applier.apply(upsertChange({ seq: 3 }));
    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    service.stopTaskInbox();
  });

  test('the daemon ignores its own projection echo', async () => {
    const { service, applier } = await createHarness();

    await applier.apply(upsertChange({ seq: 1, origin: 'daemon_projection' }));

    expect(service.listAllTasks()).toEqual([]);
    service.stopTaskInbox();
  });

  test('reset clears the store and its tombstones for a rebound stream', async () => {
    const { service, applier } = await createHarness();
    await applier.apply(upsertChange({ seq: 1 }));
    await applier.apply(deleteChange({ seq: 2 }));

    await applier.reset();
    await applier.apply(upsertChange({ seq: 3 }));

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending', updatedAt: 2_000 },
    ]);
    service.stopTaskInbox();
  });
});
