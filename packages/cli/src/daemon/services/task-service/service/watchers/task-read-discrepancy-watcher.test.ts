import { describe, expect, it, vi } from 'vitest';

import { createTaskReadDiscrepancyWatcher } from './task-read-discrepancy-watcher.js';

describe('createTaskReadDiscrepancyWatcher', () => {
  it('evaluates on each interval, is idempotent on start, and stops cleanly', async () => {
    vi.useFakeTimers();
    try {
      const evaluate = vi.fn();
      const watcher = createTaskReadDiscrepancyWatcher({
        evaluate,
        isStopped: () => false,
        intervalMs: 1_000,
      });
      watcher.start();
      watcher.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(evaluate).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(evaluate).toHaveBeenCalledTimes(3);
      watcher.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(evaluate).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips evaluation while stopped', async () => {
    vi.useFakeTimers();
    try {
      let stopped = true;
      const evaluate = vi.fn();
      const watcher = createTaskReadDiscrepancyWatcher({
        evaluate,
        isStopped: () => stopped,
        intervalMs: 1_000,
      });
      watcher.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(evaluate).not.toHaveBeenCalled();
      stopped = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(evaluate).toHaveBeenCalledTimes(1);
      watcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('catches and logs rejected and thrown evaluations', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const evaluate = vi
        .fn()
        .mockRejectedValueOnce(new Error('async boom'))
        .mockImplementationOnce(() => {
          throw new Error('sync boom');
        });
      const watcher = createTaskReadDiscrepancyWatcher({
        evaluate,
        isStopped: () => false,
        intervalMs: 1_000,
      });
      watcher.start();
      await vi.advanceTimersByTimeAsync(1_000);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_000);
      await Promise.resolve();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('task-read discrepancy evaluation failed'),
        expect.any(Error)
      );
      watcher.stop();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});
