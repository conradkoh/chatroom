// fallow-ignore-file complexity

import { TASK_MIRROR_RECONCILE_INTERVAL_MS } from '@workspace/backend/config/reliability.js';

import type { NativeDeliverySessionHandles } from './native-task-injector.js';
import type {
  TaskDeliveryOperations,
  TaskReleaseResult,
} from './ports/task-delivery-operations.js';
import type { TaskDeliverySnapshotStore } from './ports/task-delivery-snapshot.js';
import {
  buildTaskServiceDebugState,
  type TaskMirrorReconcileDebugState,
  type TaskServiceDebugState,
  type TaskServiceRoleStateCounts,
} from './task-service-debug-state.js';
import { createInProgressTaskReconciliationWatcher } from './watchers/in-progress-task-reconciliation-watcher.js';
import { createPendingTaskReconciliationWatcher } from './watchers/pending-task-reconciliation-watcher.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskChangeStreamEntry } from '../../../domain/entities/machine-action-stream.js';
import type { PromotionRequestOutcome } from '../../../domain/entities/promotion-request-outcome.js';
import { countRoleKeys, rolesInRoleKeys } from '../../../domain/entities/role-scoped-keys.js';
import type {
  TaskSyncFailureReason,
  TaskSyncFailureReport,
} from '../../../domain/entities/task-projection.js';
import { applyTaskChangeToSnapshot } from '../../../domain/usecase/apply-task-change.js';
import {
  mergeSnapshotWithLocalTasks,
  summarizeMirrorReconcilePass,
  type MirrorReconcilePassCounts,
} from '../../../domain/usecase/reconcile-task-mirror-snapshot.js';
import {
  planReconcileTaskStatuses,
  shouldEvictStagedSnapshot,
} from '../../../domain/usecase/reconcile-task-statuses.js';
import {
  bootstrapRecoveryDelay,
  isTaskCoveredByHandoff,
  selectAutomaticRecoverySkipPredicate,
  selectRecoverySkipPredicate,
  shouldRunBootstrapRecovery,
  shouldScheduleBootstrapRecovery,
} from '../../../domain/usecase/recover-task-inbox.js';
import { roleTaskFeedKey, type RoleTaskFeedGroup } from '../../../domain/usecase/role-task-feed.js';
import {
  planRetryWarningAfterTurn,
  planTurnFailure,
  planUncoveredTurnEnd,
  redeliveryKey,
  roleKeyPrefix,
  roleScopedKeys,
} from '../../../domain/usecase/task-redelivery-policy.js';
import {
  isTaskWorkEvidenceFresh,
  nextTaskWorkEvidence,
  type TaskWorkEvidence,
} from '../../../domain/usecase/task-work-evidence.js';
import {
  withNudgeSent,
  type UncoveredTurnDecision,
} from '../../../domain/usecase/uncovered-turn-ladder.js';
import {
  TaskInboxState,
  type TaskInboxStateReader,
} from '../../../infrastructure/inbox/task-inbox-state.js';
import {
  createInMemoryTaskStateRepository,
  type LocalTaskStartOutcome,
  type TaskStateRepository,
} from '../../../infrastructure/inbox/task-state-repository.js';
import { createTaskProjectionPublisher } from '../../../infrastructure/outbox/task-projection-publisher.js';
import type { AgentConfigRegistry } from '../../chatroom-workspace-configuration-service/index.js';
import { createConvexNativeTaskDeliveryGateway } from '../infrastructure/adapters/convex-native-task-delivery-gateway.js';
import { createStagedTaskDeliveryReader } from '../infrastructure/adapters/staged-task-delivery-reader.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import {
  type TaskHandoffRepository,
  type TaskHandoffRecord,
} from '../infrastructure/repository/task-handoff-repository.js';

const PROJECTION_RECONCILE_DELAY_MS = 100;
/** Upper bound on the diagnostic last-error string kept in mirror reconcile stats. */
const MAX_MIRROR_RECONCILE_ERROR_LENGTH = 200;

export type TaskServiceNotification =
  | {
      readonly kind: 'bootstrap';
      readonly tasks: readonly AssignedTask[];
    }
  | {
      /** The placement-derived status feed changed one role's task set. */
      readonly kind: 'feed-changed';
      readonly chatroomId: string;
      readonly role: string;
      readonly tasks: readonly AssignedTask[];
    }
  | {
      /** Safety-net wakeup for a task whose task-record status is still pending. */
      readonly kind: 'periodic-reconcile';
      readonly task: AssignedTask;
    }
  | {
      /** Periodic re-check for an in_progress task with no fresh work evidence. */
      readonly kind: 'in-progress-recheck';
      readonly task: AssignedTask;
    }
  | {
      /** In-process target wake after the CLI gateway staged and recorded a handoff. */
      readonly kind: 'handoff-committed';
      readonly task: AssignedTask;
    }
  | {
      /** A departed feed task has no backend row: it was deleted. */
      readonly kind: 'task-removed';
      readonly chatroomId: string;
      readonly role: string;
      readonly taskId: string;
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
  /** Why a handoff-committed wake skipped delivery. */
  readonly skipReason?: HandoffWakeSkipReason;
};

export type TaskServiceListener = (
  notification: TaskServiceNotification
) => Promise<TaskServiceDeliveryConfirmation | void> | TaskServiceDeliveryConfirmation | void;

export interface TaskService extends TaskDeliveryOperations {
  /**
   * Reconciles the durable store from the authoritative machine-wide snapshot
   * query, then starts recovery.
   */
  startTaskInbox(): Promise<void>;
  /**
   * Fetches the authoritative machine-wide active task snapshot and reconciles
   * it into the local mirror through the same path as a stream feed emission.
   * A fetch failure is logged and swallowed so boot and agent start still
   * deliver already-known tasks.
   */
  reconcileTasksFromBackend(): Promise<void>;
  /** Applies one ordered task change from the machine action stream. */
  applyTaskChange(entry: TaskChangeStreamEntry): void;
  /** Clears stream-fed task state so a rebound stream replays from zero. */
  resetTaskStreamState(): void;
  /**
   * Claims one pending task in the local durable store and queues its
   * projection fact. Throws when the task is not in the local store.
   */
  claimTaskForDelivery(args: { chatroomId: string; role: string; taskId: string }): void;
  /**
   * Starts one acknowledged or pending task in the local durable store and
   * queues its `in_progress` projection fact with `startedAt`. A repeated
   * start of an in_progress task queues no second fact.
   */
  startTask(args: { chatroomId: string; role: string; taskId: string }): LocalTaskStartOutcome;
  /**
   * Completes one task in the local durable store and queues its `completed`
   * projection fact with `completedAt`. Returns false when the task has no
   * local row or is already completed, so no second fact is queued. Requests
   * one promotion when the completed task leaves the room with no active local
   * task.
   */
  completeTask(args: { chatroomId: string; role: string; taskId: string }): boolean;
  /**
   * Completes every acknowledged or in_progress task the role holds in one
   * chatroom and queues one `completed` projection fact per task. Returns the
   * ids this call completed. The caller requests promotion after the handoff
   * adopts any target task.
   */
  completeActiveTasksForRole(args: { chatroomId: string; role: string }): readonly string[];
  /**
   * Requests one ingress queue promotion for a room. Skips the request when the
   * local durable store holds an active task in the room, flushes pending task
   * projection facts before the ingress call, and skips the call when facts
   * remain pending after the flush. A gateway failure is logged and reported
   * as not promoted.
   */
  requestPromotion(args: { chatroomId: string }): Promise<PromotionRequestOutcome>;
  /**
   * Reassigns this machine's active tasks in one room to the new team entry
   * point after a team switch, returns the reassigned task ids, and queues one
   * `pending` projection fact with `assignedTo` per task. In-flight tasks return
   * to pending; pending tasks assigned to a stale role change assignee.
   */
  reassignTasksOnTeamSwitch(args: {
    chatroomId: string;
    entryPointRole: string;
  }): readonly string[];
  /** Subscribes to feed change and delivery wake notifications. */
  subscribe(listener: TaskServiceListener): () => void;
  stopTaskInbox(): void;
  /**
   * Sends every queued task projection fact now. A daemon shutdown calls this
   * after local release so the pending facts leave before exit; unsent facts
   * stay in the durable outbox for the next run.
   */
  flushTaskProjections(): Promise<void>;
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
   * duplicate, mutex, claim and receipt guards; the status feed remains the
   * fallback.
   */
  notifyHandoffCommitted(args: { task: AssignedTask }): Promise<HandoffWakeOutcome>;
  getLatestHandoff(chatroomId: string, role: string): Promise<TaskHandoffRecord | null>;
  /** Deletes the role's durable latest-handoff row for one chatroom. */
  clearRoleHandoff(args: { chatroomId: string; role: string }): Promise<void>;
  /**
   * Releases in-flight tasks this machine owns in the local durable store and
   * queues their `pending` projection facts.
   */
  recoverInFlightTasks(args: {
    chatroomId?: string;
    role?: string;
    mode: 'automatic' | 'explicit';
  }): Promise<{ released: number; skipped: number }>;
  /**
   * Clears every role-scoped delivery state entry: redelivery ladder state
   * (explicit only), feed group signatures, backend status and work evidence,
   * role watchers and staged snapshots. Pending tasks stay in the read model.
   */
  clearRoleDeliveryState(args: {
    chatroomId: string;
    role: string;
    mode: 'explicit' | 'automatic';
  }): void;
  /**
   * Refreshes one (chatroom, role) from the authoritative backend feed and
   * replaces the role's entries in the local read model. Returns the role's
   * tasks after the replace. The rehydration source lives here so callers
   * never depend on the backend feed directly.
   */
  rehydrateRoleTasks(args: { chatroomId: string; role: string }): Promise<readonly AssignedTask[]>;
  /**
   * Notifies the task service that a delivered task's agent turn is producing
   * output (agent process service reports first and throttled ongoing turn
   * progress). The task service records work evidence and, on first progress,
   * starts the task locally and queues its `in_progress` projection fact. First
   * progress also marks the open delivery receipt started and clears a stale
   * transport delivery failure (best-effort, after the receipt mark). An
   * unconditional clear leaves a `delivery_retrying` warning in place.
   */
  handleAgentTurnProgress(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    isFirstForTurn?: boolean | undefined;
  }): Promise<void>;
  /**
   * Latest daemon-local work evidence for one task, or undefined when no turn
   * progress was observed. The in-progress re-check uses it to skip a task
   * whose evidence is still fresh.
   */
  getTaskWorkEvidence(args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): TaskWorkEvidence | undefined;
}

export interface TaskServiceCompositionDependencies extends NativeDeliverySessionHandles {
  convexUrl: string;
  /** Daemon-local source of the latest agent harness/model/workingDir config. */
  configurationService: AgentConfigRegistry;
  /** Durable latest-handoff repository owned by this task service. */
  handoffRepository: TaskHandoffRepository;
  /**
   * Durable task state repository. Defaults to an in-memory store for tests;
   * the daemon injects the SQLite store so state survives a restart.
   */
  taskStateRepository?: TaskStateRepository | undefined;
  /** Shared in-memory delivery snapshots staged by the CLI gateway. */
  snapshots?: TaskDeliverySnapshotStore | undefined;
  /** Clock override for tests. */
  now?: (() => number) | undefined;
}

/** Latest sync failure reported for one task, kept for the reconcile clear guard. */
interface TrackedSyncFailure {
  readonly reason: TaskSyncFailureReason;
  readonly firstFailureAt: number;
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

  const taskStateRepository = deps.taskStateRepository ?? createInMemoryTaskStateRepository();
  const taskInboxState = new TaskInboxState(taskStateRepository);
  const listeners = new Set<TaskServiceListener>();
  let inboxStopped = false;
  // Sync failures reported for tasks, keyed by task id. The entry holds the
  // expectations for a reconcile clear, so the backend clears only a record
  // that still carries the same reason and first failure time.
  const syncFailureTasks = new Map<string, TrackedSyncFailure>();
  // Sync-failure reports and reconcile clears run one at a time, in call
  // order. Callers do not await them: the send path must never wait on the
  // backend, and a failed write never rejects the chain.
  let syncFailureWrites: Promise<void> = Promise.resolve();
  const enqueueSyncFailureWrite = (write: () => Promise<void>): void => {
    syncFailureWrites = syncFailureWrites.then(write).catch((error: unknown) => {
      console.warn(
        `[TaskService] task sync-failure write failed: ${error instanceof Error ? error.message : String(error)}`
      );
    });
  };
  const reportSyncFailure = (report: TaskSyncFailureReport): void => {
    syncFailureTasks.set(report.taskId, {
      reason: report.reason,
      firstFailureAt: report.firstFailureAt,
    });
    enqueueSyncFailureWrite(async () => {
      let recorded = false;
      try {
        recorded = await gateway.recordSyncFailure({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          taskId: report.taskId,
          failure: {
            state: report.state,
            reason: report.reason,
            error: report.error,
            attempts: report.attempts,
            firstFailureAt: report.firstFailureAt,
            lastAttemptAt: report.lastAttemptAt,
          },
          revision: report.revision,
          daemonStatus: report.daemonStatus,
        });
      } catch (error) {
        console.warn(
          `[TaskService] task sync-failure report failed task=${report.taskId}: ${error instanceof Error ? error.message : String(error)}`
        );
        return;
      }
      if (
        !recorded &&
        syncFailureTasks.get(report.taskId)?.firstFailureAt === report.firstFailureAt
      ) {
        syncFailureTasks.delete(report.taskId);
      }
    });
  };
  const clearSyncFailureOnBackend = (taskId: string, entry: TrackedSyncFailure): void => {
    enqueueSyncFailureWrite(async () => {
      try {
        await gateway.clearSyncFailure({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          taskId,
          expectedReason: entry.reason,
          expectedFirstFailureAt: entry.firstFailureAt,
        });
      } catch (error) {
        console.warn(
          `[TaskService] task sync-failure clear failed task=${taskId}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
  };
  const projectionPublisher = createTaskProjectionPublisher({
    repository: taskStateRepository,
    machineId: deps.machineId,
    reportSyncFailure,
    redactSecrets: [deps.sessionId, deps.convexUrl],
    send: async (fact) => {
      const results = await gateway.applyTaskProjection({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        facts: [fact],
      });
      const [result] = results;
      // A missing result is a protocol error; throw so the fact stays pending.
      if (result === undefined) {
        throw new Error('daemon.taskProjection.apply returned no result');
      }
      if (result === 'rejected') {
        const localTask = taskInboxState.listAll().find((task) => task.taskId === fact.taskId);
        console.warn(
          `[TaskService] task projection rejected machine=${deps.machineId} chatroom=${localTask?.chatroomId ?? 'unknown'} task=${fact.taskId} role=${localTask?.agentConfig.role ?? fact.assignedTo ?? 'unknown'} status=${fact.status} revision=${fact.updatedAt}; reconciling task snapshot`
        );
        requestProjectionReconcile();
      }
      if (result === 'stale') {
        const localTask = taskInboxState.listAll().find((task) => task.taskId === fact.taskId);
        console.warn(
          `[TaskService] task projection stale machine=${deps.machineId} chatroom=${localTask?.chatroomId ?? 'unknown'} task=${fact.taskId} role=${localTask?.agentConfig.role ?? fact.assignedTo ?? 'unknown'} status=${fact.status} revision=${fact.updatedAt}; reconciling task snapshot`
        );
        requestProjectionReconcile();
      }
      if (result === 'task_missing') {
        console.warn(
          `[TaskService] task projection target missing machine=${deps.machineId} task=${fact.taskId} status=${fact.status} revision=${fact.updatedAt}`
        );
      }
      return result;
    },
  });
  // Last observed placement-derived feed group per (chatroom, role). A role
  // is woken for reconciliation only when its feed entry changes. A restart
  // starts empty so the first feed read adopts every existing task.
  const feedGroups = new Map<string, RoleTaskFeedGroup>();
  let bootstrapRecoveryPending = true;
  let bootstrapRecoveryAttempts = 0;
  let bootstrapRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let bootstrapRecoveryPromise: Promise<void> | undefined;
  // Monotonic task-stream epoch, bumped by every applied action-stream change
  // and by a stream-state reset. A snapshot reconcile captures it before the
  // fetch and skips removals when it changed, so a task that arrived on the
  // stream while the fetch was in flight is never deleted by a stale snapshot.
  let taskStreamEpoch = 0;

  // Task-mirror snapshot reconcile safety net: counters exposed by debugState,
  // plus the single-flight/coalesced runner shared by boot, periodic, stream
  // reset, rejected-projection and explicit reconcile requests.
  let mirrorReconcileAttempts = 0;
  let mirrorReconcileSuccesses = 0;
  let mirrorReconcileFailures = 0;
  let mirrorReconcileLastAttemptAt: number | null = null;
  let mirrorReconcileLastSuccessAt: number | null = null;
  let mirrorReconcileLastError: string | null = null;
  let mirrorReconcileLastPass: MirrorReconcilePassCounts | null = null;
  let activeSnapshotReconcile: Promise<void> | undefined;
  let queuedSnapshotReconcile: Promise<void> | undefined;
  let periodicMirrorReconcileTimer: ReturnType<typeof setInterval> | undefined;
  let streamResetReconcileTimer: ReturnType<typeof setTimeout> | undefined;

  // Turn-end attempts, per (chatroom, role, taskId), persisted in the task state
  // repository so they survive a restart. Two independent counters:
  //  - failure count: consecutive provider failures (failed / timed_out / aborted
  //    turns). Never parks. Each failure schedules the next release with a backoff
  //    capped at 60s (agent work manager). From failure RETRY_WARNING_THRESHOLD + 1
  //    the 'delivery_retrying' warning is recorded, and re-asserted on each later failure.
  //  - uncovered ladder: completed turns that end without a covering handoff. Nudge
  //    once per session, restart the session once, then park. Only this park writes
  //    'redelivery_exhausted' and stops automatic redelivery, because replaying an
  //    uncovered turn may repeat side effects.
  // Reset on fresh task activity (a new task or reassignment in the feed), on
  // user.start, and on explicit recovery. Daemon-authored transitions (release,
  // claim) reset nothing.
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
  const now = deps.now ?? (() => Date.now());
  const workEvidence = new Map<string, TaskWorkEvidence>();

  const clearWorkEvidence = (key: string): void => {
    workEvidence.delete(key);
  };

  const clearTaskProgressTracking = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): void => {
    clearWorkEvidence(redeliveryKey(args.chatroomId, args.role, args.taskId));
  };

  const clearRoleProgressState = (chatroomId: string, role: string): void => {
    const prefix = roleKeyPrefix(chatroomId, role);
    for (const key of roleScopedKeys(prefix, workEvidence.keys())) workEvidence.delete(key);
  };

  const recordWorkEvidence = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
    at: number;
  }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    workEvidence.set(key, nextTaskWorkEvidence(workEvidence.get(key), args));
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
   * Applies the retry-warning plan for a covered or completed turn. Every write runs
   * through the ordered queue and is never awaited.
   */
  const applyRetryWarningAfterTurn = (key: string, taskId: string): void => {
    const plan = planRetryWarningAfterTurn({
      hasWrittenWarning: retryWarnings.has(key),
      hasProbed: warningProbed.has(key),
    });
    if (plan === 'skip') return;
    warningProbed.add(key);
    if (plan === 'clear') {
      clearRetryWarning(key);
      return;
    }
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
    taskStateRepository.markRedeliveryExhausted(key);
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
    const plan = planTurnFailure({
      alreadyParked: taskStateRepository.isRedeliveryExhausted(key),
      failureCount: taskStateRepository.failureCount(key),
    });
    if (plan.parked) return { attempts: plan.attempts, parked: true };
    // Synchronous before any await: concurrent failures for one key get distinct attempts.
    const attempts = taskStateRepository.recordFailedTurn(key);
    if (plan.recordRetryWarning) {
      retryWarnings.set(key, args.taskId);
      enqueueRetryWarningWrite(() => recordRetryWarningOnBackend(args.taskId));
      if (plan.warnRetrying) {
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
    const plan = planUncoveredTurnEnd({
      alreadyParked: taskStateRepository.isRedeliveryExhausted(key),
      failureCount: taskStateRepository.failureCount(key),
      ladderEntry: taskStateRepository.ladderEntry(key),
      sessionKey: args.sessionKey,
      nudgeUnavailable: args.nudgeUnavailable ?? false,
    });
    if (plan.alreadyParked) return { action: plan.action };
    if (plan.clearFailureCount) taskStateRepository.clearFailureCount(key);
    applyRetryWarningAfterTurn(key, args.taskId);
    if (plan.nextLadderEntry) taskStateRepository.setLadderEntry(key, plan.nextLadderEntry);
    if (plan.parkNow) parkUncoveredTurn(args);
    return { action: plan.action };
  };

  const confirmNudgeSent = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
    sessionKey: string;
  }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    taskStateRepository.setLadderEntry(
      key,
      withNudgeSent(taskStateRepository.ladderEntry(key), args.sessionKey)
    );
  };

  /** Covered (handoff-backed) end: clear the ladder entry, the failure counter, and this run's retry warning. Parked marker is kept. */
  const resetTurnTracking = (args: { chatroomId: string; role: string; taskId: string }): void => {
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    taskStateRepository.clearFailureCount(key);
    taskStateRepository.clearLadderEntry(key);
    applyRetryWarningAfterTurn(key, args.taskId);
  };

  const isRedeliveryExhausted = (args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): boolean =>
    taskStateRepository.isRedeliveryExhausted(
      redeliveryKey(args.chatroomId, args.role, args.taskId)
    );
  const clearRedeliveryTrackingForTask = (
    chatroomId: string,
    role: string,
    taskId: string
  ): void => {
    const key = redeliveryKey(chatroomId, role, taskId);
    taskStateRepository.clearAttempt(key);
    warningProbed.delete(key);
    clearRetryWarning(key);
  };
  /**
   * Clears the role-scoped delivery state for one task: watchers, redelivery
   * tracking, work evidence, and staged snapshots.
   */
  const clearTaskRoleState = ({
    chatroomId,
    role,
    taskId,
  }: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): void => {
    pendingTaskReconciliationWatcher.clear(chatroomId, role, taskId);
    inProgressTaskReconciliationWatcher.clear(chatroomId, role, taskId);
    clearRedeliveryTrackingForTask(chatroomId, role, taskId);
    clearTaskProgressTracking({ chatroomId, role, taskId });
    snapshots.evict({ chatroomId, role, taskId });
  };

  /**
   * Removes a task proven absent from the authoritative backend. A missing task
   * leaves no tombstone; a later authoritative row can rebuild it.
   */
  const forgetStaleTask = ({
    chatroomId,
    role,
    taskId,
  }: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): void => {
    taskInboxState.remove(chatroomId, role, taskId);
    clearTaskRoleState({ chatroomId, role, taskId });
  };

  /**
   * Releases a single task to `pending` in the durable task store and queues
   * its `pending` projection fact. The durable attempt metadata stays in the
   * store. A task already pending queues no second fact.
   */
  const releaseTask = async (
    args: { chatroomId: string; role: string; taskId: string },
    options: { watchPending?: boolean } = {}
  ): Promise<TaskReleaseResult> => {
    const outcome = taskStateRepository.releaseTaskLocally({
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      occurredAt: now(),
    });
    if (outcome.kind === 'missing') {
      throw new Error('Release failed: task is not in the local task store');
    }
    if (outcome.kind === 'released') projectionPublisher.schedule();
    const result: TaskReleaseResult = {
      released: outcome.kind === 'released',
      status: 'pending',
      updatedAt: outcome.updatedAt,
    };
    const key = redeliveryKey(args.chatroomId, args.role, args.taskId);
    clearWorkEvidence(key);
    const currentTask = taskInboxState.getForRole(args.chatroomId, args.role, args.taskId);
    inProgressTaskReconciliationWatcher.clear(args.chatroomId, args.role, args.taskId);
    if (options.watchPending === false) {
      pendingTaskReconciliationWatcher.clear(args.chatroomId, args.role, args.taskId);
    } else if (currentTask?.status === 'pending') {
      pendingTaskReconciliationWatcher.watch(currentTask);
    } else {
      pendingTaskReconciliationWatcher.clear(args.chatroomId, args.role, args.taskId);
    }
    return result;
  };

  /** True when the local durable store holds any active task in the room. */
  const hasActiveLocalTaskInRoom = (chatroomId: string): boolean =>
    taskInboxState.listAll().some((task) => task.chatroomId === chatroomId);

  /**
   * Requests one ingress queue promotion for a room when the local durable
   * store shows no active task in it. The daemon pre-checks its local store,
   * then flushes pending task projection facts so the backend room-wide guard
   * reads the status this daemon just wrote. When facts remain pending after
   * the flush, it returns `projection_pending` and skips the ingress call.
   */
  const requestPromotion = async (args: {
    chatroomId: string;
  }): Promise<PromotionRequestOutcome> => {
    if (hasActiveLocalTaskInRoom(args.chatroomId)) {
      return { requested: false, reason: 'active_task_exists' };
    }
    await projectionPublisher.flushNow();
    if (taskStateRepository.listPendingSync().length > 0) {
      return { requested: false, reason: 'projection_pending' };
    }
    try {
      const result = await gateway.promoteNextTask({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        chatroomId: args.chatroomId,
      });
      return { requested: true, promoted: result.promoted, reason: result.reason };
    } catch (error) {
      console.warn(
        `[TaskService] promotion request failed chatroom=${args.chatroomId}: ${error instanceof Error ? error.message : String(error)}`
      );
      return { requested: true, promoted: false, reason: 'error' };
    }
  };

  /**
   * Completes one task locally. The completed row stays with its revision
   * guard until its sync confirms and a snapshot reconcile prunes it; only the
   * task's role-scoped delivery state clears. A terminal transition requests
   * promotion when the completion leaves the room with no active local task;
   * a handoff batch completes without that request because the handoff may
   * create a target task before it requests promotion.
   */
  const completeTaskInStore = (
    args: { chatroomId: string; role: string; taskId: string },
    options: { promote: boolean }
  ): boolean => {
    const outcome = taskStateRepository.completeTaskLocally({
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      occurredAt: now(),
    });
    if (outcome.kind !== 'completed') return false;
    projectionPublisher.schedule();
    clearTaskRoleState(args);
    if (options.promote) void requestPromotion({ chatroomId: args.chatroomId });
    return true;
  };

  /**
   * Completes one task in the local durable store and queues its `completed`
   * projection fact. A task with no local row queues no fact.
   */
  const completeTask = (args: { chatroomId: string; role: string; taskId: string }): boolean =>
    completeTaskInStore(args, { promote: true });

  /** Completes every active task the role holds and returns the completed ids. */
  const completeActiveTasksForRole = (args: {
    chatroomId: string;
    role: string;
  }): readonly string[] => {
    const activeTaskIds = taskInboxState
      .listForRole(args.chatroomId, args.role)
      .filter((task) => task.status === 'acknowledged' || task.status === 'in_progress')
      .map((task) => task.taskId);
    return activeTaskIds.filter((taskId) =>
      completeTaskInStore(
        { chatroomId: args.chatroomId, role: args.role, taskId },
        { promote: false }
      )
    );
  };

  /** Clears exhausted/redelivery tracking for a whole role (user-initiated agent restart). */
  const clearRoleRedeliveryTracking = (chatroomId: string, role: string): void => {
    const prefix = roleKeyPrefix(chatroomId, role);
    taskStateRepository.clearAttemptsWithPrefix(prefix);
    for (const key of roleScopedKeys(prefix, retryWarnings.keys())) clearRetryWarning(key);
    for (const key of roleScopedKeys(prefix, warningProbed)) warningProbed.delete(key);
    for (const key of roleScopedKeys(prefix, pendingTurnFailureReleases)) {
      pendingTurnFailureReleases.delete(key);
    }
  };

  const scheduleBootstrapRecovery = (): void => {
    if (
      !shouldScheduleBootstrapRecovery({
        stopped: inboxStopped,
        timerScheduled: bootstrapRecoveryTimer !== undefined,
        pending: bootstrapRecoveryPending,
      })
    ) {
      return;
    }
    const delay = bootstrapRecoveryDelay(++bootstrapRecoveryAttempts);
    bootstrapRecoveryTimer = setTimeout(() => {
      bootstrapRecoveryTimer = undefined;
      if (!inboxStopped) void runBootstrapRecovery();
    }, delay);
  };

  // Keep startup on the shared automatic selector so handoff coverage and the
  // uncovered-turn park apply to boot recovery as well as agent-loss recovery.
  const runBootstrapRecovery = (): Promise<void> => {
    if (!shouldRunBootstrapRecovery({ stopped: inboxStopped, pending: bootstrapRecoveryPending })) {
      return Promise.resolve();
    }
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
      ...(skipReason !== undefined ? { skipReason } : {}),
    };
  };
  const notify = async (notification: TaskServiceNotification): Promise<void> => {
    await notifyForDelivery(notification);
  };

  /**
   * Applies one authoritative status-feed emission and wakes the agent work
   * manager only for roles whose task set or revision changed. A new task id
   * for a role is adopted here from the feed.
   */
  const reconcileTaskStatuses = (
    tasks: readonly AssignedTask[],
    previousTasks: readonly AssignedTask[] = taskInboxState.listAll()
  ): void => {
    const plan = planReconcileTaskStatuses({
      feedGroups,
      previousTasks,
      tasks,
      workEvidenceKeys: workEvidence.keys(),
    });
    feedGroups.clear();
    for (const [key, group] of plan.nextGroups) feedGroups.set(key, group);

    for (const task of tasks) {
      const lookup = {
        chatroomId: task.chatroomId,
        role: task.agentConfig.role,
        taskId: task.taskId,
      };
      const staged = snapshots.peek(lookup);
      if (staged && shouldEvictStagedSnapshot(staged.task, task)) snapshots.evict(lookup);
    }
    // A new task id for the role is adopted from the feed as a fresh cycle.
    for (const task of plan.adoptedTasks) {
      clearRedeliveryTrackingForTask(task.chatroomId, task.agentConfig.role, task.taskId);
    }
    // The feed carries active task statuses only, so every departed local entry
    // was active. Check its backend row after the loop: a missing row means the
    // task was deleted; an existing row means it completed or moved.
    for (const task of plan.departedTasks) {
      // The task completed or was deleted: drop its role state and warnings.
      pendingTaskReconciliationWatcher.clear(task.chatroomId, task.agentConfig.role, task.taskId);
      inProgressTaskReconciliationWatcher.clear(
        task.chatroomId,
        task.agentConfig.role,
        task.taskId
      );
      clearRedeliveryTrackingForTask(task.chatroomId, task.agentConfig.role, task.taskId);
      snapshots.evict({
        chatroomId: task.chatroomId,
        role: task.agentConfig.role,
        taskId: task.taskId,
      });
      enqueueRetryWarningWrite(() => clearRetryWarningOnBackend(task.taskId));
      void gateway
        .clearDeliveryFailure({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          taskId: task.taskId,
          expectedReason: 'task_not_deliverable',
        })
        .catch((error: unknown) => {
          console.warn(
            `[TaskService] task end delivery-failure clear failed task=${task.taskId}: ${error instanceof Error ? error.message : String(error)}`
          );
        });
    }
    for (const departed of plan.departedTasks) {
      void gateway
        .getTaskPresence({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
          taskId: departed.taskId,
        })
        .then(({ exists }) => {
          if (exists || inboxStopped) return;
          return notify({
            kind: 'task-removed',
            chatroomId: departed.chatroomId,
            role: departed.agentConfig.role,
            taskId: departed.taskId,
          });
        })
        .catch((error: unknown) => {
          console.warn(
            `[TaskService] task presence check failed task=${departed.taskId}: ${String(error)}`
          );
        });
    }
    for (const key of plan.clearedEvidenceKeys) clearWorkEvidence(key);
    taskInboxState.reconcileStatuses(tasks);
    void runBootstrapRecovery();
    for (const decision of plan.watchDecisions) {
      const { task } = decision;
      if (decision.watchPending) {
        pendingTaskReconciliationWatcher.watch(task);
      } else {
        pendingTaskReconciliationWatcher.clear(task.chatroomId, task.agentConfig.role, task.taskId);
      }
      if (decision.watchInProgress) {
        inProgressTaskReconciliationWatcher.watch(task);
      } else {
        inProgressTaskReconciliationWatcher.clear(
          task.chatroomId,
          task.agentConfig.role,
          task.taskId
        );
      }
    }
    for (const changed of plan.changedGroups) {
      void notify({
        kind: 'feed-changed',
        chatroomId: changed.chatroomId,
        role: changed.role,
        tasks: changed.tasks,
      }).catch((error: unknown) => {
        console.warn(
          `[TaskService] feed change notification failed chatroom=${changed.chatroomId} role=${changed.role}: ${error instanceof Error ? error.message : String(error)}`
        );
      });
    }
  };

  /**
   * Fetches the machine-wide active snapshot and reconciles it through the
   * same status-feed path. Prunes synced completed rows before the fetch so no
   * snapshot taken before the prune can re-add them. Records reconcile stats
   * and throws on fetch failure so boot keeps its bootstrap failure handling;
   * background callers log.
   */
  const performSnapshotReconcile = async (): Promise<void> => {
    const epoch = taskStreamEpoch;
    mirrorReconcileAttempts += 1;
    mirrorReconcileLastAttemptAt = now();
    try {
      taskInboxState.pruneSyncedCompleted();
      const snapshot = await gateway.listActiveTaskStatuses({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
      });
      if (inboxStopped) return;
      let tasksToApply: readonly AssignedTask[] = snapshot;
      let removalsSkippedByEpoch = 0;
      if (taskStreamEpoch !== epoch) {
        const merged = mergeSnapshotWithLocalTasks({
          snapshot,
          localTasks: taskInboxState.listAll(),
        });
        tasksToApply = merged.tasks;
        removalsSkippedByEpoch = merged.removalsSkippedByEpoch;
        console.log(
          `[TaskService] task-status snapshot reconcile skipped removals: stream epoch changed ${epoch}->${taskStreamEpoch}`
        );
      }
      const pass = summarizeMirrorReconcilePass({
        previousTasks: taskInboxState.listAll(),
        nextTasks: tasksToApply,
        removalsSkippedByEpoch,
      });
      reconcileTaskStatuses(tasksToApply);
      // A tracked failure whose reconciled local status equals the snapshot
      // status has converged: clear the stored record with the tracked
      // expectations so a newer failure is never cleared.
      const snapshotStatusByTaskId = new Map(
        tasksToApply.map((task) => [task.taskId, task.status] as const)
      );
      const localStatusByTaskId = new Map(
        taskInboxState.listAll().map((task) => [task.taskId, task.status] as const)
      );
      for (const [taskId, entry] of [...syncFailureTasks]) {
        const snapshotStatus = snapshotStatusByTaskId.get(taskId);
        if (snapshotStatus === undefined || localStatusByTaskId.get(taskId) !== snapshotStatus) {
          continue;
        }
        syncFailureTasks.delete(taskId);
        clearSyncFailureOnBackend(taskId, entry);
      }
      mirrorReconcileSuccesses += 1;
      mirrorReconcileLastSuccessAt = now();
      mirrorReconcileLastPass = pass;
    } catch (error) {
      mirrorReconcileFailures += 1;
      const message = error instanceof Error ? error.message : String(error);
      mirrorReconcileLastError = message.slice(0, MAX_MIRROR_RECONCILE_ERROR_LENGTH);
      throw error;
    }
  };

  /**
   * Single-flight snapshot reconcile with trailing coalescing: concurrent
   * requests never overlap, and any request that arrives while a pass is in
   * flight shares one follow-up pass after it settles.
   */
  const enqueueSnapshotReconcile = (): Promise<void> => {
    if (inboxStopped) return Promise.resolve();
    if (activeSnapshotReconcile === undefined) {
      const run = performSnapshotReconcile().finally(() => {
        if (activeSnapshotReconcile === run) activeSnapshotReconcile = undefined;
      });
      activeSnapshotReconcile = run;
      return run;
    }
    if (queuedSnapshotReconcile === undefined) {
      queuedSnapshotReconcile = activeSnapshotReconcile
        .catch(() => undefined)
        .then(() => {
          queuedSnapshotReconcile = undefined;
          if (inboxStopped) return;
          return enqueueSnapshotReconcile();
        });
    }
    return queuedSnapshotReconcile;
  };

  const reconcileTasksFromBackend = async (): Promise<void> => {
    try {
      await enqueueSnapshotReconcile();
    } catch (error) {
      console.warn(
        `[TaskService] task-status snapshot reconcile failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  // A rejected or stale projection is terminal for the dirty sync row, but it
  // means the local mirror may be stale (for example the role placement moved
  // machines). Coalesce a burst into one trailing snapshot reconcile, run
  // fire-and-forget so the publisher's send path never awaits itself.
  let projectionReconcileTimer: ReturnType<typeof setTimeout> | undefined;

  const requestProjectionReconcile = (): void => {
    if (inboxStopped) return;
    if (projectionReconcileTimer !== undefined) {
      clearTimeout(projectionReconcileTimer);
    }
    projectionReconcileTimer = setTimeout(() => {
      projectionReconcileTimer = undefined;
      if (inboxStopped) return;
      void reconcileTasksFromBackend();
    }, PROJECTION_RECONCILE_DELAY_MS);
    projectionReconcileTimer.unref?.();
  };

  // A stream rebind clears the mirror and replays from zero. Schedule one
  // snapshot reconcile out of band so replay never waits on a backend read;
  // the saved stream epoch guard keeps concurrent replay and snapshot removals
  // from deleting each other's arrivals.
  const scheduleStreamResetReconcile = (): void => {
    if (inboxStopped || streamResetReconcileTimer !== undefined) return;
    streamResetReconcileTimer = setTimeout(() => {
      streamResetReconcileTimer = undefined;
      if (inboxStopped) return;
      void reconcileTasksFromBackend();
    }, 0);
    streamResetReconcileTimer.unref?.();
  };

  const startPeriodicMirrorReconcile = (): void => {
    if (periodicMirrorReconcileTimer !== undefined) return;
    periodicMirrorReconcileTimer = setInterval(() => {
      if (inboxStopped) return;
      void reconcileTasksFromBackend();
    }, TASK_MIRROR_RECONCILE_INTERVAL_MS);
    periodicMirrorReconcileTimer.unref?.();
  };

  /**
   * Applies one ordered task change from the machine action stream. The
   * resulting snapshot runs the same reconciliation as the legacy seed, so
   * adopted and departed tasks, watchers, and notifications stay unchanged.
   */
  const applyTaskChange = (entry: TaskChangeStreamEntry): void => {
    taskStreamEpoch += 1;
    const nextTasks = applyTaskChangeToSnapshot(taskInboxState.listAll(), entry);
    reconcileTaskStatuses(nextTasks);
    // An ingress delete can leave the room with no active task. The daemon then
    // requests promotion so queued messages drain, matching the old backend
    // delete-triggered promotion.
    if (entry.op === 'delete' && entry.origin === 'ingress') {
      void requestPromotion({ chatroomId: entry.chatroomId });
    }
  };

  /**
   * Applies a team switch to this machine's local tasks: every in-flight task
   * returns to pending under the new entry point, and every pending task
   * assigned to another role changes assignee. Each change queues one `pending`
   * projection fact carrying `assignedTo`.
   */
  const reassignTasksOnTeamSwitch = (args: {
    chatroomId: string;
    entryPointRole: string;
  }): readonly string[] => {
    const entryPoint = args.entryPointRole.trim().toLowerCase();
    if (entryPoint.length === 0) return [];
    const previousTasks = taskInboxState.listAll();
    const reassigned: string[] = [];
    for (const task of previousTasks) {
      if (task.chatroomId !== args.chatroomId) continue;
      const inFlight = task.status === 'acknowledged' || task.status === 'in_progress';
      const stalePending =
        task.status === 'pending' &&
        task.assignedTo !== undefined &&
        task.assignedTo.trim().toLowerCase() !== entryPoint;
      if (!inFlight && !stalePending) continue;
      const outcome = taskStateRepository.reassignTaskLocally({
        chatroomId: args.chatroomId,
        role: task.agentConfig.role,
        taskId: task.taskId,
        assignedTo: entryPoint,
        occurredAt: now(),
      });
      if (outcome.kind === 'reassigned') reassigned.push(task.taskId);
    }
    if (reassigned.length === 0) return [];
    projectionPublisher.schedule();
    reconcileTaskStatuses(taskInboxState.listAll(), previousTasks);
    return reassigned;
  };

  const pendingTaskReconciliationWatcher = createPendingTaskReconciliationWatcher({
    taskState: taskInboxState,
    notify,
    isStopped: () => inboxStopped,
  });

  const inProgressTaskReconciliationWatcher = createInProgressTaskReconciliationWatcher({
    taskState: taskInboxState,
    notify,
    isStopped: () => inboxStopped,
    shouldRecheck: (task, at) => {
      const key = redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId);
      if (taskStateRepository.isRedeliveryExhausted(key)) return false;
      return !isTaskWorkEvidenceFresh(workEvidence.get(key), at);
    },
  });

  const mirrorReconcileDebugState = (): TaskMirrorReconcileDebugState => ({
    attemptCount: mirrorReconcileAttempts,
    successCount: mirrorReconcileSuccesses,
    failureCount: mirrorReconcileFailures,
    inFlight: activeSnapshotReconcile !== undefined,
    lastAttemptAt: mirrorReconcileLastAttemptAt,
    lastSuccessAt: mirrorReconcileLastSuccessAt,
    lastError: mirrorReconcileLastError,
    lastPass: mirrorReconcileLastPass,
  });

  const roleScopedCountsFor = (chatroomId: string): Record<string, TaskServiceRoleStateCounts> => {
    const attempts = taskStateRepository.listAttempts();
    const failureKeys = attempts.filter((entry) => entry.failures > 0).map((entry) => entry.key);
    const ladderKeys = attempts
      .filter((entry) => entry.ladder !== undefined)
      .map((entry) => entry.key);
    const exhaustedKeys = attempts.filter((entry) => entry.parked).map((entry) => entry.key);
    const roles = rolesInRoleKeys(chatroomId, [
      ...failureKeys,
      ...ladderKeys,
      ...exhaustedKeys,
      ...retryWarnings.keys(),
      ...warningProbed,
      ...pendingTurnFailureReleases,
      ...workEvidence.keys(),
      ...feedGroups.keys(),
    ]);
    for (const task of taskInboxState.listAll()) {
      if (task.chatroomId === chatroomId) roles.add(task.agentConfig.role.toLowerCase());
    }

    const countsByRole: Record<string, TaskServiceRoleStateCounts> = {};
    for (const role of [...roles].sort()) {
      const countKeys = (keys: Iterable<string>): number => countRoleKeys(chatroomId, role, keys);
      countsByRole[role] = {
        turnFailureCounts: countKeys(failureKeys),
        uncoveredLadder: countKeys(ladderKeys),
        redeliveryExhaustedKeys: countKeys(exhaustedKeys),
        retryWarnings: countKeys(retryWarnings.keys()),
        warningProbed: countKeys(warningProbed),
        pendingTurnFailureReleases: countKeys(pendingTurnFailureReleases),
        workEvidence: countKeys(workEvidence.keys()),
        feedRoleSignatures: countKeys(feedGroups.keys()),
        pendingTaskReconciliationTimers: pendingTaskReconciliationWatcher.countForRole(
          chatroomId,
          role
        ),
        stagedSnapshots: snapshots.countForRole({ chatroomId, role }),
      };
    }
    return countsByRole;
  };

  const clearRoleState = (args: {
    chatroomId: string;
    role: string;
    mode: 'explicit' | 'automatic';
  }): void => {
    if (args.mode === 'explicit') clearRoleRedeliveryTracking(args.chatroomId, args.role);
    clearRoleProgressState(args.chatroomId, args.role);
    feedGroups.delete(roleTaskFeedKey(args.chatroomId, args.role));
    pendingTaskReconciliationWatcher.clearRole(args.chatroomId, args.role);
    inProgressTaskReconciliationWatcher.clearRole(args.chatroomId, args.role);
    snapshots.evictRole({ chatroomId: args.chatroomId, role: args.role });
  };

  /**
   * Clears the stream-fed task mirror and every role's derived delivery state.
   * A rebound stream replays from zero, so stale tasks and delivery state from
   * the old stream incarnation must not survive. Rows with a pending sync stay.
   */
  const resetTaskStreamState = (): void => {
    taskStreamEpoch += 1;
    const roles = new Map<string, { chatroomId: string; role: string }>();
    for (const task of taskInboxState.listAll()) {
      roles.set(roleTaskFeedKey(task.chatroomId, task.agentConfig.role), {
        chatroomId: task.chatroomId,
        role: task.agentConfig.role,
      });
    }
    for (const [key, group] of feedGroups) {
      roles.set(key, { chatroomId: group.chatroomId, role: group.role });
    }
    for (const { chatroomId, role } of roles.values()) {
      clearRoleState({ chatroomId, role, mode: 'explicit' });
    }
    feedGroups.clear();
    taskInboxState.clearStreamState();
    scheduleStreamResetReconcile();
  };

  const service: TaskService = {
    startTaskInbox: async () => {
      inboxStopped = false;
      // Resend every task a previous run left in the durable dirty sync set.
      projectionPublisher.schedule();
      startPeriodicMirrorReconcile();
      try {
        // Always reconcile the whole machine from the authoritative snapshot,
        // even when the store already holds tasks: a task created before the
        // stream existed or missed while offline is adopted here.
        await enqueueSnapshotReconcile();
        await runBootstrapRecovery();
      } catch (error) {
        console.warn('[TaskService] task-status bootstrap failed:', error);
        bootstrapRecoveryPending = true;
        await runBootstrapRecovery();
      }
    },
    reconcileTasksFromBackend,
    applyTaskChange,
    resetTaskStreamState,
    claimTaskForDelivery: (args) => {
      const outcome = taskStateRepository.claimTaskLocally({
        chatroomId: args.chatroomId,
        role: args.role,
        taskId: args.taskId,
        occurredAt: now(),
      });
      if (outcome.kind === 'missing') {
        throw new Error('Claim failed: task is not in the local task store');
      }
      if (outcome.kind === 'claimed') projectionPublisher.schedule();
    },
    startTask: (args) => {
      const outcome = taskStateRepository.startTaskLocally({
        chatroomId: args.chatroomId,
        role: args.role,
        taskId: args.taskId,
        occurredAt: now(),
      });
      if (outcome.kind === 'started') projectionPublisher.schedule();
      return outcome;
    },
    completeTask,
    completeActiveTasksForRole,
    requestPromotion,
    reassignTasksOnTeamSwitch,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stopTaskInbox: () => {
      inboxStopped = true;
      projectionPublisher.stop();
      pendingTurnFailureReleases.clear();
      if (bootstrapRecoveryTimer) clearTimeout(bootstrapRecoveryTimer);
      bootstrapRecoveryTimer = undefined;
      if (projectionReconcileTimer !== undefined) {
        clearTimeout(projectionReconcileTimer);
        projectionReconcileTimer = undefined;
      }
      if (streamResetReconcileTimer !== undefined) {
        clearTimeout(streamResetReconcileTimer);
        streamResetReconcileTimer = undefined;
      }
      if (periodicMirrorReconcileTimer !== undefined) {
        clearInterval(periodicMirrorReconcileTimer);
        periodicMirrorReconcileTimer = undefined;
      }
      pendingTaskReconciliationWatcher.stop();
      inProgressTaskReconciliationWatcher.stop();
      workEvidence.clear();
      syncFailureTasks.clear();
      feedGroups.clear();
      handoffRepository.close();
    },
    flushTaskProjections: () => projectionPublisher.flushNow(),
    listTasksForRole: (chatroomId, role) => taskInboxState.listForRole(chatroomId, role),
    listAllTasks: () => taskInboxState.listAll(),
    listMachineTaskRolesForChatroom: async (chatroomId) => [
      ...new Set(
        taskInboxState
          .listAll()
          .filter(
            (task) =>
              task.chatroomId.toLowerCase() === chatroomId.toLowerCase() &&
              task.agentConfig.machineId.toLowerCase() === deps.machineId.toLowerCase() &&
              task.assignedTo?.toLowerCase() === task.agentConfig.role.toLowerCase()
          )
          .map((task) => task.agentConfig.role.toLowerCase())
      ),
    ],
    debugState: (chatroomId) =>
      buildTaskServiceDebugState({
        taskInboxState,
        chatroomId,
        snapshotStats: snapshots.stats(),
        roleScopedCounts: roleScopedCountsFor(chatroomId),
        mirrorReconcile: mirrorReconcileDebugState(),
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
        completeTaskInStore({ chatroomId, role, taskId }, { promote: false });
        clearTaskProgressTracking({ chatroomId, role, taskId });
        snapshots.evict({ chatroomId, role, taskId });
      }
      if (nextTask) taskInboxState.upsert([nextTask]);
      // Promotion runs after the handoff target is adopted: a handoff to an
      // agent keeps its new active task, while a handoff to user leaves no
      // active task and drains the queue.
      void requestPromotion({ chatroomId });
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
    clearRoleHandoff: ({ chatroomId, role }) => handoffRepository.delete(chatroomId, role),
    clearRoleDeliveryState: ({ chatroomId, role, mode }) => {
      clearRoleState({ chatroomId, role, mode });
    },
    rehydrateRoleTasks: async ({ chatroomId, role }) => {
      // The task store is the local mirror of the applied stream prefix. No
      // backend snapshot read runs here: a role's tasks arrive as stream changes.
      const roleTasks = taskInboxState.listForRole(chatroomId, role);
      for (const task of roleTasks) {
        if (task.status === 'pending' || task.status === 'acknowledged') {
          pendingTaskReconciliationWatcher.watch(task);
        } else {
          pendingTaskReconciliationWatcher.clear(chatroomId, task.agentConfig.role, task.taskId);
        }
        if (task.status === 'in_progress') {
          inProgressTaskReconciliationWatcher.watch(task);
        } else {
          inProgressTaskReconciliationWatcher.clear(chatroomId, task.agentConfig.role, task.taskId);
        }
      }
      return roleTasks;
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

      // Recovery reads the local task store: the applied stream prefix is the
      // only source of task state. A role-scoped call reads that role's rows;
      // an unscoped call reads the whole machine store.
      const statuses: readonly AssignedTask[] =
        chatroomId !== undefined && role !== undefined
          ? taskInboxState.listForRole(chatroomId, role)
          : taskInboxState.listAll();

      let released = 0;
      let skipped = 0;
      const logSkipped = (task: AssignedTask, predicate: string): void => {
        console.log(
          `[TaskService] in-flight recovery skipped mode=${mode} chatroom=${chatroomId ?? '*'} role=${role ?? '*'} task=${task.taskId} taskChatroom=${task.chatroomId} taskRole=${task.agentConfig.role} taskStatus=${task.status} predicate=${predicate}`
        );
      };
      const selectSkipPredicate = (task: AssignedTask) =>
        selectRecoverySkipPredicate({
          task,
          machineId: deps.machineId,
          chatroomId,
          selectedRole,
        });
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
            const automaticSkip = selectAutomaticRecoverySkipPredicate({
              alreadyParked: isRedeliveryExhausted(tracking),
              pendingTurnFailureRelease: pendingTurnFailureReleases.has(key),
            });
            if (automaticSkip !== undefined) {
              skipped += 1;
              logSkipped(task, automaticSkip);
              continue;
            }
            const handoffKey = `${task.chatroomId}:${normalizedTaskRole}`;
            let latest = latestHandoffs.get(handoffKey);
            if (!latest) {
              latest = handoffRepository.getLatest(task.chatroomId, taskRole);
              latestHandoffs.set(handoffKey, latest);
            }
            if (isTaskCoveredByHandoff(await latest, task.taskId)) {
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
            { watchPending: mode !== 'explicit' }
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
    getTaskWorkEvidence: ({ chatroomId, role, taskId }) =>
      workEvidence.get(redeliveryKey(chatroomId, role, taskId)),
    handleAgentTurnProgress: async ({ chatroomId, role, taskId, isFirstForTurn = true }) => {
      const at = now();
      recordWorkEvidence({ chatroomId, role, taskId, at });
      if (!isFirstForTurn) return;

      // First progress starts the task in the local store and queues its
      // in_progress projection fact.
      service.startTask({ chatroomId, role, taskId });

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
