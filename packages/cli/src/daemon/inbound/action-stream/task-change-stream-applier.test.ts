import { describe, expect, test } from 'vitest';

import { createTaskChangeStreamApplier } from './task-change-stream-applier.js';
import type {
  TaskChangeOrigin,
  TaskChangeStreamEntry,
} from '../../domain/entities/machine-action-stream.js';

function entry(origin: TaskChangeOrigin, op: TaskChangeStreamEntry['op'] = 'upsert') {
  return {
    seq: 7,
    kind: 'task_change',
    chatroomId: 'room-1',
    taskId: 'task-1',
    role: 'builder',
    op,
    task:
      op === 'delete'
        ? null
        : {
            taskId: 'task-1',
            chatroomId: 'room-1',
            status: 'pending',
            assignedTo: 'builder',
            updatedAt: 2_000,
            createdAt: 1_000,
            agentConfig: { role: 'builder', machineId: 'machine-1' },
          },
    origin,
  } as TaskChangeStreamEntry;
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
  test('applies ingress and legacy_transition task changes', async () => {
    const { handler, applied } = createHandler();
    const applier = createTaskChangeStreamApplier(handler);

    await applier.apply(entry('ingress'));
    await applier.apply(entry('legacy_transition', 'delete'));

    expect(applied.map((change) => [change.origin, change.op])).toEqual([
      ['ingress', 'upsert'],
      ['legacy_transition', 'delete'],
    ]);
  });

  test('ignores the daemon own projection echo', async () => {
    const { handler, applied } = createHandler();
    const applier = createTaskChangeStreamApplier(handler);

    await applier.apply(entry('daemon_projection'));

    expect(applied).toEqual([]);
  });

  test('resets the task store through the handler', async () => {
    const { handler, resets } = createHandler();
    const applier = createTaskChangeStreamApplier(handler);

    await applier.reset();

    expect(resets()).toBe(1);
  });
});
