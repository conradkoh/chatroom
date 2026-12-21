import { describe, expect, it } from 'vitest';

import {
  decideTaskReadDiscrepancy,
  evaluateTaskReadDiscrepancies,
  isTaskWorkEvidenceFresh,
  nextTaskWorkEvidence,
  planTaskReadIntent,
  shouldPruneTaskReadIntentToken,
  type BackendTaskStatusView,
  type TaskWorkEvidence,
} from './evaluate-task-read-discrepancies.js';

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

function taskArgs() {
  return { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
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

describe('nextTaskWorkEvidence', () => {
  it('starts a new episode when evidence is absent', () => {
    expect(nextTaskWorkEvidence(undefined, { ...taskArgs(), at: 5_000 })).toEqual({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      firstEvidenceAt: 5_000,
      lastEvidenceAt: 5_000,
    });
  });

  it('extends fresh evidence and keeps the first evidence time', () => {
    expect(nextTaskWorkEvidence(evidence(), { ...taskArgs(), at: 80_000 })).toEqual({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      firstEvidenceAt: 1_000,
      lastEvidenceAt: 80_000,
    });
  });

  it('keeps the later timestamp when signals arrive out of order', () => {
    expect(nextTaskWorkEvidence(evidence(), { ...taskArgs(), at: 20_000 })).toEqual({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      firstEvidenceAt: 1_000,
      lastEvidenceAt: 30_000,
    });
  });

  it('starts a new episode when evidence is stale', () => {
    expect(nextTaskWorkEvidence(evidence(), { ...taskArgs(), at: 90_001 })).toEqual({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      firstEvidenceAt: 90_001,
      lastEvidenceAt: 90_001,
    });
  });

  it('extends evidence exactly at the freshness boundary', () => {
    expect(nextTaskWorkEvidence(evidence(), { ...taskArgs(), at: 90_000 })).toEqual({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      firstEvidenceAt: 1_000,
      lastEvidenceAt: 90_000,
    });
  });
});

describe('planTaskReadIntent', () => {
  it('requests a read for an unrequested startable revision', () => {
    expect(
      planTaskReadIntent({
        backendStatus: { status: 'pending', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({
      request: true,
      token: 'pending:2000',
      expectedStatus: 'pending',
      expectedUpdatedAt: 2_000,
    });
  });

  it('requests nothing without a backend status or for in_progress', () => {
    expect(
      planTaskReadIntent({ backendStatus: undefined, requestedToken: undefined })
    ).toEqual({ request: false });
    expect(
      planTaskReadIntent({
        backendStatus: { status: 'in_progress', updatedAt: 2_000 },
        requestedToken: undefined,
      })
    ).toEqual({ request: false });
  });

  it('requests nothing for the same requested token', () => {
    expect(
      planTaskReadIntent({
        backendStatus: { status: 'acknowledged', updatedAt: 2_000 },
        requestedToken: 'acknowledged:2000',
      })
    ).toEqual({ request: false });
  });
});

describe('shouldPruneTaskReadIntentToken', () => {
  it('keeps an absent token', () => {
    expect(shouldPruneTaskReadIntentToken(undefined, 'pending', 2_000)).toBe(false);
  });

  it('keeps the token of the current revision', () => {
    expect(shouldPruneTaskReadIntentToken('pending:2000', 'pending', 2_000)).toBe(false);
  });

  it('prunes a token for an older revision or another status', () => {
    expect(shouldPruneTaskReadIntentToken('pending:1000', 'pending', 2_000)).toBe(true);
    expect(shouldPruneTaskReadIntentToken('pending:2000', 'acknowledged', 2_000)).toBe(true);
  });
});

describe('evaluateTaskReadDiscrepancies', () => {
  const key = 'room-1:builder:task-1';

  it('reports a drop for stale evidence and an enqueue for a due revision', () => {
    const stale = { ...evidence({ taskId: 'task-stale' }), lastEvidenceAt: 1_000 };
    const due = evidence();
    const backendStatuses = new Map<string, BackendTaskStatusView>([
      ['room-1:builder:task-stale', { status: 'pending', updatedAt: 2_000 }],
      [key, { status: 'acknowledged', updatedAt: 2_500 }],
    ]);
    const workEvidence = new Map<string, TaskWorkEvidence>([
      ['room-1:builder:task-stale', stale],
      [key, due],
    ]);

    expect(
      evaluateTaskReadDiscrepancies({
        now: 90_000,
        workEvidence,
        backendStatuses,
        readIntentTokens: new Map([[key, 'acknowledged:1_000']]),
      })
    ).toEqual([
      {
        key: 'room-1:builder:task-stale',
        evidence: stale,
        decision: { action: 'drop-evidence' },
      },
      {
        key,
        evidence: due,
        decision: {
          action: 'enqueue',
          expectedStatus: 'acknowledged',
          expectedUpdatedAt: 2_500,
        },
      },
    ]);
  });

  it('omits entries that need no action', () => {
    expect(
      evaluateTaskReadDiscrepancies({
        now: 31_000,
        workEvidence: new Map([[key, evidence()]]),
        backendStatuses: new Map([[key, { status: 'in_progress', updatedAt: 2_000 }]]),
        readIntentTokens: new Map(),
      })
    ).toEqual([]);
  });
});
