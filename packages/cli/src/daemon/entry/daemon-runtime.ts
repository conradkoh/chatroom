/**
 * v2 daemon runtime — heartbeat, worker init, inbound registry handlers, shutdown.
 * Replaces legacy startCommandLoopEffect (G6).
 */

import {
  AGENT_REQUEST_DEADLINE_MS,
  DAEMON_HEARTBEAT_INTERVAL_MS,
  HOST_POWER_POLL_INTERVAL_MS,
} from '@workspace/backend/config/reliability.js';
import type { ConvexClient } from 'convex/browser';
import { Effect, Layer } from 'effect';

import { drainPendingAgenticQueryMessages } from './agentic-query/prompt-drain.js';
import { processPendingAgenticQuerySessions } from './agentic-query/session-processor.js';
import type { AgenticQuerySubscriptionSession } from './agentic-query/types.js';
import {
  createRequestStartAgentDeps,
  createRestartAgentDeps,
  createStartAgentDeps,
} from './bridge/agent-control-bridge.js';
import { createRefreshCapabilitiesCommandDeps } from './bridge/capabilities-bridge.js';
import { createCommandRunDeps } from './bridge/command-run-bridge.js';
import { createGitCloneJobDeps } from './bridge/git-clone-bridge.js';
import { createMachineBackupPorts } from './bridge/machine-backup-bridge.js';
import { createRepositoryLedgerPorts } from './bridge/repository-ledger-bridge.js';
import { DaemonAgentProcessManagerService, DaemonSessionService } from './daemon-services.js';
import type {
  AgentLifecycleOutboxService,
  DaemonAgentProcessManagerCommandService,
  DaemonAgentProcessManagerServiceShape,
} from './daemon-services.js';
import { drainPendingFileContentRequests } from './files/file-content-subscription.js';
import {
  startFileTreeSubscriptionEffect,
  type FileTreeSubscriptionHandle,
} from './files/file-tree-subscription.js';
import { drainPendingFileWriteRequests } from './files/file-write-subscription.js';
import { startFolderBrowse } from './folder-browse/start-folder-browse.js';
import { handlePing } from './handlers/ping.js';
import type { PendingRowHandlerSlots } from './inbound-registry.js';
import type { DaemonStartupPhase, DaemonStartupProgress } from './startup-progress.js';
import { startTaskInboxEffect } from './task-inbox-runtime.js';
import {
  startGitRequestSubscriptionEffect,
  type GitSubscriptionHandle,
} from './workspace-git/git-subscription.js';
import { api, type Id } from '../../api.js';
import { releaseLock } from '../../commands/machine/pid.js';
import { onDaemonShutdownEffect } from '../../events/lifecycle/on-daemon-shutdown.js';
import { executeLocalAction } from '../../infrastructure/local-actions/index.js';
import { writeStopRequest } from '../../infrastructure/machine/daemon-supervisor-state.js';
import { ConvexAgenticQueryOutputRepository } from '../../infrastructure/repos/convex-agentic-query-output-repository.js';
import { ConvexAgenticQueryRunRepository } from '../../infrastructure/repos/convex-agentic-query-run-repository.js';
import { BufferedJournalFactory } from '../../infrastructure/repos/journal-factory.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { formatTimestamp } from '../../utils/format-timestamp.js';
import type { MachineActionStreamFeedPort } from '../action-stream/index.js';
import type { BoundHarness } from '../domain/entities/bound-harness.js';
import type {
  ClaimedStopCommand,
  CommandInboundEvent,
} from '../domain/entities/claimed-machine-command.js';
import type { HostPowerProbePort } from '../domain/entities/host-power.js';
import {
  createCommandRunDispatcher,
  forceKillAllCommands,
  shutdownAllCommands,
  type CommandRunDeps,
} from '../domain/usecase/handle-command-run.js';
import { createMachineCommandHandler } from '../domain/usecase/handle-machine-command.js';
import { createHostPowerPoller } from '../domain/usecase/host-power-polling.js';
import { createMachineBackupService } from '../domain/usecase/machine-backup-service.js';
import {
  createObservedRunsState,
  observeCommandRuns,
} from '../domain/usecase/observe-command-runs.js';
import type { SessionHandle } from '../domain/usecase/open-harness-session.js';
import type { ModelRefreshEnv } from '../domain/usecase/refresh-models.js';
import { createRepositoryLedgerService } from '../domain/usecase/repository-ledger-service.js';
import { requestRestartAgent } from '../domain/usecase/request-restart-agent.js';
import { createRestartOrchestratorInFlight } from '../domain/usecase/restart-orchestrator.js';
import type { InboundHandlerSlot } from '../inbound/handler-slot.js';
import { createLogObserverFeed } from '../inbound/state-feed/log-observer-feed.js';
import { ProcessManager } from '../infrastructure/local/process/manager.js';
import type { AgentLifecycleOutboxRegistry } from '../infrastructure/outbox/agent-lifecycle-outbox.js';
import type { WorkspaceStateOutboxRegistry } from '../infrastructure/outbox/workspace-state-outbox.js';
import {
  forceKillAllTrackedProcessGroupsEffect,
  type AgentWorkManager,
  type AgentProcessManagerService,
} from '../services/service-interfaces.js';
import {
  DEFAULT_WORKSPACE_SYNC_POLICY,
  type WorkspaceService,
} from '../services/workspace-service/index.js';

const PROCESS_KILL_TIMEOUT_MS = 6_000;
const CLOSE_TIMEOUT_MS = 3_000;
const SHUTDOWN_WATCHDOG_MS = 12_000;

export type DaemonRuntimeHandle = {
  run(): Promise<void>;
  shutdown(): Promise<void>;
};

export type DaemonRuntimeDeps = {
  agentLifecycleOutbox: AgentLifecycleOutboxRegistry;
  /** Flushed and stopped on shutdown, after the workspace service has stopped. */
  workspaceStateOutbox: WorkspaceStateOutboxRegistry;
  agentProcessManagerService: AgentProcessManagerService;
  wsClient: ConvexClient;
  /** Head feed the machine action stream subscribes on start; the feed owns the Convex watch. */
  machineActionStreamFeed: MachineActionStreamFeedPort;
  layers: Layer.Layer<
    | DaemonSessionService
    | DaemonAgentProcessManagerService
    | DaemonAgentProcessManagerCommandService
    | ModelRefreshEnv
    | AgentLifecycleOutboxService
  >;
  onNativeDeliveryReady?: (nativeDelivery: AgentWorkManager | null) => void;
  /** Composition-root-owned command handler slot; startup sets the handler and shutdown clears it. */
  commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent>;
  /** Runs one stream-delivered stop command; set by the composition root. */
  onAgentStopCommand?: ((command: ClaimedStopCommand) => Promise<void>) | undefined;
  /** Composition-root-owned pending-row slots; the runtime sets and clears their drain handlers. */
  pendingRowSlots: PendingRowHandlerSlots;
  /** Machine-local battery and AC probe for the host power timer. */
  hostPowerProbe: HostPowerProbePort;
  /** Records timestamped startup phase entries; omitted in tests. */
  startupProgress?: DaemonStartupProgress | undefined;
};

/** Records one startup step: its success message, or a warning with the error. */
function recordStepOutcome(
  progress: DaemonStartupProgress | undefined,
  phase: DaemonStartupPhase,
  messages: { done: string; failed: string },
  error: unknown,
  durationMs?: number
): void {
  if (progress === undefined) return;
  if (error === undefined) {
    progress.record(phase, messages.done, { durationMs });
    return;
  }
  progress.record(phase, messages.failed, { level: 'warn', error, durationMs });
}

export function createDaemonRuntime(deps: DaemonRuntimeDeps): DaemonRuntimeHandle {
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let hostPowerTimer: ReturnType<typeof setInterval> | null = null;
  let gitSubscriptionHandle: GitSubscriptionHandle | null = null;
  let fileTreeSubscriptionHandle: FileTreeSubscriptionHandle | null = null;
  let workspaceServiceHandle: WorkspaceService | null = null;
  /** Owns the liveness sweep; started with the workspace service and stopped before it. */
  let livenessSweepOwner: DaemonAgentProcessManagerServiceShape | null = null;
  let logObserverSubscriptionHandle: ReturnType<typeof observeCommandRuns> | null = null;
  let folderBrowseHandle: { stop: () => void } | null = null;
  let taskInboxHandle: { stop: () => Promise<void>; nativeDelivery: AgentWorkManager } | null =
    null;
  let machineActionStreamHandle: { stop: () => void } | null = null;
  const activeSessions = new Map<string, SessionHandle>();
  const harnesses = new Map<string, BoundHarness>();
  /** The one tracked command-process registry for this runtime; started command runs live here. */
  const processManager = new ProcessManager();
  /** Observed command runs the process host reads while it flushes logs. */
  const observedRuns = createObservedRunsState();
  /** Built once the session is available; the force-exit path needs it loaded early. */
  let commandRuns: CommandRunDeps | null = null;

  let signalCount = 0;
  let isShuttingDown = false;
  let runResolve: (() => void) | null = null;
  let shutdownWatchdog: ReturnType<typeof setTimeout> | null = null;

  // fallow-ignore-next-line complexity
  const forceExit = (code: number): never => {
    try {
      if (commandRuns) forceKillAllCommands(commandRuns.process);
    } catch {
      // best-effort
    }
    try {
      Effect.runSync(forceKillAllTrackedProcessGroupsEffect);
    } catch {
      // best-effort
    }
    try {
      releaseLock();
    } catch {
      // best-effort
    }
    process.exit(code);
  };

  const withTimeout = async (p: Promise<unknown>, ms: number): Promise<void> => {
    await Promise.race([
      Promise.resolve(p).catch(() => {}),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        t.unref?.();
      }),
    ]);
  };

  const stopWorkers = async (): Promise<void> => {
    // Also clears command readiness: no machine command is claimed until a handler is registered again.
    deps.commandHandlerSlot.clear();
    for (const slot of Object.values(deps.pendingRowSlots)) slot.clear();
    gitSubscriptionHandle?.stop();
    machineActionStreamHandle?.stop();
    logObserverSubscriptionHandle?.stop();
    folderBrowseHandle?.stop();
    deps.onNativeDeliveryReady?.(null);
    livenessSweepOwner?.stopLivenessSweep();
    // Monitors stop before the outbox so no unit is enqueued after the final flush.
    await workspaceServiceHandle?.stopAll();
    await withTimeout(
      deps.workspaceStateOutbox.flushNow(),
      DEFAULT_WORKSPACE_SYNC_POLICY.outbox.shutdownFlushTimeoutMs
    );
    await deps.workspaceStateOutbox.stopAll().catch(() => undefined);
    // Cancel armed turn-failure backoff timers and clear their pending-release
    // markers before the shutdown effect releases in-flight tasks. Keep the
    // task store and projection publisher open for that effect.
    taskInboxHandle?.nativeDelivery.dispose();
  };

  // fallow-ignore-next-line complexity
  const shutdown = async (): Promise<void> => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n[${formatTimestamp()}] Shutting down... (press Ctrl+B again to force)`);

    shutdownWatchdog = setTimeout(() => {
      console.error(`[${formatTimestamp()}] Shutdown timed out — forcing exit.`);
      forceExit(1);
    }, SHUTDOWN_WATCHDOG_MS);
    shutdownWatchdog.unref?.();

    await deps.agentProcessManagerService.stopProcessing();

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (hostPowerTimer) clearInterval(hostPowerTimer);
    await stopWorkers();

    await withTimeout(
      Effect.runPromise(
        Effect.gen(function* () {
          const effectContext = yield* Effect.context<
            | DaemonSessionService
            | DaemonAgentProcessManagerService
            | DaemonAgentProcessManagerCommandService
          >();
          yield* onDaemonShutdownEffect({
            shutdownAllCommands: async () => {
              if (commandRuns) await shutdownAllCommands(commandRuns);
            },
          }).pipe(Effect.provideContext(effectContext));
        }).pipe(Effect.provide(deps.layers))
      ),
      PROCESS_KILL_TIMEOUT_MS
    );

    // The shutdown effect released in-flight tasks and flushed their pending
    // projection facts while the store and publisher were open. Stop them now.
    await taskInboxHandle?.stop();

    // Shutdown stops enqueue lifecycle facts; keep the outbox alive until that
    // effect has completed so confirmed exits are not silently discarded.
    await deps.agentLifecycleOutbox.stopAll().catch(() => undefined);

    for (const handle of activeSessions.values()) {
      await withTimeout(handle.close(), CLOSE_TIMEOUT_MS);
    }
    for (const harness of harnesses.values()) {
      await withTimeout(harness.close(), CLOSE_TIMEOUT_MS);
    }

    if (shutdownWatchdog) clearTimeout(shutdownWatchdog);
    releaseLock();
    runResolve?.();
  };

  /** A clean signal is a requested stop; record the run-scoped marker before shutdown. */
  const recordRequestedStop = (): void => {
    const runId = process.env.CHATROOM_DAEMON_RUN_ID;
    if (runId === undefined || runId === '') return;
    try {
      writeStopRequest(runId);
    } catch {
      // Best effort: the supervisor signal path still stops the daemon.
    }
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    recordRequestedStop();
    signalCount += 1;
    if (signalCount >= 2) {
      console.error(`\n[${formatTimestamp()}] Received ${signal} again — forcing immediate exit.`);
      forceExit(1);
      return;
    }
    shutdown().catch((err) => {
      console.error(`[${formatTimestamp()}] Shutdown failed: ${getErrorMessage(err)}`);
      forceExit(1);
    });
  };

  const startRuntimeEffect = Effect.gen(function* () {
    const session = yield* DaemonSessionService;
    // One command-run wiring per runtime: the dispatcher, the force-exit path, and the machine
    // command handler share the same process manager and observed-run state.
    commandRuns = createCommandRunDeps({ session, processManager, observedRuns });
    const commandRunDispatcher = createCommandRunDispatcher(commandRuns);
    const repositoryLedger = createRepositoryLedgerService(createRepositoryLedgerPorts(session));
    const machineBackup = createMachineBackupService(createMachineBackupPorts(session));
    const restartInFlight = createRestartOrchestratorInFlight();

    let heartbeatCount = 0;
    heartbeatTimer = setInterval(() => {
      session.backend
        .mutation(api.machines.daemonHeartbeat, {
          sessionId: session.sessionId,
          machineId: session.machineId,
        })
        .then(() => {
          heartbeatCount++;
          console.log(`[${formatTimestamp()}] 💓 Daemon heartbeat #${heartbeatCount} OK`);
        })
        .catch((err: unknown) => {
          console.warn(
            `[${formatTimestamp()}] ⚠️  Daemon heartbeat failed: ${getErrorMessage(err)}`
          );
        });
    }, DAEMON_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();

    // Host power samples on its own timer: it never writes to the heartbeat path,
    // and a change invalidates only the per-machine host power query.
    const hostPowerPoller = createHostPowerPoller({
      probe: deps.hostPowerProbe,
      report: {
        report: (reading) =>
          session.backend.mutation(api.machines.reportHostPower, {
            sessionId: session.sessionId,
            machineId: session.machineId,
            batteryPercent: reading.batteryPercent,
            onAcPower: reading.onAcPower,
          }),
      },
      onError: (error) => {
        console.warn(
          `[${formatTimestamp()}] ⚠️  Host power poll failed: ${getErrorMessage(error)}`
        );
      },
    });
    const pollHostPower = (): void => {
      void hostPowerPoller.pollOnce().then((outcome) => {
        if (outcome !== 'no_battery' || hostPowerTimer === null) return;
        clearInterval(hostPowerTimer);
        hostPowerTimer = null;
      });
    };
    pollHostPower();
    hostPowerTimer = setInterval(pollHostPower, HOST_POWER_POLL_INTERVAL_MS);
    hostPowerTimer.unref();

    process.on('SIGINT', () => handleSignal('SIGINT'));
    process.on('SIGTERM', () => handleSignal('SIGTERM'));
    process.on('SIGHUP', () => handleSignal('SIGHUP'));

    gitSubscriptionHandle = yield* startGitRequestSubscriptionEffect();
    fileTreeSubscriptionHandle = yield* startFileTreeSubscriptionEffect();

    const gitHandle = gitSubscriptionHandle;
    const fileTreeHandle = fileTreeSubscriptionHandle;

    deps.pendingRowSlots.fileTreeRequest.set(async () => {
      if (fileTreeHandle) await fileTreeHandle.drainPendingFileTreeRequests();
    });
    deps.pendingRowSlots.fileTreeRelease.set(async () => {
      if (fileTreeHandle) await fileTreeHandle.drainPendingFileTreeReleaseRequests();
    });
    deps.pendingRowSlots.fileContentRequest.set(() => drainPendingFileContentRequests(session));
    deps.pendingRowSlots.fileWriteRequest.set(() => drainPendingFileWriteRequests(session));

    void fileTreeHandle.drainPendingFileTreeReleaseRequests().catch((err: unknown) => {
      console.warn(
        `[${formatTimestamp()}] ⚠️  Startup file-tree release drain failed: ${getErrorMessage(err)}`
      );
    });

    deps.pendingRowSlots.gitRequest.set(async () => {
      if (gitHandle) await gitHandle.drainPendingGitRequests();
    });

    let taskInboxError: unknown;
    taskInboxHandle = yield* startTaskInboxEffect(deps.wsClient, (error) => {
      taskInboxError = error;
    });
    deps.onNativeDeliveryReady?.(taskInboxHandle.nativeDelivery);
    recordStepOutcome(
      deps.startupProgress,
      'task-inbox',
      { done: 'task inbox started', failed: 'task inbox did not start' },
      taskInboxError
    );

    // Reap agents whose process died without onExit, so they stop counting as present.
    const agentProcessManager = yield* DaemonAgentProcessManagerService;
    agentProcessManager.startLivenessSweep();
    livenessSweepOwner = agentProcessManager;

    workspaceServiceHandle = session.workspaceService;
    let workspaceServiceError: unknown;
    yield* Effect.try({
      try: () => session.workspaceService.start(),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) => {
        workspaceServiceError = error;
        console.warn(
          `[${formatTimestamp()}] ⚠️  Workspace service start failed: ${getErrorMessage(error)}`
        );
        return Effect.void;
      })
    );
    recordStepOutcome(
      deps.startupProgress,
      'workspace-service',
      { done: 'workspace service started', failed: 'workspace service did not start' },
      workspaceServiceError
    );

    // Fire-and-forget: the local ledger refresh must never delay startup or the heartbeat.
    yield* Effect.sync(() => {
      try {
        void repositoryLedger.refresh('boot').catch((error: unknown) => {
          console.warn(
            `[${formatTimestamp()}] ⚠️  Repository ledger boot refresh failed: ${getErrorMessage(error)}`
          );
        });
      } catch (error) {
        console.warn(
          `[${formatTimestamp()}] ⚠️  Repository ledger boot refresh failed: ${getErrorMessage(error)}`
        );
      }
    });

    const capabilitiesContext = yield* Effect.context<ModelRefreshEnv>();
    const machineCommandHandler = createMachineCommandHandler({
      dedupWindowMs: AGENT_REQUEST_DEADLINE_MS,
      getNativeDelivery: () => taskInboxHandle?.nativeDelivery ?? null,
      drainCommandRuns: () => commandRunDispatcher.drainActionableRuns(),
      evictStalePendingStops: () => processManager.evictStalePendingStops(),
      requestStartAgent: createRequestStartAgentDeps(session, deps.agentProcessManagerService, {
        slot: agentProcessManager,
        restart: (event) => {
          const nativeDelivery = taskInboxHandle?.nativeDelivery;
          if (!nativeDelivery) {
            // Throw, not return: the stream cursor must hold the entry.
            throw new Error('command received before task inbox started');
          }
          return requestRestartAgent(
            createRestartAgentDeps(
              agentProcessManager,
              session,
              deps.agentProcessManagerService,
              nativeDelivery,
              restartInFlight
            ),
            {
              _id: event._id,
              chatroomId: event.chatroomId,
              machineId: session.machineId,
              role: event.role,
              agentHarness: event.agentHarness,
              model: event.model,
              workingDir: event.workingDir,
              correlationId: event._id,
              deadline: event.deadline,
              wantResume: event.wantResume,
            }
          );
        },
      }),
      taskComplete: {
        completeTask: (args) => session.taskService.completeTask(args),
        reconcileTasksFromBackend: () => session.taskService.reconcileTasksFromBackend(),
      },
      taskPromote: {
        requestPromotion: (args) => session.taskService.requestPromotion(args),
      },
      teamSwitch: {
        reassignTasksOnTeamSwitch: (args) => session.taskService.reassignTasksOnTeamSwitch(args),
      },
      agentWake: {
        config: session.agentConfigRegistry,
        slots: deps.agentProcessManagerService,
        start: createStartAgentDeps(session, deps.agentProcessManagerService),
      },
      createRequestRestartAgentDeps: (nativeDelivery) =>
        createRestartAgentDeps(
          agentProcessManager,
          session,
          deps.agentProcessManagerService,
          nativeDelivery,
          restartInFlight
        ),
      ping: { machineId: session.machineId, logEvent: session.logEvent, respond: handlePing },
      workspace: session.workspaceService,
      localAction: { localAction: { execute: executeLocalAction } },
      gitClone: { createJobDeps: (requestId) => createGitCloneJobDeps(session, requestId) },
      projectRoots: { ledger: () => repositoryLedger },
      repositoryLedger: {
        ledger: () => ({
          serveSnapshot: (input) =>
            repositoryLedger.serveSnapshot({
              requestId: input.requestId as Id<'chatroom_repositoryLedgerRequests'>,
              rescan: input.rescan,
            }),
        }),
      },
      machineBackups: {
        service: () => ({
          serveInventory: (input) =>
            machineBackup.serveInventory({
              requestId: input.requestId as Id<'chatroom_machineBackupRequests'>,
            }),
        }),
      },
      uploadMachineBackup: {
        service: () => ({
          serveUpload: (input) =>
            machineBackup.serveUpload({
              requestId: input.requestId as Id<'chatroom_machineBackupRequests'>,
              filename: input.filename,
            }),
        }),
      },
      capabilities: createRefreshCapabilitiesCommandDeps(
        Layer.succeedContext(capabilitiesContext),
        session
      ),
    });

    // Register the command handlers before the stream syncs: a pending command
    // entry must not fail its apply because no handler exists yet. A stop that
    // started during startup must not register handlers that run nothing.
    if (isShuttingDown) return;
    deps.commandHandlerSlot.set(machineCommandHandler);
    session.commandStreamHandlerSlot.set(async (entry) => {
      if (entry.command.type === 'agent.stop') {
        if (!deps.onAgentStopCommand) {
          throw new Error(`agent.stop handler is not wired; ${entry.commandId} not run`);
        }
        await deps.onAgentStopCommand({
          commandId: entry.commandId,
          machineId: session.machineId,
          deadline: entry.deadline,
          timestamp: entry.timestamp,
          ...(entry.teamSwitchChatroomId === undefined
            ? {}
            : { teamSwitchChatroomId: entry.teamSwitchChatroomId }),
          ...entry.command,
        });
        return;
      }
      await machineCommandHandler({
        type: 'command.stream',
        commandId: entry.commandId,
        machineId: session.machineId,
        deadline: entry.deadline,
        timestamp: entry.timestamp,
        command: entry.command,
      });
    });

    machineActionStreamHandle = session.machineActionStream;
    deps.startupProgress?.record('agent-config-start', 'agent config bootstrap started');
    const agentConfigStartedAt = Date.now();
    let agentConfigError: unknown;
    yield* Effect.tryPromise({
      try: () => session.machineActionStream.start(deps.machineActionStreamFeed),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) => {
        agentConfigError = error;
        console.warn(
          `[${formatTimestamp()}] ⚠️  Agent config inbox bootstrap failed: ${getErrorMessage(error)}`
        );
        return Effect.void;
      })
    );
    recordStepOutcome(
      deps.startupProgress,
      'agent-config-end',
      { done: 'agent config bootstrap complete', failed: 'agent config bootstrap failed' },
      agentConfigError,
      Date.now() - agentConfigStartedAt
    );

    // A stop signal can start shutdown while an awaited step above is in flight.
    // Shutdown stops workers once, so do not install workers after that pass.
    if (isShuttingDown) return;

    logObserverSubscriptionHandle = observeCommandRuns(
      observedRuns,
      createLogObserverFeed({
        wsClient: deps.wsClient,
        sessionId: session.sessionId,
        machineId: session.machineId,
      })
    );

    folderBrowseHandle = startFolderBrowse({
      wsClient: deps.wsClient,
      sessionId: session.sessionId,
      machineId: session.machineId,
      backend: session.backend,
    });

    const agenticQuerySession: AgenticQuerySubscriptionSession = {
      sessionId: session.sessionId,
      machineId: session.machineId,
      backend: session.backend,
      convexUrl: session.convexUrl,
    };
    const agenticQueryDeps = {
      activeSessions,
      harnesses,
      sessionRepository: new ConvexAgenticQueryRunRepository({
        backend: session.backend,
        sessionId: session.sessionId,
      }),
      journalFactory: new BufferedJournalFactory({
        outputRepository: new ConvexAgenticQueryOutputRepository({
          backend: session.backend,
          sessionId: session.sessionId,
        }),
      }),
    };
    deps.pendingRowSlots.agenticQueryPrompt.set(() =>
      drainPendingAgenticQueryMessages(agenticQuerySession, agenticQueryDeps)
    );
    deps.pendingRowSlots.agenticQuerySession.set(async () => {
      await processPendingAgenticQuerySessions(agenticQuerySession, agenticQueryDeps);
      await drainPendingAgenticQueryMessages(agenticQuerySession, agenticQueryDeps);
    });

    console.log(`\nListening for commands...`);
    console.log(`Press Ctrl+C to stop\n`);
    deps.startupProgress?.recordCommandReady();
  });

  return {
    async run(): Promise<void> {
      // Assign the stop promise before the effect runs. A stop signal that lands
      // while the effect is still awaiting then ends this run, instead of
      // clearing the watchdog and leaving the caller blocked here.
      const stopped = new Promise<void>((resolve) => {
        runResolve = resolve;
      });
      await Effect.runPromise(startRuntimeEffect.pipe(Effect.provide(deps.layers)));
      await stopped;
    },
    shutdown,
  };
}
// fallow-ignore-file code-duplication
