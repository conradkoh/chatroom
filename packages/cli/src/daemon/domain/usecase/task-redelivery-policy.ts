/**
 * Redelivery policy for the daemon task service.
 *
 * The task service stores turn-failure counters, uncovered-turn ladder entries,
 * and the parked set in the durable task state repository; retry-warning
 * bookkeeping stays in memory. This module holds
 * the pure decisions: key shapes, the retry-warning threshold, the next
 * uncovered-turn step, and the retry-warning lifecycle.
 */
import {
  decideUncoveredTurnEnd,
  withSessionRestart,
  type UncoveredTurnDecision,
  type UncoveredTurnLadderEntry,
} from './uncovered-turn-ladder.js';

/** Failures above this count record the 'delivery_retrying' warning. */
const RETRY_WARNING_THRESHOLD = 3;

/** Stable key for one role's task state; role case is ignored. */
export function redeliveryKey(chatroomId: string, role: string, taskId: string): string {
  return `${chatroomId}:${role.toLowerCase()}:${taskId}`;
}

/** Key prefix that selects every role-scoped entry for one chatroom and role. */
export function roleKeyPrefix(chatroomId: string, role: string): string {
  return `${chatroomId}:${role.toLowerCase()}:`;
}

/** Keys that start with `prefix`, in input order. */
export function roleScopedKeys(prefix: string, keys: Iterable<string>): string[] {
  const scoped: string[] = [];
  for (const key of keys) {
    if (key.startsWith(prefix)) scoped.push(key);
  }
  return scoped;
}

export interface TurnFailurePlan {
  readonly attempts: number;
  readonly parked: boolean;
  readonly recordRetryWarning: boolean;
  readonly warnRetrying: boolean;
}

/**
 * A provider failure. Never parks: `attempts` is 1-based and drives the backoff.
 * `parked` is true only when the uncovered-turn ladder already parked the task.
 * From failure RETRY_WARNING_THRESHOLD + 1 onward, the caller records the
 * 'delivery_retrying' warning and re-asserts it on every later failure.
 */
export function planTurnFailure(args: {
  alreadyParked: boolean;
  failureCount: number | undefined;
  threshold?: number;
}): TurnFailurePlan {
  const current = args.failureCount ?? 0;
  if (args.alreadyParked) {
    return { attempts: current, parked: true, recordRetryWarning: false, warnRetrying: false };
  }
  const threshold = args.threshold ?? RETRY_WARNING_THRESHOLD;
  const attempts = current + 1;
  return {
    attempts,
    parked: false,
    recordRetryWarning: attempts > threshold,
    warnRetrying: attempts === threshold + 1,
  };
}

export type RetryWarningAfterTurnPlan = 'clear' | 'probe' | 'skip';

/**
 * A covered or completed turn clears the retry warning. A warning this run wrote
 * is cleared from the map. Otherwise the first such turn for the task in this run
 * sends one probe clear, in case an earlier run persisted a warning.
 */
export function planRetryWarningAfterTurn(args: {
  hasWrittenWarning: boolean;
  hasProbed: boolean;
}): RetryWarningAfterTurnPlan {
  if (args.hasWrittenWarning) return 'clear';
  if (args.hasProbed) return 'skip';
  return 'probe';
}

export interface UncoveredTurnPlan {
  readonly action: UncoveredTurnDecision['action'];
  readonly alreadyParked: boolean;
  readonly clearFailureCount: boolean;
  readonly parkNow: boolean;
  readonly nextLadderEntry: UncoveredTurnLadderEntry | undefined;
}

/**
 * Next ladder step for a completed turn with no covering handoff. A parked task
 * stays parked. Otherwise the failure counter is cleared, and a session restart is
 * committed before any side effect. A nudge is not committed here.
 */
export function planUncoveredTurnEnd(args: {
  alreadyParked: boolean;
  failureCount: number | undefined;
  ladderEntry: UncoveredTurnLadderEntry | undefined;
  sessionKey: string;
  nudgeUnavailable?: boolean;
}): UncoveredTurnPlan {
  if (args.alreadyParked) {
    return {
      action: 'park',
      alreadyParked: true,
      clearFailureCount: false,
      parkNow: false,
      nextLadderEntry: args.ladderEntry,
    };
  }
  const decision = decideUncoveredTurnEnd(args.ladderEntry, args.sessionKey, {
    nudgeUnavailable: args.nudgeUnavailable ?? false,
  });
  return {
    action: decision.action,
    alreadyParked: false,
    clearFailureCount: true,
    parkNow: decision.action === 'park',
    nextLadderEntry:
      decision.action === 'restart-session'
        ? withSessionRestart(args.ladderEntry)
        : args.ladderEntry,
  };
}
