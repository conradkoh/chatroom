import { describe, expect, test } from 'vitest';

import { createTaskChangeStreamApplier } from './apply-task-change-stream-entry.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type {
  TaskChangeOrigin,
  TaskChangeStreamEntry,
} from '../../../domain/entities/machine-action-stream.js';

const TASK: AssignedTask = {
  taskId: 'task-1',
  chatroomId: 'room-1',
  status: 'pending',
  assignedTo: 'builder',
  updatedAt: 2_000,
  createdAt: 1_000,
  agentConfig: { role: 'builder', machineId: 'machine-1' },
};

function upsert(origin: TaskChangeOrigin): TaskChangeStreamEntry {
  return {
    seq: 7,
    kind: 'task_change',
    chatroomId: 'room-1',
    taskId: 'task-1',
    role: 'builder',
    op: 'upsert',
    task: TASK,
    origin,
  };
}

function remove(origin: TaskChangeOrigin): TaskChangeStreamEntry {
  return {
    seq: 8,
    kind: 'task_change',
    chatroomId: 'room-1',
    taskId: 'task-1',
    role: 'builder',
    op: 'delete',
    task: null,
    origin,
  };
}

function createHandler() {
  const applied: TaskChangeStreamEntry[] = [];
  let resets = 0;
  return {
    handler: {
      applyTaskChange: (change: TaskChangeStreamEntry) => {
        applied.push(change);
      },
      resetTaskStreamState: () => {
        resets += 1;
      },
    },
    applied,
    resets: () => resets,
  };
}

describe('createTaskChangeStreamApplier', () => {
  test('applies ingress, legacy_transition, and role_placement task changes', async () => {
    const { handler, applied } = createHandler();
    const applier = createTaskChangeStreamApplier(handler);

    await applier.apply(upsert('ingress'));
    await applier.apply(remove('legacy_transition'));
    await applier.apply(upsert('role_placement'));

    expect(applied.map((change) => [change.origin, change.op])).toEqual([
      ['ingress', 'upsert'],
      ['legacy_transition', 'delete'],
      ['role_placement', 'upsert'],
    ]);
  });

  test('ignores the daemon own projection echo', async () => {
    const { handler, applied } = createHandler();
    const applier = createTaskChangeStreamApplier(handler);

    await applier.apply(upsert('daemon_projection'));

    expect(applied).toEqual([]);
  });

  test('resets the task store through the handler', async () => {
    const { handler, resets } = createHandler();
    const applier = createTaskChangeStreamApplier(handler);

    await applier.reset();

    expect(resets()).toBe(1);
  });
});
