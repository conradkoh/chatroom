import { IN_PROGRESS_TASK_RECHECK_MS } from '@workspace/backend/config/reliability.js';
import { describe, expect, it, vi } from 'vitest';

import { createInProgressTaskReconciliationWatcher } from './in-progress-task-reconciliation-watcher.js';
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import { TaskInboxState } from '../../../../infrastructure/inbox/task-inbox-state.js';

function task(overrides: Partial<AssignedTask> = {}): AssignedTask {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'in_progress',
    assignedTo: 'builder',
    updatedAt: 1,
    createdAt: 1,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
    ...overrides,
  };
}

describe('createInProgressTaskReconciliationWatcher', () => {
  it('notifies every IN_PROGRESS_TASK_RECHECK_MS while shouldRecheck is true', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(inProgress);
      expect(watcher.countForRole('room-1', 'builder')).toBe(1);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS - 1);
      expect(notify).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenLastCalledWith({ kind: 'in-progress-recheck', task: inProgress });

      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(2);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops when the task leaves in_progress', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(inProgress);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);

      taskState.markStatus('room-1', 'builder', 'task-1', 'pending', 2);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(watcher.countForRole('room-1', 'builder')).toBe(0);

      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS * 2);
      expect(notify).toHaveBeenCalledTimes(1);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops when shouldRecheck returns false', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      let recheck = true;
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => recheck,
      });

      watcher.watch(inProgress);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);

      recheck = false;
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(watcher.countForRole('room-1', 'builder')).toBe(0);

      recheck = true;
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS * 2);
      expect(notify).toHaveBeenCalledTimes(1);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops on clearRole', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(inProgress);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);

      watcher.clearRole('room-1', 'builder');
      expect(watcher.countForRole('room-1', 'builder')).toBe(0);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS * 2);
      expect(notify).toHaveBeenCalledTimes(1);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops on stop', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(inProgress);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);

      watcher.stop();
      expect(watcher.countForRole('room-1', 'builder')).toBe(0);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS * 2);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not watch a pending or acknowledged task', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const pending = task({ taskId: 'task-pending', status: 'pending' });
      const acknowledged = task({ taskId: 'task-acked', status: 'acknowledged' });
      taskState.upsert([pending, acknowledged]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(pending);
      watcher.watch(acknowledged);
      expect(watcher.countForRole('room-1', 'builder')).toBe(0);

      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS * 2);
      expect(notify).not.toHaveBeenCalled();
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes the current task and now() to shouldRecheck', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      const shouldRecheck = vi.fn(() => true);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck,
        now: () => 123_456,
      });

      watcher.watch(inProgress);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);

      expect(shouldRecheck).toHaveBeenCalledWith(inProgress, 123_456);
      expect(notify).toHaveBeenCalledTimes(1);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears one task without stopping another task timer', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const first = task({ taskId: 'task-first' });
      const second = task({ taskId: 'task-second' });
      taskState.upsert([first, second]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(first);
      watcher.watch(second);
      expect(watcher.countForRole('room-1', 'builder')).toBe(2);

      watcher.clear('room-1', 'builder', 'task-first');
      expect(watcher.countForRole('room-1', 'builder')).toBe(1);
      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);

      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenLastCalledWith({ kind: 'in-progress-recheck', task: second });
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps one timer for a repeated watch of the same task', async () => {
    vi.useFakeTimers();
    try {
      const taskState = new TaskInboxState();
      const inProgress = task();
      taskState.upsert([inProgress]);
      const notify = vi.fn(async () => undefined);
      const watcher = createInProgressTaskReconciliationWatcher({
        taskState,
        notify,
        isStopped: () => false,
        shouldRecheck: () => true,
      });

      watcher.watch(inProgress);
      watcher.watch(inProgress);
      expect(watcher.countForRole('room-1', 'builder')).toBe(1);

      await vi.advanceTimersByTimeAsync(IN_PROGRESS_TASK_RECHECK_MS);
      expect(notify).toHaveBeenCalledTimes(1);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
