// fallow-ignore-file complexity

import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import {
  AgentStartReasonCode,
  AgentStopReasonEnum,
} from '@workspace/backend/src/domain/entities/agent.js';
import { Cause, Data, Effect } from 'effect';

import type { SerializedAgentOperations } from './agent-process-manager-service.js';
import type { EnsureAgentProcessInput } from './ports/agent-process-lifecycle.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import {
  buildAgentLifecycleRevisionKey,
  buildAgentStatusFact,
  type AgentLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import type {
  AgentProcessSlotView,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedHandler,
  AgentTurnProgressHandler,
} from '../../../domain/entities/agent-process.js';
import { AGENT_SLOT_STATE } from '../../../domain/entities/agent-slot.js';
import { DaemonStartReasonCode } from '../../../domain/entities/agent-start-reason.js';
import type { AgentStopReason } from '../../../domain/entities/agent-stop.js';
import {
  isDeliverableTaskStatus,
  type AssignedTask,
} from '../../../domain/entities/assigned-task.js';
import { countRoleKeys, rolesInRoleKeys } from '../../../domain/entities/role-scoped-keys.js';
import { isSlotRunning, isTurnPhaseIdle } from '../../../domain/usecase/check-agent-slot.js';
import {
  agentConfigOverrideForSlot,
  canDeliverTask as decideCanDeliverTask,
  canReconcileRole as decideCanReconcileRole,
  isDeliveringTask as decideIsDeliveringTask,
  sessionKeyFor,
  uncoveredNudgeSkipReason as decideUncoveredNudgeSkipReason,
  type UncoveredNudgeSkipReason,
} from '../../../domain/usecase/decide-task-delivery.js';
import {
  explainNativeDeliveryBlock,
  isNativeHarness,
} from '../../../domain/usecase/native-task-injector-logic.js';
import {
  decideOfflineRestartAttempt,
  offlineRestartStopBlockReason,
  selectOfflineRestartTask,
  type OfflineRestartAttemptDecision,
} from '../../../domain/usecase/offline-agent-restart.js';
import { isTaskWorkEvidenceFresh } from '../../../domain/usecase/task-work-evidence.js';
import {
  offlineRestartRetryDelay,
  recoveryRetryDelay,
  respawnRetryDelay,
  turnFailureReleaseDelay,
  turnFailureReleaseKey,
  turnFailureReleasePrefix,
  turnFailureReleaseSkipReason,
  type TurnFailureReleaseKey,
} from '../../../domain/usecase/turn-failure-backoff.js';
import { buildUncoveredTurnNudgePrompt } from '../../../domain/usecase/uncovered-turn-nudge.js';
import type { TaskInboxStateReader } from '../../../infrastructure/inbox/task-inbox-state.js';
import type { AcceptedDeliveryObservation } from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import type {
  AgentConfigEntry,
  AgentConfigRegistry,
} from '../../chatroom-workspace-configuration-service/index.js';
import type {
  AgentStartedEvent,
  AgentSessionLostEvent,
  AgentTurnEndedEvent,
  AgentTurnDisposition,
  AgentTaskStateService,
  AgentProcessManagerService,
  NativeDeliverySessionHandles,
  TaskService,
} from '../../service-interfaces.js';
import type {
  TaskServiceDeliveryConfirmation,
  TaskServiceNotification,
} from '../../task-service/index.js';
import { createConvexNativeTaskDeliveryGateway } from '../../task-service/infrastructure/adapters/convex-native-task-delivery-gateway.js';
import { createDaemonAuditPort } from '../../task-service/infrastructure/adapters/daemon-audit-port.js';
import { createStagedTaskDeliveryReader } from '../../task-service/infrastructure/adapters/staged-task-delivery-reader.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../../task-service/infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import { selectNextDeliverableTask } from '../../task-service/service/native-delivery/delivery-decision.js';
import { getRoleDeliveryState } from '../../task-service/service/native-delivery/role-delivery-state.js';
import {
  processTasksUpdate,
  type TaskDeliveryLifecycleArgs,
} from '../../task-service/service/native-delivery/task-delivery-processor.js';
import type { TaskDeliveryService } from '../../task-service/service/native-delivery/task-delivery-service.js';
import { NativeTaskDeliveryQueue } from '../../task-service/service/native-task-delivery-queue.js';
import { runNativeInjectionEffect } from '../../task-service/service/native-task-injector.js';
import type { TaskDeliverySnapshotStore } from '../../task-service/service/ports/task-delivery-snapshot.js';
import { isChatroomStopScopeActive } from '../infrastructure/execute-stop-targets-adapter.js';

/** Nudge sends allowed for one uncovered turn end: the first try plus two retries, then escalate. */
const MAX_UNCOVERED_NUDGE_SEND_ATTEMPTS = 3;

/** Delay before retrying a nudge whose delivery mutex was busy, to let the holder release it. */
const UNCOVERED_NUDGE_RETRY_MS = 250;

interface RespawnStartRequest {
  readonly chatroomId: string;
  readonly role: string;
  readonly workingDir: string;
  readonly startInput: EnsureAgentProcessInput;
}

/** A respawn whose start failed and still has retries left. */
interface PendingRespawnStart {
  /** Identifies this restart intent. A retry runs only while the same intent is pending. */
  readonly restartId: number;
  /** Re-resolved from configuration before each attempt. */
  request: RespawnStartRequest;
  /** Start calls made so far, including the first attempt inside the restart. */
  attempts: number;
  timer?: ReturnType<typeof setTimeout> | undefined;
}

type RespawnStartOutcome =
  | { readonly kind: 'started' }
  | { readonly kind: 'start-failed'; readonly error: string }
  | { readonly kind: 'skipped'; readonly reason: string };

/** One role's armed ladder that restarts an offline agent with an active task. */
interface OfflineRestartLadder {
  readonly chatroomId: string;
  readonly role: string;
  taskId: string | undefined;
  /** Start attempts begun for this ladder; reset when a new offline change arms one. */
  attempts: number;
  /** Scheduled delay before the next attempt, or null while an attempt is in flight. */
  nextDelayMs: number | null;
  timer?: ReturnType<typeof setTimeout> | undefined;
}

type OfflineRestartAttemptOutcome =
  | { readonly kind: 'started' }
  | { readonly kind: 'start-failed'; readonly error: string }
  | { readonly kind: 'skipped'; readonly reason: string };

interface OfflinePresenceRoleState {
  readonly chatroomId: string;
  readonly role: string;
  live: boolean;
  changing: boolean;
  stopRequested: boolean;
  expectedStopReason: string | undefined;
}

interface OfflineRestartLogFields {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string | undefined;
  readonly attempt: number;
  readonly delayMs?: number | undefined;
  readonly reason?: string | undefined;
  readonly error?: string | undefined;
}

/** Stable prefix and fields for every offline-agent watcher decision. */
function formatOfflineRestartLog(fields: OfflineRestartLogFields): string {
  const parts = [
    '[NativeDelivery:offline-restart]',
    `chatroom=${fields.chatroomId}`,
    `role=${fields.role}`,
    `task=${fields.taskId ?? 'none'}`,
    `attempt=${fields.attempt}`,
  ];
  if (fields.delayMs !== undefined) parts.push(`delayMs=${fields.delayMs}`);
  if (fields.reason !== undefined) parts.push(`reason=${fields.reason}`);
  if (fields.error !== undefined) parts.push(`error=${fields.error}`);
  return parts.join(' ');
}

export type AgentWorkPass =
  | 'feed-changed'
  | 'periodic-reconcile'
  | 'bootstrap'
  | 'agent-session-lost'
  | 'agent-started'
  | 'turn-ended'
  | 'restart-completed'
  | 'handoff';

export type AgentTaskDeliveredHandler = (args: TaskDeliveryLifecycleArgs) => void;

/**
 * The task-service surface the work manager reads. Narrowing the dependency to
 * this Pick keeps production wiring and test doubles honest about the ports the
 * manager actually uses.
 */
export type AgentWorkManagerTaskService = Pick<
  TaskService,
  | 'subscribe'
  | 'claimTaskForDelivery'
  | 'recoverInFlightTasks'
  | 'clearRoleDeliveryState'
  | 'reconcileTasksFromBackend'
  | 'rehydrateRoleTasks'
  | 'releaseTaskAfterTurnFailure'
  | 'recordDeliveryFailure'
  | 'clearDeliveryFailure'
  | 'recordTurnFailure'
  | 'decideUncoveredTurnEnd'
  | 'confirmNudgeSent'
  | 'resetTurnTracking'
  | 'isRedeliveryExhausted'
  | 'clearRedeliveryTracking'
  | 'markTurnFailureReleasePending'
  | 'clearTurnFailureReleasePending'
  | 'forgetStaleTask'
  | 'loadAssignedTaskForAction'
  | 'getLatestHandoff'
  | 'clearRoleHandoff'
  | 'handleAgentTurnProgress'
  | 'getTaskWorkEvidence'
>;

/** Process-manager facts the work manager reads and subscribes to for one role. */
export interface WorkManagerAgentProcessPort {
  /** Synchronous slot lookup — returns undefined when the slot has no entry. */
  getSlot(chatroomId: string, role: string, workingDir?: string): AgentProcessSlotView | undefined;
  isStopRequested(chatroomId: string, role: string): boolean;
  /** All local slots across roles, read on each presence change. */
  listAllSlots(): { chatroomId: string; role: string; slot: AgentProcessSlotView }[];
  /** Fired after any slot transition that may change presence. */
  subscribeAgentPresenceChanged(handler: () => void): () => void;
  /** Waits until any in-progress agent turn ends and the manager becomes idle. */
  resumeTurnForSlot(args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }): Effect.Effect<void>;
  subscribeAgentTurnEnded(handler: AgentTurnEndedHandler): () => void;
  subscribeAgentStarted(handler: AgentStartedHandler): () => void;
  subscribeAgentSessionLost(handler: AgentSessionLostHandler): () => void;
  subscribeAgentTurnProgress(handler: AgentTurnProgressHandler): () => void;
}

export interface AgentWorkManagerDependencies {
  /** Workspace configuration source for delivery-time agent runtime config. */
  readonly configurationService: AgentConfigRegistry;
  readonly agentMgr: WorkManagerAgentProcessPort;
  readonly runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'];
  readonly acquireNativeDeliverySlot: AgentProcessManagerService['acquireNativeDeliverySlot'];
  readonly sessionDeps: NativeDeliverySessionHandles & { convexUrl: string };
  readonly machineId: string;
  /** Read-only task inbox state owned and mutated by TaskService. */
  readonly taskInboxState: TaskInboxStateReader;
  readonly agentTaskState: AgentTaskStateService;
  readonly lifecycleOutbox: { enqueue: (fact: AgentLifecycleFact) => Promise<unknown> };
  readonly taskService: AgentWorkManagerTaskService;
  /** Role-scoped process, slot, and command-queue reset (AgentProcessManagerService.reset). */
  readonly resetProcessScope: (input: { chatroomId: string; role: string }) => Promise<unknown>;
  /** Shared in-memory delivery snapshots staged by the CLI gateway. */
  readonly snapshots?: TaskDeliverySnapshotStore | undefined;
}

export interface AgentWorkManagerRoleStateCounts {
  readonly reconcileStates: number;
  readonly recoveryGates: number;
  readonly respawnStartRetries: number;
  readonly turnFailureReleaseTimers: number;
  readonly offlineRestartLadders: number;
  readonly offlineLiveRoles: number;
  readonly deliveryQueueTails: number;
  readonly deliveryQueueEpochs: number;
  readonly deliveryInFlight: boolean;
  readonly hasAgentTaskState: boolean;
}

/** Diagnostic view of one role's offline-agent watcher state. */
export interface AgentWorkManagerOfflineRestartState {
  readonly armed: boolean;
  readonly attempts: number;
  readonly nextDelayMs: number | null;
}

export interface AgentWorkManagerDebugState {
  readonly roleScopedCounts: Readonly<Record<string, AgentWorkManagerRoleStateCounts>>;
  readonly offlineRestarts: Readonly<Record<string, AgentWorkManagerOfflineRestartState>>;
}

type RoleRecoveryGate = {
  readonly drainPromise: Promise<void>;
  readonly completion: Promise<void>;
  readonly resolveCompletion: () => void;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  retryAttempts: number;
  recoveryPromise: Promise<{ released: number }> | undefined;
};

const recoveryKey = (chatroomId: string, role: string): string =>
  `${chatroomId}:${role.toLowerCase()}`;

function parseRecoveryKey(key: string): { chatroomId: string; role: string } {
  const separator = key.indexOf(':');
  return { chatroomId: key.slice(0, separator), role: key.slice(separator + 1) };
}

/** Extracts the authoritative task revision when the notification carries it. */
function toExpectedRevision(
  task: { status?: unknown; updatedAt?: unknown } | undefined
): { status: string; updatedAt: number } | undefined {
  if (typeof task?.status !== 'string' || typeof task?.updatedAt !== 'number') return undefined;
  return { status: task.status, updatedAt: task.updatedAt };
}

/** Why a local task was dropped because its authoritative record is gone. */
type StaleTaskReason =
  | 'periodic_authoritative_task_missing'
  | 'feed_authoritative_task_missing'
  | 'handoff_authoritative_task_missing';

/** The role's delivery mutex is already held, so this delivery attempt cannot start. */
class DeliveryMutexBusyError extends Data.TaggedError('DeliveryMutexBusyError')<{
  readonly chatroomId: string;
  readonly role: string;
}> {}

/**
 * Identifies one delivery generation for a (chatroom, role) pair. A delivery
 * reset increments the generation and makes every captured token stale.
 */
interface DeliveryGeneration {
  readonly chatroomId: string;
  readonly role: string;
  readonly generation: number;
}

/** Captures the role's current delivery generation so a late callback can detect a reset. */
function captureDeliveryGeneration(chatroomId: string, role: string): DeliveryGeneration {
  return {
    chatroomId,
    role,
    generation: getRoleDeliveryState().getGeneration(chatroomId, role),
  };
}

/** True while no delivery reset has superseded the captured generation. */
function isDeliveryGenerationCurrent(token: DeliveryGeneration): boolean {
  return getRoleDeliveryState().getGeneration(token.chatroomId, token.role) === token.generation;
}

/** Acquires the role's delivery mutex and captures the generation it holds. */
const acquireRoleDelivery = (
  chatroomId: string,
  role: string
): Effect.Effect<DeliveryGeneration, DeliveryMutexBusyError> =>
  Effect.gen(function* () {
    if (!getRoleDeliveryState().tryAcquireDelivery(chatroomId, role)) {
      return yield* Effect.fail(new DeliveryMutexBusyError({ chatroomId, role }));
    }
    return captureDeliveryGeneration(chatroomId, role);
  });

/** Releases the role's delivery mutex for the exact generation that acquired it. */
const releaseRoleDelivery = (token: DeliveryGeneration): Effect.Effect<void> =>
  Effect.sync(() => {
    getRoleDeliveryState().releaseDelivery(token.chatroomId, token.role, token.generation);
  });

/**
 * Runs `use` while the role's delivery mutex is held. The release runs on
 * success, failure, and interruption.
 */
const withRoleDelivery = <A, E>(
  chatroomId: string,
  role: string,
  use: () => Effect.Effect<A, E>
): Effect.Effect<A, E | DeliveryMutexBusyError> =>
  Effect.acquireRelease(acquireRoleDelivery(chatroomId, role), releaseRoleDelivery).pipe(
    Effect.flatMap(use),
    Effect.scoped
  );

/** Recording the provider failure for a task threw in the task service. */
class TurnFailureRecordError extends Data.TaggedError('TurnFailureRecordError')<{
  readonly key: TurnFailureReleaseKey;
  readonly cause: unknown;
}> {}

/** Releasing a task after its provider-failure backoff threw in the task service. */
class TurnFailureReleaseError extends Data.TaggedError('TurnFailureReleaseError')<{
  readonly key: TurnFailureReleaseKey;
  readonly cause: unknown;
}> {}

/** An uncovered-turn action (nudge or session restart) threw before it finished. */
class UncoveredActionError extends Data.TaggedError('UncoveredActionError')<{
  readonly cause: unknown;
}> {}

/** The start-time snapshot reconcile failed; delivery of known tasks continues. */
class StartSnapshotReconcileError extends Data.TaggedError('StartSnapshotReconcileError')<{
  readonly cause: unknown;
}> {}

/** The start-time role rehydration failed; known local tasks remain deliverable. */
class StartRehydrationError extends Data.TaggedError('StartRehydrationError')<{
  readonly cause: unknown;
}> {}

/** Reporting turn progress to the task service failed. */
class TurnProgressHandlingError extends Data.TaggedError('TurnProgressHandlingError')<{
  readonly cause: unknown;
}> {}

/** An automatic session-loss recovery pass failed. */
class AutomaticRecoveryError extends Data.TaggedError('AutomaticRecoveryError')<{
  readonly cause: unknown;
}> {}

/** A recovery pass was requested without a prepared recovery gate. */
class RoleRecoveryGateMissingError extends Data.TaggedError('RoleRecoveryGateMissingError')<{
  readonly message: string;
}> {}

/** The recovery pass failed while draining or recovering in-flight tasks. */
class RoleRecoveryFailedError extends Data.TaggedError('RoleRecoveryFailedError')<{
  readonly cause: unknown;
  readonly message: string;
}> {}

/** The post-recovery reconcile pass failed. */
class PostRecoveryReconcileError extends Data.TaggedError('PostRecoveryReconcileError')<{
  readonly cause: unknown;
}> {}

/** A scheduled automatic recovery retry failed. */
class RecoveryRetryError extends Data.TaggedError('RecoveryRetryError')<{
  readonly cause: unknown;
}> {}

/** Enqueueing the turn_failed lifecycle fact failed. */
class TurnFailedOutboxError extends Data.TaggedError('TurnFailedOutboxError')<{
  readonly cause: unknown;
}> {}

/** Enqueueing the waiting lifecycle fact for a finished turn failed. */
class WaitingFactOutboxError extends Data.TaggedError('WaitingFactOutboxError')<{
  readonly cause: unknown;
}> {}

/** The uncovered-turn restart request rejected. */
class UncoveredRestartRequestError extends Data.TaggedError('UncoveredRestartRequestError')<{
  readonly cause: unknown;
}> {}

/** One respawn start call rejected. */
class RespawnStartAttemptError extends Data.TaggedError('RespawnStartAttemptError')<{
  readonly cause: unknown;
}> {}

/** A scheduled respawn start retry rejected unexpectedly. */
class RespawnRetryError extends Data.TaggedError('RespawnRetryError')<{
  readonly cause: unknown;
}> {}

/** The post-turn reconcile pass failed. */
class PostTurnDeliveryError extends Data.TaggedError('PostTurnDeliveryError')<{
  readonly cause: unknown;
}> {}

/** One offline-agent restart start call rejected. */
class OfflineRestartStartError extends Data.TaggedError('OfflineRestartStartError')<{
  readonly cause: unknown;
}> {}

/** The stop issued when a task was removed failed. */
class TaskCancellationStopError extends Data.TaggedError('TaskCancellationStopError')<{
  readonly cause: unknown;
}> {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Waits until a background promise settles; a rejection is discarded. */
function settleInBackground(promise: Promise<unknown>): Promise<void> {
  const settled = Effect.promise(() => promise).pipe(
    Effect.catchCause(() => Effect.void),
    Effect.asVoid
  );
  return Effect.runPromise(settled);
}

/** What the turn-ended handler does after it records a provider failure. */
type TurnFailureRecoveryOutcome = { readonly kind: 'scheduled' } | { readonly kind: 'parked' };

/** Formats a caught failure for the manager's log lines. */
function failureDetail(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

/**
 * Per-daemon native delivery application service.
 *
 * This is the composition boundary for task feed updates. Callers provide a
 * constructed instance instead of resolving delivery dependencies through the
 * module-level session registry.
 */
export class AgentWorkManager {
  private readonly unsubscribeAgentTurnEnded: () => void;
  private readonly unsubscribeAgentStarted: () => void;
  private readonly unsubscribeAgentSessionLost: () => void;
  private readonly unsubscribeAgentTurnProgress: () => void;
  private readonly unsubscribeAgentPresenceChanged: () => void;
  /** Roles that had a live agent process in this daemon session. */
  private readonly offlineLiveRoles = new Set<string>();
  /** Armed offline-agent restart ladders, keyed by chatroom and role. */
  private readonly offlineRestartLadders = new Map<string, OfflineRestartLadder>();
  private readonly reconcileStates = new Map<
    string,
    {
      pendingSource: AgentWorkPass | undefined;
      /** Explicit config carried by a queued pass, such as a restart request. */
      pendingAgentConfigOverride: AgentConfigEntry | undefined;
      promise: Promise<readonly string[]>;
    }
  >();
  private unsubscribeTaskService: (() => void) | undefined;
  private readonly nativeTaskDeliveryQueue: NativeTaskDeliveryQueue;
  private readonly deliveryTaskService: TaskDeliveryService;
  private readonly recoveryGates = new Map<string, RoleRecoveryGate>();
  /** Respawn starts that failed and still have retries, per role. Cleared on success, exhaustion, or cancellation. */
  private readonly respawnStartRetries = new Map<string, PendingRespawnStart>();
  private respawnRestartSeq = 0;
  /**
   * Provider-failure releases waiting out their exponential backoff, keyed by
   * `chatroom:role:taskId`. The timers are in-memory: a daemon restart clears
   * them, and the durable attempts in the task state repository bound the next
   * backoff.
   */
  private readonly turnFailureReleaseTimers = new Map<
    string,
    { readonly key: TurnFailureReleaseKey; readonly timer: ReturnType<typeof setTimeout> }
  >();
  private disposed = false;

  constructor(private readonly deps: AgentWorkManagerDependencies) {
    const gateway = createConvexNativeTaskDeliveryGateway(deps.sessionDeps.backend);
    const snapshots = deps.snapshots ?? createInMemoryTaskDeliverySnapshotStore();
    const deliveryReader = createStagedTaskDeliveryReader({
      gateway,
      snapshots,
      sessionId: deps.sessionDeps.sessionId,
      machineId: deps.machineId,
    });
    const audit = createDaemonAuditPort(deps.sessionDeps.logEvent ?? (async () => undefined));
    this.nativeTaskDeliveryQueue = new NativeTaskDeliveryQueue(async (entry) => {
      await Effect.runPromise(
        runNativeInjectionEffect(entry.task, entry.harnessSessionId, {
          ...deps.sessionDeps,
          convexUrl: deps.sessionDeps.convexUrl,
          configurationService: deps.configurationService,
          agentMgr: {
            // Forwards the whole args object, including any optional accepted-delivery observer.
            resumeTurnForSlot: (args) => Effect.runPromise(deps.agentMgr.resumeTurnForSlot(args)),
            getSlot: (chatroomId, role) => deps.agentMgr.getSlot(chatroomId, role),
            isStopRequested: (chatroomId, role) => deps.agentMgr.isStopRequested(chatroomId, role),
          },
          claimTask: (args) => deps.taskService.claimTaskForDelivery(args),
          taskGateway: gateway,
          deliveryReader,
          audit,
          runSerializedForAgent: deps.runSerializedForAgent,
          lifecycleOutbox: deps.lifecycleOutbox,
          agentConfigOverride: entry.agentConfigOverride,
          onTaskDelivered: entry.onTaskDelivered,
          ...(entry.isCurrent ? { isCurrent: entry.isCurrent } : {}),
        })
      );
    });
    this.deliveryTaskService = {
      isNativeHarness,
      explainNativeDeliveryBlock,
      releaseTaskAfterTurnFailure: deps.taskService.releaseTaskAfterTurnFailure,
      recordDeliveryFailure: deps.taskService.recordDeliveryFailure,
      clearDeliveryFailure: deps.taskService.clearDeliveryFailure,
      recordTurnFailure: deps.taskService.recordTurnFailure,
      decideUncoveredTurnEnd: deps.taskService.decideUncoveredTurnEnd,
      confirmNudgeSent: deps.taskService.confirmNudgeSent,
      resetTurnTracking: deps.taskService.resetTurnTracking,
      isRedeliveryExhausted: deps.taskService.isRedeliveryExhausted,
      clearRedeliveryTracking: deps.taskService.clearRedeliveryTracking,
      markTurnFailureReleasePending: deps.taskService.markTurnFailureReleasePending,
      clearTurnFailureReleasePending: deps.taskService.clearTurnFailureReleasePending,
      forgetStaleTask: deps.taskService.forgetStaleTask,
      loadAssignedTaskForAction: deps.taskService.loadAssignedTaskForAction,
      deliverNativeTask: (
        task,
        harnessSessionId,
        onTaskDelivered,
        isCurrent,
        agentConfigOverride
      ) =>
        this.nativeTaskDeliveryQueue.enqueue({
          task,
          harnessSessionId,
          onTaskDelivered,
          isCurrent,
          agentConfigOverride,
        }),
    };
    this.unsubscribeAgentTurnEnded = deps.agentMgr.subscribeAgentTurnEnded((event) =>
      this.handleAgentTurnEnded(event)
    );
    this.unsubscribeAgentStarted = deps.agentMgr.subscribeAgentStarted((event) =>
      this.handleAgentStarted(event)
    );
    this.unsubscribeAgentSessionLost = deps.agentMgr.subscribeAgentSessionLost((event) =>
      this.handleAgentSessionLost(event)
    );
    this.unsubscribeAgentPresenceChanged = deps.agentMgr.subscribeAgentPresenceChanged(() =>
      this.handleAgentPresenceChanged()
    );
    this.unsubscribeAgentTurnProgress = deps.agentMgr.subscribeAgentTurnProgress((event) => {
      const activeTask = this.deps.agentTaskState.get(event);
      if (!activeTask) return;
      const manager = this;
      void Effect.runPromise(
        Effect.gen(function* () {
          const handled = yield* Effect.tryPromise({
            try: () =>
              manager.deps.taskService.handleAgentTurnProgress({
                chatroomId: event.chatroomId,
                role: event.role,
                taskId: activeTask.taskId,
                isFirstForTurn: event.isFirstForTurn,
              }),
            catch: (cause) => new TurnProgressHandlingError({ cause }),
          }).pipe(Effect.result);
          if (handled._tag === 'Failure') {
            console.warn(
              `[AgentProcessManager] turn-progress handling failed for ${event.role}@${event.chatroomId}: ${errorMessage(handled.failure.cause)}`
            );
          }
        })
      );
    });
    this.unsubscribeTaskService = deps.taskService.subscribe((notification) =>
      this.handleTaskServiceNotification(notification)
    );
  }

  async handleAgentStarted(event: AgentStartedEvent): Promise<void> {
    const key = recoveryKey(event.chatroomId, event.role);
    // A start for this role means the agent is running again, so any pending respawn retry is moot.
    this.cancelRespawnStart(key, `agent_started:${event.reason ?? 'unknown'}`);
    // Any start ends the offline-agent ladder: another path owns the role now.
    this.cancelOfflineRestart(key, `agent_started:${event.reason ?? 'unknown'}`);
    this.offlineLiveRoles.add(key);
    await this.waitForRoleRecovery(event.chatroomId, event.role);
    // A new agent process/session cannot still be executing the task recorded
    // by the previous process. Clear the local dedup marker before the first
    // post-start reconciliation so a stop/start cycle can recover delivery.
    this.deps.agentTaskState.clear({ chatroomId: event.chatroomId, role: event.role });
    // The daemon's own automatic recoveries (uncovered-turn respawn and the
    // offline-agent watcher) keep the redelivery ladder so it can still park.
    const mode =
      event.reason === DaemonStartReasonCode.RESPAWN ||
      event.reason === DaemonStartReasonCode.OFFLINE_RESTART
        ? 'automatic'
        : 'explicit';
    if (mode === 'explicit') {
      // A start supersedes any provider-failure release still waiting out its
      // backoff; the counter and the timer reset together.
      this.cancelTurnFailureReleasesForRole(event.chatroomId, event.role);
    }
    this.deps.taskService.clearRoleDeliveryState({
      chatroomId: event.chatroomId,
      role: event.role,
      mode,
    });
    const reconciled = await Effect.runPromise(
      Effect.tryPromise({
        // Discover tasks missing from the local mirror (created before the
        // stream existed or missed while offline) before rehydration.
        try: () => this.deps.taskService.reconcileTasksFromBackend(),
        catch: (cause) => new StartSnapshotReconcileError({ cause }),
      }).pipe(Effect.result)
    );
    if (reconciled._tag === 'Failure') {
      // A failed snapshot reconcile must not block delivery of known tasks.
      console.warn(
        `[AgentWorkManager] start snapshot reconcile failed room=${event.chatroomId} role=${event.role}: ${errorMessage(reconciled.failure.cause)}`
      );
    }
    const rehydrated = await Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.deps.taskService.rehydrateRoleTasks({
            chatroomId: event.chatroomId,
            role: event.role,
          }),
        catch: (cause) => new StartRehydrationError({ cause }),
      }).pipe(Effect.result)
    );
    if (rehydrated._tag === 'Failure') {
      // A failed refresh must not block delivery of the tasks already known locally.
      console.warn(
        `[AgentWorkManager] start rehydration failed room=${event.chatroomId} role=${event.role}: ${errorMessage(rehydrated.failure.cause)}`
      );
    }
    // The configuration inbox updates independently and can lag behind this explicit start.
    const slot =
      event.reason === AgentStartReasonCode.USER_START
        ? this.deps.agentMgr.getSlot(event.chatroomId, event.role)
        : undefined;
    const agentConfigOverride = agentConfigOverrideForSlot(slot);
    await this.requestReconcile({
      chatroomId: event.chatroomId,
      role: event.role,
      source: 'agent-started',
      ...(agentConfigOverride ? { agentConfigOverride } : {}),
    });
  }

  /**
   * Role-scoped stop: fence, prepare recovery, confirmed stop, clear delivery
   * state, reset role state and process scope, then recover and release the
   * role's in-flight tasks. Explicit stops clear the redelivery ladder;
   * automatic stops preserve it.
   */
  async stopRole(args: {
    chatroomId: string;
    role: string;
    reason: AgentStopReason;
    mode: 'automatic' | 'explicit';
    reconcile?: boolean | undefined;
  }): Promise<{ released: number }> {
    await this.prepareRoleRecovery(args);
    // Let any automatic recovery pass already in flight settle before the stop
    // resets role state, so it cannot interleave with the explicit pass.
    const gate = this.recoveryGates.get(recoveryKey(args.chatroomId, args.role));
    const pendingRecovery = gate?.recoveryPromise;
    if (pendingRecovery) {
      await settleInBackground(pendingRecovery);
    }
    await this.deps.runSerializedForAgent(
      { chatroomId: args.chatroomId, role: args.role },
      { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
      (ops, context) =>
        ops.stopAgent(
          { chatroomId: args.chatroomId, role: args.role, reason: args.reason },
          context.signal
        )
    );
    this.deps.taskService.clearRoleDeliveryState({
      chatroomId: args.chatroomId,
      role: args.role,
      mode: args.mode,
    });
    // Keep the recovery gate open across the process-scope reset so no watcher
    // start can slip between the reset and the recovery that follows it.
    this.resetRole({
      chatroomId: args.chatroomId,
      role: args.role,
      mode: args.mode,
      keepRecoveryGate: true,
    });
    await this.deps.resetProcessScope({ chatroomId: args.chatroomId, role: args.role });
    if (args.mode === 'explicit') {
      await this.deps.taskService.clearRoleHandoff({
        chatroomId: args.chatroomId,
        role: args.role,
      });
    }
    // resetRole closed the prior gate: open the fresh gate this recovery owns.
    await this.prepareRoleRecovery(args);
    return this.recoverStoppedRole({
      chatroomId: args.chatroomId,
      role: args.role,
      mode: args.mode,
      ...(args.reconcile === undefined ? {} : { reconcile: args.reconcile }),
    });
  }

  /**
   * Resets every role-scoped in-memory holder to the clean baseline. Process
   * scope reset is separate through `resetProcessScope`.
   */
  resetRole(args: {
    chatroomId: string;
    role: string;
    mode: 'explicit' | 'automatic';
    /** Stop leaves its recovery gate open until the same stop's recovery closes it. */
    keepRecoveryGate?: boolean | undefined;
  }): void {
    const { chatroomId, role, mode } = args;
    const key = recoveryKey(chatroomId, role);
    this.cancelReconcileState(chatroomId, role);
    if (args.keepRecoveryGate !== true) this.closeRecoveryGate(chatroomId, role);
    this.cancelRespawnStart(key, 'role_reset');
    if (mode === 'explicit') {
      this.cancelTurnFailureReleasesForRole(chatroomId, role);
      this.cancelOfflineRestart(key, 'role_reset');
      this.offlineLiveRoles.delete(key);
    }
    this.deps.agentTaskState.clear({ chatroomId, role });
    void this.nativeTaskDeliveryQueue.invalidateRole(chatroomId, role);
    getRoleDeliveryState().resetDeliveryState(chatroomId, role);
  }

  private cancelReconcileState(chatroomId: string, role: string): void {
    const key = recoveryKey(chatroomId, role);
    const state = this.reconcileStates.get(key);
    if (!state) return;
    state.pendingSource = undefined;
    state.pendingAgentConfigOverride = undefined;
    this.reconcileStates.delete(key);
  }

  private closeRecoveryGate(chatroomId: string, role: string): void {
    const key = recoveryKey(chatroomId, role);
    const gate = this.recoveryGates.get(key);
    if (!gate) return;
    if (gate.retryTimer) clearTimeout(gate.retryTimer);
    gate.retryTimer = undefined;
    this.recoveryGates.delete(key);
    gate.resolveCompletion();
  }

  /** Role-scoped diagnostic counts for `chatroom debug`. */
  debugState(chatroomId: string): AgentWorkManagerDebugState {
    const watcherKeys = [...this.offlineRestartLadders.keys(), ...this.offlineLiveRoles];
    const roles = rolesInRoleKeys(chatroomId, [
      ...this.reconcileStates.keys(),
      ...this.recoveryGates.keys(),
      ...this.respawnStartRetries.keys(),
      ...this.turnFailureReleaseTimers.keys(),
      ...watcherKeys,
    ]);
    for (const task of this.deps.taskInboxState.listAll()) {
      if (task.chatroomId === chatroomId) roles.add(task.agentConfig.role.toLowerCase());
    }

    const queueState = this.nativeTaskDeliveryQueue.debugState();
    const roleScopedCounts: Record<string, AgentWorkManagerRoleStateCounts> = {};
    for (const role of [...roles].sort()) {
      const countKeys = (keys: Iterable<string>): number => countRoleKeys(chatroomId, role, keys);
      roleScopedCounts[role] = {
        reconcileStates: countKeys(this.reconcileStates.keys()),
        recoveryGates: countKeys(this.recoveryGates.keys()),
        respawnStartRetries: countKeys(this.respawnStartRetries.keys()),
        turnFailureReleaseTimers: countKeys(this.turnFailureReleaseTimers.keys()),
        offlineRestartLadders: countKeys(this.offlineRestartLadders.keys()),
        offlineLiveRoles: countKeys(this.offlineLiveRoles),
        deliveryQueueTails: countKeys(queueState.tails),
        deliveryQueueEpochs: countKeys(queueState.epochs),
        deliveryInFlight: getRoleDeliveryState().isDeliveryInFlight(chatroomId, role),
        hasAgentTaskState: this.deps.agentTaskState.get({ chatroomId, role }) !== undefined,
      };
    }
    const offlineRestarts: Record<string, AgentWorkManagerOfflineRestartState> = {};
    for (const role of [...rolesInRoleKeys(chatroomId, watcherKeys)].sort()) {
      const ladder = this.offlineRestartLadders.get(recoveryKey(chatroomId, role));
      offlineRestarts[role] = {
        armed: ladder !== undefined,
        attempts: ladder?.attempts ?? 0,
        nextDelayMs: ladder?.nextDelayMs ?? null,
      };
    }
    return { roleScopedCounts, offlineRestarts };
  }

  private canReconcileRole(chatroomId: string, role: string): boolean {
    const stopRequested = this.deps.agentMgr.isStopRequested(chatroomId, role);
    const slot = stopRequested ? undefined : this.deps.agentMgr.getSlot(chatroomId, role);
    return decideCanReconcileRole(stopRequested, slot);
  }

  /**
   * True when the role can reconcile and is not already delivering this task.
   * The inbox event and local handoff wake paths share this guard so they cannot
   * drift apart and inject the same task twice.
   */
  private canDeliverTask(chatroomId: string, role: string, taskId: string): boolean {
    const stopRequested = this.deps.agentMgr.isStopRequested(chatroomId, role);
    const slot = stopRequested ? undefined : this.deps.agentMgr.getSlot(chatroomId, role);
    const activeTaskId = this.deps.agentTaskState.get({ chatroomId, role })?.taskId;
    return decideCanDeliverTask({ stopRequested, slot, activeTaskId, taskId });
  }

  /** True while the role's local delivery state still holds this task. */
  private isDeliveringTask(chatroomId: string, role: string, taskId: string): boolean {
    return decideIsDeliveringTask(
      this.deps.agentTaskState.get({ chatroomId, role })?.taskId,
      taskId
    );
  }

  handleAgentSessionLost(event: AgentSessionLostEvent): void {
    if (this.disposed) return;
    const slot = this.deps.agentMgr.getSlot(event.chatroomId, event.role);
    if (
      slot?.pid !== event.pid ||
      (event.harnessSessionId !== undefined && slot?.harnessSessionId !== event.harnessSessionId)
    )
      return;
    const key = recoveryKey(event.chatroomId, event.role);
    if (this.recoveryGates.has(key)) return;
    // Automatic session-loss recovery uses the same role-scoped stop contract in
    // automatic mode, so transient state and the dead slot reset while the
    // redelivery ladder and pending turn-failure releases survive.
    void Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.stopRole({
            chatroomId: event.chatroomId,
            role: event.role,
            reason: AgentStopReasonEnum['daemon.respawn'],
            mode: 'automatic',
          }),
        catch: (cause) => new AutomaticRecoveryError({ cause }),
      }).pipe(
        Effect.result,
        Effect.flatMap((stopped) => {
          if (stopped._tag === 'Success') return Effect.void;
          return Effect.sync(() => {
            console.warn(
              `[AgentWorkManager] recovery failed room=${event.chatroomId} role=${event.role} phase=automatic error=${errorMessage(stopped.failure.cause)}`
            );
            this.scheduleRecoveryRetry(event.chatroomId, event.role);
          });
        })
      )
    );
  }

  async prepareRoleRecovery(args: { chatroomId: string; role: string }): Promise<void> {
    const key = recoveryKey(args.chatroomId, args.role);
    const existing = this.recoveryGates.get(key);
    if (existing) return existing.drainPromise;
    let resolveCompletion!: () => void;
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    getRoleDeliveryState().resetDeliveryState(args.chatroomId, args.role);
    const drainPromise = this.nativeTaskDeliveryQueue.invalidateRole(args.chatroomId, args.role);
    const gate: RoleRecoveryGate = {
      drainPromise,
      completion,
      resolveCompletion,
      retryAttempts: 0,
      retryTimer: undefined,
      recoveryPromise: undefined,
    };
    this.recoveryGates.set(key, gate);
    await drainPromise;
    if (this.recoveryGates.get(key) === gate) {
      this.deps.agentTaskState.clear(args);
    }
  }

  async recoverStoppedRole(args: {
    chatroomId: string;
    role: string;
    mode: 'automatic' | 'explicit';
    /** When false, skip the post-recovery native delivery reconcile (team switch). */
    reconcile?: boolean | undefined;
  }): Promise<{ released: number }> {
    const key = recoveryKey(args.chatroomId, args.role);
    const initialGate = this.recoveryGates.get(key);
    if (!initialGate) return this.missingRecoveryGate(args);
    let gate = initialGate;

    // An explicit request must not reuse an automatic run: the automatic selector
    // skipped tasks whose backoff marker was set, so its result is not an
    // explicit recovery. Let it finish, re-open the gate if it closed it, then
    // run a fresh explicit pass below.
    while (gate.recoveryPromise) {
      const pending = gate.recoveryPromise;
      if (args.mode !== 'explicit') return pending;
      await settleInBackground(pending);
      if (!this.recoveryGates.has(key)) {
        await this.prepareRoleRecovery({ chatroomId: args.chatroomId, role: args.role });
      }
      const nextGate = this.recoveryGates.get(key);
      if (!nextGate) return this.missingRecoveryGate(args);
      gate = nextGate;
    }

    gate.recoveryPromise = Effect.runPromise(this.recoverStoppedRoleEffect(args, gate));
    try {
      return await gate.recoveryPromise;
    } finally {
      gate.recoveryPromise = undefined;
    }
  }

  private missingRecoveryGate(args: { chatroomId: string; role: string }): Promise<never> {
    return Effect.runPromise(
      Effect.fail(
        new RoleRecoveryGateMissingError({
          message: `role recovery gate not prepared for ${args.role}@${args.chatroomId}`,
        })
      )
    );
  }

  private recoverStoppedRoleEffect(
    args: {
      chatroomId: string;
      role: string;
      mode: 'automatic' | 'explicit';
      reconcile?: boolean | undefined;
    },
    gate: RoleRecoveryGate
  ): Effect.Effect<{ released: number }, RoleRecoveryFailedError> {
    const manager = this;
    const key = recoveryKey(args.chatroomId, args.role);
    return Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: () => gate.drainPromise,
        catch: (cause) => new RoleRecoveryFailedError({ cause, message: errorMessage(cause) }),
      });
      // Capture the delivery generation this recovery belongs to. A stop that
      // supersedes it while recovery is in flight must not let the late
      // callback start reconciling (and delivering) for the next generation.
      const generation = captureDeliveryGeneration(args.chatroomId, args.role);
      const result = yield* Effect.tryPromise({
        try: () =>
          manager.deps.taskService.recoverInFlightTasks({
            chatroomId: args.chatroomId,
            role: args.role,
            mode: args.mode,
          }),
        catch: (cause) => new RoleRecoveryFailedError({ cause, message: errorMessage(cause) }),
      });
      // Only after an explicit recovery actually succeeded may its waiting
      // releases be cancelled. A failure above leaves them armed.
      if (args.mode === 'explicit') {
        yield* Effect.sync(() =>
          manager.cancelTurnFailureReleasesForRole(args.chatroomId, args.role)
        );
      }
      if (manager.recoveryGates.get(key) === gate) {
        yield* Effect.sync(() => {
          if (gate.retryTimer) clearTimeout(gate.retryTimer);
          manager.recoveryGates.delete(key);
          gate.resolveCompletion();
        });
        const superseded =
          manager.deps.agentMgr.isStopRequested(args.chatroomId, args.role) ||
          !isDeliveryGenerationCurrent(generation);
        if (!manager.disposed && args.reconcile !== false && !superseded) {
          manager.schedulePostRecoveryReconcile(args);
        }
      }
      return { released: result.released };
    });
  }

  private schedulePostRecoveryReconcile(args: { chatroomId: string; role: string }): void {
    const manager = this;
    void Effect.runPromise(
      Effect.gen(function* () {
        const reconciled = yield* Effect.tryPromise({
          try: () =>
            manager.requestReconcile({
              chatroomId: args.chatroomId,
              role: args.role,
              source: 'agent-session-lost',
            }),
          catch: (cause) => new PostRecoveryReconcileError({ cause }),
        }).pipe(Effect.result);
        if (reconciled._tag === 'Failure') {
          console.warn(
            `[AgentWorkManager] post-recovery reconcile failed room=${args.chatroomId} role=${args.role}: ${errorMessage(reconciled.failure.cause)}`
          );
        }
      })
    );
  }

  private async waitForRoleRecovery(chatroomId: string, role: string): Promise<void> {
    while (true) {
      const gate = this.recoveryGates.get(recoveryKey(chatroomId, role));
      if (!gate) return;
      await gate.completion;
    }
  }

  /** Fold the current slot mirror into one presence state per chatroom and role. */
  private collectOfflinePresenceStates(): Map<string, OfflinePresenceRoleState> {
    const slotsByKey = new Map<string, OfflinePresenceRoleState>();
    for (const { chatroomId, role, slot } of this.deps.agentMgr.listAllSlots()) {
      const key = recoveryKey(chatroomId, role);
      const state = slotsByKey.get(key) ?? {
        chatroomId,
        role: role.toLowerCase(),
        live: false,
        changing: false,
        stopRequested: false,
        expectedStopReason: undefined,
      };
      state.live =
        state.live || (slot.state === AGENT_SLOT_STATE.RUNNING && slot.pid !== undefined);
      if (
        slot.state === AGENT_SLOT_STATE.SPAWNING ||
        slot.state === AGENT_SLOT_STATE.STOPPING ||
        (slot.state === AGENT_SLOT_STATE.RUNNING && slot.pid === undefined)
      ) {
        state.changing = true;
      }
      if (slot.stopRequested === true) state.stopRequested = true;
      if (state.expectedStopReason === undefined && slot.expectedStopReason !== undefined) {
        state.expectedStopReason = slot.expectedStopReason;
      }
      slotsByKey.set(key, state);
    }
    return slotsByKey;
  }

  /** Detect live-to-offline transitions from the presence signal and the slot mirror. */
  private handleAgentPresenceChanged(): void {
    if (this.disposed) return;
    const slotsByKey = this.collectOfflinePresenceStates();
    for (const [key, state] of slotsByKey) {
      if (state.live) {
        this.offlineLiveRoles.add(key);
        this.cancelOfflineRestart(key, 'agent_running');
        continue;
      }
      if (state.changing) {
        // Spawning or stopping is not an offline change; a fresh live cycle must start first.
        this.offlineLiveRoles.delete(key);
        continue;
      }
      if (this.offlineLiveRoles.delete(key)) this.handleRoleBecameOffline(state);
    }
    for (const key of [...this.offlineLiveRoles]) {
      if (slotsByKey.has(key)) continue;
      this.offlineLiveRoles.delete(key);
      const { chatroomId, role } = parseRecoveryKey(key);
      this.handleRoleBecameOffline({
        chatroomId,
        role,
        stopRequested: false,
        expectedStopReason: undefined,
      });
    }
  }

  /** Decide whether a live-to-offline change arms an offline-agent restart ladder. */
  private handleRoleBecameOffline(args: {
    chatroomId: string;
    role: string;
    stopRequested: boolean;
    expectedStopReason: string | undefined;
  }): void {
    if (this.disposed) return;
    const key = recoveryKey(args.chatroomId, args.role);
    const role = args.role.toLowerCase();
    const stopBlock = offlineRestartStopBlockReason({
      stopRequested: args.stopRequested,
      expectedStopReason: args.expectedStopReason,
      chatroomStopScopeActive: isChatroomStopScopeActive(args.chatroomId),
    });
    if (stopBlock !== undefined) {
      this.cancelOfflineRestart(key, stopBlock);
      console.log(
        formatOfflineRestartLog({
          chatroomId: args.chatroomId,
          role,
          taskId: undefined,
          attempt: 0,
          reason: stopBlock,
        })
      );
      return;
    }
    const task = this.selectOfflineRestartTask(args.chatroomId, role);
    if (!task) {
      this.cancelOfflineRestart(key, 'no_qualifying_task');
      console.log(
        formatOfflineRestartLog({
          chatroomId: args.chatroomId,
          role,
          taskId: undefined,
          attempt: 0,
          reason: 'no_qualifying_task',
        })
      );
      return;
    }
    this.startOfflineRestartLadder({ chatroomId: args.chatroomId, role, taskId: task.taskId });
  }

  private selectOfflineRestartTask(chatroomId: string, role: string): AssignedTask | undefined {
    return selectOfflineRestartTask({
      tasks: this.deps.taskInboxState.listForRole(chatroomId, role),
      machineId: this.deps.machineId,
      isParked: (taskId) =>
        this.deps.taskService.isRedeliveryExhausted({ chatroomId, role, taskId }),
    });
  }

  private startOfflineRestartLadder(args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): void {
    const key = recoveryKey(args.chatroomId, args.role);
    this.cancelOfflineRestart(key, 'superseded_by_new_offline_change');
    const ladder: OfflineRestartLadder = {
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      attempts: 0,
      nextDelayMs: 0,
    };
    this.offlineRestartLadders.set(key, ladder);
    console.log(
      formatOfflineRestartLog({
        chatroomId: ladder.chatroomId,
        role: ladder.role,
        taskId: ladder.taskId,
        attempt: 0,
        delayMs: 0,
        reason: 'armed',
      })
    );
    void this.runOfflineRestartAttempt(key, ladder);
  }

  private isCurrentOfflineLadder(key: string, ladder: OfflineRestartLadder): boolean {
    return !this.disposed && this.offlineRestartLadders.get(key) === ladder;
  }

  private async runOfflineRestartAttempt(key: string, ladder: OfflineRestartLadder): Promise<void> {
    // Wait for the role's existing session-loss recovery before any start attempt.
    while (this.isCurrentOfflineLadder(key, ladder)) {
      const gate = this.recoveryGates.get(key);
      if (!gate) break;
      await gate.completion;
    }
    if (!this.isCurrentOfflineLadder(key, ladder)) return;
    ladder.attempts += 1;
    ladder.nextDelayMs = null;
    const decision = this.decideOfflineRestartAttempt(ladder);
    if (decision.kind === 'end') return void this.cancelOfflineRestart(key, decision.reason);
    if (decision.kind === 'wait') {
      return this.scheduleOfflineRestartRetry(key, ladder, decision.reason);
    }
    ladder.taskId = decision.taskId;
    const startInput: EnsureAgentProcessInput = {
      chatroomId: ladder.chatroomId,
      role: ladder.role,
      agentHarness: decision.agentHarness as AgentHarness,
      model: decision.model,
      workingDir: decision.workingDir,
      reason: DaemonStartReasonCode.OFFLINE_RESTART,
      wantResume: false,
    };
    const outcome = await this.runOfflineRestartStart(key, ladder, startInput);
    if (this.isCurrentOfflineLadder(key, ladder)) {
      this.finishOfflineRestartAttempt(key, ladder, outcome);
    }
  }

  private finishOfflineRestartAttempt(
    key: string,
    ladder: OfflineRestartLadder,
    outcome: OfflineRestartAttemptOutcome
  ): void {
    if (outcome.kind === 'started') return void this.cancelOfflineRestart(key, 'started');
    if (outcome.kind === 'start-failed') {
      console.error(
        formatOfflineRestartLog({
          chatroomId: ladder.chatroomId,
          role: ladder.role,
          taskId: ladder.taskId,
          attempt: ladder.attempts,
          reason: 'start_failed',
          error: outcome.error,
        })
      );
      if (outcome.error === 'stop_requested' || outcome.error === 'stop_in_progress') {
        return void this.cancelOfflineRestart(key, outcome.error);
      }
    }
    const rechecked = this.decideOfflineRestartAttempt(ladder);
    if (rechecked.kind === 'end') return void this.cancelOfflineRestart(key, rechecked.reason);
    this.scheduleOfflineRestartRetry(
      key,
      ladder,
      outcome.kind === 'start-failed' ? 'start_failed' : outcome.reason
    );
  }

  private decideOfflineRestartAttempt(ladder: OfflineRestartLadder): OfflineRestartAttemptDecision {
    const slot = this.deps.agentMgr.getSlot(ladder.chatroomId, ladder.role);
    return decideOfflineRestartAttempt({
      slot,
      chatroomStopScopeActive: isChatroomStopScopeActive(ladder.chatroomId),
      recoveryInProgress: this.recoveryGates.has(recoveryKey(ladder.chatroomId, ladder.role)),
      otherRestartPending: this.respawnStartRetries.has(
        recoveryKey(ladder.chatroomId, ladder.role)
      ),
      tasks: this.deps.taskInboxState.listForRole(ladder.chatroomId, ladder.role),
      machineId: this.deps.machineId,
      isParked: (taskId) =>
        this.deps.taskService.isRedeliveryExhausted({
          chatroomId: ladder.chatroomId,
          role: ladder.role,
          taskId,
        }),
      config: this.deps.configurationService.get(ladder.chatroomId, ladder.role, slot?.workingDir),
      configState: this.deps.configurationService.state?.(
        ladder.chatroomId,
        ladder.role,
        slot?.workingDir
      ),
    });
  }

  private async runOfflineRestartStart(
    key: string,
    ladder: OfflineRestartLadder,
    startInput: EnsureAgentProcessInput
  ): Promise<OfflineRestartAttemptOutcome> {
    const { chatroomId, role, workingDir } = startInput;
    try {
      return await this.deps.runSerializedForAgent(
        { chatroomId, role, workingDir },
        { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
        async (ops, context): Promise<OfflineRestartAttemptOutcome> => {
          if (!this.isCurrentOfflineLadder(key, ladder)) {
            return { kind: 'skipped', reason: 'superseded' };
          }
          const decision = this.decideOfflineRestartAttempt(ladder);
          if (decision.kind !== 'start') return { kind: 'skipped', reason: decision.reason };
          return this.attemptOfflineRestartStart(ops, startInput, context.signal);
        }
      );
    } catch (cause) {
      return { kind: 'start-failed', error: errorMessage(cause) };
    }
  }

  private async attemptOfflineRestartStart(
    ops: SerializedAgentOperations,
    startInput: EnsureAgentProcessInput,
    signal: AbortSignal
  ): Promise<OfflineRestartAttemptOutcome> {
    const started = await Effect.runPromise(
      Effect.tryPromise({
        try: () => ops.startAgent(startInput, signal),
        catch: (cause) => new OfflineRestartStartError({ cause }),
      }).pipe(Effect.result)
    );
    if (started._tag === 'Failure') {
      return { kind: 'start-failed', error: errorMessage(started.failure.cause) };
    }
    const result = started.success;
    if (!result.success) return { kind: 'start-failed', error: result.error ?? 'start_rejected' };
    return { kind: 'started' };
  }

  private scheduleOfflineRestartRetry(
    key: string,
    ladder: OfflineRestartLadder,
    reason: string
  ): void {
    if (!this.isCurrentOfflineLadder(key, ladder)) return;
    const delay = offlineRestartRetryDelay(ladder.attempts);
    ladder.nextDelayMs = delay;
    if (ladder.timer) clearTimeout(ladder.timer);
    const manager = this;
    ladder.timer = setTimeout(() => {
      ladder.timer = undefined;
      if (!manager.isCurrentOfflineLadder(key, ladder)) return;
      void manager.runOfflineRestartAttempt(key, ladder);
    }, delay);
    console.log(
      formatOfflineRestartLog({
        chatroomId: ladder.chatroomId,
        role: ladder.role,
        taskId: ladder.taskId,
        attempt: ladder.attempts,
        delayMs: delay,
        reason,
      })
    );
  }

  private cancelOfflineRestart(key: string, reason: string): void {
    const ladder = this.offlineRestartLadders.get(key);
    if (!ladder) return;
    if (ladder.timer) clearTimeout(ladder.timer);
    ladder.timer = undefined;
    ladder.nextDelayMs = null;
    this.offlineRestartLadders.delete(key);
    console.log(
      formatOfflineRestartLog({
        chatroomId: ladder.chatroomId,
        role: ladder.role,
        taskId: ladder.taskId,
        attempt: ladder.attempts,
        reason,
      })
    );
  }

  private scheduleRecoveryRetry(chatroomId: string, role: string): void {
    const gate = this.recoveryGates.get(recoveryKey(chatroomId, role));
    if (!gate || gate.retryTimer || this.disposed) return;
    const delay = recoveryRetryDelay(gate.retryAttempts++ + 1);
    gate.retryTimer = setTimeout(() => {
      gate.retryTimer = undefined;
      const manager = this;
      void Effect.runPromise(
        Effect.gen(function* () {
          const retried = yield* Effect.tryPromise({
            try: () => manager.recoverStoppedRole({ chatroomId, role, mode: 'automatic' }),
            catch: (cause) => new RecoveryRetryError({ cause }),
          }).pipe(Effect.result);
          if (retried._tag === 'Failure') {
            console.warn(
              `[AgentWorkManager] recovery retry failed room=${chatroomId} role=${role} phase=automatic error=${errorMessage(retried.failure.cause)}`
            );
            manager.scheduleRecoveryRetry(chatroomId, role);
          }
        })
      );
    }, delay);
  }

  /**
   * Plan V2 (amended 2026-11): counts the provider failure and schedules the release
   * after a backoff capped at 60s. Never parks for a provider failure. Returns
   * 'parked' only when the uncovered-turn ladder had already parked the task, and
   * then no release is scheduled.
   */
  private recoverTaskAfterTurnFailureEffect(
    event: AgentTurnEndedEvent,
    activeTask: { taskId: string }
  ): Effect.Effect<TurnFailureRecoveryOutcome, TurnFailureRecordError> {
    const manager = this;
    const key: TurnFailureReleaseKey = {
      chatroomId: event.chatroomId,
      role: event.role,
      taskId: activeTask.taskId,
    };
    return Effect.gen(function* () {
      const { attempts, parked } = yield* Effect.tryPromise({
        try: () => manager.deps.taskService.recordTurnFailure(key),
        catch: (cause) => new TurnFailureRecordError({ key, cause }),
      });
      if (parked) {
        yield* Effect.sync(() => manager.cancelTurnFailureRelease(key));
        return { kind: 'parked' } as const;
      }
      yield* Effect.sync(() =>
        manager.scheduleTurnFailureRelease(key, attempts, event.completion.turnId)
      );
      return { kind: 'scheduled' } as const;
    });
  }

  /**
   * Waits the provider-failure backoff before releasing the task back to
   * `pending`. A newer failure for the same task replaces the pending timer so
   * only the latest attempt's delay applies.
   */
  private scheduleTurnFailureRelease(
    key: TurnFailureReleaseKey,
    attempt: number,
    turnId: string
  ): void {
    if (this.disposed) return;
    const keyStr = turnFailureReleaseKey(key);
    this.cancelTurnFailureRelease(key);
    const delay = turnFailureReleaseDelay(attempt);
    // Tell the task service a release is waiting so automatic recovery does not
    // bypass the remaining backoff.
    this.deps.taskService.markTurnFailureReleasePending(key);
    const timer = setTimeout(() => {
      this.turnFailureReleaseTimers.delete(keyStr);
      this.deps.taskService.clearTurnFailureReleasePending(key);
      if (this.disposed) return;
      void Effect.runPromise(this.releaseAfterTurnFailureBackoffEffect(key, attempt));
    }, delay);
    this.turnFailureReleaseTimers.set(keyStr, { key, timer });
    console.log(
      `[NativeDelivery:turn-failure-backoff] chatroom=${key.chatroomId} role=${key.role} task=${key.taskId} turn=${turnId} attempt=${attempt} delayMs=${delay}`
    );
  }

  /**
   * Releases a task whose backoff elapsed, but only while it is still the same
   * in-flight task for this role. The turn-ended handler cleared the active
   * task state, so the inbox read model (task id + `in_progress`) is the
   * authority here.
   */
  private releaseAfterTurnFailureBackoffEffect(
    key: TurnFailureReleaseKey,
    attempt: number
  ): Effect.Effect<void> {
    const manager = this;
    return Effect.gen(function* () {
      const current = manager.deps.taskInboxState.getForRole(key.chatroomId, key.role, key.taskId);
      const activeTask = manager.deps.agentTaskState.get({
        chatroomId: key.chatroomId,
        role: key.role,
      });
      const skipReason = turnFailureReleaseSkipReason({
        inboxStatus: current?.status,
        activeTaskId: activeTask?.taskId,
        taskId: key.taskId,
      });
      if (skipReason !== undefined) {
        const statusSuffix =
          skipReason === 'task_not_current' ? ` status=${current?.status ?? 'missing'}` : '';
        yield* Effect.sync(() =>
          console.log(
            `[NativeDelivery:turn-failure-release-skipped] chatroom=${key.chatroomId} role=${key.role} task=${key.taskId} reason=${skipReason}${statusSuffix}`
          )
        );
        return;
      }
      yield* Effect.tryPromise({
        try: () =>
          manager.deps.taskService.releaseTaskAfterTurnFailure({
            chatroomId: key.chatroomId,
            role: key.role,
            taskId: key.taskId,
          }),
        catch: (cause) => new TurnFailureReleaseError({ key, cause }),
      }).pipe(
        Effect.catchTag('TurnFailureReleaseError', (error) =>
          Effect.gen(function* () {
            yield* Effect.sync(() =>
              console.error(
                `[NativeDelivery:turn-failed-release-error] chatroom=${error.key.chatroomId} role=${error.key.role} task=${error.key.taskId} error=${failureDetail(error.cause)}`
              )
            );
            yield* manager.retryReleaseAfterFailureEffect(error.key, attempt);
          })
        )
      );
    });
  }

  /**
   * A failed local release is accounted like another provider failure. It never
   * parks; a task is parked only by the uncovered-turn ladder. Nothing is left
   * without a timer.
   */
  private retryReleaseAfterFailureEffect(
    key: TurnFailureReleaseKey,
    previousAttempt: number
  ): Effect.Effect<void> {
    const manager = this;
    return Effect.gen(function* () {
      const recorded = yield* Effect.tryPromise({
        try: () => manager.deps.taskService.recordTurnFailure(key),
        catch: (cause) => new TurnFailureRecordError({ key, cause }),
      }).pipe(Effect.result);
      if (recorded._tag === 'Success') {
        if (recorded.success.parked) return;
        yield* Effect.sync(() =>
          manager.scheduleTurnFailureRelease(key, recorded.success.attempts, 'release-retry')
        );
        return;
      }
      yield* Effect.sync(() => {
        console.error(
          `[NativeDelivery:turn-failed-release-retry-error] chatroom=${key.chatroomId} role=${key.role} task=${key.taskId} error=${failureDetail(recorded.failure.cause)}`
        );
        // Failure accounting failed. Keep the timer armed with the previous delay so the task is never stranded.
        manager.scheduleTurnFailureRelease(key, previousAttempt, 'release-retry');
      });
    });
  }

  /** Stops a pending provider-failure release. A no-op when nothing is pending. */
  private cancelTurnFailureRelease(key: TurnFailureReleaseKey): void {
    const keyStr = turnFailureReleaseKey(key);
    const entry = this.turnFailureReleaseTimers.get(keyStr);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    this.turnFailureReleaseTimers.delete(keyStr);
    this.deps.taskService.clearTurnFailureReleasePending(key);
  }

  /** Stops every pending provider-failure release for one role. */
  private cancelTurnFailureReleasesForRole(chatroomId: string, role: string): void {
    const prefix = turnFailureReleasePrefix(chatroomId, role);
    for (const [keyStr, entry] of [...this.turnFailureReleaseTimers]) {
      if (!keyStr.startsWith(prefix)) continue;
      clearTimeout(entry.timer);
      this.turnFailureReleaseTimers.delete(keyStr);
      this.deps.taskService.clearTurnFailureReleasePending(entry.key);
    }
  }

  async handleAgentTurnEnded(event: AgentTurnEndedEvent): Promise<AgentTurnDisposition> {
    const completion = event.completion;
    if (completion.status !== 'completed') {
      const activeTask = this.deps.agentTaskState.get({
        chatroomId: event.chatroomId,
        role: event.role,
      });
      const errorDetail = completion.error;
      console.error(
        `[NativeDelivery:turn-failed] chatroom=${event.chatroomId} role=${event.role} task=${activeTask?.taskId ?? 'none'} turn=${completion.turnId} status=${completion.status} source=${completion.source} error=${errorDetail ?? 'none'}`
      );
      if (activeTask) {
        // Plan V2 (amended 2026-11): a provider failure never parks. The release
        // is deferred by an exponential backoff capped at 60s; from the 4th
        // consecutive failure the task service records the 'delivery_retrying'
        // warning. Only the uncovered-turn ladder parks a task.
        const recovery = await Effect.runPromise(
          this.recoverTaskAfterTurnFailureEffect(event, activeTask)
        );
        if (recovery.kind === 'parked') {
          this.deps.agentTaskState.clear({ chatroomId: event.chatroomId, role: event.role });
          return { kind: 'release-slot' };
        }
        this.deps.agentTaskState.clear({ chatroomId: event.chatroomId, role: event.role });
      }
      const fact: AgentLifecycleFact = {
        kind: 'turn_failed',
        chatroomId: event.chatroomId,
        role: event.role,
        ...(activeTask?.taskId ? { taskId: activeTask.taskId } : {}),
        ...(event.slot.harnessSessionId ? { harnessSessionId: event.slot.harnessSessionId } : {}),
        turnId: completion.turnId,
        status: completion.status,
        source: completion.source,
        ...(errorDetail ? { error: errorDetail } : {}),
        revisionKey: buildAgentLifecycleRevisionKey('turn_failed', {
          chatroomId: event.chatroomId,
          role: event.role,
          turnId: completion.turnId,
        }),
        emittedAt: Date.now(),
      };
      const enqueued = await Effect.runPromise(
        Effect.tryPromise({
          // Await only local persistence. A projection failure cannot hold an idle slot.
          try: () => this.deps.lifecycleOutbox.enqueue(fact),
          catch: (cause) => new TurnFailedOutboxError({ cause }),
        }).pipe(Effect.result)
      );
      if (enqueued._tag === 'Failure') {
        console.error(
          `[NativeDelivery:turn-failed-outbox-error] chatroom=${event.chatroomId} role=${event.role} turn=${completion.turnId} error=${failureDetail(enqueued.failure.cause)}`
        );
      }
      return { kind: 'release-slot' };
    }
    // A completed turn without a covering handoff is never released to pending here.
    // The ladder nudges once per session, then parks the task (see decideUncoveredTurnEnd).
    const activeTask = this.deps.agentTaskState.get({
      chatroomId: event.chatroomId,
      role: event.role,
    });
    if (activeTask && (await this.resolveCompletedTurn(event, activeTask))) {
      return { kind: 'release-slot' };
    }
    // Covered, or no active task: clear, then continue with the waiting fact and delivery.
    this.deps.agentTaskState.clear({ chatroomId: event.chatroomId, role: event.role });
    await this.enqueueTurnEndedWaitingFact(event);
    // The manager invokes this handler while the agent's lifecycle operation
    // is still serialized. Schedule delivery for the next turn of the event
    // loop so it cannot attempt to inject while that operation still owns the
    // per-agent boundary.
    this.scheduleRoleDelivery(event.chatroomId, event.role);
    return { kind: 'release-slot' };
  }

  /**
   * Resolves a completed turn for the active task. A covered handoff clears the
   * ladder and returns false so the caller continues to waiting-fact delivery.
   * An uncovered turn advances the existing ladder and returns true: nudge,
   * restart the session, or park the task.
   */
  private async resolveCompletedTurn(
    event: AgentTurnEndedEvent,
    task: { taskId: string }
  ): Promise<boolean> {
    const handoff = await this.deps.taskService.getLatestHandoff(event.chatroomId, event.role);
    const covered = handoff?.taskIds.includes(task.taskId) ?? false;
    if (covered) {
      this.deps.taskService.resetTurnTracking({
        chatroomId: event.chatroomId,
        role: event.role,
        taskId: task.taskId,
      });
      return false;
    }
    const decision = await this.deps.taskService.decideUncoveredTurnEnd({
      chatroomId: event.chatroomId,
      role: event.role,
      taskId: task.taskId,
      sessionKey: sessionKeyFor(event.pid, event.slot.harnessSessionId),
    });
    if (decision.action === 'nudge') {
      // Keep agentTaskState: it blocks redelivery while the nudge is pending.
      await this.enqueueTurnEndedWaitingFact(event);
      this.scheduleUncoveredAction(event, task, 'nudge');
      return true;
    }
    if (decision.action === 'restart-session') {
      // Keep agentTaskState: prepareRoleRecovery clears it inside the restart.
      await this.enqueueTurnEndedWaitingFact(event);
      this.scheduleUncoveredAction(event, task, 'restart-session');
      return true;
    }
    // 'park'
    await this.enqueueTurnEndedWaitingFact(event);
    this.applyParkAction(event);
    return true;
  }

  /**
   * Periodic safety net for an orphaned `in_progress` task. It adopts the task
   * and re-enters the existing uncovered-turn ladder only while every guard
   * holds: the task is `in_progress` in the inbox, the slot is running with a
   * pid and an idle turn, no stop is requested, no recovery gate exists,
   * delivery is not in flight, the work evidence is stale, and the active task
   * is absent or this same task.
   */
  private async recheckInProgressTask(task: AssignedTask): Promise<void> {
    const { chatroomId, taskId } = task;
    const role = task.agentConfig.role;
    const current = this.deps.taskInboxState.getForRole(chatroomId, role, taskId);
    if (!current || current.status !== 'in_progress') return;
    const slot = this.deps.agentMgr.getSlot(chatroomId, role);
    if (!slot || slot.pid === undefined || !isSlotRunning(slot.state)) return;
    if (!isTurnPhaseIdle(slot.nativeTurnPhase ?? 'idle')) return;
    if (this.deps.agentMgr.isStopRequested(chatroomId, role)) return;
    if (this.recoveryGates.has(recoveryKey(chatroomId, role))) return;
    if (getRoleDeliveryState().isDeliveryInFlight(chatroomId, role)) return;
    const evidence = this.deps.taskService.getTaskWorkEvidence({ chatroomId, role, taskId });
    if (isTaskWorkEvidenceFresh(evidence, Date.now())) return;
    const active = this.deps.agentTaskState.get({ chatroomId, role });
    if (active === undefined) this.deps.agentTaskState.start({ chatroomId, role, taskId });
    else if (active.taskId !== taskId) return;
    const event: AgentTurnEndedEvent = {
      chatroomId,
      role,
      pid: slot.pid,
      harness: slot.harness ?? '',
      slot,
      eventId: `periodic-recheck:${taskId}`,
      completion: {
        turnId: `periodic-recheck:${taskId}`,
        status: 'completed',
        source: 'periodic-recheck',
      },
    };
    // A covering handoff ends the ladder without a nudge or a park. Clear the
    // active task like the completed-turn path does, so the adopted marker
    // cannot outlive this tick.
    if (!(await this.resolveCompletedTurn(event, { taskId }))) {
      this.deps.agentTaskState.clear({ chatroomId, role });
    }
  }

  /** Persists the 'waiting' status fact for a finished turn. Failures are logged, never thrown. */
  private async enqueueTurnEndedWaitingFact(event: AgentTurnEndedEvent): Promise<void> {
    const enqueued = await Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.deps.lifecycleOutbox.enqueue(
            buildAgentStatusFact({
              chatroomId: event.chatroomId,
              role: event.role,
              status: 'waiting',
            })
          ),
        catch: (cause) => new WaitingFactOutboxError({ cause }),
      }).pipe(Effect.result)
    );
    if (enqueued._tag === 'Failure') {
      console.error(
        `[NativeDelivery:turn-ended-outbox-error] chatroom=${event.chatroomId} role=${event.role} error=${failureDetail(enqueued.failure.cause)}`
      );
    }
  }

  /** Out-of-band, same discipline as scheduleRoleDelivery: run after the handler returns. */
  private scheduleUncoveredAction(
    event: AgentTurnEndedEvent,
    task: { taskId: string },
    action: 'nudge' | 'restart-session',
    attempt = 0,
    delayMs = 0
  ): void {
    const manager = this;
    setTimeout(() => {
      if (manager.disposed) return;
      const run =
        action === 'nudge'
          ? manager.sendUncoveredNudgeEffect(event, task, attempt)
          : manager.restartUncoveredSessionEffect(event, task);
      void Effect.runPromise(
        run.pipe(
          // Log a tagged failure and an unexpected defect with the action context.
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              const error = Cause.squash(cause);
              const detail = error instanceof UncoveredActionError ? error.cause : error;
              console.error(
                `[NativeDelivery:uncovered-action-error] action=${action} chatroom=${event.chatroomId} role=${event.role} task=${task.taskId} error=${failureDetail(detail)}`
              );
            })
          )
        )
      );
    }, delayMs);
  }

  /**
   * Sends the single nudge for this (task, session). Commits to the ladder only after the
   * send succeeds.
   *
   * A nudge is never dropped: a busy delivery mutex is retried a bounded number of times,
   * and the terminal branch escalates through the ladder (restart, then park). The remaining
   * skip reasons mean the nudge target is not valid right now and each re-enters the ladder
   * on a guaranteed future event — a turn end (`turn_not_idle`), recovery completion
   * (`recovery_in_progress`, `slot_not_running`, session/pid change), or a new agent start
   * (`stop_requested`, `task_not_active`, `task_not_in_inbox`) — so they return.
   */
  private sendUncoveredNudgeEffect(
    event: AgentTurnEndedEvent,
    task: { taskId: string },
    attempt = 0
  ): Effect.Effect<void, UncoveredActionError> {
    const manager = this;
    const { chatroomId, role } = event;
    const sessionKey = sessionKeyFor(event.pid, event.slot.harnessSessionId);
    return withRoleDelivery(chatroomId, role, () =>
      Effect.gen(function* () {
        const skipReason = manager.uncoveredNudgeSkipReason(event, task);
        if (skipReason !== undefined) {
          yield* Effect.sync(() =>
            console.log(
              `[NativeDelivery:uncovered-nudge-skipped] chatroom=${chatroomId} role=${role} task=${task.taskId} reason=${skipReason}`
            )
          );
          return;
        }
        const sent = yield* Effect.tryPromise({
          try: () =>
            Effect.runPromise(
              manager.deps.agentMgr.resumeTurnForSlot({
                chatroomId,
                role,
                prompt: buildUncoveredTurnNudgePrompt({ taskId: task.taskId }),
              })
            ),
          catch: (cause) => new UncoveredActionError({ cause }),
        }).pipe(Effect.result);
        if (sent._tag === 'Failure') {
          yield* Effect.sync(() =>
            console.error(
              `[NativeDelivery:uncovered-nudge] chatroom=${chatroomId} role=${role} task=${task.taskId} error=${failureDetail(sent.failure.cause)}`
            )
          );
          yield* manager.escalateUndeliverableNudgeEffect(event, task, sessionKey);
          return;
        }
        yield* Effect.sync(() =>
          manager.deps.taskService.confirmNudgeSent({
            chatroomId,
            role,
            taskId: task.taskId,
            sessionKey,
          })
        );
      })
    ).pipe(
      Effect.catchTag('DeliveryMutexBusyError', () =>
        Effect.gen(function* () {
          yield* Effect.sync(() =>
            console.log(
              `[NativeDelivery:uncovered-nudge-skipped] chatroom=${chatroomId} role=${role} task=${task.taskId} reason=delivery_busy`
            )
          );
          // Nothing is committed on a busy mutex, so retry the same step a bounded number of
          // times before escalating; otherwise the task stays active with no pending trigger.
          if (attempt + 1 < MAX_UNCOVERED_NUDGE_SEND_ATTEMPTS) {
            yield* Effect.sync(() =>
              manager.scheduleUncoveredAction(
                event,
                task,
                'nudge',
                attempt + 1,
                UNCOVERED_NUDGE_RETRY_MS
              )
            );
            return;
          }
          yield* manager.escalateUndeliverableNudgeEffect(event, task, sessionKey);
        })
      )
    );
  }

  /**
   * A nudge that could not be sent must not leave the task active with no pending trigger.
   * Escalates through the ladder: schedule the restart when the budget allows, otherwise run
   * the park action (the task service records redelivery_exhausted before it runs).
   */
  private escalateUndeliverableNudgeEffect(
    event: AgentTurnEndedEvent,
    task: { taskId: string },
    sessionKey: string
  ): Effect.Effect<void, UncoveredActionError> {
    const manager = this;
    return Effect.gen(function* () {
      const decision = yield* Effect.tryPromise({
        try: () =>
          manager.deps.taskService.decideUncoveredTurnEnd({
            chatroomId: event.chatroomId,
            role: event.role,
            taskId: task.taskId,
            sessionKey,
            nudgeUnavailable: true,
          }),
        catch: (cause) => new UncoveredActionError({ cause }),
      });
      if (decision.action === 'restart-session') {
        yield* Effect.sync(() => manager.scheduleUncoveredAction(event, task, 'restart-session'));
      } else {
        yield* Effect.sync(() => manager.applyParkAction(event));
      }
    });
  }

  /** Runs the uncovered-turn session restart and reports a rejection as a typed action error. */
  private restartUncoveredSessionEffect(
    event: AgentTurnEndedEvent,
    task: { taskId: string }
  ): Effect.Effect<void, UncoveredActionError> {
    const manager = this;
    return Effect.tryPromise({
      try: () => manager.restartSessionForUncoveredTask(event, task),
      catch: (cause) => new UncoveredActionError({ cause }),
    });
  }

  /**
   * Replaces the unanswered session with a fresh one, then lets the agent-started
   * reconcile redeliver the task. Composes the same public pieces as the user restart
   * path: prepare (closes the gate) → stop → recover (releases the task, reopens the gate)
   * → start. Runs out of band, never inside handleAgentTurnEnded. A failure is logged and
   * retried through the recovery gate. It never re-runs the ladder.
   */
  private async restartSessionForUncoveredTask(
    event: AgentTurnEndedEvent,
    task: { taskId: string }
  ): Promise<void> {
    const { chatroomId, role, pid } = event;
    const slot = this.deps.agentMgr.getSlot(chatroomId, role);
    const config = this.deps.configurationService.get(chatroomId, role, slot?.workingDir);
    const harness = config?.agentHarness ?? slot?.harness;
    const model = config?.model ?? slot?.model;
    const workingDir = config?.workingDir ?? slot?.workingDir;
    if (!harness || !model || !workingDir) {
      console.error(
        `[NativeDelivery:uncovered-restart-failed] chatroom=${chatroomId} role=${role} task=${task.taskId} error=missing_agent_config`
      );
      // The restart budget is committed before this side effect, so the ladder cannot retry the
      // restart. Record the terminal step and park, instead of leaving the task active with no
      // pending restart (which the periodic reconcile cannot recover: it dedups an active task).
      const sessionKey = sessionKeyFor(event.pid, event.slot.harnessSessionId);
      await this.deps.taskService.decideUncoveredTurnEnd({
        chatroomId,
        role,
        taskId: task.taskId,
        sessionKey,
        nudgeUnavailable: true,
      });
      this.applyParkAction(event);
      return;
    }
    const startInput: EnsureAgentProcessInput = {
      chatroomId,
      role,
      agentHarness: harness as AgentHarness,
      model,
      workingDir,
      reason: DaemonStartReasonCode.RESPAWN,
      wantResume: false,
    };

    const started = await Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.deps.runSerializedForAgent(
            { chatroomId, role, workingDir },
            { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
            async (ops, context): Promise<RespawnStartOutcome> => {
              const current = this.deps.agentMgr.getSlot(chatroomId, role);
              if (
                this.deps.agentMgr.isStopRequested(chatroomId, role) ||
                current?.pid !== pid ||
                current?.harnessSessionId !== event.slot.harnessSessionId
              ) {
                console.log(
                  `[NativeDelivery:uncovered-restart-stale] chatroom=${chatroomId} role=${role} task=${task.taskId}`
                );
                return { kind: 'skipped', reason: 'stale_slot' };
              }
              const probe = await ops.probeStart(startInput, context.signal);
              if (!probe.ok) {
                return { kind: 'start-failed', error: probe.result.error ?? 'start_rejected' };
              }
              await this.prepareRoleRecovery({ chatroomId, role });
              await ops.stopAgent(
                {
                  chatroomId,
                  role,
                  reason: AgentStopReasonEnum['daemon.respawn'],
                  pid,
                  workingDir,
                },
                context.signal
              );
              await this.recoverStoppedRole({ chatroomId, role, mode: 'automatic' });
              return this.attemptRespawnStart(ops, startInput, context.signal);
            }
          ),
        catch: (cause) => new UncoveredRestartRequestError({ cause }),
      }).pipe(Effect.result)
    );
    if (started._tag === 'Failure') {
      // Prepare, stop, or recover failed: the gate is still held, so retry the recovery.
      const message = errorMessage(started.failure.cause);
      console.error(
        `[NativeDelivery:uncovered-restart-failed] chatroom=${chatroomId} role=${role} task=${task.taskId} error=${message}`
      );
      if (this.recoveryGates.has(recoveryKey(chatroomId, role))) {
        this.scheduleRecoveryRetry(chatroomId, role);
      }
      return;
    }
    const outcome = started.success;

    if (outcome.kind === 'start-failed') {
      console.error(
        `[NativeDelivery:uncovered-restart-failed] chatroom=${chatroomId} role=${role} task=${task.taskId} attempt=1 error=${outcome.error}`
      );
      this.beginRespawnStartRetries({ chatroomId, role, workingDir, startInput });
    }
  }

  /** One start call inside a serialized section. Reports the result instead of throwing, so a failed start stays retryable. */
  private async attemptRespawnStart(
    ops: SerializedAgentOperations,
    startInput: EnsureAgentProcessInput,
    signal: AbortSignal
  ): Promise<RespawnStartOutcome> {
    const started = await Effect.runPromise(
      Effect.tryPromise({
        try: () => ops.startAgent(startInput, signal),
        catch: (cause) => new RespawnStartAttemptError({ cause }),
      }).pipe(Effect.result)
    );
    if (started._tag === 'Failure') {
      return { kind: 'start-failed', error: errorMessage(started.failure.cause) };
    }
    return started.success.success
      ? { kind: 'started' }
      : { kind: 'start-failed', error: started.success.error ?? 'start_rejected' };
  }

  /** Records a failed respawn start and arms the first retry. The ladder is not re-run. */
  private beginRespawnStartRetries(request: RespawnStartRequest): void {
    if (this.disposed) return;
    const key = recoveryKey(request.chatroomId, request.role);
    this.cancelRespawnStart(key, 'superseded_by_new_restart');
    this.cancelOfflineRestart(key, 'respawn_retry_pending');
    this.respawnRestartSeq += 1;
    const pending: PendingRespawnStart = {
      restartId: this.respawnRestartSeq,
      request,
      attempts: 1,
    };
    this.respawnStartRetries.set(key, pending);
    this.armRespawnStartRetry(key, pending);
  }

  private armRespawnStartRetry(key: string, pending: PendingRespawnStart): void {
    if (this.disposed) return;
    // The first retry waits 1s; later retries double up to the 10-minute cap.
    const delay = respawnRetryDelay(pending.attempts);
    const manager = this;
    pending.timer = setTimeout(() => {
      pending.timer = undefined;
      void Effect.runPromise(
        Effect.gen(function* () {
          const retried = yield* Effect.tryPromise({
            try: () => manager.retryRespawnStart(key, pending.restartId),
            catch: (cause) => new RespawnRetryError({ cause }),
          }).pipe(Effect.result);
          if (retried._tag === 'Success') return;
          const current = manager.respawnStartRetries.get(key);
          const message = failureDetail(retried.failure.cause);
          console.error(
            `[NativeDelivery:uncovered-restart-error] chatroom=${pending.request.chatroomId} role=${pending.request.role} error=${message}`
          );
          if (!current || current.restartId !== pending.restartId || manager.disposed) return;
          current.attempts += 1;
          console.error(
            `[NativeDelivery:uncovered-restart-error-retry] chatroom=${current.request.chatroomId} role=${current.request.role} attempt=${current.attempts} error=${message}`
          );
          manager.armRespawnStartRetry(key, current);
        })
      );
    }, delay);
  }

  /** Retries only the start step. Re-checks that the same restart intent is still pending. */
  private async retryRespawnStart(key: string, restartId: number): Promise<void> {
    const pending = this.respawnStartRetries.get(key);
    if (!pending || pending.restartId !== restartId || this.disposed) return;
    const { chatroomId, role } = pending.request;
    if (this.deps.agentMgr.isStopRequested(chatroomId, role)) {
      this.cancelRespawnStart(key, 'stop_requested');
      return;
    }
    const slot = this.deps.agentMgr.getSlot(chatroomId, role);
    if (slot && isSlotRunning(slot.state)) {
      this.cancelRespawnStart(key, 'agent_already_running');
      return;
    }

    // Re-resolve configuration every attempt: the user may have changed the
    // model/harness/workspace, or removed the config entirely.
    const config = this.deps.configurationService.get(chatroomId, role, slot?.workingDir);
    if (!config) {
      // The registry loads asynchronously on boot. A missing config while it is
      // still syncing is not a removal: keep the retry armed and wait.
      if (
        this.deps.configurationService.state?.(chatroomId, role, slot?.workingDir) === 'syncing'
      ) {
        console.log(
          `[NativeDelivery:uncovered-restart-config-syncing] chatroom=${chatroomId} role=${role} attempts=${pending.attempts}`
        );
        this.armRespawnStartRetry(key, pending);
        return;
      }
      this.cancelRespawnStart(key, 'config_removed');
      return;
    }
    const previous = pending.request;
    if (
      config.agentHarness !== previous.startInput.agentHarness ||
      config.model !== previous.startInput.model ||
      config.workingDir !== previous.workingDir
    ) {
      const startInput: EnsureAgentProcessInput = {
        ...previous.startInput,
        agentHarness: config.agentHarness as AgentHarness,
        model: config.model,
        workingDir: config.workingDir,
      };
      pending.request = {
        ...previous,
        workingDir: config.workingDir,
        startInput,
      };
      console.log(
        `[NativeDelivery:uncovered-restart-config-changed] chatroom=${chatroomId} role=${role} harness=${config.agentHarness} model=${config.model} workingDir=${config.workingDir}`
      );
    }
    const { workingDir, startInput } = pending.request;

    const outcome = await this.deps.runSerializedForAgent(
      { chatroomId, role, workingDir },
      { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
      async (ops, context): Promise<RespawnStartOutcome> => {
        // Re-check under the serialized section: the intent may have changed while queued.
        if (this.respawnStartRetries.get(key)?.restartId !== restartId) {
          return { kind: 'skipped', reason: 'superseded' };
        }
        if (this.deps.agentMgr.isStopRequested(chatroomId, role)) {
          return { kind: 'skipped', reason: 'stop_requested' };
        }
        const current = this.deps.agentMgr.getSlot(chatroomId, role);
        if (current && isSlotRunning(current.state)) {
          return { kind: 'skipped', reason: 'agent_already_running' };
        }
        return this.attemptRespawnStart(ops, startInput, context.signal);
      }
    );

    if (outcome.kind === 'skipped') {
      this.cancelRespawnStart(key, outcome.reason);
      return;
    }
    const current = this.respawnStartRetries.get(key);
    if (current?.restartId !== restartId) return;
    if (outcome.kind === 'started') {
      this.cancelRespawnStart(key, 'started');
      return;
    }
    current.attempts += 1;
    console.error(
      `[NativeDelivery:uncovered-restart-failed] chatroom=${chatroomId} role=${role} attempt=${current.attempts} error=${outcome.error}`
    );
    this.armRespawnStartRetry(key, current);
  }

  /** Stops a pending respawn retry and logs why. A no-op when nothing is pending. */
  private cancelRespawnStart(key: string, reason: string): void {
    const pending = this.respawnStartRetries.get(key);
    if (!pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = undefined;
    this.respawnStartRetries.delete(key);
    if (reason === 'started') return;
    console.log(
      `[NativeDelivery:uncovered-restart-cancelled] chatroom=${pending.request.chatroomId} role=${pending.request.role} attempts=${pending.attempts} reason=${reason}`
    );
  }

  /** Re-validates the nudge target under the delivery mutex. Returns the reason to skip, or undefined. */
  private uncoveredNudgeSkipReason(
    event: AgentTurnEndedEvent,
    task: { taskId: string }
  ): UncoveredNudgeSkipReason | undefined {
    const { chatroomId, role } = event;
    const slot = this.deps.agentMgr.getSlot(chatroomId, role);
    const current = this.deps.taskInboxState.getForRole(chatroomId, role, task.taskId);
    return decideUncoveredNudgeSkipReason({
      slot,
      eventPid: event.pid,
      eventHarnessSessionId: event.slot.harnessSessionId,
      stopRequested: this.deps.agentMgr.isStopRequested(chatroomId, role),
      recoveryInProgress: this.recoveryGates.has(recoveryKey(chatroomId, role)),
      activeTaskId: this.deps.agentTaskState.get({ chatroomId, role })?.taskId,
      taskId: task.taskId,
      inboxStatus: current?.status,
    });
  }

  /** Park action: clear the active task, then let the normal delivery decision run. */
  private applyParkAction(event: AgentTurnEndedEvent): void {
    this.deps.agentTaskState.clear({ chatroomId: event.chatroomId, role: event.role });
    this.scheduleRoleDelivery(event.chatroomId, event.role);
  }

  private scheduleRoleDelivery(chatroomId: string, role: string): void {
    const manager = this;
    setTimeout(() => {
      void Effect.runPromise(
        Effect.gen(function* () {
          const delivered = yield* Effect.tryPromise({
            try: () => manager.requestReconcile({ chatroomId, role, source: 'turn-ended' }),
            catch: (cause) => new PostTurnDeliveryError({ cause }),
          }).pipe(Effect.result);
          if (delivered._tag === 'Failure') {
            console.warn(
              `[NativeDelivery] post-turn delivery failed for ${role}@${chatroomId}: ${errorMessage(delivered.failure.cause)}`
            );
          }
        })
      );
    }, 0);
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.turnFailureReleaseTimers.values()) {
      clearTimeout(entry.timer);
      this.deps.taskService.clearTurnFailureReleasePending(entry.key);
    }
    this.turnFailureReleaseTimers.clear();
    for (const pending of this.respawnStartRetries.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.timer = undefined;
    }
    this.respawnStartRetries.clear();
    for (const ladder of this.offlineRestartLadders.values()) {
      if (ladder.timer) clearTimeout(ladder.timer);
      ladder.timer = undefined;
      ladder.nextDelayMs = null;
    }
    this.offlineRestartLadders.clear();
    this.offlineLiveRoles.clear();
    for (const gate of this.recoveryGates.values()) {
      if (gate.retryTimer) clearTimeout(gate.retryTimer);
      gate.retryTimer = undefined;
      void settleInBackground(gate.drainPromise);
      const recoveryPromise = gate.recoveryPromise;
      if (recoveryPromise) void settleInBackground(recoveryPromise);
      gate.resolveCompletion();
    }
    this.recoveryGates.clear();
    this.unsubscribeAgentTurnEnded();
    this.unsubscribeAgentStarted();
    this.unsubscribeAgentSessionLost();
    this.unsubscribeAgentTurnProgress();
    this.unsubscribeAgentPresenceChanged();
    this.unsubscribeTaskService?.();
    this.unsubscribeTaskService = undefined;
    this.nativeTaskDeliveryQueue.stop();
  }

  async disposeAndDrain(): Promise<void> {
    this.dispose();
    await this.nativeTaskDeliveryQueue.stopAndDrain();
  }

  get agentTaskState(): AgentTaskStateService {
    return this.deps.agentTaskState;
  }

  async handleTaskServiceNotification(
    notification: TaskServiceNotification
  ): Promise<TaskServiceDeliveryConfirmation | void> {
    if (notification.kind === 'bootstrap') {
      await this.requestReconcileForTasks(notification.tasks, 'bootstrap');
      return;
    }
    if (notification.kind === 'periodic-reconcile') {
      if (
        !this.canReconcileRole(notification.task.chatroomId, notification.task.agentConfig.role)
      ) {
        return;
      }
      const hydrated = await this.hydrateAuthoritativeTask({
        chatroomId: notification.task.chatroomId,
        role: notification.task.agentConfig.role,
        taskId: notification.task.taskId,
        expectedTask: notification.task,
        staleReason: 'periodic_authoritative_task_missing',
      });
      if (!hydrated) return;
      await this.requestReconcile({
        chatroomId: notification.task.chatroomId,
        role: notification.task.agentConfig.role,
        source: 'periodic-reconcile',
      });
      return;
    }
    if (notification.kind === 'in-progress-recheck') {
      await this.recheckInProgressTask(notification.task);
      return;
    }
    if (notification.kind === 'handoff-committed') {
      return this.handleHandoffCommitted(notification.task);
    }
    if (notification.kind === 'feed-changed') {
      await this.handleTaskFeedChanged(notification);
      return;
    }
    if (notification.kind === 'task-removed') {
      await this.cancelRemovedTaskWork(
        notification.chatroomId,
        notification.role,
        notification.taskId
      );
    }
  }

  /**
   * Wakes one role after the placement-derived status feed changed its task
   * set. A task that left the deliverable states cancels its waiting
   * turn-failure release. The delivery guards dedup a duplicate feed emit:
   * `canDeliverTask` rejects a task already in delivery, and `decideNextDelivery`
   * rejects an active task.
   */
  private async handleTaskFeedChanged(notification: {
    readonly chatroomId: string;
    readonly role: string;
    readonly tasks: readonly AssignedTask[];
  }): Promise<void> {
    const { chatroomId, role } = notification;
    this.cancelResolvedTurnFailureReleases(chatroomId, role);
    const nextTask = selectNextDeliverableTask(notification.tasks, role);
    if (!nextTask) return;
    if (!this.canDeliverTask(chatroomId, role, nextTask.taskId)) return;
    // The feed row is a raw snapshot row and can lag the daemon's own local
    // claim or start. Validate the backend against the local row when present.
    const localTask = this.deps.taskInboxState.getForRole(chatroomId, role, nextTask.taskId);
    const hydrated = await this.hydrateAuthoritativeTask({
      chatroomId,
      role,
      taskId: nextTask.taskId,
      expectedTask: localTask ?? nextTask,
      staleReason: 'feed_authoritative_task_missing',
    });
    if (!hydrated) return;
    await this.requestReconcile({ chatroomId, role, source: 'feed-changed' });
  }

  /**
   * Stops the role's agent when the removed task is its active task. A new
   * task delivered in the same feed emit is not stopped: the active task id
   * must match the removed task id before stopping.
   */
  private async cancelRemovedTaskWork(
    chatroomId: string,
    role: string,
    taskId: string
  ): Promise<void> {
    this.cancelTurnFailureRelease({ chatroomId, role, taskId });
    const activeTask = this.deps.agentTaskState.get({ chatroomId, role });
    if (activeTask?.taskId !== taskId) return;

    this.deps.agentTaskState.clear({ chatroomId, role });
    const slot = this.deps.agentMgr.getSlot(chatroomId, role);
    if (!slot || slot.state === AGENT_SLOT_STATE.IDLE || slot.state === AGENT_SLOT_STATE.STOPPING)
      return;

    const stopped = await Effect.runPromise(
      Effect.tryPromise({
        try: () =>
          this.deps.runSerializedForAgent(
            { chatroomId, role },
            { timeoutMs: 120_000 },
            (ops, context) =>
              ops.stopAgent(
                {
                  chatroomId,
                  role,
                  reason: AgentStopReasonEnum['platform.task_cancelled'],
                  ...(slot.pid === undefined ? {} : { pid: slot.pid }),
                },
                context.signal
              )
          ),
        catch: (cause) => new TaskCancellationStopError({ cause }),
      }).pipe(Effect.result)
    );
    if (stopped._tag === 'Failure') {
      console.warn(
        `[AgentWorkManager] task cancellation stop failed for ${role}@${chatroomId} task=${taskId}: ${errorMessage(stopped.failure.cause)}`
      );
    }
  }

  /** Cancels a waiting provider-failure release when its task is no longer in progress. */
  private cancelResolvedTurnFailureReleases(chatroomId: string, role: string): void {
    const prefix = turnFailureReleasePrefix(chatroomId, role);
    for (const [keyStr, entry] of [...this.turnFailureReleaseTimers]) {
      if (!keyStr.startsWith(prefix)) continue;
      const current = this.deps.taskInboxState.getForRole(
        entry.key.chatroomId,
        entry.key.role,
        entry.key.taskId
      );
      if (current?.status === 'in_progress') continue;
      this.cancelTurnFailureRelease(entry.key);
    }
  }

  /**
   * Local wake path after a committed handoff. Reuses the inbox event guards:
   * task status, role active, agent task state, authoritative task revision,
   * then requests the same serialized reconcile and delivery mutex. It never
   * acknowledges a Convex inbox event or clears a delivery failure.
   */
  private async handleHandoffCommitted(
    task: AssignedTask
  ): Promise<TaskServiceDeliveryConfirmation> {
    const chatroomId = task.chatroomId;
    const role = task.agentConfig.role;
    const taskId = task.taskId;
    if (!isDeliverableTaskStatus(task.status)) {
      return { skipReason: 'task_not_deliverable' };
    }
    const currentTask = this.deps.taskInboxState.getForRole(chatroomId, role, taskId);
    if (!currentTask) return { skipReason: 'task_not_in_inbox' };
    if (!isDeliverableTaskStatus(currentTask.status)) {
      return { skipReason: 'task_not_deliverable' };
    }
    if (!this.canReconcileRole(chatroomId, role)) return { skipReason: 'role_not_active' };
    if (this.isDeliveringTask(chatroomId, role, taskId)) {
      return { skipReason: 'already_delivering' };
    }
    const hydrated = await this.hydrateAuthoritativeTask({
      chatroomId,
      role,
      taskId,
      expectedTask: currentTask,
      staleReason: 'handoff_authoritative_task_missing',
    });
    if (!hydrated) return { skipReason: 'authoritative_task_missing' };
    const deliveredTaskIds = await this.requestReconcile({
      chatroomId,
      role,
      source: 'handoff',
    });
    if (!deliveredTaskIds.includes(taskId)) {
      return { deliveredTaskIds, skipReason: 'not_delivered' };
    }
    return { deliveredTaskIds };
  }

  /**
   * Confirms the task still exists with the expected inbox revision. A missing
   * authoritative task forgets the stale local entry and records the reason. A
   * stale revision keeps the local entry and returns false without a log line.
   */
  private async hydrateAuthoritativeTask(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    expectedTask: { status?: unknown; updatedAt?: unknown } | undefined;
    staleReason: StaleTaskReason;
  }): Promise<boolean> {
    const taskLookup = {
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
    };
    const expectedRevision = toExpectedRevision(args.expectedTask);
    const lookup = await this.deliveryTaskService.loadAssignedTaskForAction({
      ...taskLookup,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
    if (lookup.kind === 'found') return true;
    if (lookup.kind === 'missing') {
      this.deliveryTaskService.forgetStaleTask(taskLookup);
      console.warn(
        `[NativeDelivery:stale-task] chatroom=${taskLookup.chatroomId} role=${taskLookup.role} task=${taskLookup.taskId} reason=${args.staleReason}`
      );
    }
    return false;
  }

  async requestReconcile(params: {
    chatroomId: string;
    role: string;
    source: AgentWorkPass;
    agentConfigOverride?: AgentConfigEntry;
    onTaskDelivered?: AgentTaskDeliveredHandler;
  }): Promise<readonly string[]> {
    if (this.disposed || !this.canReconcileRole(params.chatroomId, params.role)) return [];
    const key = `${params.chatroomId}:${params.role.toLowerCase()}`;
    const existing = this.reconcileStates.get(key);
    if (existing) {
      existing.pendingSource = params.source;
      // A queued restart pass keeps its authoritative config for the next loop.
      existing.pendingAgentConfigOverride =
        params.agentConfigOverride ?? existing.pendingAgentConfigOverride;
      return existing.promise;
    }

    const state: {
      pendingSource: AgentWorkPass | undefined;
      pendingAgentConfigOverride: AgentConfigEntry | undefined;
      promise: Promise<readonly string[]>;
    } = {
      pendingSource: undefined,
      // The creating request owns the first pass, so its override starts here.
      // A queued restart replaces it for the pass after that; a queued pass
      // without an override leaves it empty and keeps the registry.
      pendingAgentConfigOverride: params.agentConfigOverride,
      promise: Promise.resolve([]),
    };
    // fallow-ignore-next-line complexity
    state.promise = (async () => {
      const delivered: string[] = [];
      try {
        do {
          if (this.disposed || !this.canReconcileRole(params.chatroomId, params.role)) {
            return delivered;
          }
          const source = state.pendingSource ?? params.source;
          const agentConfigOverride = state.pendingAgentConfigOverride;
          state.pendingSource = undefined;
          state.pendingAgentConfigOverride = undefined;
          await this.waitForRoleRecovery(params.chatroomId, params.role);
          if (this.disposed || !this.canReconcileRole(params.chatroomId, params.role)) {
            return delivered;
          }
          const generation = captureDeliveryGeneration(params.chatroomId, params.role);
          const isCurrent = () =>
            this.canReconcileRole(params.chatroomId, params.role) &&
            !this.recoveryGates.has(key) &&
            isDeliveryGenerationCurrent(generation);
          const tasks = this.deps.taskInboxState.listForRole(params.chatroomId, params.role);
          delivered.push(
            ...(await this.reconcileRole(
              source,
              tasks,
              params.onTaskDelivered,
              isCurrent,
              agentConfigOverride
            ))
          );
        } while (state.pendingSource !== undefined);
      } finally {
        if (this.reconcileStates.get(key) === state) this.reconcileStates.delete(key);
      }
      return delivered;
    })();
    this.reconcileStates.set(key, state);
    return state.promise;
  }

  // fallow-ignore-next-line unused-class-member
  async reconcileAfterAgentRestart(args: {
    chatroomId: string;
    role: string;
    /** Config from the restart request. It is authoritative for this pass. */
    agentConfigOverride?: AgentConfigEntry;
  }): Promise<string[]> {
    const delivered: string[] = [];
    await this.requestReconcile({
      chatroomId: args.chatroomId,
      role: args.role,
      source: 'restart-completed',
      ...(args.agentConfigOverride ? { agentConfigOverride: args.agentConfigOverride } : {}),
      onTaskDelivered: ({ taskId }) => {
        delivered.push(taskId);
      },
    });
    return delivered;
  }

  private async requestReconcileForTasks(
    tasks: readonly AssignedTask[],
    source: AgentWorkPass
  ): Promise<void> {
    const roles = new Set(
      tasks.map((snapshot) => `${snapshot.chatroomId}:${snapshot.agentConfig.role.toLowerCase()}`)
    );
    await Promise.all(
      [...roles].map((key) => {
        const separator = key.indexOf(':');
        return this.requestReconcile({
          chatroomId: key.slice(0, separator),
          role: key.slice(separator + 1),
          source,
        });
      })
    );
  }

  private async reconcileRole(
    pass: AgentWorkPass,
    tasks: readonly AssignedTask[],
    onTaskDelivered?: AgentTaskDeliveredHandler,
    isCurrent: () => boolean = () => true,
    agentConfigOverride?: AgentConfigEntry
  ): Promise<readonly string[]> {
    if (tasks.length === 0) return [];
    return processTasksUpdate(
      this.deliveryTaskService,
      this.deps.configurationService,
      pass,
      ({ chatroomId, role, taskId }) =>
        this.deps.agentTaskState.get({ chatroomId, role })?.taskId === taskId,
      {
        tasks,
        isCurrent,
        ...(agentConfigOverride ? { agentConfigOverride } : {}),
        onTaskDeliveryStarted: (args) => this.recordTaskDeliveryStarted(args),
        onTaskDeliveryFailed: (args) => this.recordTaskDeliveryFailed(args),
        onTaskDelivered: (args) => {
          this.recordTaskDelivered(args);
          onTaskDelivered?.(args);
        },
      },
      this.deps.acquireNativeDeliverySlot
    );
  }

  recordTaskDeliveryStarted(args: TaskDeliveryLifecycleArgs): void {
    this.deps.agentTaskState.start(args);
  }

  recordTaskDeliveryFailed(args: { chatroomId: string; role: string; taskId: string }): void {
    const key = { chatroomId: args.chatroomId, role: args.role };
    if (this.deps.agentTaskState.get(key)?.taskId === args.taskId) {
      this.deps.agentTaskState.clear(key);
    }
  }

  recordTaskDelivered(args: { chatroomId: string; role: string; taskId: string }): void {
    this.deps.agentTaskState.start(args);
  }
}
