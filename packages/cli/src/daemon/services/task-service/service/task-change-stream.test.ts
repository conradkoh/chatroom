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
import type { TaskChangeStreamEntry } from '../../../domain/entities/machine-action-stream.js';
import { createTaskChangeStreamApplier } from '../../../inbound/action-stream/task-change-stream-applier.js';
import type { TaskInboxState } from '../../../infrastructure/inbox/task-inbox-state.js';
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

function change(
  entry: Partial<TaskChangeStreamEntry> & Pick<TaskChangeStreamEntry, 'op' | 'task'>
): TaskChangeStreamEntry {
  return {
    seq: 1,
    kind: 'task_change',
    chatroomId: 'room-1',
    taskId: 'task-1',
    role: 'builder',
    origin: 'ingress',
    ...entry,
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

    await applier.apply(change({ op: 'upsert', task: task() }));

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending', updatedAt: 2_000 },
    ]);
    service.stopTaskInbox();
  });

  test('a delete removes the task and tombstones it against a stale upsert', async () => {
    const { service, applier } = await createHarness();
    await applier.apply(change({ op: 'upsert', task: task(), seq: 1 }));

    await applier.apply(change({ op: 'delete', task: null, seq: 2 }));

    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    const state = service.taskInboxState as unknown as TaskInboxState;
    expect(state.upsert([task({ updatedAt: 2_000 })])).toBe('tombstoned');
    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    service.stopTaskInbox();
  });

  test('the daemon ignores its own projection echo', async () => {
    const { service, applier } = await createHarness();

    await applier.apply(change({ op: 'upsert', task: task(), origin: 'daemon_projection' }));

    expect(service.listAllTasks()).toEqual([]);
    service.stopTaskInbox();
  });

  test('reset clears the store and its tombstones for a rebound stream', async () => {
    const { service, applier } = await createHarness();
    await applier.apply(change({ op: 'upsert', task: task(), seq: 1 }));
    await applier.apply(change({ op: 'delete', task: null, seq: 2 }));

    await applier.reset();

    expect(service.listAllTasks()).toEqual([]);
    const state = service.taskInboxState as unknown as TaskInboxState;
    expect(state.upsert([task({ updatedAt: 2_000 })])).toBe('applied');
    service.stopTaskInbox();
  });
});
