import { describe, expect, it, vi } from 'vitest';

import {
  createTaskReadDiscrepancyWatcher,
  decideTaskReadDiscrepancy,
  isTaskWorkEvidenceFresh,
  type TaskWorkEvidence,
} from './task-read-discrepancy-watcher.js';

function evidence(overrides: Partial<TaskWorkEvidence> = {}): TaskWorkEvidence {
  return {
    chatroomId: 'room-1',
    role: 'builder',
    taskId: 'task-1',
    firstEvidenceAt: 1_000,
    lastEvidenceAt: 30_000,
    ...overrides,
  };
}

describe('decideTaskReadDiscrepancy', () => {
  it('enqueues a fresh acknowledged discrepancy at the threshold', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 31_000,
        evidence: evidence(),
        backendStatus: { status: 'acknowledged', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({
      action: 'enqueue',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 2_000,
    });
  });

  it('enqueues a fresh pending discrepancy at the threshold', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 31_000,
        evidence: evidence(),
        backendStatus: { status: 'pending', updatedAt: 2_500 },
        requestedToken: 'pending:2_000',
      })
    ).toEqual({
      action: 'enqueue',
      expectedStatus: 'pending',
      expectedUpdatedAt: 2_500,
    });
  });

  it('does not enqueue before the evidence episode reaches the threshold', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 30_999,
        evidence: evidence(),
        backendStatus: { status: 'acknowledged', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({ action: 'none' });
  });

  it('drops evidence older than the freshness window', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 90_001,
        evidence: evidence({ lastEvidenceAt: 30_000 }),
        backendStatus: { status: 'acknowledged', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({ action: 'drop-evidence' });
  });

  it('keeps evidence exactly at the freshness boundary', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 90_000,
        evidence: evidence({ lastEvidenceAt: 30_000 }),
        backendStatus: { status: 'acknowledged', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({
      action: 'enqueue',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 2_000,
    });
  });

  it('returns none without backend status or for in_progress', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 31_000,
        evidence: evidence(),
        backendStatus: undefined,
        requestedToken: undefined,
      })
    ).toEqual({ action: 'none' });
    expect(
      decideTaskReadDiscrepancy({
        now: 31_000,
        evidence: evidence(),
        backendStatus: { status: 'in_progress', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({ action: 'none' });
  });

  it('does not enqueue the same requested revision token', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 31_000,
        evidence: evidence(),
        backendStatus: { status: 'acknowledged', updatedAt: 2_000 },
        requestedToken: 'acknowledged:2000',
      })
    ).toEqual({ action: 'none' });
  });

  it('supports custom threshold and freshness overrides', () => {
    expect(
      decideTaskReadDiscrepancy({
        now: 2_000,
        evidence: evidence({ firstEvidenceAt: 1_000, lastEvidenceAt: 1_500 }),
        backendStatus: { status: 'pending', updatedAt: 5 },
        requestedToken: undefined,
        thresholdMs: 1_000,
        freshnessMs: 1_000,
      })
    ).toEqual({ action: 'enqueue', expectedStatus: 'pending', expectedUpdatedAt: 5 });
    expect(
      decideTaskReadDiscrepancy({
        now: 2_501,
        evidence: evidence({ firstEvidenceAt: 1_000, lastEvidenceAt: 1_500 }),
        backendStatus: { status: 'pending', updatedAt: 5 },
        requestedToken: undefined,
        thresholdMs: 1_000,
        freshnessMs: 1_000,
      })
    ).toEqual({ action: 'drop-evidence' });
  });
});

describe('isTaskWorkEvidenceFresh', () => {
  it('treats evidence exactly at the freshness boundary as fresh', () => {
    expect(isTaskWorkEvidenceFresh(evidence({ lastEvidenceAt: 30_000 }), 90_000)).toBe(true);
  });

  it('treats evidence 1 ms past the freshness boundary as stale', () => {
    expect(isTaskWorkEvidenceFresh(evidence({ lastEvidenceAt: 30_000 }), 90_001)).toBe(false);
  });

  it('treats missing evidence as stale', () => {
    expect(isTaskWorkEvidenceFresh(undefined, 90_000)).toBe(false);
  });
});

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
