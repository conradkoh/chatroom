import { describe, expect, test } from 'vitest';

import {
  mergeSnapshotWithLocalTasks,
  summarizeMirrorReconcilePass,
} from './reconcile-task-mirror-snapshot.js';
import type { AssignedTask } from '../entities/assigned-task.js';

function task(taskId: string, status: AssignedTask['status'], updatedAt: number): AssignedTask {
  return {
    taskId,
    chatroomId: 'room-1',
    status,
    assignedTo: 'builder',
    updatedAt,
    createdAt: 1_000,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
  };
}

describe('mergeSnapshotWithLocalTasks', () => {
  test('keeps a concurrent local arrival absent from the snapshot and counts it', () => {
    const snapshot = [task('snapshot-only', 'pending', 2_000)];
    const local = [task('stream-arrival', 'pending', 3_000)];

    expect(mergeSnapshotWithLocalTasks({ snapshot, localTasks: local })).toEqual({
      tasks: [snapshot[0], local[0]],
      removalsSkippedByEpoch: 1,
    });
  });

  test('prefers the newer local revision and keeps the local row on an equal revision', () => {
    const snapshot = [
      task('task-newer-local', 'pending', 2_000),
      task('task-tie', 'pending', 2_000),
      task('task-newer-snapshot', 'in_progress', 5_000),
    ];
    const local = [
      task('task-newer-local', 'in_progress', 4_000),
      task('task-tie', 'acknowledged', 2_000),
      task('task-newer-snapshot', 'pending', 2_000),
    ];

    const merged = mergeSnapshotWithLocalTasks({ snapshot, localTasks: local });

    expect(merged.tasks).toEqual([
      task('task-newer-local', 'in_progress', 4_000),
      task('task-tie', 'acknowledged', 2_000),
      task('task-newer-snapshot', 'in_progress', 5_000),
    ]);
    expect(merged.removalsSkippedByEpoch).toBe(0);
  });
});

describe('summarizeMirrorReconcilePass', () => {
  test('reports added, updated, removed, and epoch-skipped removals', () => {
    expect(
      summarizeMirrorReconcilePass({
        previousTasks: [
          task('kept-same', 'pending', 2_000),
          task('kept-updated', 'pending', 2_000),
          task('removed', 'pending', 2_000),
        ],
        nextTasks: [
          task('kept-same', 'pending', 2_000),
          task('kept-updated', 'in_progress', 3_000),
          task('added', 'pending', 4_000),
        ],
        removalsSkippedByEpoch: 2,
      })
    ).toEqual({
      added: 1,
      updated: 1,
      removed: 1,
      removalsSkippedByEpoch: 2,
    });
  });
});
