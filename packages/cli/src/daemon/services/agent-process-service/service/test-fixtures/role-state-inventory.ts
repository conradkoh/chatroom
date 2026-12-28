// fallow-ignore-file unused-file
/**
 * Role-scoped daemon state inventory.
 *
 * Every state declaration in an owned service file is classified here: either
 * the reset method that returns it to the clean baseline on an explicit stop,
 * or a `survives` reason. `role-state-inventory.spec.ts` scans the owned files
 * and fails when a declaration is not classified.
 */

export type RoleStateService =
  | 'TaskService'
  | 'AgentWorkManager'
  | 'AgentProcessManager'
  | 'RoleDeliveryState'
  | 'TaskHandoffRepository'
  | 'TaskStateRepository'
  | 'MachineActionStream';

export type RoleStateReset =
  'clearRoleDeliveryState' | 'resetRole' | 'apm.reset' | 'resetDeliveryState' | 'survives';

/** Owned service files, relative to the repository root, keyed by responsibility. */
export const OWNED_STATE_FILES = {
  taskService: 'packages/cli/src/daemon/services/task-service/service/task-service.ts',
  perTaskIntervalWatcher:
    'packages/cli/src/daemon/services/task-service/service/watchers/per-task-interval-watcher.ts',
  nativeTaskDeliveryQueue:
    'packages/cli/src/daemon/services/task-service/service/native-task-delivery-queue.ts',
  roleDeliveryState:
    'packages/cli/src/daemon/services/task-service/service/native-delivery/role-delivery-state.ts',
  inMemoryTaskDeliverySnapshots:
    'packages/cli/src/daemon/services/task-service/infrastructure/repository/in-memory-task-delivery-snapshot-store.ts',
  taskStateRepository: 'packages/cli/src/daemon/infrastructure/inbox/task-state-repository.ts',
  agentWorkManager:
    'packages/cli/src/daemon/services/agent-process-service/service/agent-work-manager.ts',
  agentProcessManagerService:
    'packages/cli/src/daemon/services/agent-process-service/service/agent-process-manager-service.ts',
  agentSlotRegistry:
    'packages/cli/src/daemon/services/agent-process-service/infrastructure/agent-slot-registry.ts',
  agentProcessExit:
    'packages/cli/src/daemon/services/agent-process-service/infrastructure/agent-process-exit.ts',
  agentProcessStop:
    'packages/cli/src/daemon/services/agent-process-service/infrastructure/agent-process-stop.ts',
  taskHandoffRepository:
    'packages/cli/src/daemon/services/task-service/infrastructure/repository/task-handoff/task-handoff-repository.ts',
  machineActionStream:
    'packages/cli/src/daemon/action-stream/domain/usecase/sync-machine-action-stream.ts',
} as const;

export type OwnedStateFile = (typeof OWNED_STATE_FILES)[keyof typeof OWNED_STATE_FILES];

/** Every owned service file, in inventory order. */
export const OWNED_STATE_FILE_LIST: readonly OwnedStateFile[] = Object.values(OWNED_STATE_FILES);

interface RoleStateEntryBase {
  readonly service: RoleStateService;
  readonly file: OwnedStateFile;
  readonly holder: string;
}

/** A `survives` entry must state why it survives; a reset entry may add a note. */
export type RoleStateEntry =
  | (RoleStateEntryBase & { readonly reset: 'survives'; readonly reason: string })
  | (RoleStateEntryBase & {
      readonly reset: Exclude<RoleStateReset, 'survives'>;
      readonly reason?: string;
    });

// ─── State declaration scanner ────────────────────────────────────────────────

const STATE_DECLARATION_PATTERNS: readonly RegExp[] = [
  // `const x = new Map(...)`, `private readonly x = new Set(...)`, `x = Ref.make(...)`
  /([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:new\s+(?:Map|Set)\b|Ref\.make\b)/g,
  // `let x: ReturnType<typeof setTimeout> | undefined`
  /\b(?:let|const)\s+([A-Za-z_$][\w$]*)\s*:\s*ReturnType<typeof\s+set(?:Timeout|Interval)>/g,
  // `private x: ReturnType<typeof setInterval> | null = null`
  /(?:private|public|protected|readonly)\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*:\s*ReturnType<typeof\s+set(?:Timeout|Interval)>/g,
  // `const x = setInterval(...)`, `const x = setTimeout(...)`
  /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*set(?:Timeout|Interval)\(/g,
];

/** Holder identifiers of every state declaration matched in one source file. */
export function findStateDeclarationHolders(source: string): string[] {
  const holders = new Set<string>();
  for (const pattern of STATE_DECLARATION_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) holders.add(match[1]);
    }
  }
  return [...holders].sort();
}

/** Declarations in the provided sources that no inventory entry classifies. */
export function findUnclassifiedStateDeclarations(
  sources: Readonly<Record<string, string>>
): { file: string; holder: string }[] {
  const classified = new Set(
    ROLE_STATE_INVENTORY.map((entry) => `${entry.file}\u0000${entry.holder}`)
  );
  const unclassified: { file: string; holder: string }[] = [];
  for (const [file, source] of Object.entries(sources)) {
    for (const holder of findStateDeclarationHolders(source)) {
      if (!classified.has(`${file}\u0000${holder}`)) unclassified.push({ file, holder });
    }
  }
  return unclassified;
}

const TASK_SERVICE = OWNED_STATE_FILES.taskService;
const PER_TASK_INTERVAL_WATCHER = OWNED_STATE_FILES.perTaskIntervalWatcher;
const DELIVERY_QUEUE = OWNED_STATE_FILES.nativeTaskDeliveryQueue;
const ROLE_DELIVERY_STATE = OWNED_STATE_FILES.roleDeliveryState;
const IN_MEMORY_SNAPSHOTS = OWNED_STATE_FILES.inMemoryTaskDeliverySnapshots;
const TASK_STATE_REPOSITORY = OWNED_STATE_FILES.taskStateRepository;
const WORK_MANAGER = OWNED_STATE_FILES.agentWorkManager;
const PROCESS_MANAGER_SERVICE = OWNED_STATE_FILES.agentProcessManagerService;
const SLOT_REGISTRY = OWNED_STATE_FILES.agentSlotRegistry;
const PROCESS_EXIT = OWNED_STATE_FILES.agentProcessExit;
const PROCESS_STOP = OWNED_STATE_FILES.agentProcessStop;
const HANDOFF_REPOSITORY = OWNED_STATE_FILES.taskHandoffRepository;
const MACHINE_ACTION_STREAM = OWNED_STATE_FILES.machineActionStream;

const LOCAL_TEMPORARY = 'local temporary within one call';
const REGISTERED_LISTENERS = 'daemon-scoped listener set, not role-scoped';
const LOCAL_TIMER_HANDLE = 'local timer handle owned by its enclosing holder';

export const ROLE_STATE_INVENTORY: readonly RoleStateEntry[] = [
  // ─── TaskService ──────────────────────────────────────────────────────────
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'retryWarnings',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'warningProbed',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'pendingTurnFailureReleases',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'workEvidence',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'feedGroups',
    reset: 'clearRoleDeliveryState',
    reason: 'clearRole deletes the role feed group snapshot marker',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'pendingTaskReconciliationWatcher',
    reset: 'clearRoleDeliveryState',
    reason: 'clearRole stops every role timer',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'inProgressTaskReconciliationWatcher',
    reset: 'clearRoleDeliveryState',
    reason: 'clearRole stops every role timer',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'snapshots',
    reset: 'clearRoleDeliveryState',
    reason: 'evictRole removes the role snapshots',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'listeners',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'bootstrapRecoveryTimer',
    reset: 'survives',
    reason: 'daemon-scoped boot recovery timer, not role-scoped',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'projectionReconcileTimer',
    reset: 'survives',
    reason: 'daemon-scoped projection reconcile timer, cleared on stop, not role-scoped',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'periodicMirrorReconcileTimer',
    reset: 'survives',
    reason: 'daemon-scoped task mirror reconcile interval, cleared on stop, not role-scoped',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'streamResetReconcileTimer',
    reset: 'survives',
    reason: 'daemon-scoped stream reset reconcile timer, cleared on stop, not role-scoped',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'previousByKey',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'nextByKey',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'snapshotKeys',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'trackedKeys',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'previousTasks',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'groups',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'changedGroups',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'roles',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'latestHandoffs',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'localStatusByTaskId',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'snapshotStatusByTaskId',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'syncFailureTasks',
    reset: 'survives',
    reason:
      'daemon-scoped tracked sync failures, cleared on convergence and on stop, not role-scoped',
  },
  {
    service: 'TaskService',
    file: PER_TASK_INTERVAL_WATCHER,
    holder: 'timers',
    reset: 'clearRoleDeliveryState',
    reason: 'clearRole stops every role timer',
  },
  {
    service: 'TaskService',
    file: PER_TASK_INTERVAL_WATCHER,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'TaskService',
    file: IN_MEMORY_SNAPSHOTS,
    holder: 'entries',
    reset: 'clearRoleDeliveryState',
    reason: 'evictRole removes the role snapshots',
  },

  // ─── AgentWorkManager ─────────────────────────────────────────────────────
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'reconcileStates',
    reset: 'resetRole',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'recoveryGates',
    reset: 'resetRole',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'respawnStartRetries',
    reset: 'resetRole',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'turnFailureReleaseTimers',
    reset: 'resetRole',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'offlineLiveRoles',
    reset: 'resetRole',
    reason: 'explicit reset clears the session live-role tracking',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'offlineRestartLadders',
    reset: 'resetRole',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'slotsByKey',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'nativeTaskDeliveryQueue',
    reset: 'resetRole',
    reason: 'invalidateRole drains the role tail and clears its epoch',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'agentTaskState',
    reset: 'resetRole',
    reason: 'clears the role entry',
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'roles',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentWorkManager',
    file: WORK_MANAGER,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'AgentWorkManager',
    file: DELIVERY_QUEUE,
    holder: 'tails',
    reset: 'resetRole',
    reason: 'invalidateRole drains and clears the role tail',
  },
  {
    service: 'AgentWorkManager',
    file: DELIVERY_QUEUE,
    holder: 'epochs',
    reset: 'resetRole',
    reason: 'invalidateRole bumps and clears the idle role epoch',
  },
  {
    service: 'AgentWorkManager',
    file: DELIVERY_QUEUE,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },

  // ─── RoleDeliveryState ────────────────────────────────────────────────────
  {
    service: 'RoleDeliveryState',
    file: ROLE_DELIVERY_STATE,
    holder: 'generation',
    reset: 'resetDeliveryState',
  },
  {
    service: 'RoleDeliveryState',
    file: ROLE_DELIVERY_STATE,
    holder: 'inFlight',
    reset: 'resetDeliveryState',
  },

  // ─── AgentProcessManager ──────────────────────────────────────────────────
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'slots',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_EXIT,
    holder: 'exitRetryQueue',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_EXIT,
    holder: 'exitRetryTimer',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_EXIT,
    holder: 'livenessSweepTimer',
    reset: 'survives',
    reason: 'daemon-scoped liveness sweep, not role-scoped',
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'agentTurnEndedHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'agentTurnProgressHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'agentStartedHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'agentSessionLostHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'agentPresenceChangedHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'typedCompletionSeenPids',
    reset: 'survives',
    reason: 'pid-scoped; cleared on the next start of the pid',
  },
  {
    service: 'AgentProcessManager',
    file: SLOT_REGISTRY,
    holder: 'serializedOperationTails',
    reset: 'survives',
    reason: 'in-flight operation tails settle on their own',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_STOP,
    holder: 'targets',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_STOP,
    holder: 'byPid',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_STOP,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_STOP,
    holder: 'knownEntries',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER_SERVICE,
    holder: 'pendingOperations',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER_SERVICE,
    holder: 'commandBus',
    reset: 'apm.reset',
    reason: 'role command groups are purged by reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER_SERVICE,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER_SERVICE,
    holder: 'timeoutId',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER_SERVICE,
    holder: 'cancelledOperationIds',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },

  // ─── Surviving durable stores ─────────────────────────────────────────────
  {
    service: 'TaskStateRepository',
    file: TASK_STATE_REPOSITORY,
    holder: 'byKey',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskStateRepository',
    file: TASK_STATE_REPOSITORY,
    holder: 'incomingIds',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'TaskStateRepository',
    file: TASK_STATE_REPOSITORY,
    holder: 'tasks',
    reset: 'survives',
    reason: 'durable task state; the daemon uses task-state.sqlite, Maps are the test default',
  },
  {
    service: 'TaskStateRepository',
    file: TASK_STATE_REPOSITORY,
    holder: 'attempts',
    reset: 'survives',
    reason:
      'durable failure counts, uncovered ladder, and parked keys; the daemon uses task-state.sqlite',
  },
  {
    service: 'TaskStateRepository',
    file: TASK_STATE_REPOSITORY,
    holder: 'markers',
    reset: 'survives',
    reason: 'durable active-task markers; the daemon uses task-state.sqlite',
  },
  {
    service: 'TaskStateRepository',
    file: TASK_STATE_REPOSITORY,
    holder: 'pendingSync',
    reset: 'survives',
    reason: 'durable dirty sync set; the daemon uses task-state.sqlite',
  },
  {
    service: 'TaskHandoffRepository',
    file: HANDOFF_REPOSITORY,
    holder: 'task_handoffs',
    reset: 'survives',
    reason: 'coverage evidence',
  },
  {
    service: 'TaskHandoffRepository',
    file: HANDOFF_REPOSITORY,
    holder: 'records',
    reset: 'survives',
    reason: 'coverage evidence (in-memory repository)',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'cursor',
    reset: 'survives',
    reason: 'durable machine action cursor in inboxes.sqlite; rehydrated at boot',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'boundStreamId',
    reset: 'survives',
    reason: 'durable cursor stream identity; rehydrated at boot and rebound on reset',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'knownHeadSeq',
    reset: 'survives',
    reason: 'stream head position; re-read on every sync',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'acknowledgedSeq',
    reset: 'survives',
    reason: 'backend-confirmed cursor; re-read from getHead on boot',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'ackRetryTimer',
    reset: 'survives',
    reason: 'cursor acknowledgement retry, cleared on stop',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'syncRetryTimer',
    reset: 'survives',
    reason: 'failed sync retry, cleared on stop',
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'MachineActionStream',
    file: MACHINE_ACTION_STREAM,
    holder: 'lanes',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
];
