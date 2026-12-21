import { describe, expect, test } from 'vitest';

import type { BackendTaskStatusView } from './evaluate-task-read-discrepancies.js';
import {
  planReconcileTaskStatuses,
  planTaskStatusTracking,
  shouldEvictStagedSnapshot,
  trackedBackendStatusFor,
} from './reconcile-task-statuses.js';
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
    trackedBackendStatuses: new Map<string, BackendTaskStatusView>(),
    readIntentTokens: new Map<string, string>(),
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

describe('trackedBackendStatusFor', () => {
  test('tracks each active status with its revision', () => {
    expect(trackedBackendStatusFor('pending', 10)).toEqual({ status: 'pending', updatedAt: 10 });
    expect(trackedBackendStatusFor('acknowledged', 11)).toEqual({
      status: 'acknowledged',
      updatedAt: 11,
    });
    expect(trackedBackendStatusFor('in_progress', 12)).toEqual({
      status: 'in_progress',
      updatedAt: 12,
    });
  });

  test('does not track a non-active status', () => {
    expect(trackedBackendStatusFor('completed', 10)).toBeNull();
  });
});

describe('planTaskStatusTracking', () => {
  test('keeps the tracked view for a row older than that revision', () => {
    expect(
      planTaskStatusTracking({
        tracked: { status: 'acknowledged', updatedAt: 5_000 },
        status: 'pending',
        updatedAt: 4_999,
      })
    ).toEqual({
      view: { status: 'acknowledged', updatedAt: 5_000 },
      clearEvidenceToken: false,
    });
  });

  test('tracks a startable status at the same or a newer revision', () => {
    expect(
      planTaskStatusTracking({
        tracked: { status: 'pending', updatedAt: 5_000 },
        status: 'pending',
        updatedAt: 5_000,
      })
    ).toEqual({
      view: { status: 'pending', updatedAt: 5_000 },
      readTokenRevision: { status: 'pending', updatedAt: 5_000 },
      clearEvidenceToken: false,
    });
    expect(
      planTaskStatusTracking({
        tracked: { status: 'pending', updatedAt: 5_000 },
        status: 'acknowledged',
        updatedAt: 6_000,
      })
    ).toEqual({
      view: { status: 'acknowledged', updatedAt: 6_000 },
      readTokenRevision: { status: 'acknowledged', updatedAt: 6_000 },
      clearEvidenceToken: false,
    });
  });

  test('tracks in_progress and ends the work-evidence episode', () => {
    expect(
      planTaskStatusTracking({ tracked: undefined, status: 'in_progress', updatedAt: 3_000 })
    ).toEqual({
      view: { status: 'in_progress', updatedAt: 3_000 },
      clearEvidenceToken: true,
    });
    expect(
      planTaskStatusTracking({
        tracked: { status: 'pending', updatedAt: 2_000 },
        status: 'in_progress',
        updatedAt: 3_000,
      })
    ).toEqual({
      view: { status: 'in_progress', updatedAt: 3_000 },
      clearEvidenceToken: true,
    });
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

  test('clears tracking for keys that left the feed', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [],
        trackedBackendStatuses: new Map([
          [key('room-1', 'builder', 'status-only'), { status: 'pending', updatedAt: 1 }],
        ]),
        readIntentTokens: new Map([[key('room-1', 'builder', 'token-only'), 'pending:1']]),
        workEvidenceKeys: [key('room-1', 'builder', 'evidence-only')],
      })
    );

    expect(plan.nextBackendStatuses.size).toBe(0);
    expect(plan.clearedEvidenceTokenKeys).toEqual([
      key('room-1', 'builder', 'status-only'),
      key('room-1', 'builder', 'evidence-only'),
      key('room-1', 'builder', 'token-only'),
    ]);
  });

  test('keeps the tracked view when the feed row is older', () => {
    const staleRow = task({ taskId: 'task-1', status: 'pending', updatedAt: 1_000 });
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [staleRow],
        trackedBackendStatuses: new Map([
          [key('room-1', 'builder', 'task-1'), { status: 'in_progress', updatedAt: 2_000 }],
        ]),
        readIntentTokens: new Map([[key('room-1', 'builder', 'task-1'), 'pending:1']]),
      })
    );

    expect(plan.nextBackendStatuses.get(key('room-1', 'builder', 'task-1'))).toEqual({
      status: 'in_progress',
      updatedAt: 2_000,
    });
    expect(plan.prunedReadTokenKeys).toEqual([]);
    expect(plan.clearedEvidenceTokenKeys).toEqual([]);
  });

  test('a deliverable row updates the view and prunes a token for another revision', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [task({ taskId: 'task-1', status: 'acknowledged', updatedAt: 2_000 })],
        trackedBackendStatuses: new Map([
          [key('room-1', 'builder', 'task-1'), { status: 'pending', updatedAt: 1_000 }],
        ]),
        readIntentTokens: new Map([[key('room-1', 'builder', 'task-1'), 'pending:1000']]),
      })
    );

    expect(plan.nextBackendStatuses.get(key('room-1', 'builder', 'task-1'))).toEqual({
      status: 'acknowledged',
      updatedAt: 2_000,
    });
    expect(plan.prunedReadTokenKeys).toEqual([key('room-1', 'builder', 'task-1')]);
    expect(plan.clearedEvidenceTokenKeys).toEqual([]);
  });

  test('a deliverable row at the same revision keeps its token', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [task({ taskId: 'task-1', status: 'acknowledged', updatedAt: 2_000 })],
        readIntentTokens: new Map([[key('room-1', 'builder', 'task-1'), 'acknowledged:2000']]),
      })
    );

    expect(plan.prunedReadTokenKeys).toEqual([]);
  });

  test('an in_progress row ends the work-evidence episode', () => {
    const plan = planReconcileTaskStatuses(
      emptyInput({
        tasks: [task({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 })],
        trackedBackendStatuses: new Map([
          [key('room-1', 'builder', 'task-1'), { status: 'pending', updatedAt: 1_000 }],
        ]),
        readIntentTokens: new Map([[key('room-1', 'builder', 'task-1'), 'pending:1000']]),
        workEvidenceKeys: [key('room-1', 'builder', 'task-1')],
      })
    );

    expect(plan.nextBackendStatuses.get(key('room-1', 'builder', 'task-1'))).toEqual({
      status: 'in_progress',
      updatedAt: 2_000,
    });
    expect(plan.clearedEvidenceTokenKeys).toEqual([key('room-1', 'builder', 'task-1')]);
    expect(plan.prunedReadTokenKeys).toEqual([]);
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
