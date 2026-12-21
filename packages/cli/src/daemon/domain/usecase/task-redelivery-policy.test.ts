import { describe, expect, test } from 'vitest';

import {
  planRetryWarningAfterTurn,
  planTurnFailure,
  planUncoveredTurnEnd,
  redeliveryKey,
  roleKeyPrefix,
  roleScopedKeys,
  type TurnFailurePlan,
} from './task-redelivery-policy.js';

describe('redelivery keys', () => {
  test('the task key ignores role case', () => {
    expect(redeliveryKey('room-1', 'Builder', 'task-1')).toBe('room-1:builder:task-1');
  });

  test('the role prefix matches every task of that role only', () => {
    const prefix = roleKeyPrefix('room-1', 'Builder');
    expect(
      roleScopedKeys(prefix, [
        'room-1:builder:task-1',
        'room-1:reviewer:task-1',
        'room-2:builder:task-1',
      ])
    ).toEqual(['room-1:builder:task-1']);
  });
});

describe('planTurnFailure', () => {
  test('counts attempts from 1 and records the warning above the threshold', () => {
    const plans: TurnFailurePlan[] = [undefined, 1, 2, 3, 4].map((failureCount) =>
      planTurnFailure({ alreadyParked: false, failureCount })
    );

    expect(plans.map((plan) => plan.attempts)).toEqual([1, 2, 3, 4, 5]);
    expect(plans.map((plan) => plan.recordRetryWarning)).toEqual([false, false, false, true, true]);
    expect(plans.map((plan) => plan.warnRetrying)).toEqual([false, false, false, true, false]);
    expect(plans.every((plan) => !plan.parked)).toBe(true);
  });

  test('a parked task keeps its attempt count and records no warning', () => {
    expect(planTurnFailure({ alreadyParked: true, failureCount: 2 })).toEqual({
      attempts: 2,
      parked: true,
      recordRetryWarning: false,
      warnRetrying: false,
    });
    expect(planTurnFailure({ alreadyParked: true, failureCount: undefined })).toEqual({
      attempts: 0,
      parked: true,
      recordRetryWarning: false,
      warnRetrying: false,
    });
  });

  test('a custom threshold moves the warning point', () => {
    expect(planTurnFailure({ alreadyParked: false, failureCount: 0, threshold: 0 })).toEqual({
      attempts: 1,
      parked: false,
      recordRetryWarning: true,
      warnRetrying: true,
    });
  });
});

describe('planRetryWarningAfterTurn', () => {
  test('clears a warning this run wrote', () => {
    expect(planRetryWarningAfterTurn({ hasWrittenWarning: true, hasProbed: false })).toBe('clear');
    expect(planRetryWarningAfterTurn({ hasWrittenWarning: true, hasProbed: true })).toBe('clear');
  });

  test('probes once when no warning was written and none was probed', () => {
    expect(planRetryWarningAfterTurn({ hasWrittenWarning: false, hasProbed: false })).toBe(
      'probe'
    );
  });

  test('skips after the probe decision', () => {
    expect(planRetryWarningAfterTurn({ hasWrittenWarning: false, hasProbed: true })).toBe('skip');
  });
});

describe('planUncoveredTurnEnd', () => {
  test('a parked task stays parked and commits nothing', () => {
    expect(
      planUncoveredTurnEnd({
        alreadyParked: true,
        failureCount: 2,
        ladderEntry: { nudgedSessionKey: 'A', sessionRestarts: 1 },
        sessionKey: 'A',
      })
    ).toEqual({
      action: 'park',
      alreadyParked: true,
      clearFailureCount: false,
      parkNow: false,
      nextLadderEntry: { nudgedSessionKey: 'A', sessionRestarts: 1 },
    });
  });

  test('a fresh task nudges and keeps the ladder entry', () => {
    expect(
      planUncoveredTurnEnd({
        alreadyParked: false,
        failureCount: 2,
        ladderEntry: undefined,
        sessionKey: 'A',
      })
    ).toEqual({
      action: 'nudge',
      alreadyParked: false,
      clearFailureCount: true,
      parkNow: false,
      nextLadderEntry: undefined,
    });
  });

  test('a nudged task commits the session restart before any side effect', () => {
    expect(
      planUncoveredTurnEnd({
        alreadyParked: false,
        failureCount: 2,
        ladderEntry: { nudgedSessionKey: 'A', sessionRestarts: 0 },
        sessionKey: 'A',
      })
    ).toEqual({
      action: 'restart-session',
      alreadyParked: false,
      clearFailureCount: true,
      parkNow: false,
      nextLadderEntry: { nudgedSessionKey: undefined, sessionRestarts: 1 },
    });
  });

  test('an exhausted ladder parks now', () => {
    expect(
      planUncoveredTurnEnd({
        alreadyParked: false,
        failureCount: 2,
        ladderEntry: { nudgedSessionKey: 'A', sessionRestarts: 1 },
        sessionKey: 'A',
      })
    ).toEqual({
      action: 'park',
      alreadyParked: false,
      clearFailureCount: true,
      parkNow: true,
      nextLadderEntry: { nudgedSessionKey: 'A', sessionRestarts: 1 },
    });
  });

  test('an unavailable nudge goes straight to the restart step', () => {
    expect(
      planUncoveredTurnEnd({
        alreadyParked: false,
        failureCount: undefined,
        ladderEntry: undefined,
        sessionKey: 'A',
        nudgeUnavailable: true,
      })
    ).toEqual({
      action: 'restart-session',
      alreadyParked: false,
      clearFailureCount: true,
      parkNow: false,
      nextLadderEntry: { nudgedSessionKey: undefined, sessionRestarts: 1 },
    });
  });
});
