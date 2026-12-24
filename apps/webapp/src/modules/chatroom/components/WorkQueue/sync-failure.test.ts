import { describe, expect, it } from 'vitest';

import {
  describeSyncFailure,
  type TaskSyncFailure,
  type TaskSyncFailureReason,
  type TaskSyncFailureState,
} from './sync-failure';

const BASE: TaskSyncFailure = {
  state: 'retrying',
  reason: 'send_error',
  error: 'FetchError: Could not reach Convex',
  attempts: 2,
  firstFailureAt: 1000,
  lastAttemptAt: 2000,
};

describe('describeSyncFailure', () => {
  it('describes a retrying failure with the attempt count and error in the tooltip', () => {
    expect(describeSyncFailure(BASE)).toEqual({
      text: 'Task status sync retrying',
      title:
        'Task status sync retrying — attempt 2. The daemon retries automatically. FetchError: Could not reach Convex',
      reasonLabel: 'Send error',
    });
  });

  it.each([
    ['send_error', 'Send error'],
    ['backend_rejected', 'Server rejected the update'],
    ['superseded', 'Server status differs'],
    ['invalid_fact', 'Invalid update'],
  ] as const)('labels the %s reason as %s', (reason, label) => {
    const copy = describeSyncFailure({ ...BASE, state: 'failed', reason });

    expect(copy).toEqual({
      text: 'Task status sync failed',
      title: `Task status sync failed — ${label}. FetchError: Could not reach Convex`,
      reasonLabel: label,
    });
  });

  it('replaces underscores with spaces for an unknown reason code', () => {
    const copy = describeSyncFailure({
      ...BASE,
      state: 'failed',
      // Simulates a reason code from a newer backend than this webapp build.
      reason: 'new_reason_code' as TaskSyncFailureReason,
    });

    expect(copy.reasonLabel).toBe('new reason code');
    expect(copy.title).toBe(
      'Task status sync failed — new reason code. FetchError: Could not reach Convex'
    );
  });

  it('uses the failed copy for an unknown state', () => {
    const copy = describeSyncFailure({
      ...BASE,
      // Simulates a state from a newer backend than this webapp build.
      state: 'mystery' as TaskSyncFailureState,
    });

    expect(copy.text).toBe('Task status sync failed');
    expect(copy.title).toBe(
      'Task status sync failed — Send error. FetchError: Could not reach Convex'
    );
    expect(copy.reasonLabel).toBe('Send error');
  });
});
