import { describe, expect, test } from 'vitest';

import { planReconcileTaskStatuses, shouldEvictStagedSnapshot } from './reconcile-task-statuses.js';
import { groupRoleTaskFeed } from './role-task-feed.js';
import type { AssignedTask } from '../entities/assigned-task.js';

function task(overrides: {
  taskId: string;
  chatroomId?: string;
  role?: string;
  status?: AssignedTask['status'];
  updatedAt?: number;
  assignedTo?: string;
}): AssignedTask {
  const role = overrides.role ?? 'builder';
  return {
    taskId: overrides.taskId,
    chatroomId: overrides.chatroomId ?? 'room-1',
    status: overrides.status ?? 'pending',
    assignedTo: overrides.assignedTo ?? role,
    updatedAt: overrides.updatedAt ?? 2_000,
    createdAt: 1_000,
    agentConfig: { role, machineId: 'machine-1' },
  };
}

function key(chatroomId: string, role: string, taskId: string): string {
  return `${chatroomId}:${role.toLowerCase()}:${taskId}`;
}

function emptyInput(overrides: Partial<Parameters<typeof planReconcileTaskStatuses>[0]> = {}) {
  return {
    feedGroups: new Map(),
    previousTasks: [],
    tasks: [],
    workEvidenceKeys: [],
    ...overrides,
  };
}

describe('shouldEvictStagedSnapshot', () => {
  test('keeps a snapshot that matches the feed revision', () => {
    expect(
      shouldEvictStagedSnapshot({ status: 'pending', updatedAt: 2_000 }, task({ taskId: 'a' }))
    ).toBe(false);
  });

  test('evicts a snapshot when the status or the revision changed', () => {
    expect(
      shouldEvictStagedSnapshot(
        { status: 'acknowledged', updatedAt: 2_000 },
        task({ taskId: 'a', updatedAt: 2_000 })
      )
    ).toBe(true);
    expect(
      shouldEvictStagedSnapshot(
        { status: 'pending', updatedAt: 2_000 },
        task({ taskId: 'a', updatedAt: 3_000 })
      )
    ).toBe(true);
  });
});

describe('planReconcileTaskStatuses', () => {
  test('groups the feed and reports changed and removed roles', () => {
    const earlier = task({ taskId: 'task-1', role: 'builder' });
    const previousGroups = groupRoleTaskFeed([earlier]);
    const plan = planReconcileTaskStatuses(
      emptyInput({
        feedGroups: previousGroups,
        tasks: [
          task({ taskId: 'task-1', role: 'builder', updatedAt: 3_000 }),
          task({ taskId: 'task-2', role: 'reviewer' }),
        ],
      })
    );

    expect([...plan.nextGroups.keys()]).toEqual(['room-1:builder', 'room-1:reviewer']);
    expect(plan.changedGroups).toEqual([
      {
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [expect.objectContaining({ taskId: 'task-1' })],
      },
      {
        chatroomId: 'room-1',
        role: 'reviewer',
        tasks: [expect.objectContaining({ taskId: 'task-2' })],
      },
    ]);

    const removed = planReconcileTaskStatuses(
      emptyInput({ feedGroups: previousGroups, tasks: [] })
    );
    expect(removed.changedGroups).toEqual([{ chatroomId: 'room-1', role: 'builder', tasks: [] }]);
  });

  test('adopts tasks without a local entry and reports departed tasks', () => {
    const kept = task({ taskId: 'kept' });
    const departed = task({ taskId: 'departed' });
    const fresh = task({ taskId: 'fresh' });

    const plan = planReconcileTaskStatuses(
      emptyInput({ previousTasks: [kept, departed], tasks: [kept, fresh] })
    );

    expect(plan.adoptedTasks).toEqual([fresh]);
    expect(plan.departedTasks).toEqual([departed]);
  });

  test('clears work evidence for keys that left the feed', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [],
        workEvidenceKeys: [key('room-1', 'builder', 'evidence-only')],
      })
    );

    expect(plan.clearedEvidenceKeys).toEqual([key('room-1', 'builder', 'evidence-only')]);
  });

  test('keeps work evidence for a deliverable task in the feed', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [task({ taskId: 'task-1', status: 'acknowledged', updatedAt: 2_000 })],
        workEvidenceKeys: [key('room-1', 'builder', 'task-1')],
      })
    );

    expect(plan.clearedEvidenceKeys).toEqual([]);
  });

  test('an in_progress row ends the work-evidence episode', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [task({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 })],
        workEvidenceKeys: [key('room-1', 'builder', 'task-1')],
      })
    );

    expect(plan.clearedEvidenceKeys).toEqual([key('room-1', 'builder', 'task-1')]);
  });

  test('watches startable tasks for pending reconciliation and in-progress tasks for rechecks', () => {
    const pending = task({ taskId: 'pending', status: 'pending' });
    const acknowledged = task({ taskId: 'acknowledged', status: 'acknowledged' });
    const inProgress = task({ taskId: 'in-progress', status: 'in_progress' });

    const plan = planReconcileTaskStatuses(
      emptyInput({ tasks: [pending, acknowledged, inProgress] })
    );

    expect(plan.watchDecisions).toEqual([
      { task: pending, watchPending: true, watchInProgress: false },
      { task: acknowledged, watchPending: true, watchInProgress: false },
      { task: inProgress, watchPending: false, watchInProgress: true },
    ]);
  });
});
