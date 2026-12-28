import { describe, expect, test } from 'vitest';

import {
  DIRECTED_STOP_REASONS,
  decideOfflineRestartAttempt,
  decideOfflineRestartConfig,
  isDirectedStopReason,
  offlineRestartStopBlockReason,
  selectOfflineRestartTask,
  type OfflineRestartAttemptInput,
} from './offline-agent-restart.js';
import type { AssignedTask } from '../entities/assigned-task.js';

const MACHINE = 'machine-1';

function task(
  taskId: string,
  overrides: Partial<AssignedTask> & { status?: AssignedTask['status'] } = {}
): AssignedTask {
  return {
    taskId,
    chatroomId: 'room-1',
    status: 'pending',
    assignedTo: 'builder',
    updatedAt: 1,
    createdAt: 1,
    agentConfig: { role: 'builder', machineId: MACHINE },
    ...overrides,
  } as AssignedTask;
}

const CONFIG = { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/work' };

function attemptInput(
  overrides: Partial<OfflineRestartAttemptInput> = {}
): OfflineRestartAttemptInput {
  return {
    slot: undefined,
    chatroomStopScopeActive: false,
    recoveryInProgress: false,
    otherRestartPending: false,
    tasks: [task('task-1')],
    machineId: MACHINE,
    isParked: () => false,
    config: CONFIG,
    configState: 'ready',
    ...overrides,
  };
}

describe('offline restart stop blocking', () => {
  test('every directed stop reason blocks a restart', () => {
    for (const reason of DIRECTED_STOP_REASONS) {
      expect(isDirectedStopReason(reason)).toBe(true);
      expect(
        offlineRestartStopBlockReason({
          stopRequested: true,
          expectedStopReason: reason,
          chatroomStopScopeActive: false,
        })
      ).toBe(`directed_stop:${reason}`);
    }
  });

  test('the automatic crash-cleanup stop does not block a restart', () => {
    expect(isDirectedStopReason('daemon.respawn')).toBe(false);
    expect(
      offlineRestartStopBlockReason({
        stopRequested: true,
        expectedStopReason: 'daemon.respawn',
        chatroomStopScopeActive: false,
      })
    ).toBeUndefined();
  });

  test('a directed reason without held stop intent does not block', () => {
    expect(
      offlineRestartStopBlockReason({
        stopRequested: false,
        expectedStopReason: 'user.stop',
        chatroomStopScopeActive: false,
      })
    ).toBeUndefined();
  });

  test('an active chatroom stop scope blocks a restart', () => {
    expect(
      offlineRestartStopBlockReason({
        stopRequested: false,
        expectedStopReason: undefined,
        chatroomStopScopeActive: true,
      })
    ).toBe('chatroom_stop_scope');
  });
});

describe('offline restart task qualification', () => {
  test.each(['pending', 'acknowledged', 'in_progress'] as const)(
    'qualifies a role with a %s local task',
    (status) => {
      const selected = selectOfflineRestartTask({
        tasks: [task('task-1', { status })],
        machineId: MACHINE,
        isParked: () => false,
      });
      expect(selected?.taskId).toBe('task-1');
    }
  );

  test('excludes a completed task', () => {
    const selected = selectOfflineRestartTask({
      tasks: [task('task-1', { status: 'completed' })],
      machineId: MACHINE,
      isParked: () => false,
    });
    expect(selected).toBeUndefined();
  });

  test('excludes a parked task', () => {
    const selected = selectOfflineRestartTask({
      tasks: [task('task-1')],
      machineId: MACHINE,
      isParked: (taskId) => taskId === 'task-1',
    });
    expect(selected).toBeUndefined();
  });

  test('qualifies on another active task when one task is parked', () => {
    const selected = selectOfflineRestartTask({
      tasks: [task('task-parked'), task('task-active')],
      machineId: MACHINE,
      isParked: (taskId) => taskId === 'task-parked',
    });
    expect(selected?.taskId).toBe('task-active');
  });

  test('excludes a task that belongs to another machine', () => {
    const selected = selectOfflineRestartTask({
      tasks: [task('task-1', { agentConfig: { role: 'builder', machineId: 'other-machine' } })],
      machineId: MACHINE,
      isParked: () => false,
    });
    expect(selected).toBeUndefined();
  });

  test('does not qualify a role with no local task', () => {
    expect(
      selectOfflineRestartTask({ tasks: [], machineId: MACHINE, isParked: () => false })
    ).toBeUndefined();
  });
});

describe('offline restart configuration decision', () => {
  const slot = { harness: 'slot-harness', model: 'slot-model', workingDir: '/slot' };

  test('uses applied configuration over slot values', () => {
    expect(decideOfflineRestartConfig({ slot, config: CONFIG, configState: 'ready' })).toEqual({
      kind: 'start',
      agentHarness: 'cursor-sdk',
      model: 'model-1',
      workingDir: '/work',
    });
  });

  test('falls back to slot values when no configuration is present and not absent', () => {
    expect(decideOfflineRestartConfig({ slot, config: undefined, configState: 'ready' })).toEqual({
      kind: 'start',
      agentHarness: 'slot-harness',
      model: 'slot-model',
      workingDir: '/slot',
    });
  });

  test('keeps the ladder armed while the configuration is syncing', () => {
    expect(decideOfflineRestartConfig({ slot, config: undefined, configState: 'syncing' })).toEqual(
      { kind: 'wait', reason: 'config_syncing' }
    );
  });

  test('ends the ladder when the configuration is absent, even with slot fallback', () => {
    expect(decideOfflineRestartConfig({ slot, config: undefined, configState: 'absent' })).toEqual({
      kind: 'end',
      reason: 'config_absent',
    });
  });

  test('ends the ladder when no configuration or slot values exist', () => {
    expect(
      decideOfflineRestartConfig({ slot: undefined, config: undefined, configState: 'ready' })
    ).toEqual({ kind: 'end', reason: 'config_absent' });
  });

  test('ends the ladder when a configuration entry is incomplete', () => {
    expect(
      decideOfflineRestartConfig({
        slot: undefined,
        config: { agentHarness: '', model: 'model-1', workingDir: '/work' },
        configState: 'ready',
      })
    ).toEqual({ kind: 'end', reason: 'config_missing' });
  });
});

describe('offline restart attempt decision', () => {
  test('starts with the qualifying task and applied configuration', () => {
    expect(decideOfflineRestartAttempt(attemptInput())).toEqual({
      kind: 'start',
      taskId: 'task-1',
      agentHarness: 'cursor-sdk',
      model: 'model-1',
      workingDir: '/work',
    });
  });

  test('ends when a directed stop intent is held', () => {
    expect(
      decideOfflineRestartAttempt(
        attemptInput({
          slot: { state: 'idle', stopRequested: true, expectedStopReason: 'user.stop' },
        })
      )
    ).toEqual({ kind: 'end', reason: 'directed_stop:user.stop' });
  });

  test('allows the automatic crash-cleanup stop intent', () => {
    expect(
      decideOfflineRestartAttempt(
        attemptInput({
          slot: { state: 'idle', stopRequested: true, expectedStopReason: 'daemon.respawn' },
        })
      )
    ).toMatchObject({ kind: 'start', taskId: 'task-1' });
  });

  test('ends when the agent is already running', () => {
    expect(
      decideOfflineRestartAttempt(attemptInput({ slot: { state: 'running', pid: 42 } }))
    ).toEqual({
      kind: 'end',
      reason: 'agent_running',
    });
  });

  test('waits while the slot is spawning or stopping', () => {
    expect(decideOfflineRestartAttempt(attemptInput({ slot: { state: 'spawning' } }))).toEqual({
      kind: 'wait',
      reason: 'slot_spawning',
    });
    expect(decideOfflineRestartAttempt(attemptInput({ slot: { state: 'stopping' } }))).toEqual({
      kind: 'wait',
      reason: 'slot_stopping',
    });
  });

  test('waits while role recovery is in progress', () => {
    expect(decideOfflineRestartAttempt(attemptInput({ recoveryInProgress: true }))).toEqual({
      kind: 'wait',
      reason: 'recovery_in_progress',
    });
  });

  test('ends when another restart is pending', () => {
    expect(decideOfflineRestartAttempt(attemptInput({ otherRestartPending: true }))).toEqual({
      kind: 'end',
      reason: 'respawn_retry_pending',
    });
  });

  test('ends when no qualifying task remains', () => {
    expect(decideOfflineRestartAttempt(attemptInput({ tasks: [] }))).toEqual({
      kind: 'end',
      reason: 'no_qualifying_task',
    });
  });

  test('waits while the applied configuration is syncing', () => {
    expect(
      decideOfflineRestartAttempt(attemptInput({ config: undefined, configState: 'syncing' }))
    ).toEqual({ kind: 'wait', reason: 'config_syncing' });
  });

  test('ends when the applied configuration is absent', () => {
    expect(
      decideOfflineRestartAttempt(attemptInput({ config: undefined, configState: 'absent' }))
    ).toEqual({ kind: 'end', reason: 'config_absent' });
  });
});
