import { describe, expect, it } from 'vitest';

import {
  isTaskWorkEvidenceFresh,
  nextTaskWorkEvidence,
  type TaskWorkEvidence,
} from './task-work-evidence.js';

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
