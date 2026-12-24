/**
 * `task_complete` completion policy tests.
 *
 * The task-service ports are fake functions; the tests observe how many
 * completions and reconciles the command requests and what it logs.
 */
import { describe, expect, test, vi } from 'vitest';

import { completeTaskCommand } from './complete-task-command.js';

const event = { chatroomId: 'room-1', role: 'planner', taskId: 'task-1' };

function build(results: boolean[]) {
  const completeTask = vi.fn(() => results.shift() ?? false);
  const reconcileTasksFromBackend = vi.fn(async () => undefined);
  const log = vi.fn();
  const deps = { completeTask, reconcileTasksFromBackend, log };
  return {
    deps,
    completeTask,
    reconcileTasksFromBackend,
    log,
    run: () => completeTaskCommand(deps, event),
  };
}

describe('completeTaskCommand', () => {
  test('completes once and never reconciles when the local store completes the task', async () => {
    const { completeTask, reconcileTasksFromBackend, log, run } = build([true]);

    await run();

    expect(completeTask).toHaveBeenCalledTimes(1);
    expect(completeTask).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'planner',
      taskId: 'task-1',
    });
    expect(reconcileTasksFromBackend).not.toHaveBeenCalled();
    const message = log.mock.calls[0]?.[0] as string;
    expect(message).toContain('completed=true');
    expect(message).not.toContain('reconciled=true');
  });

  test('reconciles once and retries when the first completion fails', async () => {
    const { completeTask, reconcileTasksFromBackend, log, run } = build([false, true]);

    await run();

    expect(reconcileTasksFromBackend).toHaveBeenCalledTimes(1);
    expect(completeTask).toHaveBeenCalledTimes(2);
    const message = log.mock.calls[0]?.[0] as string;
    expect(message).toContain('completed=true reconciled=true');
  });

  test('resolves without throwing when the retry also fails', async () => {
    const { completeTask, reconcileTasksFromBackend, log, run } = build([false, false]);

    await expect(run()).resolves.toBeUndefined();

    expect(reconcileTasksFromBackend).toHaveBeenCalledTimes(1);
    expect(completeTask).toHaveBeenCalledTimes(2);
    const message = log.mock.calls[0]?.[0] as string;
    expect(message).toContain('completed=false reconciled=true');
  });
});
