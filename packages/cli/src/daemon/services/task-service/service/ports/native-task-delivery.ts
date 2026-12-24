import type { AgentHarness } from '@workspace/backend/src/domain/entities/agent.js';
import type { PromptRecordDeliveryHint } from '@workspace/backend/src/domain/entities/prompt-record.js';
import type { TaskSyncFailure } from '@workspace/backend/src/domain/entities/task-projection.js';

import type {
  AssignedTask,
  AssignedTaskWithContent,
} from '../../../../domain/entities/assigned-task.js';
import type {
  TaskProjectionApplyResult,
  TaskProjectionFact,
  TaskProjectionOrder,
  TaskProjectionStatus,
  TaskSyncFailureReason,
} from '../../../../domain/entities/task-projection.js';
import type { AcceptedDeliveryObservation } from '../../../../infrastructure/local/harness/services/remote-agent-service.js';
import type { AgentProcessSlotView } from '../../../agent-process-contracts.js';

/**
 * Additive backend hint describing the concrete source row this delivery may be confirmed
 * against. Absent on a pre-feature backend, and then the daemon submits nothing at all.
 *
 * Derived from the backend declaration rather than restated, so renaming a backend field
 * breaks `native-task-injector.ts` compilation instead of silently degrading capture
 * (prd R7 hides that failure by design).
 */
export type NativeDeliveryPromptRecordHint = Omit<PromptRecordDeliveryHint, 'messageId'> & {
  /** Opaque to the daemon; the gateway casts to the backend id at the write boundary. */
  readonly messageId: string;
};

export type TaskDeliveryFailureReason =
  | 'no_agent_config'
  | 'unsupported_harness'
  | 'injection_not_confirmed'
  | 'task_not_deliverable'
  | 'assigned_elsewhere'
  | 'redelivery_exhausted'
  | 'delivery_retrying';

/**
 * Reasons the backend accepts for an explicit clear. An unconditional clear never
 * removes `delivery_retrying`; only `expectedReason: 'delivery_retrying'` does.
 */
export type ClearableDeliveryFailureReason = 'task_not_deliverable' | 'delivery_retrying';

/** Backend row existence for one task. A missing row means deletion. */
export interface TaskPresence {
  readonly exists: boolean;
}

/** Result of one daemon ingress promotion request. */
export interface PromoteNextTaskResult {
  readonly promoted: boolean;
  readonly reason: string;
  readonly taskId: string | null;
}

export interface NativeTaskDeliveryGateway {
  recordDeliveryFailure(args: {
    sessionId: string;
    machineId: string;
    taskId: string;
    reason: TaskDeliveryFailureReason;
  }): Promise<boolean>;
  clearDeliveryFailure(args: {
    sessionId: string;
    machineId: string;
    taskId: string;
    expectedReason?: ClearableDeliveryFailureReason;
  }): Promise<boolean>;
  /** Records one daemon task-status sync failure on the routed task row. */
  recordSyncFailure(args: {
    sessionId: string;
    machineId: string;
    taskId: string;
    failure: TaskSyncFailure;
    order: TaskProjectionOrder;
    daemonStatus: TaskProjectionStatus;
  }): Promise<boolean>;
  /** Clears the task-status sync failure when the recorded expectations still match. */
  clearSyncFailure(args: {
    sessionId: string;
    machineId: string;
    taskId: string;
    expectedReason?: TaskSyncFailureReason | undefined;
    expectedFirstFailureAt?: number | undefined;
  }): Promise<boolean>;
  listActiveTaskStatuses(args: {
    sessionId: string;
    machineId: string;
    chatroomId?: string | undefined;
    role?: string | undefined;
  }): Promise<readonly AssignedTask[]>;
  /**
   * Reports whether the task row still exists. The daemon checks a departed
   * feed task: a missing row means deletion; an existing row means the task
   * completed or moved.
   */
  getTaskPresence(args: {
    sessionId: string;
    machineId: string;
    taskId: string;
  }): Promise<TaskPresence>;
  /**
   * Publishes one batch of daemon task projection facts to the single backend
   * task status writer. Returns one terminal result per fact in order.
   */
  applyTaskProjection(args: {
    sessionId: string;
    machineId: string;
    facts: readonly TaskProjectionFact[];
  }): Promise<readonly TaskProjectionApplyResult[]>;
  /**
   * Requests one ingress promotion for a room. The daemon calls this only when
   * its durable store shows no active task in the room.
   */
  promoteNextTask(args: {
    sessionId: string;
    machineId: string;
    chatroomId: string;
  }): Promise<PromoteNextTaskResult>;
  loadDeliveryPrompt(args: {
    sessionId: string;
    chatroomId: string;
    role: string;
    taskId: string;
    convexUrl?: string;
  }): Promise<{ fullCliOutput: string; promptRecord?: NativeDeliveryPromptRecordHint | undefined }>;
  recordReceipt(args: {
    sessionId: string;
    chatroomId: string;
    role: string;
    taskId: string;
    harnessSessionId: string;
  }): Promise<void>;
  /**
   * Confirms one accepted native turn through the shared writer. Fire-and-forget by
   * contract: it returns nothing, never throws and is never awaited by a delivery
   * (prd R7). The writer allocates exactly one attempt UUID per call.
   */
  writeDeliveredPromptObservation(args: {
    sessionId: string;
    chatroomId: string;
    messageId: string;
    taskId: string;
    role: string;
    deliveryKind: 'native_inject';
    observedAt: number;
    harness?: AgentHarness | undefined;
    systemKey?: string | undefined;
    /** Omitted for a metadata-only confirmation. */
    text?: string | undefined;
  }): void;
  /** Marks an open delivery receipt started; no-op when none is open. */
  markReceiptStarted(args: {
    sessionId: string;
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<{ marked: boolean }>;
  joinWaitingParticipant(args: {
    sessionId: string;
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<void>;
  recordSessionAugmentation(args: {
    sessionId: string;
    machineId: string;
    chatroomId: string;
    role: string;
    taskId: string;
    mode: string;
    newSessionStarted: boolean;
    harnessSessionId: string;
  }): Promise<void>;
  loadAssignedTaskForAction(args: {
    sessionId: string;
    machineId: string;
    taskId: string;
    role: string;
  }): Promise<AssignedTaskWithContent | null>;
}

/**
 * Narrow prompt source for native injection: the delivery prompt plus optional
 * cache cleanup after a terminal delivery outcome. The Convex gateway and the
 * staged snapshot reader both satisfy it.
 */
export interface NativeDeliveryPromptSource {
  loadDeliveryPrompt: NativeTaskDeliveryGateway['loadDeliveryPrompt'];
  evictSnapshot?:
    ((args: { chatroomId: string; role: string; taskId: string }) => void) | undefined;
}

export interface NativeTaskDeliveryAuditPort {
  emit(event: Record<string, unknown>): Promise<void>;
}

export interface NativeTaskDeliveryAgentPort {
  resumeTurnForSlot(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    /**
     * Optional per-turn observer for the accepted transport text. The manager enriches it
     * with the launching session's frozen system key and harness before invoking it.
     */
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Promise<void>;
  getSlot(chatroomId: string, role: string): AgentProcessSlotView | undefined;
  isStopRequested(chatroomId: string, role: string): boolean;
}
