/**
 * Task projection entity — literal validator sync.
 *
 * The projection statuses and the sync-failure state and reason tuples are
 * stored through Convex validators. A change to one list alone fails this spec.
 */

import { describe, expect, test } from 'vitest';

import {
  TASK_SYNC_FAILURE_ERROR_MAX_LENGTH,
  TASK_SYNC_FAILURE_REASONS,
  TASK_SYNC_FAILURE_STATES,
  TASK_PROJECTION_STATUSES,
  isValidTaskProjectionOrder,
  taskProjectionStatusValidator,
  taskSyncFailureValidator,
} from './task-projection';

function validatorMembers(validator: unknown): string[] {
  return (validator as { members: readonly { value: string }[] }).members.map(
    (member) => member.value
  );
}

describe('task projection literal domains', () => {
  test('projection status validator matches the four daemon statuses', () => {
    expect(TASK_PROJECTION_STATUSES).toEqual([
      'pending',
      'acknowledged',
      'in_progress',
      'completed',
    ]);
    expect(validatorMembers(taskProjectionStatusValidator)).toEqual([
      'pending',
      'acknowledged',
      'in_progress',
      'completed',
    ]);
  });

  test('sync failure state validator matches the two states', () => {
    expect(TASK_SYNC_FAILURE_STATES).toEqual(['retrying', 'failed']);
    expect(validatorMembers(taskSyncFailureValidator.fields.state)).toEqual(['retrying', 'failed']);
  });

  test('sync failure reason validator matches the four writable reasons', () => {
    expect(TASK_SYNC_FAILURE_REASONS).toEqual([
      'send_error',
      'backend_rejected',
      'superseded',
      'invalid_fact',
    ]);
    expect(validatorMembers(taskSyncFailureValidator.fields.reason)).toEqual([
      'send_error',
      'backend_rejected',
      'superseded',
      'invalid_fact',
    ]);
  });

  test('sync failure error summary caps at 500 characters', () => {
    expect(TASK_SYNC_FAILURE_ERROR_MAX_LENGTH).toBe(500);
  });

  test('projection order accepts only non-negative integers', () => {
    expect(isValidTaskProjectionOrder({ journalId: 'journal-a', sequence: 0 })).toBe(true);
    expect(isValidTaskProjectionOrder({ journalId: 'journal-a', sequence: 7 })).toBe(true);
    expect(isValidTaskProjectionOrder({ journalId: 'journal-a', sequence: -1 })).toBe(false);
    expect(isValidTaskProjectionOrder({ journalId: 'journal-a', sequence: 1.5 })).toBe(false);
  });
});
