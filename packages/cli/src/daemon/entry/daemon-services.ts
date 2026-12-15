/**
 * Daemon-specific Effect services — wraps DaemonDeps fields that have
 * no existing infrastructure/services/ counterpart.
 *
 * Existing services (do NOT redefine here):
 *   BackendService, ProcessService, ClockService, FsService, SessionService
 *   → infrastructure/services/
 */

import { Context, Effect, Layer, Ref, Semaphore } from 'effect';

import { enqueueAgentLifecycleFact } from './agent-lifecycle-outbox-runtime.js';
import type { MachineStateOps, SpawningOps } from './daemon-deps.js';
import type { ConvexClient, SessionId } from './daemon-types.js';
import type { DaemonEventBus } from './events/event-bus.js';
import type { BackendOps, FsOps } from '../../infrastructure/deps/index.js';
import type { AgentStateReadOptions } from '../../infrastructure/machine/daemon-state.js';
import type { AgentHarness, MachineConfig } from '../../infrastructure/machine/types.js';
import type { TryConsumeResult } from '../../infrastructure/services/harness-spawning/index.js';
import type { AgentLifecycleFact } from '../domain/entities/agent-lifecycle-fact.js';
import type {
  AcceptedDeliveryObservation,
  RemoteAgentService,
} from '../infrastructure/local/harness/services/remote-agent-service.js';
import type {
  AgentLifecycleOutboxRegistry,
  AgentLifecycleOutboxResult,
} from '../infrastructure/outbox/agent-lifecycle-outbox.js';
import type {
  AgentProcessManager,
  AgentProcessSlotView,
  AgentSessionLostHandler,
  AgentStartedHandler,
  AgentTurnEndedHandler,
  AgentTurnProgressHandler,
  EnsureRunningOpts,
  HandleExitOpts,
  OperationResult,
  StopOpts,
} from '../services/agent-process-service/index.js';
import type { AgentConfigRegistry } from '../services/chatroom-workspace-configuration-service/index.js';
import type {
  AgentProcessManagerService,
  TaskDeliverySnapshotStore,
  TaskService,
} from '../services/service-interfaces.js';
import type { WorkspaceService } from '../services/workspace-service/index.js';

export type { TaskService } from '../services/service-interfaces.js';

export interface AgentLifecycleOutboxServiceShape {
  enqueue: (fact: AgentLifecycleFact) => Effect.Effect<AgentLifecycleOutboxResult>;
  stopAll: () => Effect.Effect<void>;
}
type DaemonLifecycleOutboxPort = {
  enqueue: (fact: AgentLifecycleFact) => Promise<AgentLifecycleOutboxResult>;
};
export class AgentLifecycleOutboxService extends Context.Service<
  AgentLifecycleOutboxService,
  AgentLifecycleOutboxServiceShape
>()('AgentLifecycleOutboxService') {}
export const AgentLifecycleOutboxServiceLive = (
  registry: AgentLifecycleOutboxRegistry,
  machineId: string
): Layer.Layer<AgentLifecycleOutboxService> =>
  Layer.succeed(AgentLifecycleOutboxService, {
    enqueue: (fact) => Effect.promise(() => enqueueAgentLifecycleFact(registry, machineId, fact)),
    stopAll: () => Effect.promise(() => registry.stopAll()),
  });

// ─── DaemonMachineService ───────────────────────────────────────────────────

/** Effect service wrapping MachineStateOps (PID persistence, event cursor). */
export interface DaemonMachineServiceShape {
  clearAgentPid: (
    machineId: string,
    chatroomId: string,
    role: string,
    workingDir?: string
  ) => Effect.Effect<void>;
  persistAgentPid: (
    machineId: string,
    chatroomId: string,
    role: string,
    pid: number,
    harness: AgentHarness,
    workingDir?: string
  ) => Effect.Effect<void>;
  listAgentEntries: (
    machineId: string,
    options?: AgentStateReadOptions
  ) => Effect.Effect<
    {
      chatroomId: string;
      role: string;
      entry: { pid: number; harness: AgentHarness; workingDir?: string };
    }[],
    Error
  >;
  persistEventCursor: (machineId: string, lastSeenEventId: string) => Effect.Effect<void>;
  loadEventCursor: (machineId: string) => Effect.Effect<string | null>;
}

// fallow-ignore-next-line unused-export
export class DaemonMachineService extends Context.Service<
  DaemonMachineService,
  DaemonMachineServiceShape
>()('DaemonMachineService') {}

export const DaemonMachineServiceLive = (ops: MachineStateOps): Layer.Layer<DaemonMachineService> =>
  Layer.succeed(DaemonMachineService, {
    clearAgentPid: (machineId, chatroomId, role, workingDir) =>
      Effect.promise(() =>
        workingDir === undefined
          ? ops.clearAgentPid(machineId, chatroomId, role)
          : ops.clearAgentPid(machineId, chatroomId, role, workingDir)
      ),
    persistAgentPid: (machineId, chatroomId, role, pid, harness, workingDir) =>
      Effect.promise(() =>
        ops.persistAgentPid(machineId, chatroomId, role, pid, harness, workingDir)
      ),
    listAgentEntries: (machineId, options) =>
      // Strict reads must surface as a typed failure, never an empty list.
      options?.failureMode === 'strict'
        ? Effect.tryPromise({
            try: () => ops.listAgentEntries(machineId, options),
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
          })
        : Effect.promise(() =>
            options === undefined
              ? ops.listAgentEntries(machineId)
              : ops.listAgentEntries(machineId, options)
          ),
    persistEventCursor: (machineId, lastSeenEventId) =>
      Effect.promise(() => ops.persistEventCursor(machineId, lastSeenEventId)),
    loadEventCursor: (machineId) => Effect.promise(() => ops.loadEventCursor(machineId)),
  });

// ─── DaemonSpawningService ──────────────────────────────────────────────────

/** Effect service wrapping SpawningOps (rate-limiting). */
export interface DaemonSpawningServiceShape {
  /** Synchronous — returns the decision immediately without suspending. */
  shouldAllowSpawn: (chatroomId: string, reason: string) => TryConsumeResult;
}

// fallow-ignore-next-line unused-export
export class DaemonSpawningService extends Context.Service<
  DaemonSpawningService,
  DaemonSpawningServiceShape
>()('DaemonSpawningService') {}

export const DaemonSpawningServiceLive = (ops: SpawningOps): Layer.Layer<DaemonSpawningService> =>
  Layer.succeed(DaemonSpawningService, {
    shouldAllowSpawn: (chatroomId, reason) => ops.shouldAllowSpawn(chatroomId, reason),
  });

// ─── DaemonAgentProcessManagerService ───────────────────────────────────────

/** Effect service wrapping AgentProcessManager — precise types from the class. */
export interface DaemonAgentProcessManagerServiceShape {
  ensureRunning: (opts: EnsureRunningOpts) => Effect.Effect<OperationResult>;
  stop: (opts: StopOpts) => Effect.Effect<{ success: boolean }>;
  handleExit: (opts: HandleExitOpts) => Effect.Effect<void>;
  /** Synchronous slot lookup — returns undefined when the slot has no entry. */
  getSlot: (
    chatroomId: string,
    role: string,
    workingDir?: string
  ) => AgentProcessSlotView | undefined;
  /** Whether a spawned pid is still a live OS process. Slot state can lag a dead process. */
  isProcessPidAlive: (pid: number) => boolean;
  isStopRequested: (chatroomId: string, role: string) => boolean;
  listActive: () => { chatroomId: string; role: string; slot: AgentProcessSlotView }[];
  clearStuckStoppingSlot: (
    chatroomId: string,
    role: string,
    options?: { clearStopIntent?: boolean; workingDir?: string | undefined }
  ) => Effect.Effect<boolean>;
  /** Waits until any in-progress agent turn ends and the manager becomes idle. */
  whenTurnEndsIdle: () => Effect.Effect<void>;
  resumeTurnForSlot: (args: {
    chatroomId: string;
    role: string;
    prompt: string;
    workingDir?: string | undefined;
    onAcceptedDelivery?: ((observation: AcceptedDeliveryObservation) => void) | undefined;
  }) => Effect.Effect<void>;
  subscribeAgentTurnEnded: (handler: AgentTurnEndedHandler) => () => void;
  subscribeAgentStarted: (handler: AgentStartedHandler) => () => void;
  subscribeAgentSessionLost: (handler: AgentSessionLostHandler) => () => void;
  subscribeAgentTurnProgress: (handler: AgentTurnProgressHandler) => () => void;
  /** Starts the periodic reap of agents whose process died without onExit. Idempotent. */
  startLivenessSweep: () => void;
  /** Stops the periodic reap. Idempotent. Owned by the daemon runtime, not the manager's own stop. */
  stopLivenessSweep: () => void;
}

export class DaemonAgentProcessManagerService extends Context.Service<
  DaemonAgentProcessManagerService,
  DaemonAgentProcessManagerServiceShape
>()('DaemonAgentProcessManagerService') {}

export const DaemonAgentProcessManagerServiceLive = (
  mgr: AgentProcessManager,
  processManagerService: AgentProcessManagerService
): Layer.Layer<DaemonAgentProcessManagerService> =>
  Layer.succeed(DaemonAgentProcessManagerService, {
    ensureRunning: (opts) => Effect.promise(() => mgr.ensureRunning(opts)),
    stop: (opts) => Effect.promise(() => mgr.stop(opts)),
    handleExit: (opts) => Effect.promise(() => mgr.handleExit(opts)),
    getSlot: (chatroomId, role, workingDir) =>
      workingDir === undefined
        ? mgr.getSlot(chatroomId, role)
        : mgr.getSlot(chatroomId, role, workingDir),
    isProcessPidAlive: (pid) => mgr.isProcessPidAlive(pid),
    isStopRequested: (chatroomId, role) => mgr.isStopRequested(chatroomId, role),
    listActive: () => mgr.listActive(),
    clearStuckStoppingSlot: (chatroomId, role, options) =>
      Effect.promise(() => mgr.clearStuckStoppingSlot(chatroomId, role, options)),
    whenTurnEndsIdle: () => Effect.promise(() => mgr.whenTurnEndsIdle()),
    resumeTurnForSlot: (args) => Effect.promise(() => mgr.resumeTurnForSlot(args)),
    subscribeAgentTurnEnded: (handler) => processManagerService.subscribeAgentTurnEnded(handler),
    subscribeAgentStarted: (handler) => processManagerService.subscribeAgentStarted(handler),
    subscribeAgentSessionLost: (handler) =>
      processManagerService.subscribeAgentSessionLost(handler),
    subscribeAgentTurnProgress: (handler) =>
      processManagerService.subscribeAgentTurnProgress(handler),
    startLivenessSweep: () => mgr.startLivenessSweep(),
    stopLivenessSweep: () => mgr.stopLivenessSweep(),
  });

/**
 * Transitional Effect boundary for the queue-backed process manager service.
 * Existing callers continue using DaemonAgentProcessManagerService until they
 * are migrated to this interface.
 */
export class DaemonAgentProcessManagerCommandService extends Context.Service<
  DaemonAgentProcessManagerCommandService,
  AgentProcessManagerService
>()('DaemonAgentProcessManagerCommandService') {}

export const DaemonAgentProcessManagerCommandServiceLive = (
  service: AgentProcessManagerService
): Layer.Layer<DaemonAgentProcessManagerCommandService> =>
  Layer.succeed(DaemonAgentProcessManagerCommandService, service);

// ─── DaemonSessionService ────────────────────────────────────────────────────

/**
 * Effect service carrying daemon identity fields.
 *
 * Mutable state (lastPushedModels, etc.) is migrating to
 * DaemonMutableStateService (E5). Fields remain on this shape until E5-final.
 */
export interface DaemonSessionServiceShape {
  // ─── Identity ─────────────────────────────────────────────────────
  sessionId: SessionId;
  machineId: string;
  convexUrl: string;
  client: ConvexClient;
  config: MachineConfig | null;
  /** Constructed once by the daemon composition root. */
  taskService: TaskService;
  /** Shared in-memory delivery snapshots staged by the CLI gateway. */
  snapshots?: TaskDeliverySnapshotStore | undefined;
  /** Daemon-local agent config read model fed by the agent config inbox. */
  agentConfigRegistry: AgentConfigRegistry;
  /** Sole owner of per-directory monitoring and workspace state sync. */
  workspaceService: WorkspaceService;
  /** Durable daemon-to-Convex lifecycle/status outbox. */
  lifecycleOutbox?: DaemonLifecycleOutboxPort | undefined;

  // ─── Flat deps (no ctx.deps.xxx indirection) ──────────────────────
  /** Direct access to backend ops — same as ctx.deps.backend but without the .deps. layer. */
  backend: BackendOps;
  /** Direct access to filesystem ops — same as ctx.deps.fs but without the .deps. layer. */
  fs: FsOps;

  // ─── Shared data ──────────────────────────────────────────────────
  agentServices: Map<string, RemoteAgentService>;
  events: DaemonEventBus;
  logger?: Pick<Console, 'log' | 'warn'> | undefined;
  /** Context captured for imperative callbacks that outlive their starter effect. */
  effectContext?: Context.Context<DaemonSessionService> | undefined;

  // ─── Mutable state (shared reference semantics) ───────────────────
  /** Last models snapshot pushed per harness name. null = never pushed. */
  lastPushedModels: Record<string, string[]> | null;
  /** Fingerprint of harness list+versions last successfully pushed. */
  lastPushedHarnessFingerprint: string | null;

  /** Persists structured chatroom events to daemon-local SQLite. */
  logEvent: (event: Record<string, unknown>) => Promise<void>;
}

export class DaemonSessionService extends Context.Service<
  DaemonSessionService,
  DaemonSessionServiceShape
>()('DaemonSessionService') {}

// ─── DaemonMutableStateService (E5 — Ref for mutable state) ──────────────────

/**
 * Ref.Ref-backed mutable state previously held as shared references on
 * DaemonSessionService. Migrating consumers incrementally (E5-2+).
 */
export interface DaemonMutableStateServiceShape {
  lastPushedModels: Ref.Ref<Record<string, string[]> | null>;
  lastPushedHarnessFingerprint: Ref.Ref<string | null>;
  /**
   * Single-permit lock held for one complete model-discovery cycle:
   * catalog fetch → discovery → commit(s). Two cycles must not read sources at
   * the same time, or a slower older cycle could publish over a newer one.
   * Harnesses still discover concurrently *inside* a cycle.
   *
   * Acquisition order is always this cycle lock first, then `modelsPushLock`.
   * Nothing outside these cycles acquires `modelsPushLock`, so the order is
   * never inverted, and no per-harness commit reacquires the cycle lock.
   */
  modelsRefreshLock: Semaphore.Semaphore;
  /**
   * Single-permit lock held for every read → merge → push → commit of the
   * model snapshot. The backend replaces the whole availableModels map on each
   * push, so two pushes built from the same snapshot would drop each other's
   * harness updates.
   */
  modelsPushLock: Semaphore.Semaphore;
}

export class DaemonMutableStateService extends Context.Service<
  DaemonMutableStateService,
  DaemonMutableStateServiceShape
>()('DaemonMutableStateService') {}

/**
 * Build DaemonMutableStateService layer from initial values.
 *
 * The state is created once, here, not on each layer build: every program
 * provided with the returned layer (background model discovery and the daemon
 * runtime that handles manual refresh) shares the same Refs and lock.
 */
export function DaemonMutableStateServiceLive(init: {
  lastPushedModels: Record<string, string[]> | null;
  lastPushedHarnessFingerprint: string | null;
}): Layer.Layer<DaemonMutableStateService> {
  return Layer.succeed(DaemonMutableStateService, {
    lastPushedModels: Ref.makeUnsafe(init.lastPushedModels),
    lastPushedHarnessFingerprint: Ref.makeUnsafe(init.lastPushedHarnessFingerprint),
    modelsRefreshLock: Semaphore.makeUnsafe(1),
    modelsPushLock: Semaphore.makeUnsafe(1),
  });
}
