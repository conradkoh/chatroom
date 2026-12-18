// fallow-ignore-file complexity

import type { WorkspaceTaskInboxEventStatus } from '@workspace/backend/src/domain/entities/chatroom-workspace-task-inbox.js';
import { WorkspaceTaskInboxEventType } from '@workspace/backend/src/domain/entities/chatroom-workspace-task-inbox.js';
import type { ConvexClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import type { NativeDeliverySessionHandles } from './native-task-injector.js';
import type { TaskDeliveryOperations } from './ports/task-delivery-operations.js';
import type { TaskDeliverySnapshotStore } from './ports/task-delivery-snapshot.js';
import {
  buildTaskServiceDebugState,
  type TaskServiceDebugState,
  type TaskServiceRoleStateCounts,
} from './task-service-debug-state.js';
import { createPendingTaskReconciliationWatcher } from './watchers/pending-task-reconciliation-watcher.js';
import { createTaskInboxAcknowledgementRetryWatcher } from './watchers/task-inbox-acknowledgement-retry-watcher.js';
import { createTaskInboxDeliveryRetryWatcher } from './watchers/task-inbox-delivery-retry-watcher.js';
import {
  createTaskReadDiscrepancyWatcher,
  decideTaskReadDiscrepancy,
  TASK_READ_DISCREPANCY_THRESHOLD_MS,
  TASK_WORK_EVIDENCE_FRESHNESS_MS,
  type BackendTaskStatusView,
  type TaskWorkEvidence,
} from './watchers/task-read-discrepancy-watcher.js';
import { api } from '../../../../api.js';
import type {
  AgentLifecycleFact,
  TaskReadReason,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import { buildTaskReadLifecycleFact } from '../../../domain/entities/agent-lifecycle-fact.js';
import type { TaskAssigneeType, AssignedTask } from '../../../domain/entities/assigned-task.js';
import { countRoleKeys, rolesInRoleKeys } from '../../../domain/entities/role-scoped-keys.js';
import {
  computeBackoffDelay,
  type BackoffOptions,
} from '../../../domain/usecase/compute-backoff-delay.js';
import {
  TaskInboxState,
  type TaskInboxStateReader,
  type TaskStateApplicationResult,
} from '../../../infrastructure/inbox/task-inbox-state.js';
import type { AgentConfigRegistry } from '../../chatroom-workspace-configuration-service/index.js';
import {
  decideUncoveredTurnEnd as decideLadderStep,
  withNudgeSent,
  withSessionRestart,
  type UncoveredTurnDecision,
  type UncoveredTurnLadderEntry,
} from '../domain/usecase/uncovered-turn-ladder.js';
import {
  mapPendingTaskInboxRows,
  createConvexNativeTaskDeliveryGateway,
} from '../infrastructure/adapters/convex-native-task-delivery-gateway.js';
import { createStagedTaskDeliveryReader } from '../infrastructure/adapters/staged-task-delivery-reader.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import {
  type TaskHandoffRepository,
  type TaskHandoffRecord,
} from '../infrastructure/repository/task-handoff-repository.js';

/**
 * Slim task header carried on every inbox event. Produced by the gateway's
 * `pendingTaskInboxTaskSchema`; task content is loaded via `loadAssignedTaskForAction`.
 */
export interface WorkspaceTaskInboxEventTask {
  readonly taskId: string;
  readonly chatroomId: string;
  readonly status: string;
  readonly assignedTo?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly startInNewSession?: boolean | undefined;
}

interface WorkspaceTaskInboxEventFields {
  readonly eventId: string;
  readonly machineId: string;
  readonly chatroomId: string;
  readonly taskId: string;
  readonly role: string;
  readonly assignee?:
    | { readonly type: TaskAssigneeType.Permanent }
    | {
        readonly type: TaskAssigneeType.Ephemeral;
        readonly ephemeral: {
          readonly agentHarness: string;
          readonly model: string;
          readonly workingDir: string;
        };
      }
    | undefined;
  readonly status: WorkspaceTaskInboxEventStatus;
  readonly createdAt: number;
  readonly task: WorkspaceTaskInboxEventTask;
}

export type WorkspaceTaskInboxEvent =
  | (WorkspaceTaskInboxEventFields & {
      readonly eventType: WorkspaceTaskInboxEventType.TaskAssigned;
    })
  | (WorkspaceTaskInboxEventFields & {
      readonly eventType: WorkspaceTaskInboxEventType.TaskUpdated;
    })
  | (WorkspaceTaskInboxEventFields & {
      readonly eventType: WorkspaceTaskInboxEventType.TaskDeleted;
    });

/** Deterministic bootstrap-recovery ladder: 1s doubling to a 30s cap. */
const BOOTSTRAP_RECOVERY_BACKOFF: BackoffOptions = { baseMs: 1_000, maxMs: 30_000, jitter: 0 };

export type TaskServiceNotification =
  | {
      readonly kind: 'bootstrap';
      readonly tasks: readonly AssignedTask[];
    }
  | {
      readonly kind: 'inbox-event';
      readonly event: WorkspaceTaskInboxEvent;
    }
  | {
      /** Safety-net wakeup for a task whose task-record status is still pending. */
      readonly kind: 'periodic-reconcile';
      readonly task: AssignedTask;
    }
  | {
      /** In-process target wake after the CLI gateway staged and recorded a handoff. */
      readonly kind: 'handoff-committed';
      readonly task: AssignedTask;
    };

/** Why the in-process handoff wake did not start target delivery. */
export type HandoffWakeSkipReason =
  | 'inbox_stopped'
  | 'role_not_active'
  | 'task_not_deliverable'
  | 'task_not_in_inbox'
  | 'already_delivering'
  | 'authoritative_task_missing'
  | 'not_delivered';

/** Outcome reported by the local wake after a committed handoff. */
export type HandoffWakeOutcome =
  | { readonly status: 'delivered'; readonly deliveredTaskIds: readonly string[] }
  | { readonly status: 'skipped'; readonly reason: HandoffWakeSkipReason };

export type TaskServiceDeliveryConfirmation = {
  readonly deliveredTaskIds?: readonly string[];
  readonly handledEventIds?: readonly string[];
  /** Why a handoff-committed wake skipped delivery. */
  readonly skipReason?: HandoffWakeSkipReason;
};

export type TaskServiceListener = (
  notification: TaskServiceNotification
) => Promise<TaskServiceDeliveryConfirmation | void> | TaskServiceDeliveryConfirmation | void;

export interface TaskService extends TaskDeliveryOperations {
  /** Loads the initial task inbox state. */
  startTaskInbox(wsClient?: ConvexClient): Promise<void>;
  subscribe(listener: TaskServiceListener): () => void;
  stopTaskInbox(): void;
  listTasksForRole(chatroomId: string, role: string): readonly AssignedTask[];
  listAllTasks(): readonly AssignedTask[];
  /** Current backend task roles assigned to this machine within one chatroom. */
  listMachineTaskRolesForChatroom(chatroomId: string): Promise<readonly string[]>;
  /**
   * Daemon-local diagnostic snapshot for one chatroom: the in-memory read model
   * that delivery reads. Server-side models are queried separately by
   * `chatroom debug` via `api.daemon.chatroom.debug`. Never used by the delivery
   * path.
   */
  debugState(chatroomId: string): TaskServiceDebugState;
  readonly taskInboxState: TaskInboxStateReader;
  /**
   * Releases a single in-flight task back to backend `pending` after a native
   * turn failure, then patches the local state from the authoritative
   * backend response. The cache update happens only after backend success.
   */
  recordHandoffOutcome(args: {
    chatroomId: string;
    role: string;
    targetRole: string;
    nextTask?: AssignedTask | undefined;
    taskIds?: readonly string[] | undefined;
  }): Promise<void>;
  /**
   * Wakes the target role in-process after a committed handoff with a staged
   * target delivery snapshot. Delivery still goes through the existing
   * duplicate, mutex, claim and receipt guards; the Convex inbox wake remains
   * the fallback.
   */
  notifyHandoffCommitted(args: { task: AssignedTask }): Promise<HandoffWakeOutcome>;
  getLatestHandoff(chatroomId: string, role: string): Promise<TaskHandoffRecord | null>;
  /** Releases authoritative machine-owned in-flight tasks after agent loss. */
  recoverInFlightTasks(args: {
    chatroomId?: string;
    role?: string;
    mode: 'automatic' | 'explicit';
  }): Promise<{ released: number; skipped: number }>;
  /**
   * Clears every role-scoped delivery state entry: redelivery ladder state
   * (explicit only), event/chain tracking, backend status and work evidence,
   * role watchers and staged snapshots. Pending tasks stay in the read model.
   */
  clearRoleDeliveryState(args: {
    chatroomId: string;
    role: string;
    mode: 'explicit' | 'automatic';
  }): void;
  /**
   * Refreshes one (chatroom, role) from the authoritative backend feed and
   * replaces the role's entries in the local read model. The rehydration
   * source lives here so callers never depend on the backend feed directly.
   */
  rehydrateRoleTasks(args: { chatroomId: string; role: string }): Promise<readonly AssignedTask[]>;
  /**
   * Notifies the task service that a delivered task's agent turn is producing
   * output (agent process service reports first and throttled ongoing turn
   * progress). The task service records work evidence and enqueues a durable
   * read intent through the lifecycle outbox; the backend never infers state
   * from raw signals. First progress also marks the open delivery receipt
   * started and clears a stale transport delivery failure (best-effort, after
   * the receipt mark). An unconditional clear leaves a `delivery_retrying`
   * warning in place.
   */
  handleAgentTurnProgress(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    isFirstForTurn?: boolean | undefined;
  }): Promise<void>;
}

export interface TaskLifecycleOutboxPort {
  enqueue(fact: AgentLifecycleFact): Promise<unknown>;
}

export interface TaskServiceCompositionDependencies extends NativeDeliverySessionHandles {
  convexUrl: string;
  /** Daemon-local source of the latest agent harness/model/workingDir config. */
  configurationService: AgentConfigRegistry;
  /** Durable latest-handoff repository owned by this task service. */
  handoffRepository: TaskHandoffRepository;
  /** Shared in-memory delivery snapshots staged by the CLI gateway. */
  snapshots?: TaskDeliverySnapshotStore | undefined;
  /** Durable lifecycle outbox that carries daemon task read intents. */
  lifecycleOutbox: TaskLifecycleOutboxPort;
  /** Clock override for tests. */
  now?: (() => number) | undefined;
}

export function createTaskService(deps: TaskServiceCompositionDependencies): TaskService {
  const gateway = createConvexNativeTaskDeliveryGateway(deps.backend);
  const handoffRepository = deps.handoffRepository;
  const snapshots = deps.snapshots ?? createInMemoryTaskDeliverySnapshotStore();
  const stagedReader = createStagedTaskDeliveryReader({
    gateway,
    snapshots,
    sessionId: deps.sessionId,
    machineId: deps.machineId,
  });

  const taskInboxState = new TaskInboxState();
  const listeners = new Set<TaskServiceListener>();
  let stopInboxWatch: (() => void) | undefined;
  let stopTaskStatusWatch: (() => void) | undefined;
  let inboxStopped = false;
  // These in-memory sets prevent duplicate work during this daemon run. A restart
  // intentionally replays any event that was not durably marked as processed.
  const pendingEvents = new Map<string, WorkspaceTaskInboxEvent>();
  const scheduledEventIds = new Set<string>();
  const deliveredEventIds = new Set<string>();
  const taskChains = new Map<string, Promise<void>>();
  let bootstrapRecoveryPending = true;
  let bootstrapRecoveryAttempts = 0;
  let bootstrapRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let bootstrapRecoveryPromise: Promise<void> | undefined;

  // Turn-end tracking, per (chatroom, role, taskId). In-memory on purpose: a daemon
  // restart re-bounds the streaks. Two independent counters:
  //  - turnFailureCounts: consecutive provider failures (failed / timed_out / aborted
  //    turns). Never parks. Each failure schedules the next release with a backoff
  //    capped at 60s (agent work manager). From failure RETRY_WARNING_THRESHOLD + 1
  //    the 'delivery_retrying' warning is recorded, and re-asserted on each later failure.
  //  - uncoveredLadder: completed turns that end without a covering handoff. Nudge
  //    once per session, restart the session once, then park. Only this park writes
  //    'redelivery_exhausted' and stops automatic redelivery, because replaying an
  //    uncovered turn may repeat side effects.
  // Reset on fresh task activity (task_assigned / completed / deleted), on user.start,
  // and on explicit recovery. Daemon-authored transitions (release, claim) reset nothing.
  const RETRY_WARNING_THRESHOLD = 3;
  const turnFailureCounts = new Map<string, number>();
  const uncoveredLadder = new Map<string, UncoveredTurnLadderEntry>();
  const redeliveryExhaustedKeys = new Set<string>();
  // Keys whose retry warning this daemon run wrote, mapped to the taskId. A covered or
  // completed turn clears these. A warning persisted by an earlier run is cleared by the
  // first covered or completed turn for the task in this run (one probe per task per
  // run, see warningProbed) or by task end.
  const retryWarnings = new Map<string, string>();
  // Keys whose probe clear this run has already sent or decided. Stops a covered turn
  // from writing to the backend on every turn. Deleted when the task ends or is reassigned.
  const warningProbed = new Set<string>();
  // Retry-warning writes (record and clear) run one at a time, in call order.
  // Callers do not await them: the release path must never wait on the backend.
  let retryWarningWrites: Promise<void> = Promise.resolve();
  const enqueueRetryWarningWrite = (write: () => Promise<void>): void => {
    retryWarningWrites = retryWarningWrites.then(write);
  };
  // Provider-failure backoff releases still waiting in the agent work manager.
  // Automatic recovery must not release these early; explicit recovery still may.
  const pendingTurnFailureReleases = new Set<string>();
  const roleKeyPrefix = (chatroomId: string, role: string): string =>
    `${chatroomId}:${role.toLowerCase()}:`;
  const redeliveryKey = (chatroomId: string, role: string, taskId: string): string =>
    `${chatroomId}:${role.toLowerCase()}:${taskId}`;
  const now = deps.now ?? (() => Date.now());
  const backendTaskStatuses = new Map<string, BackendTaskStatusView>();
  const workEvidence = new Map<string, TaskWorkEvidence>();
  const taskReadIntentTokens = new Map<string, string>();

  const clearWorkEvidenceAndToken = (key: string): void => {
    workEvidence.delete(key);
    taskReadIntentTokens.delete(key);
  };

  const clearTaskProgressTracking = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    backendTaskStatuses.delete(key);
    clearWorkEvidenceAndToken(key);
  };

  const clearRoleProgressState = (chatroomId: string, role: string): void => {
    const prefix = roleKeyPrefix(chatroomId, role);
    for (const map of [backendTaskStatuses, workEvidence, taskReadIntentTokens]) {
      for (const key of [...map.keys()]) {
        if (key.startsWith(prefix)) map.delete(key);
      }
    }
  };

  const pruneTaskReadTokenIfRevisionChanged = (
    key: string,
    status: 'pending' | 'acknowledged',
    updatedAt: number
  ): void => {
    const currentToken = taskReadIntentTokens.get(key);
    if (currentToken !== undefined && currentToken !== `${status}:${updatedAt}`) {
      taskReadIntentTokens.delete(key);
    }
  };

  const setBackendTaskStatus = (key: string, status: string, updatedAt: number): void => {
    if (status === 'pending' || status === 'acknowledged' || status === 'in_progress') {
      backendTaskStatuses.set(key, { status, updatedAt });
      return;
    }
    backendTaskStatuses.delete(key);
  };

  /** An older revision must not replace or erase the tracked backend view. */
  const isOlderThanTrackedBackendStatus = (key: string, updatedAt: number): boolean => {
    const current = backendTaskStatuses.get(key);
    return current !== undefined && updatedAt < current.updatedAt;
  };

  const recordWorkEvidence = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
    at: number;
  }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    const current = workEvidence.get(key);
    if (!current || args.at - current.lastEvidenceAt > TASK_WORK_EVIDENCE_FRESHNESS_MS) {
      workEvidence.set(key, {
        chatroomId: args.chatroomId,
        role: args.role,
        taskId: args.taskId,
        firstEvidenceAt: args.at,
        lastEvidenceAt: args.at,
      });
      return;
    }
    workEvidence.set(key, {
      ...current,
      lastEvidenceAt: Math.max(current.lastEvidenceAt, args.at),
    });
  };

  const requestTaskReadIntent = async (args: {
    chatroomId: string;
    role: string;
    taskId: string;
    reason: TaskReadReason;
  }): Promise<boolean> => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    const backendStatus = backendTaskStatuses.get(key);
    if (!backendStatus) return false;
    if (backendStatus.status !== 'pending' && backendStatus.status !== 'acknowledged') {
      return false;
    }
    const token = `${backendStatus.status}:${backendStatus.updatedAt}`;
    if (taskReadIntentTokens.get(key) === token) return false;
    taskReadIntentTokens.set(key, token);
    const fact = buildTaskReadLifecycleFact({
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      expectedStatus: backendStatus.status,
      expectedUpdatedAt: backendStatus.updatedAt,
      reason: args.reason,
      emittedAt: now(),
    });
    try {
      await deps.lifecycleOutbox.enqueue(fact);
      console.log(
        `[TaskService] task-read intent enqueued chatroom=${args.chatroomId} role=${args.role} task=${args.taskId} expectedStatus=${backendStatus.status} expectedUpdatedAt=${backendStatus.updatedAt} reason=${args.reason}`
      );
      return true;
    } catch (error) {
      if (taskReadIntentTokens.get(key) === token) taskReadIntentTokens.delete(key);
      console.warn(
        `[TaskService] task-read intent enqueue failed chatroom=${args.chatroomId} role=${args.role} task=${args.taskId}: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  };

  const evaluateTaskReadDiscrepancies = async (): Promise<void> => {
    const currentNow = now();
    for (const [key, evidence] of [...workEvidence.entries()]) {
      try {
        const decision = decideTaskReadDiscrepancy({
          now: currentNow,
          evidence,
          backendStatus: backendTaskStatuses.get(key),
          requestedToken: taskReadIntentTokens.get(key),
          thresholdMs: TASK_READ_DISCREPANCY_THRESHOLD_MS,
        });
        if (decision.action === 'drop-evidence') {
          workEvidence.delete(key);
        } else if (decision.action === 'enqueue') {
          await requestTaskReadIntent({
            chatroomId: evidence.chatroomId,
            role: evidence.role,
            taskId: evidence.taskId,
            reason: 'discrepancy',
          });
        }
      } catch (error) {
        console.warn(
          `[TaskService] task-read discrepancy failed chatroom=${evidence.chatroomId} role=${evidence.role} task=${evidence.taskId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  };

  /** Writes (or re-writes) the backend exhaustion record. Best effort; the in-memory key is authoritative. */
  const recordExhaustedOnBackend = async (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<void> => {
    try {
      await gateway.recordDeliveryFailure({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId: args.taskId,
        reason: 'redelivery_exhausted',
      });
    } catch (error) {
      console.warn(
        `[TaskService] redelivery-exhausted failure record failed chatroom=${args.chatroomId} role=${args.role} task=${args.taskId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /** Writes (or re-asserts; the backend dedupes) the retry warning. Best effort. */
  const recordRetryWarningOnBackend = async (taskId: string): Promise<void> => {
    try {
      await gateway.recordDeliveryFailure({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId,
        reason: 'delivery_retrying',
      });
    } catch (error) {
      console.warn(
        `[TaskService] retry-warning record failed task=${taskId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /** Clears the persisted retry warning. Explicit `expectedReason` is required, or the backend keeps it. Best effort. */
  const clearRetryWarningOnBackend = async (taskId: string): Promise<void> => {
    try {
      await gateway.clearDeliveryFailure({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId,
        expectedReason: 'delivery_retrying',
      });
    } catch (error) {
      console.warn(
        `[TaskService] retry-warning clear failed task=${taskId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /** Clears the warning only when this run wrote it. Every end-of-streak hook calls this. */
  const clearRetryWarning = (key: string): void => {
    const taskId = retryWarnings.get(key);
    if (taskId === undefined) return;
    retryWarnings.delete(key);
    enqueueRetryWarningWrite(() => clearRetryWarningOnBackend(taskId));
  };

  /**
   * Clears the warning on a covered or completed turn. A warning this run wrote is
   * cleared from the map. Otherwise the first such turn for the task in this run sends
   * one probe clear, in case an earlier run persisted a warning. Fire-and-forget through
   * the ordered queue; never awaited.
   */
  const clearRetryWarningAfterTurn = (key: string, taskId: string): void => {
    if (retryWarnings.has(key)) {
      clearRetryWarning(key);
      warningProbed.add(key);
      return;
    }
    if (warningProbed.has(key)) return;
    warningProbed.add(key);
    enqueueRetryWarningWrite(() => clearRetryWarningOnBackend(taskId));
  };

  /**
   * Parks a task after the uncovered-turn ladder is exhausted. The park key is set
   * synchronously. The 'redelivery_exhausted' record is enqueued on the same ordered
   * queue as retry-warning records and clears, so a stalled 'delivery_retrying' record
   * or its clear can never land after it. Fire-and-forget; never awaited. A user.start
   * or explicit recovery resets it. Provider failures never reach this path.
   */
  const parkUncoveredTurn = (args: { chatroomId: string; role: string; taskId: string }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    redeliveryExhaustedKeys.add(key);
    enqueueRetryWarningWrite(() => recordExhaustedOnBackend(args));
    console.log(
      `[NativeDelivery:redelivery-exhausted] chatroom=${args.chatroomId} role=${args.role} task=${args.taskId} reason=uncovered_turn — redelivery stopped; user.start or explicit recovery resets`
    );
  };

  /**
   * A provider failure. Never parks: returns the 1-based attempt number, which the
   * caller turns into a backoff delay. `parked` is true only when the uncovered-turn
   * ladder already parked this task; the caller must then schedule no release.
   * From failure RETRY_WARNING_THRESHOLD + 1 onward the 'delivery_retrying' warning
   * is recorded, and re-asserted on every later failure.
   */
  const recordTurnFailure = async (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<{ attempts: number; parked: boolean }> => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    if (redeliveryExhaustedKeys.has(key)) {
      return { attempts: turnFailureCounts.get(key) ?? 0, parked: true };
    }
    // Synchronous before any await: concurrent failures for one key get distinct attempts.
    const attempts = (turnFailureCounts.get(key) ?? 0) + 1;
    turnFailureCounts.set(key, attempts);
    if (attempts > RETRY_WARNING_THRESHOLD) {
      retryWarnings.set(key, args.taskId);
      enqueueRetryWarningWrite(() => recordRetryWarningOnBackend(args.taskId));
      if (attempts === RETRY_WARNING_THRESHOLD + 1) {
        console.warn(
          `[NativeDelivery:delivery-retrying] chatroom=${args.chatroomId} role=${args.role} task=${args.taskId} attempts=${attempts} — still retrying, backoff capped at 60s`
        );
      }
    }
    return { attempts, parked: false };
  };

  /**
   * A completed turn with no covering handoff. Returns the next ladder step.
   * Does not commit a nudge: confirmNudgeSent does that after the nudge is delivered.
   * Restart and park are committed here, before any side effect.
   * A covered or completed turn is not a failure, so it also clears the failure counter.
   */
  const decideUncoveredTurnEnd = async (args: {
    chatroomId: string;
    role: string;
    taskId: string;
    sessionKey: string;
    nudgeUnavailable?: boolean;
  }): Promise<UncoveredTurnDecision> => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    if (redeliveryExhaustedKeys.has(key)) return { action: 'park' };
    turnFailureCounts.delete(key);
    clearRetryWarningAfterTurn(key, args.taskId);
    const entry = uncoveredLadder.get(key);
    const decision = decideLadderStep(entry, args.sessionKey, {
      nudgeUnavailable: args.nudgeUnavailable ?? false,
    });
    if (decision.action === 'restart-session') {
      uncoveredLadder.set(key, withSessionRestart(entry));
    } else if (decision.action === 'park') {
      parkUncoveredTurn(args);
    }
    return decision;
  };

  const confirmNudgeSent = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
    sessionKey: string;
  }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    uncoveredLadder.set(key, withNudgeSent(uncoveredLadder.get(key), args.sessionKey));
  };

  /** Covered (handoff-backed) end: clear the ladder entry, the failure counter, and this run's retry warning. Parked marker is kept. */
  const resetTurnTracking = (args: { chatroomId: string; role: string; taskId: string }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    turnFailureCounts.delete(key);
    uncoveredLadder.delete(key);
    clearRetryWarningAfterTurn(key, args.taskId);
  };

  const isRedeliveryExhausted = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): boolean =>
    redeliveryExhaustedKeys.has(redeliveryKey(args.chatroomId, args.role, args.taskId));
  const clearRedeliveryTrackingForTask = (
    chatroomId: string,
    role: string,
    taskId: string
  ): void => {
    const key = redeliveryKey(chatroomId, role, taskId);
    turnFailureCounts.delete(key);
    uncoveredLadder.delete(key);
    redeliveryExhaustedKeys.delete(key);
    warningProbed.delete(key);
    clearRetryWarning(key);
  };
  const forgetStaleTask = ({
    chatroomId,
    role,
    taskId,
  }: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): void => {
    taskInboxState.remove(chatroomId, role, taskId, now());
    pendingTaskReconciliationWatcher.clear(chatroomId, role, taskId);
    clearRedeliveryTrackingForTask(chatroomId, role, taskId);
    clearTaskProgressTracking({ chatroomId, role, taskId });
    snapshots.evict({ chatroomId, role, taskId });
  };

  /** Releases a single task back to `pending` via the backend, then patches
   *  the local read model from the authoritative result. */
  const releaseTask = async (
    args: { chatroomId: string; role: string; taskId: string },
    options: { trackBackendStatus?: boolean; watchPending?: boolean } = {}
  ) => {
    const result = await gateway.releaseTaskAfterTurnFailure({
      sessionId: deps.sessionId,
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
    });
    taskInboxState.markStatus(
      args.chatroomId,
      args.role,
      args.taskId,
      result.status,
      result.updatedAt
    );
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    // Explicit stop recovery leaves the role at the clean baseline: the next
    // start rehydrates the pending task and re-arms its transient tracking.
    if (options.trackBackendStatus !== false) {
      setBackendTaskStatus(key, result.status, result.updatedAt);
    }
    clearWorkEvidenceAndToken(key);
    const currentTask = taskInboxState.getForRole(args.chatroomId, args.role, args.taskId);
    if (options.watchPending === false) {
      pendingTaskReconciliationWatcher.clear(args.chatroomId, args.role, args.taskId);
    } else if (currentTask?.status === 'pending') {
      pendingTaskReconciliationWatcher.watch(currentTask);
    } else {
      pendingTaskReconciliationWatcher.clear(args.chatroomId, args.role, args.taskId);
    }
    return result;
  };

  /** Clears exhausted/redelivery tracking for a whole role (user-initiated agent restart). */
  const clearRoleRedeliveryTracking = (chatroomId: string, role: string): void => {
    const prefix = roleKeyPrefix(chatroomId, role);
    for (const key of [...turnFailureCounts.keys()]) {
      if (key.startsWith(prefix)) turnFailureCounts.delete(key);
    }
    for (const key of [...uncoveredLadder.keys()]) {
      if (key.startsWith(prefix)) uncoveredLadder.delete(key);
    }
    for (const key of [...redeliveryExhaustedKeys]) {
      if (key.startsWith(prefix)) redeliveryExhaustedKeys.delete(key);
    }
    for (const key of [...retryWarnings.keys()]) {
      if (key.startsWith(prefix)) clearRetryWarning(key);
    }
    for (const key of [...warningProbed]) {
      if (key.startsWith(prefix)) warningProbed.delete(key);
    }
    for (const key of [...pendingTurnFailureReleases]) {
      if (key.startsWith(prefix)) pendingTurnFailureReleases.delete(key);
    }
  };

  const scheduleBootstrapRecovery = (): void => {
    if (inboxStopped || bootstrapRecoveryTimer || !bootstrapRecoveryPending) return;
    const delay = computeBackoffDelay(++bootstrapRecoveryAttempts, BOOTSTRAP_RECOVERY_BACKOFF);
    bootstrapRecoveryTimer = setTimeout(() => {
      bootstrapRecoveryTimer = undefined;
      if (!inboxStopped) void runBootstrapRecovery();
    }, delay);
  };

  // Keep startup on the shared automatic selector so handoff coverage and the
  // uncovered-turn park apply to boot recovery as well as agent-loss recovery.
  const runBootstrapRecovery = (): Promise<void> => {
    if (inboxStopped || !bootstrapRecoveryPending) return Promise.resolve();
    if (bootstrapRecoveryPromise) return bootstrapRecoveryPromise;
    bootstrapRecoveryPromise = service
      .recoverInFlightTasks({ mode: 'automatic' })
      .then(() => {
        bootstrapRecoveryPending = false;
        bootstrapRecoveryAttempts = 0;
      })
      .catch((error) => {
        console.warn('[TaskService] bootstrap recovery failed:', error);
        scheduleBootstrapRecovery();
      })
      .finally(() => {
        bootstrapRecoveryPromise = undefined;
      });
    return bootstrapRecoveryPromise;
  };

  const notifyForDelivery = async (
    notification: TaskServiceNotification
  ): Promise<TaskServiceDeliveryConfirmation> => {
    const results = await Promise.all(
      [...listeners].map((listener) => Promise.resolve(listener(notification)))
    );
    const skipReason = results.find((result) => result?.skipReason !== undefined)?.skipReason;
    return {
      deliveredTaskIds: results.flatMap((result) => result?.deliveredTaskIds ?? []),
      handledEventIds: results.flatMap((result) => result?.handledEventIds ?? []),
      ...(skipReason !== undefined ? { skipReason } : {}),
    };
  };
  const notify = async (notification: TaskServiceNotification): Promise<void> => {
    await notifyForDelivery(notification);
  };

  const applyBackendTaskStatusFromInboxEvent = (event: WorkspaceTaskInboxEvent): void => {
    const key = redeliveryKey(event.chatroomId, event.role, event.taskId);
    const status = event.task.status;
    if (event.eventType === WorkspaceTaskInboxEventType.TaskDeleted || status === 'completed') {
      backendTaskStatuses.delete(key);
      clearWorkEvidenceAndToken(key);
      return;
    }
    if (isOlderThanTrackedBackendStatus(key, event.task.updatedAt)) return;
    if (status === 'pending' || status === 'acknowledged') {
      backendTaskStatuses.set(key, { status, updatedAt: event.task.updatedAt });
      if (event.eventType === WorkspaceTaskInboxEventType.TaskAssigned) {
        clearWorkEvidenceAndToken(key);
      } else {
        pruneTaskReadTokenIfRevisionChanged(key, status, event.task.updatedAt);
      }
      return;
    }
    if (status === 'in_progress') {
      backendTaskStatuses.set(key, { status, updatedAt: event.task.updatedAt });
      clearWorkEvidenceAndToken(key);
      return;
    }
    backendTaskStatuses.delete(key);
    clearWorkEvidenceAndToken(key);
  };

  const applyInboxEvent = (
    event: WorkspaceTaskInboxEvent
  ): TaskStateApplicationResult | 'handled' => {
    applyBackendTaskStatusFromInboxEvent(event);
    // A staged snapshot may only be served while it matches the authoritative
    // inbox revision; a status or updatedAt change proves it stale.
    const stagedSnapshot = snapshots.peek({
      chatroomId: event.chatroomId,
      role: event.role,
      taskId: event.taskId,
    });
    if (
      stagedSnapshot !== undefined &&
      (stagedSnapshot.task.status !== event.task.status ||
        stagedSnapshot.task.updatedAt !== event.task.updatedAt)
    ) {
      snapshots.evict({
        chatroomId: event.chatroomId,
        role: event.role,
        taskId: event.taskId,
      });
    }
    if (
      event.eventType === WorkspaceTaskInboxEventType.TaskDeleted ||
      event.task.status === 'completed'
    ) {
      taskInboxState.remove(event.chatroomId, event.role, event.taskId, event.task.updatedAt);
      clearRedeliveryTrackingForTask(event.chatroomId, event.role, event.taskId);
      snapshots.evict({
        chatroomId: event.chatroomId,
        role: event.role,
        taskId: event.taskId,
      });
      return 'handled';
    }

    // A fresh assignment (new task or reassignment to this role) starts a new
    // redelivery cycle. TaskUpdated transitions emitted by the daemon itself
    // (release/claim) must not reset the V2 counter.
    if (event.eventType === WorkspaceTaskInboxEventType.TaskAssigned) {
      clearRedeliveryTrackingForTask(event.chatroomId, event.role, event.taskId);
    }

    return taskInboxState.upsert([
      {
        taskId: event.task.taskId,
        chatroomId: event.task.chatroomId,
        status: event.task.status as AssignedTask['status'],
        assignedTo: event.task.assignedTo,
        updatedAt: event.task.updatedAt,
        createdAt: event.task.createdAt,
        requestsNativeColdSession: event.task.startInNewSession,
        agentConfig: {
          role: event.role,
          machineId: event.machineId,
        },
        assignee: event.assignee,
      },
    ]);
  };

  const taskKey = (event: WorkspaceTaskInboxEvent): string =>
    `${event.chatroomId}:${event.role.toLowerCase()}:${event.taskId}`;

  /**
   * Delivery and acknowledgement are separate failure boundaries. If the
   * acknowledgement fails after delivery, retrying it must not redeliver.
   */
  const acknowledgeEvent = async (event: WorkspaceTaskInboxEvent): Promise<void> => {
    try {
      await gateway.markTaskInboxEventProcessed({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        eventId: event.eventId,
      });
    } catch (error) {
      console.warn('[TaskService] task inbox acknowledgement failed:', error);
      acknowledgementRetryWatcher.schedule(event.eventId);
    }
  };

  /** Queue one event behind other events for the same chatroom, role, and task. */
  const scheduleEvent = (event: WorkspaceTaskInboxEvent): Promise<void> => {
    if (
      inboxStopped ||
      deliveredEventIds.has(event.eventId) ||
      scheduledEventIds.has(event.eventId)
    ) {
      return Promise.resolve();
    }

    scheduledEventIds.add(event.eventId);
    const previous = taskChains.get(taskKey(event)) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          const application = applyInboxEvent(event);
          if (application === 'handled' || application === 'tombstoned') {
            await gateway.clearDeliveryFailure({
              sessionId: deps.sessionId,
              machineId: deps.machineId,
              taskId: event.taskId,
              expectedReason: 'task_not_deliverable',
            });
            // The in-memory map cannot see a warning persisted by an earlier daemon run.
            enqueueRetryWarningWrite(() => clearRetryWarningOnBackend(event.taskId));
            deliveredEventIds.add(event.eventId);
            await acknowledgeEvent(event);
            return;
          }
          if (application === 'stale') {
            await notifyForDelivery({ kind: 'inbox-event', event });
            deliveredEventIds.add(event.eventId);
            await acknowledgeEvent(event);
            return;
          }
          const currentTask = taskInboxState.getForRole(event.chatroomId, event.role, event.taskId);
          if (currentTask?.status === 'pending' || currentTask?.status === 'acknowledged') {
            pendingTaskReconciliationWatcher.watch(currentTask);
          } else {
            pendingTaskReconciliationWatcher.clear(event.chatroomId, event.role, event.taskId);
          }
          const confirmation = await notifyForDelivery({ kind: 'inbox-event', event });
          const handledWithoutDelivery =
            confirmation.handledEventIds?.includes(event.eventId) ?? false;
          const delivered = confirmation.deliveredTaskIds?.includes(event.taskId) ?? false;
          if (!handledWithoutDelivery && !delivered) {
            deliveryRetryWatcher.schedule(event.eventId);
            return;
          }
          deliveredEventIds.add(event.eventId);
        } catch (error) {
          console.warn('[TaskService] task inbox delivery failed:', error);
          deliveryRetryWatcher.schedule(event.eventId);
          return;
        } finally {
          scheduledEventIds.delete(event.eventId);
        }
        await acknowledgeEvent(event);
      });
    taskChains.set(taskKey(event), current);
    void current.finally(() => {
      if (taskChains.get(taskKey(event)) === current) taskChains.delete(taskKey(event));
    });
    return current;
  };

  const deliveryRetryWatcher = createTaskInboxDeliveryRetryWatcher({
    isStopped: () => inboxStopped,
    hasPendingEvent: (eventId) => pendingEvents.has(eventId),
    retry: (eventId) => {
      const event = pendingEvents.get(eventId);
      if (event) void scheduleEvent(event);
    },
  });

  const acknowledgementRetryWatcher = createTaskInboxAcknowledgementRetryWatcher({
    isStopped: () => inboxStopped,
    hasPendingEvent: (eventId) => pendingEvents.has(eventId),
    retry: (eventId) => {
      const event = pendingEvents.get(eventId);
      if (event) void acknowledgeEvent(event);
    },
  });

  const reconcileTaskStatuses = (tasks: readonly AssignedTask[]): void => {
    const snapshotKeys = new Set<string>();
    for (const task of tasks) {
      snapshotKeys.add(redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId));
    }
    const trackedKeys = new Set([
      ...backendTaskStatuses.keys(),
      ...workEvidence.keys(),
      ...taskReadIntentTokens.keys(),
    ]);
    for (const key of trackedKeys) {
      if (!snapshotKeys.has(key)) {
        backendTaskStatuses.delete(key);
        clearWorkEvidenceAndToken(key);
      }
    }
    for (const task of tasks) {
      const key = redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId);
      if (isOlderThanTrackedBackendStatus(key, task.updatedAt)) continue;
      const status = task.status;
      if (status === 'pending' || status === 'acknowledged') {
        backendTaskStatuses.set(key, { status, updatedAt: task.updatedAt });
        pruneTaskReadTokenIfRevisionChanged(key, status, task.updatedAt);
      } else if (status === 'in_progress') {
        backendTaskStatuses.set(key, { status, updatedAt: task.updatedAt });
        clearWorkEvidenceAndToken(key);
      } else {
        backendTaskStatuses.delete(key);
        clearWorkEvidenceAndToken(key);
      }
    }
    taskInboxState.reconcileStatuses(tasks);
    void runBootstrapRecovery();
    for (const task of tasks) {
      if (task.status === 'pending' || task.status === 'acknowledged') {
        pendingTaskReconciliationWatcher.watch(task);
      } else {
        pendingTaskReconciliationWatcher.clear(task.chatroomId, task.agentConfig.role, task.taskId);
      }
    }
  };

  const pendingTaskReconciliationWatcher = createPendingTaskReconciliationWatcher({
    taskState: taskInboxState,
    notify,
    isStopped: () => inboxStopped,
  });

  const taskReadDiscrepancyWatcher = createTaskReadDiscrepancyWatcher({
    evaluate: evaluateTaskReadDiscrepancies,
    isStopped: () => inboxStopped,
    clearRoleEvidence: clearRoleProgressState,
  });

  /** Reconcile a reactive snapshot and schedule only newly observed events. */
  const reconcilePendingEvents = (events: readonly WorkspaceTaskInboxEvent[]): Promise<void> => {
    const nextIds = new Set(events.map((event) => event.eventId));
    for (const eventId of pendingEvents.keys()) {
      if (!nextIds.has(eventId)) {
        pendingEvents.delete(eventId);
        deliveredEventIds.delete(eventId);
        deliveryRetryWatcher.clear(eventId);
        acknowledgementRetryWatcher.clear(eventId);
      }
    }
    return Promise.all(
      events.map((event) => {
        pendingEvents.set(event.eventId, event);
        return scheduleEvent(event);
      })
    ).then(() => undefined);
  };

  const roleScopedCountsFor = (chatroomId: string): Record<string, TaskServiceRoleStateCounts> => {
    const roles = rolesInRoleKeys(chatroomId, [
      ...turnFailureCounts.keys(),
      ...uncoveredLadder.keys(),
      ...redeliveryExhaustedKeys,
      ...retryWarnings.keys(),
      ...warningProbed,
      ...pendingTurnFailureReleases,
      ...backendTaskStatuses.keys(),
      ...workEvidence.keys(),
      ...taskReadIntentTokens.keys(),
      ...taskChains.keys(),
    ]);
    for (const event of pendingEvents.values()) {
      if (event.chatroomId === chatroomId) roles.add(event.role.toLowerCase());
    }
    for (const task of taskInboxState.listAll()) {
      if (task.chatroomId === chatroomId) roles.add(task.agentConfig.role.toLowerCase());
    }

    const countsByRole: Record<string, TaskServiceRoleStateCounts> = {};
    for (const role of [...roles].sort()) {
      const countKeys = (keys: Iterable<string>): number => countRoleKeys(chatroomId, role, keys);
      const roleEvents = [...pendingEvents.values()].filter((event) =>
        taskKey(event).startsWith(roleKeyPrefix(chatroomId, role))
      );
      countsByRole[role] = {
        turnFailureCounts: countKeys(turnFailureCounts.keys()),
        uncoveredLadder: countKeys(uncoveredLadder.keys()),
        redeliveryExhaustedKeys: countKeys(redeliveryExhaustedKeys),
        retryWarnings: countKeys(retryWarnings.keys()),
        warningProbed: countKeys(warningProbed),
        pendingTurnFailureReleases: countKeys(pendingTurnFailureReleases),
        backendTaskStatuses: countKeys(backendTaskStatuses.keys()),
        workEvidence: countKeys(workEvidence.keys()),
        taskReadIntentTokens: countKeys(taskReadIntentTokens.keys()),
        pendingEvents: roleEvents.length,
        scheduledEventIds: roleEvents.filter((event) => scheduledEventIds.has(event.eventId))
          .length,
        deliveredEventIds: roleEvents.filter((event) => deliveredEventIds.has(event.eventId))
          .length,
        taskChains: countKeys(taskChains.keys()),
        pendingTaskReconciliationTimers: pendingTaskReconciliationWatcher.countForRole(
          chatroomId,
          role
        ),
        stagedSnapshots: snapshots.countForRole({ chatroomId, role }),
      };
    }
    return countsByRole;
  };

  const service: TaskService = {
    startTaskInbox: async (wsClient) => {
      inboxStopped = false;
      taskReadDiscrepancyWatcher.start();
      try {
        const statusTasks = await gateway.listActiveTaskStatuses({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
        });
        reconcileTaskStatuses(statusTasks);
        await runBootstrapRecovery();
      } catch (error) {
        console.warn('[TaskService] task-status bootstrap failed:', error);
        bootstrapRecoveryPending = true;
        await runBootstrapRecovery();
      }
      if (wsClient && !stopInboxWatch) {
        stopInboxWatch = wsClient.onUpdate(
          api.chatroomWorkspaceTaskInbox.listPending,
          { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
          (rows) => {
            void reconcilePendingEvents(mapPendingTaskInboxRows(rows));
          },
          (error) => console.warn(`[daemon] task-inbox watch error: ${String(error)}`)
        );
        if (!stopTaskStatusWatch) {
          stopTaskStatusWatch = wsClient.onUpdate(
            api.daemon.taskStatus.listActive,
            { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
            (tasks) => reconcileTaskStatuses(tasks as AssignedTask[]),
            (error) => console.warn(`[daemon] task-status watch error: ${String(error)}`)
          );
        }
      } else if (!wsClient) {
        const events = await gateway.listPendingTaskInboxEvents({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
        });
        await reconcilePendingEvents(events);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stopTaskInbox: () => {
      inboxStopped = true;
      pendingTurnFailureReleases.clear();
      if (bootstrapRecoveryTimer) clearTimeout(bootstrapRecoveryTimer);
      bootstrapRecoveryTimer = undefined;
      stopInboxWatch?.();
      stopInboxWatch = undefined;
      stopTaskStatusWatch?.();
      stopTaskStatusWatch = undefined;
      pendingEvents.clear();
      scheduledEventIds.clear();
      deliveredEventIds.clear();
      deliveryRetryWatcher.stop();
      acknowledgementRetryWatcher.stop();
      pendingTaskReconciliationWatcher.stop();
      taskReadDiscrepancyWatcher.stop();
      backendTaskStatuses.clear();
      workEvidence.clear();
      taskReadIntentTokens.clear();
      taskChains.clear();
      handoffRepository.close();
    },
    listTasksForRole: (chatroomId, role) => taskInboxState.listForRole(chatroomId, role),
    listAllTasks: () => taskInboxState.listAll(),
    listMachineTaskRolesForChatroom: async (chatroomId) => {
      const statuses = await gateway.listActiveTaskStatuses({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
      });
      return [
        ...new Set(
          statuses
            .filter(
              (task) =>
                task.chatroomId.toLowerCase() === chatroomId.toLowerCase() &&
                task.agentConfig.machineId.toLowerCase() === deps.machineId.toLowerCase() &&
                task.assignedTo?.toLowerCase() === task.agentConfig.role.toLowerCase()
            )
            .map((task) => task.agentConfig.role.toLowerCase())
        ),
      ];
    },
    debugState: (chatroomId) =>
      buildTaskServiceDebugState({
        taskInboxState,
        chatroomId,
        snapshotStats: snapshots.stats(),
        roleScopedCounts: roleScopedCountsFor(chatroomId),
        retryWatchers: {
          delivery: deliveryRetryWatcher.debugCounts(),
          acknowledgement: acknowledgementRetryWatcher.debugCounts(),
        },
      }),
    taskInboxState,
    recordHandoffOutcome: async ({
      chatroomId,
      role,
      targetRole,
      nextTask,
      taskIds: providedTaskIds,
    }) => {
      const taskIds =
        providedTaskIds ??
        taskInboxState
          .listForRole(chatroomId, role)
          .filter((task) => task.status === 'acknowledged' || task.status === 'in_progress')
          .map((task) => task.taskId);
      const handedOffAt = now();
      await handoffRepository.record({
        chatroomId,
        role,
        taskIds,
        ...(nextTask?.taskId ? { nextTaskId: nextTask.taskId } : {}),
        targetRole,
        handedOffAt,
      });
      for (const taskId of taskIds) {
        taskInboxState.remove(chatroomId, role, taskId, handedOffAt);
        clearTaskProgressTracking({ chatroomId, role, taskId });
        snapshots.evict({ chatroomId, role, taskId });
      }
      if (nextTask) taskInboxState.upsert([nextTask]);
    },
    notifyHandoffCommitted: async ({ task }) => {
      if (inboxStopped) return { status: 'skipped', reason: 'inbox_stopped' };
      const confirmation = await notifyForDelivery({ kind: 'handoff-committed', task });
      const deliveredTaskIds = confirmation.deliveredTaskIds ?? [];
      if (deliveredTaskIds.includes(task.taskId)) {
        return { status: 'delivered', deliveredTaskIds };
      }
      return { status: 'skipped', reason: confirmation.skipReason ?? 'not_delivered' };
    },
    getLatestHandoff: (chatroomId, role) => handoffRepository.getLatest(chatroomId, role),
    clearRoleDeliveryState: ({ chatroomId, role, mode }) => {
      if (mode === 'explicit') clearRoleRedeliveryTracking(chatroomId, role);
      clearRoleProgressState(chatroomId, role);
      const prefix = roleKeyPrefix(chatroomId, role);
      for (const [eventId, event] of [...pendingEvents.entries()]) {
        if (!taskKey(event).startsWith(prefix)) continue;
        pendingEvents.delete(eventId);
        scheduledEventIds.delete(eventId);
        deliveredEventIds.delete(eventId);
        deliveryRetryWatcher.clear(eventId);
        acknowledgementRetryWatcher.clear(eventId);
        taskChains.delete(taskKey(event));
      }
      pendingTaskReconciliationWatcher.clearRole(chatroomId, role);
      taskReadDiscrepancyWatcher.clearRole(chatroomId, role);
      snapshots.evictRole({ chatroomId, role });
    },
    rehydrateRoleTasks: async ({ chatroomId, role }) => {
      const roleLower = role.toLowerCase();
      const statuses = await gateway.listActiveTaskStatuses({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        chatroomId,
        role,
      });
      // The backend feed replaces this role's local entries; roles and
      // chatrooms outside this key are left untouched.
      taskInboxState.replaceRole(chatroomId, role, statuses);
      for (const task of statuses) {
        if (task.chatroomId !== chatroomId) continue;
        if (task.agentConfig.role.toLowerCase() !== roleLower) continue;
        if (task.status === 'pending' || task.status === 'acknowledged') {
          pendingTaskReconciliationWatcher.watch(task);
        } else {
          pendingTaskReconciliationWatcher.clear(chatroomId, task.agentConfig.role, task.taskId);
        }
      }
      return statuses;
    },
    recoverInFlightTasks: async ({ chatroomId, role, mode }) => {
      if ((chatroomId === undefined) !== (role === undefined)) {
        throw new Error('chatroomId and role must be provided together');
      }
      if (mode === 'explicit' && (chatroomId === undefined || role === undefined)) {
        throw new Error('explicit task recovery requires chatroomId and role');
      }

      const selectedRole = role?.toLowerCase();
      if (mode === 'explicit' && chatroomId !== undefined && role !== undefined) {
        clearRoleRedeliveryTracking(chatroomId, role);
      }

      let statuses: readonly AssignedTask[];
      try {
        // The placement-derived feed is scoped to the role when the caller
        // names it; an unscoped call still reads the machine-wide feed.
        statuses = await gateway.listActiveTaskStatuses({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          ...(chatroomId === undefined ? {} : { chatroomId }),
          ...(role === undefined ? {} : { role }),
        });
      } catch (error) {
        console.warn(
          `[TaskService] in-flight recovery failed phase=read chatroom=${chatroomId ?? '*'} role=${role ?? '*'}: ${error instanceof Error ? error.message : String(error)}`
        );
        throw error;
      }

      let released = 0;
      let skipped = 0;
      const logSkipped = (task: AssignedTask, predicate: string): void => {
        console.log(
          `[TaskService] in-flight recovery skipped mode=${mode} chatroom=${chatroomId ?? '*'} role=${role ?? '*'} task=${task.taskId} taskChatroom=${task.chatroomId} taskRole=${task.agentConfig.role} taskStatus=${task.status} predicate=${predicate}`
        );
      };
      const selectSkipPredicate = (task: AssignedTask): string | undefined => {
        const normalizedTaskRole = task.agentConfig.role.toLowerCase();
        if (task.agentConfig.machineId !== deps.machineId) return 'machine_mismatch';
        if (task.status !== 'acknowledged' && task.status !== 'in_progress') {
          return `status=${task.status}`;
        }
        if (chatroomId !== undefined && task.chatroomId !== chatroomId) return 'chatroom_mismatch';
        if (selectedRole !== undefined && normalizedTaskRole !== selectedRole) {
          return 'role_mismatch';
        }
        if (task.assignedTo?.toLowerCase() !== normalizedTaskRole) return 'assignee_mismatch';
        return undefined;
      };
      const latestHandoffs = new Map<string, Promise<TaskHandoffRecord | null>>();
      const candidates: AssignedTask[] = [];
      let selectingTask: AssignedTask | undefined;
      try {
        for (const task of statuses) {
          selectingTask = task;
          const taskRole = task.agentConfig.role;
          const normalizedTaskRole = taskRole.toLowerCase();
          const skipPredicate = selectSkipPredicate(task);
          if (skipPredicate !== undefined) {
            skipped += 1;
            logSkipped(task, skipPredicate);
            continue;
          }
          if (mode === 'automatic') {
            const tracking = { chatroomId: task.chatroomId, role: taskRole, taskId: task.taskId };
            const key = redeliveryKey(task.chatroomId, taskRole, task.taskId);
            // Parked (uncovered-turn) tasks and provider-failure backoff releases waiting
            // in the work manager are off limits to automatic recovery; manual
            // (explicit) recovery bypasses both.
            if (isRedeliveryExhausted(tracking) || pendingTurnFailureReleases.has(key)) {
              skipped += 1;
              logSkipped(
                task,
                isRedeliveryExhausted(tracking)
                  ? 'redelivery_exhausted'
                  : 'turn_failure_release_pending'
              );
              continue;
            }
            const handoffKey = `${task.chatroomId}:${normalizedTaskRole}`;
            let latest = latestHandoffs.get(handoffKey);
            if (!latest) {
              latest = handoffRepository.getLatest(task.chatroomId, taskRole);
              latestHandoffs.set(handoffKey, latest);
            }
            if ((await latest)?.taskIds.includes(task.taskId)) {
              skipped += 1;
              logSkipped(task, 'handoff_covered');
              continue;
            }
          }
          candidates.push(task);
        }
      } catch (error) {
        console.warn(
          `[TaskService] in-flight recovery failed phase=select chatroom=${selectingTask?.chatroomId ?? chatroomId ?? '*'} role=${selectingTask?.agentConfig.role ?? role ?? '*'} task=${selectingTask?.taskId ?? '*'} released=${released} skipped=${skipped}: ${error instanceof Error ? error.message : String(error)}`
        );
        throw error;
      }

      let currentTask: AssignedTask | undefined;
      try {
        for (const task of candidates) {
          currentTask = task;
          const result = await releaseTask(
            {
              chatroomId: task.chatroomId,
              role: task.agentConfig.role,
              taskId: task.taskId,
            },
            { trackBackendStatus: mode !== 'explicit', watchPending: mode !== 'explicit' }
          );
          if (result.released) {
            released += 1;
          } else {
            skipped += 1;
            logSkipped(task, 'release_refused');
          }
        }
      } catch (error) {
        console.warn(
          `[TaskService] in-flight recovery failed phase=release chatroom=${currentTask?.chatroomId ?? chatroomId ?? '*'} role=${currentTask?.agentConfig.role ?? role ?? '*'} task=${currentTask?.taskId ?? '*'} released=${released} skipped=${skipped}: ${error instanceof Error ? error.message : String(error)}`
        );
        throw error;
      }
      console.log(
        `[TaskService] in-flight recovery complete mode=${mode} chatroom=${chatroomId ?? '*'} role=${role ?? '*'} statuses=${statuses.length} released=${released} skipped=${skipped}`
      );
      return { released, skipped };
    },
    releaseTaskAfterTurnFailure: (args) => releaseTask(args),
    loadAssignedTaskForAction: ({ chatroomId, role, taskId, expectedRevision }) =>
      stagedReader.loadAssignedTaskForAction({
        chatroomId,
        role,
        taskId,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      }),
    handleAgentTurnProgress: async ({ chatroomId, role, taskId, isFirstForTurn = true }) => {
      const at = now();
      recordWorkEvidence({ chatroomId, role, taskId, at });
      if (!isFirstForTurn) return;

      await requestTaskReadIntent({
        chatroomId,
        role,
        taskId,
        reason: 'turn_progress',
      });

      // The receipt may still be open — markStarted is a no-op when nothing is open.
      try {
        await gateway.markReceiptStarted({ sessionId: deps.sessionId, chatroomId, role, taskId });
      } catch (error) {
        console.warn(
          `[TaskService] turn-progress receipt mark failed chatroom=${chatroomId} role=${role} task=${taskId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }

      // Turn progress proves the agent accepted the task even when an earlier
      // injection was not confirmed. Clear that stale transport failure,
      // best-effort. An unconditional clear leaves a delivery_retrying warning
      // in place, so a real retry warning is not lost.
      try {
        await gateway.clearDeliveryFailure({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          taskId,
        });
      } catch (error) {
        console.warn(
          `[TaskService] turn-progress delivery-failure clear failed chatroom=${chatroomId} role=${role} task=${taskId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    },
    recordDeliveryFailure: ({ taskId, reason }) =>
      gateway.recordDeliveryFailure({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId,
        reason,
      }),
    clearDeliveryFailure: (taskId, expectedReason) =>
      gateway.clearDeliveryFailure({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId,
        ...(expectedReason ? { expectedReason } : {}),
      }),
    recordTurnFailure,
    decideUncoveredTurnEnd,
    confirmNudgeSent,
    resetTurnTracking,
    isRedeliveryExhausted,
    clearRedeliveryTracking: ({ chatroomId, role }) => {
      clearRoleRedeliveryTracking(chatroomId, role);
    },
    markTurnFailureReleasePending: ({ chatroomId, role, taskId }) => {
      pendingTurnFailureReleases.add(redeliveryKey(chatroomId, role, taskId));
    },
    clearTurnFailureReleasePending: ({ chatroomId, role, taskId }) => {
      pendingTurnFailureReleases.delete(redeliveryKey(chatroomId, role, taskId));
    },
    forgetStaleTask,
  };
  return service;
}
