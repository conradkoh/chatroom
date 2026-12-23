import type {
  ClearableDeliveryFailureReason,
  TaskDeliveryFailureReason,
} from './native-task-delivery.js';
import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';
import type { UncoveredTurnDecision } from '../../../../domain/usecase/uncovered-turn-ladder.js';

/** Authoritative task revision a staged snapshot must match before use. */
export interface TaskDeliveryExpectedRevision {
  readonly status: string;
  readonly updatedAt: number;
}

/** Result of one local turn-failure release. The backend is not called. */
export interface TaskReleaseResult {
  readonly released: boolean;
  readonly status: 'pending';
  readonly updatedAt: number;
}

/**
 * Delivery-side task operations shared by the full `TaskService` and the
 * narrow `TaskDeliveryService` slice consumed by the native delivery path.
 * Both interfaces extend this contract so the method shapes live in one place.
 */
export interface TaskDeliveryOperations {
  /**
   * Releases one in-flight task to `pending` in the durable local task store
   * and queues its `pending` projection fact. This makes no backend call.
   */
  releaseTaskAfterTurnFailure(args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<TaskReleaseResult>;
  recordDeliveryFailure(args: {
    taskId: string;
    reason: TaskDeliveryFailureReason;
  }): Promise<boolean>;
  clearDeliveryFailure(
    taskId: string,
    expectedReason?: ClearableDeliveryFailureReason
  ): Promise<boolean>;
  /**
   * Counts one provider failure and never parks for it. `attempts` is 1-based and
   * drives the backoff delay. `parked` is true only when the uncovered-turn ladder
   * already parked this task; then no release may be scheduled.
   */
  recordTurnFailure(args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<{ attempts: number; parked: boolean }>;
  /** Next ladder step for a completed turn with no covering handoff. Parks when exhausted. */
  decideUncoveredTurnEnd(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    sessionKey: string;
    nudgeUnavailable?: boolean;
  }): Promise<UncoveredTurnDecision>;
  /** Records that a nudge was delivered in this session. */
  confirmNudgeSent(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    sessionKey: string;
  }): void;
  /** Clears ladder and failure counters after a covered turn end, and clears the retry warning this run wrote. The parked marker is kept. */
  resetTurnTracking(args: { chatroomId: string; role: string; taskId: string }): void;
  isRedeliveryExhausted(args: { chatroomId: string; role: string; taskId: string }): boolean;
  clearRedeliveryTracking(args: { chatroomId: string; role: string }): void;
  /**
   * Marks a provider-failure backoff release as waiting in the work manager.
   * Automatic recovery skips the task until the timer fires or is cancelled;
   * explicit recovery ignores the marker.
   */
  markTurnFailureReleasePending(args: { chatroomId: string; role: string; taskId: string }): void;
  clearTurnFailureReleasePending(args: { chatroomId: string; role: string; taskId: string }): void;
  /** Evicts a task proven absent from the authoritative backend. */
  forgetStaleTask(args: { chatroomId: string; role: string; taskId: string }): void;
  loadAssignedTaskForAction(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    expectedRevision?: TaskDeliveryExpectedRevision | undefined;
  }): Promise<AssignedTaskWithContent | null>;
}
