import { describe, expect, test } from 'vitest';

import {
  bootstrapRecoveryDelay,
  isTaskCoveredByHandoff,
  selectAutomaticRecoverySkipPredicate,
  selectRecoverySkipPredicate,
  shouldRunBootstrapRecovery,
  shouldScheduleBootstrapRecovery,
} from './recover-task-inbox.js';
import type { AssignedTask } from '../entities/assigned-task.js';

function task(overrides: Partial<AssignedTask> = {}): AssignedTask {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'in_progress',
    assignedTo: 'builder',
    updatedAt: 2_000,
    createdAt: 1_000,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
    ...overrides,
  };
}

describe('bootstrapRecoveryDelay', () => {
  test('doubles from 1s and caps at 30s', () => {
    const delay = (attempt: number) => bootstrapRecoveryDelay(attempt);
    expect([1, 2, 3, 4, 5, 6, 20].map(delay)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });
});

describe('shouldScheduleBootstrapRecovery', () => {
  test('schedules only when pending, not stopped, and no timer is set', () => {
    expect(
      shouldScheduleBootstrapRecovery({ stopped: false, timerScheduled: false, pending: true })
    ).toBe(true);
    expect(
      shouldScheduleBootstrapRecovery({ stopped: true, timerScheduled: false, pending: true })
    ).toBe(false);
    expect(
      shouldScheduleBootstrapRecovery({ stopped: false, timerScheduled: true, pending: true })
    ).toBe(false);
    expect(
      shouldScheduleBootstrapRecovery({ stopped: false, timerScheduled: false, pending: false })
    ).toBe(false);
  });
});

describe('shouldRunBootstrapRecovery', () => {
  test('runs only when pending and not stopped', () => {
    expect(shouldRunBootstrapRecovery({ stopped: false, pending: true })).toBe(true);
    expect(shouldRunBootstrapRecovery({ stopped: true, pending: true })).toBe(false);
    expect(shouldRunBootstrapRecovery({ stopped: false, pending: false })).toBe(false);
  });
});

describe('selectRecoverySkipPredicate', () => {
  const scope = { machineId: 'machine-1', chatroomId: 'room-1', selectedRole: 'builder' };

  test('accepts an in-scope acknowledged or in-progress task', () => {
    expect(selectRecoverySkipPredicate({ task: task(), ...scope })).toBeUndefined();
    expect(
      selectRecoverySkipPredicate({ task: task({ status: 'acknowledged' }), ...scope })
    ).toBeUndefined();
  });

  test('rejects a task from another machine first', () => {
    expect(
      selectRecoverySkipPredicate({
        task: task({
          status: 'pending',
          agentConfig: { role: 'reviewer', machineId: 'machine-2' },
        }),
        ...scope,
      })
    ).toBe('machine_mismatch');
  });

  test('rejects a non-recoverable status', () => {
    expect(selectRecoverySkipPredicate({ task: task({ status: 'pending' }), ...scope })).toBe(
      'status=pending'
    );
  });

  test('rejects another chatroom, role, or assignee', () => {
    expect(selectRecoverySkipPredicate({ task: task({ chatroomId: 'room-2' }), ...scope })).toBe(
      'chatroom_mismatch'
    );
    expect(
      selectRecoverySkipPredicate({
        task: task({ agentConfig: { role: 'Reviewer', machineId: 'machine-1' } }),
        ...scope,
      })
    ).toBe('role_mismatch');
    expect(selectRecoverySkipPredicate({ task: task({ assignedTo: 'reviewer' }), ...scope })).toBe(
      'assignee_mismatch'
    );
  });

  test('ignores role case and does not scope when the role or chatroom is absent', () => {
    expect(
      selectRecoverySkipPredicate({
        task: task({ agentConfig: { role: 'Builder', machineId: 'machine-1' } }),
        ...scope,
      })
    ).toBeUndefined();
    expect(
      selectRecoverySkipPredicate({
        task: task({ chatroomId: 'room-2' }),
        machineId: 'machine-1',
      })
    ).toBeUndefined();
  });
});

describe('selectAutomaticRecoverySkipPredicate', () => {
  test('skips parked tasks before pending releases', () => {
    expect(
      selectAutomaticRecoverySkipPredicate({
        alreadyParked: true,
        pendingTurnFailureRelease: true,
      })
    ).toBe('redelivery_exhausted');
    expect(
      selectAutomaticRecoverySkipPredicate({
        alreadyParked: true,
        pendingTurnFailureRelease: false,
      })
    ).toBe('redelivery_exhausted');
    expect(
      selectAutomaticRecoverySkipPredicate({
        alreadyParked: false,
        pendingTurnFailureRelease: true,
      })
    ).toBe('turn_failure_release_pending');
  });

  test('accepts a task with neither exclusion', () => {
    expect(
      selectAutomaticRecoverySkipPredicate({
        alreadyParked: false,
        pendingTurnFailureRelease: false,
      })
    ).toBeUndefined();
  });
});

describe('isTaskCoveredByHandoff', () => {
  test('is true only when the handoff lists the task', () => {
    expect(isTaskCoveredByHandoff(null, 'task-1')).toBe(false);
    expect(isTaskCoveredByHandoff({ taskIds: ['task-0'] }, 'task-1')).toBe(false);
    expect(isTaskCoveredByHandoff({ taskIds: ['task-0', 'task-1'] }, 'task-1')).toBe(true);
  });
});
