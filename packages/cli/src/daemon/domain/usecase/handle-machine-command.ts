/**
 * Machine command dispatch — the handler the machine command inbox slot invokes.
 *
 * Owns the per-handler dedup tracker and the per-handler git clone job registry, routes one
 * claimed command to its use case, and lets a failure escape so the claim stays unacknowledged.
 * A `command-run.updated` event runs the injected command-run drain.
 */

import { completeTaskCommand, type CompleteTaskCommandDeps } from './complete-task-command.js';
import {
  executeLocalAction,
  type ExecuteLocalActionDeps,
  type LocalActionEvent,
} from './execute-local-action.js';
import { handleDaemonPing, type HandleDaemonPingDeps } from './handle-daemon-ping.js';
import { promoteTaskCommand, type TaskPromoteCommandDeps } from './promote-task-command.js';
import { refreshCapabilities, type RefreshCapabilitiesDeps } from './refresh-capabilities.js';
import { refreshWorkspace, type WorkspaceRefreshPort } from './refresh-workspace.js';
import { reportMachineBackups, type ReportMachineBackupsDeps } from './report-machine-backups.js';
import {
  reportRepositoryLedger,
  type ReportRepositoryLedgerDeps,
} from './report-repository-ledger.js';
import {
  requestRestartAgent,
  type NativeDeliveryPort,
  type RequestRestartAgentDeps,
} from './request-restart-agent.js';
import { requestStartAgent, type RequestStartAgentDeps } from './request-start-agent.js';
import {
  createStartGitCloneJob,
  type StartGitCloneJobDeps,
  type StartGitCloneJobEvent,
} from './start-git-clone-job.js';
import { syncProjectRoots, type SyncProjectRootsDeps } from './sync-project-roots.js';
import { teamSwitchCommand, type TeamSwitchCommandDeps } from './team-switch-command.js';
import { uploadMachineBackup, type UploadMachineBackupDeps } from './upload-machine-backup.js';
import { wakeAgentCommand, type WakeAgentCommandDeps } from './wake-agent-command.js';
import { formatTimestamp } from '../../../utils/format-timestamp.js';
import type {
  ClaimedMachineCommand,
  CommandInboundEvent,
} from '../entities/claimed-machine-command.js';
import {
  isDaemonCommandEventType,
  type DaemonCommandEventType,
} from '../entities/command-event-types.js';

/** One claimed command, flattened for dispatch. `_id` holds the inbox row id. */
type CommandEvent = { _id: string } & ClaimedMachineCommand;

/** Consolidates dedup maps into a single container. */
interface DedupTracker {
  commandIds: Map<string, number>;
  pingIds: Map<string, number>;
  gitRefreshIds: Map<string, number>;
  capabilitiesRefreshIds: Map<string, number>;
  localActionIds: Map<string, number>;
  gitCloneIds: Map<string, number>;
  syncProjectRootsIds: Map<string, number>;
  reportRepositoryLedgerIds: Map<string, number>;
  reportMachineBackupsIds: Map<string, number>;
  uploadMachineBackupIds: Map<string, number>;
}

export interface MachineCommandHandlerDeps {
  /** Age after which a dedup entry is stale. */
  dedupWindowMs: number;
  /** Native delivery used by `agent.restart`; null until the task inbox has started. */
  getNativeDelivery(): NativeDeliveryPort | null;
  /** Runs the command-run drain for a `command-run.updated` event. */
  drainCommandRuns(): Promise<void>;
  /** Evicts stale pending-stop entries alongside the dedup maps. */
  evictStalePendingStops(): void;
  requestStartAgent: RequestStartAgentDeps;
  /** Builds the restart deps with the native delivery that is ready at dispatch time. */
  createRequestRestartAgentDeps(nativeDelivery: NativeDeliveryPort): RequestRestartAgentDeps;
  /** Completes the task the `task_complete` action names in the local store. */
  taskComplete: CompleteTaskCommandDeps;
  /** Requests one queue promotion for the `task_promote` action. */
  taskPromote: TaskPromoteCommandDeps;
  /** Reassigns local in-flight tasks for the `team_switch` action. */
  teamSwitch: TeamSwitchCommandDeps;
  /** Wakes the configured roles of the `agent_wake` action. */
  agentWake: WakeAgentCommandDeps;
  ping: HandleDaemonPingDeps;
  workspace: WorkspaceRefreshPort;
  localAction: Omit<ExecuteLocalActionDeps, 'workspace'>;
  gitClone: StartGitCloneJobDeps;
  projectRoots: SyncProjectRootsDeps;
  repositoryLedger: ReportRepositoryLedgerDeps;
  machineBackups: ReportMachineBackupsDeps;
  uploadMachineBackup: UploadMachineBackupDeps;
  capabilities: RefreshCapabilitiesDeps;
  log?: ((message: string) => void) | undefined;
  warn?: ((message: string) => void) | undefined;
}

function evictStaleEntries(entries: Map<string, number>, evictBefore: number): void {
  for (const [id, ts] of entries) {
    if (ts < evictBefore) entries.delete(id);
  }
}

function evictStaleDedupEntries(
  tracker: DedupTracker,
  evictBefore: number,
  evictPendingStops: () => void
): void {
  evictStaleEntries(tracker.commandIds, evictBefore);
  evictStaleEntries(tracker.pingIds, evictBefore);
  evictStaleEntries(tracker.gitRefreshIds, evictBefore);
  evictStaleEntries(tracker.capabilitiesRefreshIds, evictBefore);
  evictStaleEntries(tracker.localActionIds, evictBefore);
  evictStaleEntries(tracker.gitCloneIds, evictBefore);
  evictStaleEntries(tracker.syncProjectRootsIds, evictBefore);
  evictStaleEntries(tracker.reportRepositoryLedgerIds, evictBefore);
  evictStaleEntries(tracker.reportMachineBackupsIds, evictBefore);
  evictStaleEntries(tracker.uploadMachineBackupIds, evictBefore);
  evictPendingStops();
}

function createDedupTracker(): DedupTracker {
  return {
    commandIds: new Map<string, number>(),
    pingIds: new Map<string, number>(),
    gitRefreshIds: new Map<string, number>(),
    capabilitiesRefreshIds: new Map<string, number>(),
    localActionIds: new Map<string, number>(),
    gitCloneIds: new Map<string, number>(),
    syncProjectRootsIds: new Map<string, number>(),
    reportRepositoryLedgerIds: new Map<string, number>(),
    reportMachineBackupsIds: new Map<string, number>(),
    uploadMachineBackupIds: new Map<string, number>(),
  };
}

type CommandEventHandler = (
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps,
  nativeDelivery: NativeDeliveryPort,
  startGitClone: (event: StartGitCloneJobEvent) => void
) => Promise<void>;

async function handleRequestStartCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.commandIds.has(event._id)) return;
  await requestStartAgent(
    deps.requestStartAgent,
    event as Extract<CommandEvent, { type: 'agent.requestStart' }>
  );
  tracker.commandIds.set(event._id, Date.now());
}

async function handleRequestRestartCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps,
  nativeDelivery: NativeDeliveryPort
): Promise<void> {
  if (tracker.commandIds.has(event._id)) return;
  await requestRestartAgent(
    deps.createRequestRestartAgentDeps(nativeDelivery),
    event as Extract<CommandEvent, { type: 'agent.restart' }>
  );
  tracker.commandIds.set(event._id, Date.now());
}

async function handleTaskCompleteCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.commandIds.has(event._id)) return;
  await completeTaskCommand(
    deps.taskComplete,
    event as Extract<CommandEvent, { type: 'task_complete' }>
  );
  tracker.commandIds.set(event._id, Date.now());
}

async function handleTaskPromoteCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.commandIds.has(event._id)) return;
  await promoteTaskCommand(
    deps.taskPromote,
    event as Extract<CommandEvent, { type: 'task_promote' }>
  );
  tracker.commandIds.set(event._id, Date.now());
}

async function handleTeamSwitchCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.commandIds.has(event._id)) return;
  teamSwitchCommand(deps.teamSwitch, event as Extract<CommandEvent, { type: 'team_switch' }>);
  tracker.commandIds.set(event._id, Date.now());
}

async function handleAgentWakeCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.commandIds.has(event._id)) return;
  await wakeAgentCommand(deps.agentWake, event as Extract<CommandEvent, { type: 'agent_wake' }>);
  tracker.commandIds.set(event._id, Date.now());
}

async function handlePingCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.pingIds.has(event._id)) return;
  await handleDaemonPing(deps.ping, { _id: event._id });
  tracker.pingIds.set(event._id, Date.now());
}

async function handleGitRefreshCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.gitRefreshIds.has(event._id)) return;
  const typedEvent = event as Extract<CommandEvent, { type: 'daemon.gitRefresh' }>;
  (deps.log ?? console.log)(
    `[${formatTimestamp()}] 🔄 Git refresh requested for ${typedEvent.workingDir}`
  );
  await refreshWorkspace({ workspace: deps.workspace }, typedEvent.workingDir, 'command');
  tracker.gitRefreshIds.set(event._id, Date.now());
}

/**
 * Narrow a claimed `daemon.localAction` payload to the internal union.
 *
 * The wire payload keeps its optional fields so old rows stay valid. A
 * `reveal-in-finder` row without a `filePath` narrows to `null` and the
 * caller warns instead of running any action.
 */
function toLocalActionEvent(
  claimed: Extract<CommandEvent, { type: 'daemon.localAction' }>
): LocalActionEvent | null {
  if (claimed.action === 'reveal-in-finder') {
    if (!claimed.filePath) return null;
    return {
      action: 'reveal-in-finder',
      workingDir: claimed.workingDir,
      filePath: claimed.filePath,
    };
  }
  if (claimed.action === 'open-daemon-logs') {
    return {
      action: 'open-daemon-logs',
      workingDir: claimed.workingDir,
      chatroomId: claimed.chatroomId,
    };
  }
  return { action: claimed.action, workingDir: claimed.workingDir };
}

async function handleLocalActionCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.localActionIds.has(event._id)) return;
  const request = toLocalActionEvent(
    event as Extract<CommandEvent, { type: 'daemon.localAction' }>
  );
  if (!request) {
    (deps.warn ?? console.warn)(
      `[${formatTimestamp()}] ⚠️  Local action failed: File path is required for reveal-in-finder`
    );
    tracker.localActionIds.set(event._id, Date.now());
    return;
  }
  await executeLocalAction({ ...deps.localAction, workspace: deps.workspace }, request);
  tracker.localActionIds.set(event._id, Date.now());
}

/**
 * `daemon.pickFolder` is retired: the native dialog was replaced by the inline remote folder
 * browser (`folderBrowse.daemonPending`). A historical inbox row may still arrive, so acknowledge it
 * without opening a dialog or touching the backend.
 */
async function handleRetiredPickFolderCommand(
  event: CommandEvent,
  _tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  (deps.warn ?? console.warn)(
    `[${formatTimestamp()}] 📂 daemon.pickFolder is retired; ignoring ${event._id}`
  );
}

async function handleGitCloneCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  _deps: MachineCommandHandlerDeps,
  _nativeDelivery: NativeDeliveryPort,
  startGitClone: (event: StartGitCloneJobEvent) => void
): Promise<void> {
  if (tracker.gitCloneIds.has(event._id)) return;
  tracker.gitCloneIds.set(event._id, Date.now());
  startGitClone(event as Extract<CommandEvent, { type: 'daemon.gitClone' }>);
}

async function handleSyncProjectRootsCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.syncProjectRootsIds.has(event._id)) return;
  tracker.syncProjectRootsIds.set(event._id, Date.now());
  syncProjectRoots(deps.projectRoots);
}

async function handleReportRepositoryLedgerCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.reportRepositoryLedgerIds.has(event._id)) return;
  tracker.reportRepositoryLedgerIds.set(event._id, Date.now());
  reportRepositoryLedger(
    deps.repositoryLedger,
    event as Extract<CommandEvent, { type: 'daemon.reportRepositoryLedger' }>
  );
}

async function handleReportMachineBackupsCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.reportMachineBackupsIds.has(event._id)) return;
  tracker.reportMachineBackupsIds.set(event._id, Date.now());
  reportMachineBackups(
    deps.machineBackups,
    event as Extract<CommandEvent, { type: 'daemon.reportMachineBackups' }>
  );
}

async function handleUploadMachineBackupCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.uploadMachineBackupIds.has(event._id)) return;
  tracker.uploadMachineBackupIds.set(event._id, Date.now());
  uploadMachineBackup(
    deps.uploadMachineBackup,
    event as Extract<CommandEvent, { type: 'daemon.uploadMachineBackup' }>
  );
}

async function handleRefreshCapabilitiesCommand(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps
): Promise<void> {
  if (tracker.capabilitiesRefreshIds.has(event._id)) return;
  await refreshCapabilities(
    deps.capabilities,
    event as Extract<CommandEvent, { type: 'daemon.refreshCapabilities' }>
  );
  tracker.capabilitiesRefreshIds.set(event._id, Date.now());
}

const commandEventHandlers: {
  [K in DaemonCommandEventType]?: CommandEventHandler;
} = {
  'agent.requestStart': handleRequestStartCommand,
  'agent.restart': handleRequestRestartCommand,
  task_complete: handleTaskCompleteCommand,
  task_promote: handleTaskPromoteCommand,
  team_switch: handleTeamSwitchCommand,
  agent_wake: handleAgentWakeCommand,
  'daemon.ping': handlePingCommand,
  'daemon.gitRefresh': handleGitRefreshCommand,
  'daemon.localAction': handleLocalActionCommand,
  'daemon.pickFolder': handleRetiredPickFolderCommand,
  'daemon.gitClone': handleGitCloneCommand,
  'daemon.syncProjectRoots': handleSyncProjectRootsCommand,
  'daemon.reportRepositoryLedger': handleReportRepositoryLedgerCommand,
  'daemon.reportMachineBackups': handleReportMachineBackupsCommand,
  'daemon.uploadMachineBackup': handleUploadMachineBackupCommand,
  'daemon.refreshCapabilities': handleRefreshCapabilitiesCommand,
};

async function dispatchCommandEvent(
  event: CommandEvent,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps,
  nativeDelivery: NativeDeliveryPort,
  startGitClone: (event: StartGitCloneJobEvent) => void
): Promise<void> {
  if (!isDaemonCommandEventType(event.type)) return;
  const handler = commandEventHandlers[event.type];
  if (handler !== undefined) await handler(event, tracker, deps, nativeDelivery, startGitClone);
}

async function handleClaimedCommand(
  commandId: string,
  claimedCommand: ClaimedMachineCommand,
  tracker: DedupTracker,
  deps: MachineCommandHandlerDeps,
  nativeDelivery: NativeDeliveryPort,
  startGitClone: (event: StartGitCloneJobEvent) => void
): Promise<void> {
  if (claimedCommand.commandId !== commandId) return;
  const event: CommandEvent = { ...claimedCommand, _id: claimedCommand.commandId };
  await dispatchCommandEvent(event, tracker, deps, nativeDelivery, startGitClone);
}

/** Flattens a stream command into the same event shape a claimed command uses. */
function fromStreamCommand(
  event: Extract<CommandInboundEvent, { type: 'command.stream' }>
): CommandEvent {
  return {
    _id: event.commandId,
    commandId: event.commandId,
    machineId: event.machineId,
    deadline: event.deadline,
    timestamp: event.timestamp,
    ...event.command,
  };
}

export function createMachineCommandHandler(
  deps: MachineCommandHandlerDeps
): (event: CommandInboundEvent) => Promise<void> {
  const tracker = createDedupTracker();
  /** Owns the clone in-flight registry for this handler. Dedup by event id stays on the tracker. */
  const startGitClone = createStartGitCloneJob(deps.gitClone);
  return async (event: CommandInboundEvent): Promise<void> => {
    evictStaleDedupEntries(tracker, Date.now() - deps.dedupWindowMs, deps.evictStalePendingStops);
    if (event.type === 'command.received') {
      const nativeDelivery = deps.getNativeDelivery();
      if (!nativeDelivery) {
        // Throw, not return: a returned handler lets the subscriber acknowledge a command that never ran.
        throw new Error('command received before task inbox started');
      }
      await handleClaimedCommand(
        event.commandId,
        event.claimedCommand,
        tracker,
        deps,
        nativeDelivery,
        startGitClone
      );
      return;
    }
    if (event.type === 'command.stream') {
      const nativeDelivery = deps.getNativeDelivery();
      if (!nativeDelivery) {
        // Throw so the stream cursor holds the entry instead of skipping it.
        throw new Error('command received before task inbox started');
      }
      await dispatchCommandEvent(
        fromStreamCommand(event),
        tracker,
        deps,
        nativeDelivery,
        startGitClone
      );
      return;
    }
    await deps.drainCommandRuns();
  };
}
