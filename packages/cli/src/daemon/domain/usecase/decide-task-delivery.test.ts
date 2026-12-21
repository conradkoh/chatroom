import { describe, expect, test } from 'vitest';

import {
  agentConfigOverrideForSlot,
  canDeliverTask,
  canReconcileRole,
  isDeliveringTask,
  sessionKeyFor,
  uncoveredNudgeSkipReason,
  type DeliverySlotView,
} from './decide-task-delivery.js';
import { AGENT_SLOT_STATE } from '../entities/agent-slot.js';

function slot(overrides: Partial<DeliverySlotView> = {}): DeliverySlotView {
  return { state: AGENT_SLOT_STATE.RUNNING, pid: 42, ...overrides };
}

describe('canReconcileRole', () => {
  test('rejects when a stop is requested', () => {
    expect(canReconcileRole(true, slot())).toBe(false);
  });

  test('rejects a missing slot', () => {
    expect(canReconcileRole(false, undefined)).toBe(false);
  });

  test('accepts a spawning slot', () => {
    expect(canReconcileRole(false, { state: AGENT_SLOT_STATE.SPAWNING })).toBe(true);
  });

  test('accepts a running slot with a pid', () => {
    expect(canReconcileRole(false, slot({ pid: 42 }))).toBe(true);
  });

  test('rejects a running slot without a pid', () => {
    expect(canReconcileRole(false, slot({ pid: undefined }))).toBe(false);
  });

  test('rejects idle and stopping slots', () => {
    expect(canReconcileRole(false, { state: AGENT_SLOT_STATE.IDLE })).toBe(false);
    expect(canReconcileRole(false, { state: AGENT_SLOT_STATE.STOPPING, pid: 42 })).toBe(false);
  });
});

describe('canDeliverTask', () => {
  test('rejects a task the role is already delivering', () => {
    expect(
      canDeliverTask({
        stopRequested: false,
        slot: slot(),
        activeTaskId: 'task-1',
        taskId: 'task-1',
      })
    ).toBe(false);
  });

  test('accepts another task while the role can reconcile', () => {
    expect(
      canDeliverTask({
        stopRequested: false,
        slot: slot(),
        activeTaskId: 'task-1',
        taskId: 'task-2',
      })
    ).toBe(true);
  });

  test('rejects when the role cannot reconcile', () => {
    expect(
      canDeliverTask({
        stopRequested: true,
        slot: slot(),
        activeTaskId: undefined,
        taskId: 'task-1',
      })
    ).toBe(false);
    expect(
      canDeliverTask({
        stopRequested: false,
        slot: undefined,
        activeTaskId: undefined,
        taskId: 'task-1',
      })
    ).toBe(false);
  });

  test('isDeliveringTask compares the active task identity', () => {
    expect(isDeliveringTask('task-1', 'task-1')).toBe(true);
    expect(isDeliveringTask('task-1', 'task-2')).toBe(false);
    expect(isDeliveringTask(undefined, 'task-1')).toBe(false);
  });
});

describe('uncoveredNudgeSkipReason', () => {
  const base = {
    slot: slot({ harnessSessionId: 'session-1', nativeTurnPhase: 'idle' }),
    eventPid: 42,
    eventHarnessSessionId: 'session-1',
    stopRequested: false,
    recoveryInProgress: false,
    activeTaskId: 'task-1',
    taskId: 'task-1',
    inboxStatus: 'in_progress',
  };

  test('allows the nudge when every guard holds', () => {
    expect(uncoveredNudgeSkipReason(base)).toBeUndefined();
  });

  test('skips when the slot is missing or not running', () => {
    expect(uncoveredNudgeSkipReason({ ...base, slot: undefined })).toBe('slot_not_running');
    expect(uncoveredNudgeSkipReason({ ...base, slot: { state: AGENT_SLOT_STATE.IDLE } })).toBe(
      'slot_not_running'
    );
  });

  test('skips when the pid changed', () => {
    expect(uncoveredNudgeSkipReason({ ...base, eventPid: 7 })).toBe('pid_changed');
  });

  test('skips when the harness session changed', () => {
    expect(uncoveredNudgeSkipReason({ ...base, eventHarnessSessionId: 'session-2' })).toBe(
      'session_changed'
    );
  });

  test('skips while a turn is not idle', () => {
    expect(
      uncoveredNudgeSkipReason({
        ...base,
        slot: slot({ harnessSessionId: 'session-1', nativeTurnPhase: 'turn_in_flight' }),
      })
    ).toBe('turn_not_idle');
  });

  test('skips when a stop is requested or a recovery is in progress', () => {
    expect(uncoveredNudgeSkipReason({ ...base, stopRequested: true })).toBe('stop_requested');
    expect(uncoveredNudgeSkipReason({ ...base, recoveryInProgress: true })).toBe(
      'recovery_in_progress'
    );
  });

  test('skips when the task is not active', () => {
    expect(uncoveredNudgeSkipReason({ ...base, activeTaskId: 'task-2' })).toBe('task_not_active');
    expect(uncoveredNudgeSkipReason({ ...base, activeTaskId: undefined })).toBe('task_not_active');
  });

  test('skips when the task left the active inbox statuses', () => {
    expect(uncoveredNudgeSkipReason({ ...base, inboxStatus: undefined })).toBe('task_not_in_inbox');
    expect(uncoveredNudgeSkipReason({ ...base, inboxStatus: 'completed' })).toBe(
      'task_not_in_inbox'
    );
  });
});

describe('sessionKeyFor', () => {
  test('distinguishes sessions of one process', () => {
    expect(sessionKeyFor(42, 'session-1')).toBe('42:session-1');
    expect(sessionKeyFor(42, undefined)).toBe('42:none');
  });
});

describe('agentConfigOverrideForSlot', () => {
  test('returns the config of a running slot with a complete identity', () => {
    expect(
      agentConfigOverrideForSlot({
        state: AGENT_SLOT_STATE.RUNNING,
        pid: 42,
        harness: 'claude-sdk',
        model: 'claude-sonnet',
        workingDir: '/work',
      })
    ).toEqual({ agentHarness: 'claude-sdk', model: 'claude-sonnet', workingDir: '/work' });
  });

  test('returns undefined when the slot is missing fields or not running', () => {
    expect(agentConfigOverrideForSlot(undefined)).toBeUndefined();
    expect(
      agentConfigOverrideForSlot({
        state: AGENT_SLOT_STATE.RUNNING,
        pid: undefined,
        harness: 'claude-sdk',
        model: 'claude-sonnet',
        workingDir: '/work',
      })
    ).toBeUndefined();
    expect(
      agentConfigOverrideForSlot({
        state: AGENT_SLOT_STATE.IDLE,
        pid: 42,
        harness: 'claude-sdk',
        model: 'claude-sonnet',
        workingDir: '/work',
      })
    ).toBeUndefined();
    expect(
      agentConfigOverrideForSlot({
        state: AGENT_SLOT_STATE.RUNNING,
        pid: 42,
        harness: 'claude-sdk',
        model: undefined,
        workingDir: '/work',
      })
    ).toBeUndefined();
  });
});
