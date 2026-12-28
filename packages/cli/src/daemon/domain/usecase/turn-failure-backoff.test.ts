import { describe, expect, test } from 'vitest';

import {
  offlineRestartRetryDelay,
  recoveryRetryDelay,
  respawnRetryDelay,
  turnFailureReleaseDelay,
  turnFailureReleaseKey,
  turnFailureReleasePrefix,
  turnFailureReleaseSkipReason,
} from './turn-failure-backoff.js';

describe('turn-failure release keys', () => {
  test('lower-cases the role in the release key', () => {
    expect(
      turnFailureReleaseKey({ chatroomId: 'room-a', role: 'Reviewer', taskId: 'task-1' })
    ).toBe('room-a:reviewer:task-1');
  });

  test('the prefix selects every release key for one chatroom and role', () => {
    const key = turnFailureReleaseKey({ chatroomId: 'room-a', role: 'Reviewer', taskId: 't' });
    expect(key.startsWith(turnFailureReleasePrefix('room-a', 'Reviewer'))).toBe(true);
    expect(key.startsWith(turnFailureReleasePrefix('room-a', 'Builder'))).toBe(false);
  });
});

describe('retry ladders', () => {
  test('the provider-failure release waits 5s base with jitter below the 60s cap', () => {
    expect(turnFailureReleaseDelay(1)).toBeGreaterThanOrEqual(4_000);
    expect(turnFailureReleaseDelay(1)).toBeLessThanOrEqual(6_000);
    expect(turnFailureReleaseDelay(20)).toBeGreaterThanOrEqual(48_000);
    expect(turnFailureReleaseDelay(20)).toBeLessThanOrEqual(60_000);
  });

  test('role recovery doubles from 1s and caps at 30s', () => {
    expect(recoveryRetryDelay(1)).toBe(1_000);
    expect(recoveryRetryDelay(2)).toBe(2_000);
    expect(recoveryRetryDelay(3)).toBe(4_000);
    expect(recoveryRetryDelay(20)).toBe(30_000);
  });

  test('respawn start retries double from 1s and cap at 10 minutes', () => {
    expect(respawnRetryDelay(1)).toBe(1_000);
    expect(respawnRetryDelay(2)).toBe(2_000);
    expect(respawnRetryDelay(20)).toBe(600_000);
  });

  test('offline restart retries double from 1s and cap at 15 seconds', () => {
    expect(offlineRestartRetryDelay(1)).toBe(1_000);
    expect(offlineRestartRetryDelay(2)).toBe(2_000);
    expect(offlineRestartRetryDelay(3)).toBe(4_000);
    expect(offlineRestartRetryDelay(4)).toBe(8_000);
    expect(offlineRestartRetryDelay(5)).toBe(15_000);
    expect(offlineRestartRetryDelay(8)).toBe(15_000);
    expect(offlineRestartRetryDelay(50)).toBe(15_000);
  });
});

describe('turnFailureReleaseSkipReason', () => {
  test('skips when the task is no longer in progress', () => {
    expect(
      turnFailureReleaseSkipReason({ inboxStatus: 'pending', activeTaskId: undefined, taskId: 't' })
    ).toBe('task_not_current');
    expect(
      turnFailureReleaseSkipReason({
        inboxStatus: 'acknowledged',
        activeTaskId: undefined,
        taskId: 't',
      })
    ).toBe('task_not_current');
    expect(
      turnFailureReleaseSkipReason({
        inboxStatus: undefined,
        activeTaskId: undefined,
        taskId: 't',
      })
    ).toBe('task_not_current');
  });

  test('skips when the task is the active task', () => {
    expect(
      turnFailureReleaseSkipReason({ inboxStatus: 'in_progress', activeTaskId: 't', taskId: 't' })
    ).toBe('task_active');
  });

  test('allows the release for an in-progress task that is not active', () => {
    expect(
      turnFailureReleaseSkipReason({
        inboxStatus: 'in_progress',
        activeTaskId: 'other',
        taskId: 't',
      })
    ).toBeUndefined();
    expect(
      turnFailureReleaseSkipReason({
        inboxStatus: 'in_progress',
        activeTaskId: undefined,
        taskId: 't',
      })
    ).toBeUndefined();
  });
});
