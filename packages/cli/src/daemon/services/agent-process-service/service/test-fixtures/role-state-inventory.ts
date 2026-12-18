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
  | 'AgentConfigRegistry';

export type RoleStateReset =
  'clearRoleDeliveryState' | 'resetRole' | 'apm.reset' | 'resetDeliveryState' | 'survives';

/** Owned service files, relative to the repository root, keyed by responsibility. */
export const OWNED_STATE_FILES = {
  taskService: 'packages/cli/src/daemon/services/task-service/service/task-service.ts',
  pendingTaskReconciliationWatcher:
    'packages/cli/src/daemon/services/task-service/service/watchers/pending-task-reconciliation-watcher.ts',
  retryTimerWatcher:
    'packages/cli/src/daemon/services/task-service/service/watchers/retry-timer-watcher.ts',
  taskReadDiscrepancyWatcher:
    'packages/cli/src/daemon/services/task-service/service/watchers/task-read-discrepancy-watcher.ts',
  nativeTaskDeliveryQueue:
    'packages/cli/src/daemon/services/task-service/service/native-task-delivery-queue.ts',
  roleDeliveryState:
    'packages/cli/src/daemon/services/task-service/service/native-delivery/role-delivery-state.ts',
  inMemoryTaskDeliverySnapshots:
    'packages/cli/src/daemon/services/task-service/infrastructure/repository/in-memory-task-delivery-snapshot-store.ts',
  taskInboxState: 'packages/cli/src/daemon/infrastructure/inbox/task-inbox-state.ts',
  agentWorkManager:
    'packages/cli/src/daemon/services/agent-process-service/service/agent-work-manager.ts',
  agentProcessManagerService:
    'packages/cli/src/daemon/services/agent-process-service/service/agent-process-manager-service.ts',
  agentProcessManager:
    'packages/cli/src/daemon/services/agent-process-service/infrastructure/agent-process-manager.ts',
  taskHandoffRepository:
    'packages/cli/src/daemon/services/task-service/infrastructure/repository/task-handoff-repository.ts',
  agentConfigRegistry:
    'packages/cli/src/daemon/services/chatroom-workspace-configuration-service/service/agent-config-registry.ts',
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
const RECONCILIATION_WATCHER = OWNED_STATE_FILES.pendingTaskReconciliationWatcher;
const RETRY_TIMER_WATCHER = OWNED_STATE_FILES.retryTimerWatcher;
const READ_DISCREPANCY_WATCHER = OWNED_STATE_FILES.taskReadDiscrepancyWatcher;
const DELIVERY_QUEUE = OWNED_STATE_FILES.nativeTaskDeliveryQueue;
const ROLE_DELIVERY_STATE = OWNED_STATE_FILES.roleDeliveryState;
const IN_MEMORY_SNAPSHOTS = OWNED_STATE_FILES.inMemoryTaskDeliverySnapshots;
const TASK_INBOX_STATE = OWNED_STATE_FILES.taskInboxState;
const WORK_MANAGER = OWNED_STATE_FILES.agentWorkManager;
const PROCESS_MANAGER_SERVICE = OWNED_STATE_FILES.agentProcessManagerService;
const PROCESS_MANAGER = OWNED_STATE_FILES.agentProcessManager;
const HANDOFF_REPOSITORY = OWNED_STATE_FILES.taskHandoffRepository;
const CONFIG_REGISTRY = OWNED_STATE_FILES.agentConfigRegistry;

const LOCAL_TEMPORARY = 'local temporary within one call';
const REGISTERED_LISTENERS = 'daemon-scoped listener set, not role-scoped';
const LOCAL_TIMER_HANDLE = 'local timer handle owned by its enclosing holder';

export const ROLE_STATE_INVENTORY: readonly RoleStateEntry[] = [
  // ─── TaskService ──────────────────────────────────────────────────────────
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'pendingEvents',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'scheduledEventIds',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'deliveredEventIds',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'taskChains',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'turnFailureCounts',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'uncoveredLadder',
    reset: 'clearRoleDeliveryState',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'redeliveryExhaustedKeys',
    reset: 'clearRoleDeliveryState',
  },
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
    holder: 'backendTaskStatuses',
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
    holder: 'taskReadIntentTokens',
    reset: 'clearRoleDeliveryState',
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
    holder: 'deliveryRetryWatcher',
    reset: 'clearRoleDeliveryState',
    reason: 'role events are cleared from the watcher',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'acknowledgementRetryWatcher',
    reset: 'clearRoleDeliveryState',
    reason: 'role events are cleared from the watcher',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'taskReadDiscrepancyWatcher',
    reset: 'clearRoleDeliveryState',
    reason: 'clearRole clears the role evidence it evaluates',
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
    holder: 'taskInboxState (entries)',
    reset: 'survives',
    reason: 'pending entries stay; release sets in-flight to pending',
  },
  {
    service: 'TaskService',
    file: TASK_SERVICE,
    holder: 'taskInboxState (tombstones)',
    reset: 'survives',
    reason: 'removed-task tombstones stay',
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
    holder: 'nextIds',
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
    file: RECONCILIATION_WATCHER,
    holder: 'timers',
    reset: 'clearRoleDeliveryState',
    reason: 'clearRole stops every role timer',
  },
  {
    service: 'TaskService',
    file: RECONCILIATION_WATCHER,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'TaskService',
    file: RETRY_TIMER_WATCHER,
    holder: 'timers',
    reset: 'clearRoleDeliveryState',
    reason: 'role events are cleared from the watcher',
  },
  {
    service: 'TaskService',
    file: RETRY_TIMER_WATCHER,
    holder: 'attempts',
    reset: 'clearRoleDeliveryState',
    reason: 'role events are cleared from the watcher',
  },
  {
    service: 'TaskService',
    file: RETRY_TIMER_WATCHER,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'TaskService',
    file: READ_DISCREPANCY_WATCHER,
    holder: 'timer',
    reset: 'survives',
    reason: 'daemon-scoped interval; role evidence lives in TaskService maps',
  },
  {
    service: 'TaskService',
    file: IN_MEMORY_SNAPSHOTS,
    holder: 'entries',
    reset: 'clearRoleDeliveryState',
    reason: 'evictRole removes the role snapshots',
  },
  {
    service: 'TaskService',
    file: TASK_INBOX_STATE,
    holder: 'tasks',
    reset: 'survives',
    reason: 'pending entries stay; release sets in-flight to pending',
  },
  {
    service: 'TaskService',
    file: TASK_INBOX_STATE,
    holder: 'tombstones',
    reset: 'survives',
    reason: 'removed-task tombstones stay',
  },
  {
    service: 'TaskService',
    file: TASK_INBOX_STATE,
    holder: 'byKey',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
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
    file: PROCESS_MANAGER,
    holder: 'slots',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'exitRetryQueue',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'exitRetryTimer',
    reset: 'apm.reset',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'livenessSweepTimer',
    reset: 'survives',
    reason: 'daemon-scoped liveness sweep, not role-scoped',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'agentTurnEndedHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'agentTurnProgressHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'agentStartedHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'agentSessionLostHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'agentPresenceChangedHandlers',
    reset: 'survives',
    reason: REGISTERED_LISTENERS,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'typedCompletionSeenPids',
    reset: 'survives',
    reason: 'pid-scoped; cleared on the next start of the pid',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'serializedOperationTails',
    reset: 'survives',
    reason: 'in-flight operation tails settle on their own',
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'targets',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'byPid',
    reset: 'survives',
    reason: LOCAL_TEMPORARY,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
  {
    service: 'AgentProcessManager',
    file: PROCESS_MANAGER,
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
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'configs',
    reset: 'survives',
    reason: 'launch configuration',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'latestEventTimes',
    reset: 'survives',
    reason: 'launch configuration ordering',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'latestSlotKeyByRole',
    reset: 'survives',
    reason: 'launch configuration lookup',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'pendingEventIds',
    reset: 'survives',
    reason: 'config inbox acknowledgement bookkeeping',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'pendingConfigKeys',
    reset: 'survives',
    reason: 'config inbox acknowledgement bookkeeping',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'pendingEventKeys',
    reset: 'survives',
    reason: 'config inbox acknowledgement bookkeeping',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'ackRetryTimers',
    reset: 'survives',
    reason: 'config inbox acknowledgement retries',
  },
  {
    service: 'AgentConfigRegistry',
    file: CONFIG_REGISTRY,
    holder: 'timer',
    reset: 'survives',
    reason: LOCAL_TIMER_HANDLE,
  },
];
