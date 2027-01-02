import { createStartBackgroundCapabilitiesDiscoveryDeps } from './bridge/capabilities-bridge.js';
import { daemonSessionToLayers } from './daemon-layers.js';
import { createDaemonRuntime } from './daemon-runtime.js';
import { createDaemonDeps } from './deps.js';
import { createFleetOwnership } from './fleet-ownership.js';
import type { FleetOwnershipOptions } from './fleet-ownership.js';
import { createPendingRowHandlerSlots, startAllInboundSources } from './inbound-registry.js';
import { initDaemon } from './init-daemon.js';
import { resolvePersistenceDbPath } from './persistence-path.js';
import { resolveLocalHandoffWake } from './resolve-local-handoff-wake.js';
import { resolveLocalWebPort } from './resolve-local-web-port.js';
import {
  createDaemonStartupProgress,
  type DaemonStartupPhase,
  type DaemonStartupProgress,
} from './startup-progress.js';
import { api, type Id } from '../../api.js';
import { isDaemonRunning } from '../../commands/machine/pid.js';
import { getConvexWsClient } from '../../infrastructure/convex/client.js';
import { loadDaemonState } from '../../infrastructure/machine/daemon-state.js';
import { asConvexSessionId } from '../../utils/session-id.js';
import { createAIGateway, setActiveAIGatewayRouting } from '../ai-gateway/index.js';
import type {
  ClaimedStopCommand,
  CommandInboundEvent,
} from '../domain/entities/claimed-machine-command.js';
import { executeClaimedChatroomStopCommand } from '../domain/usecase/execute-chatroom-stop-command.js';
import { startBackgroundMachineCapabilitiesDiscovery } from '../domain/usecase/refresh-machine-capabilities.js';
import { cleanupLegacyEphemeralCredentials } from '../ephemeral/application/legacy-credentials-cleanup.js';
import { createInboundHandlerSlot, type InboundHandlerSlot } from '../inbound/handler-slot.js';
import {
  formatClaudeSdkLoadError,
  resolvePathToClaudeCodeExecutable,
} from '../infrastructure/local/harness/services/claude-sdk/claude-sdk-package.js';
import { createHostPowerProbe } from '../infrastructure/local/host-power-probe.js';
import { createLogServer, resolveLogsDbPath } from '../infrastructure/repository/log/index.js';
import { createPersistenceStore } from '../infrastructure/repository/persistence/index.js';
import { ingestChatroomEvent } from '../local-web/client/lib/socket.js';
import { startLocalWebServer } from '../local-web/server/create-local-web-server.js';
import { createEventStreamHub } from '../local-web/server/event-stream-hub.js';
import { createLogStreamHub } from '../local-web/server/log-stream-hub.js';
import {
  createChatroomScopeBarrier,
  isProcessAliveStrict,
} from '../services/agent-process-service/index.js';
import {
  createCliGatewayService,
  snapshotSenderAgent,
} from '../services/cli-gateway-service/index.js';
import { createCliGatewayLogStore } from '../services/cli-gateway-service/infrastructure/cli-gateway-log-store.js';
import type { AgentWorkManager } from '../services/service-interfaces.js';

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface StartDaemonOptions {
  /**
   * Backend user ID that must own the stored credential.
   * Omit it to start with the stored credential. Startup then prints the
   * backend-recorded credential owner.
   */
  ownerUserId?: string | undefined;
  /** External workspace host process and clock ports used by the host daemon. */
  fleetOwnership?: Pick<
    FleetOwnershipOptions,
    'homeDir' | 'start' | 'stop' | 'intervalMs' | 'stopInFlightTimeoutMs'
  >;
  /** Composition-root-owned command handler slot; defaults to a new slot. */
  commandHandlerSlot?: InboundHandlerSlot<CommandInboundEvent>;
}

/** Records the failing startup phase, then rethrows so the abort still reaches the caller. */
async function recordStartupFailure<T>(
  progress: DaemonStartupProgress,
  phase: DaemonStartupPhase,
  message: string,
  run: () => T | Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    progress.record(phase, message, { level: 'error', error });
    throw error;
  }
}

export async function startDaemon(options: StartDaemonOptions): Promise<void> {
  const startedAt = Date.now();
  const homeDir = options.fleetOwnership?.homeDir;
  try {
    await cleanupLegacyEphemeralCredentials({
      ...(homeDir === undefined ? {} : { homeDir }),
      warn: (message) => console.warn(`[daemon] ${message}`),
    });
  } catch (error) {
    console.warn(`[daemon] Legacy credential cleanup failed: ${errorMessageOf(error)}`);
  }

  let resolveBoundPort!: (port: number) => void;
  const localWebPortReady = new Promise<number>((resolve) => {
    resolveBoundPort = resolve;
  });
  const logStreamHub = createLogStreamHub();
  const eventStreamHub = createEventStreamHub();
  const logServer = createLogServer(resolveLogsDbPath(), {
    onWrite: (entry) => logStreamHub.publish(entry),
  });
  const startupProgress = createDaemonStartupProgress({ startedAt, logSink: logServer });
  let init: Awaited<ReturnType<typeof initDaemon>>;
  try {
    init = await initDaemon({
      ownerUserId: options.ownerUserId,
      logSink: logServer,
      logEvent: async (event) => {
        const port = await localWebPortReady;
        return ingestChatroomEvent(event, port);
      },
      startupProgress,
    });
  } catch (error) {
    logServer.close();
    throw error;
  }
  startupProgress.bindMachineId(init.machineId);
  const aiGateway = createAIGateway({ machineId: init.machineId });
  try {
    await aiGateway.start();
    startupProgress.record('ai-gateway', 'AI gateway started');
  } catch (error) {
    startupProgress.record('ai-gateway', 'AI gateway did not start', { level: 'warn', error });
    console.warn(`[daemon] AI gateway did not start: ${errorMessageOf(error)}`);
  }

  let persistence: ReturnType<typeof createPersistenceStore> | undefined;
  let localWeb: Awaited<ReturnType<typeof startLocalWebServer>> | undefined;
  let inboundSources: ReturnType<typeof startAllInboundSources> | undefined;
  let runtime: ReturnType<typeof createDaemonRuntime> | undefined;
  let fleet: ReturnType<typeof createFleetOwnership> | undefined;

  try {
    const wsClient = await getConvexWsClient();
    let nativeDelivery: AgentWorkManager | null = null;

    persistence = createPersistenceStore(resolvePersistenceDbPath(init.machineId));
    const daemonDeps = createDaemonDeps({
      persistence,
      backend: init.backend,
      sessionId: init.sessionId,
      machineId: init.machineId,
      logEvent: init.logEvent,
    });

    const localWebPort = resolveLocalWebPort();
    const localHandoffWake = resolveLocalHandoffWake();
    // Snapshot = the harness/model of the agent running in this role's slot. An ambiguous
    // lookup (the role has slots in several working directories and no workingDir is passed)
    // returns undefined, so that handoff carries no snapshot. See
    // memory/architecture/handoff-sender-agent.md ("Known limits").
    const cliGateway = createCliGatewayService({
      backend: init.backend,
      port: localWebPort,
      machineId: init.machineId,
      convexUrl: init.convexUrl,
      snapshots: init.snapshots,
      taskService: init.taskService,
      localHandoffWake,
      resolveSenderAgent: (chatroomId, role) =>
        snapshotSenderAgent(init.agentProcessManager.getSlot(chatroomId, role)),
      logStore: createCliGatewayLogStore(logServer),
    });
    // fallow-ignore-next-line complexity
    const debugState = async (chatroomId: string) => {
      const persisted = await loadDaemonState(init.machineId);
      const persistedAgents = Object.fromEntries(
        Object.entries(persisted?.agents ?? {}).filter(([key]) => key.startsWith(`${chatroomId}/`))
      );

      // Server-side models are queried in one place (`api.daemon.chatroom.debug`),
      // keyed by table name, so the dump states which model each value came from.
      let backendState: Record<string, unknown> = {};
      try {
        backendState = (await init.backend.query(api.daemon.chatroom.debug, {
          sessionId: asConvexSessionId(init.sessionId),
          machineId: init.machineId,
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
        })) as Record<string, unknown>;
      } catch (error) {
        backendState = { error: error instanceof Error ? error.message : String(error) };
      }

      return {
        capturedAt: new Date().toISOString(),
        chatroomId,
        process: {
          pid: process.pid,
          uptimeSeconds: process.uptime(),
          nodeVersion: process.version,
          platform: process.platform,
        },
        daemon: {
          machineId: init.machineId,
          convexUrl: init.convexUrl,
          localWebPort,
          config: init.config
            ? {
                hostname: init.config.hostname,
                os: init.config.os,
                registeredAt: init.config.registeredAt,
                lastSyncedAt: init.config.lastSyncedAt,
                availableHarnesses: init.config.availableHarnesses,
                harnessVersions: init.config.harnessVersions,
              }
            : null,
        },
        /**
         * In-memory daemon state. Authoritative for "does this daemon know the task",
         * and the source of every delivery decision — no server query can show it.
         */
        localState: {
          /** Slot mirror: what the daemon believes each chatroom/role process is. */
          slots: init.agentProcessManager.getDebugState(chatroomId),
          agentProcessService: init.agentProcessManagerService.debugState?.() ?? null,
          /** Scope-partitioned action queue (pending items, dead letters, last accepted seq). */
          machineActionQueue: init.machineActionDispatcher?.debugState() ?? null,
          /** In-memory task read model that native delivery reads. */
          taskInboxReadModel: init.taskService.debugState(chatroomId),
          /** Role-scoped work-manager counts (reconcile, recovery, retry state). */
          agentWorkManager: nativeDelivery?.debugState(chatroomId) ?? null,
          /** PIDs the daemon last persisted, restored across restarts. */
          persistedAgents: {
            version: persisted?.version ?? null,
            updatedAt: persisted?.updatedAt ?? null,
            lastSeenEventId: persisted?.lastSeenEventId ?? null,
            agents: persistedAgents,
          },
        },
        /**
         * Server-authoritative rows per model. Compare with `localState` to see what
         * the daemon has not been told about. Task status lives in `chatroom_tasks`;
         * the status feed is derived from placements and `chatroom_activeTaskHeaders`.
         */
        backendState,
      };
    };
    localWeb = await recordStartupFailure(
      startupProgress,
      'local-web',
      'local web server failed to bind',
      () =>
        startLocalWebServer(
          { host: '127.0.0.1', port: localWebPort },
          {
            persistence,
            streamHub: daemonDeps.streamHub,
            logRepo: logServer.repository,
            logStreamHub,
            eventStreamHub,
            backend: init.backend,
            sessionId: init.sessionId,
            debugState,
            cliGateway,
            aiGateway,
          }
        )
    );
    resolveBoundPort(localWeb.port);
    startupProgress.record('local-web', `local web server listening on port ${localWeb.port}`);

    const commandHandlerSlot =
      options.commandHandlerSlot ?? createInboundHandlerSlot<CommandInboundEvent>();
    const pendingRowSlots = createPendingRowHandlerSlots();
    // Shared by the legacy claim path and the machine action stream: both deliver
    // a stop command to the one stop executor.
    const onAgentStopCommand = (claim: ClaimedStopCommand) => {
      if (!nativeDelivery)
        throw new Error('native task delivery is not ready; retrying agent.stop command');
      return executeClaimedChatroomStopCommand({
        apm: init.agentProcessManager,
        claim,
        nativeDelivery,
        taskService: init.taskService,
        agentStop: {
          stopRole: (input) =>
            init.backend.mutation(api.daemon.agentStop.stopRole, {
              sessionId: asConvexSessionId(init.sessionId),
              machineId: init.machineId,
              chatroomId: input.chatroomId as Id<'chatroom_rooms'>,
              role: input.role,
            }),
        },
        barrier: createChatroomScopeBarrier(),
        liveness: {
          isAlive: (pid) =>
            isProcessAliveStrict(
              init.agentProcessManager.getConfirmedStopAdapterDeps().processes.kill,
              pid
            ),
        },
        localState: {
          clearChatroomAgentPids: (chatroomId) =>
            init.machine.clearChatroomAgentPids(init.machineId, chatroomId),
        },
      });
    };

    inboundSources = await recordStartupFailure(
      startupProgress,
      'subscribers',
      'subscribers failed to start',
      () =>
        startAllInboundSources({
          wsClient,
          workspaceMembershipFeed: init.workspaceMembershipFeed,
          sessionId: init.sessionId,
          machineId: init.machineId,
          commandHandlerSlot,
          pendingRowSlots,
          onAgentStopCommand,
        })
    );
    startupProgress.record('subscribers', 'subscribers started');

    console.log(`[daemon] Local web UI: http://127.0.0.1:${localWeb.port}/`);

    const layers = daemonSessionToLayers(init, {
      gateway: { refreshModelCatalog: () => aiGateway.refreshModelCatalog() },
    });
    init.agentProcessManagerService.startProcessing();
    startBackgroundMachineCapabilitiesDiscovery(
      createStartBackgroundCapabilitiesDiscoveryDeps(layers)
    );
    // Pin the Claude SDK native binary now, while the install it came from is still in place.
    // Optional: a failure only means the claude-sdk harness is unavailable.
    resolvePathToClaudeCodeExecutable().catch((err: unknown) => {
      console.warn(
        `[daemon] Claude SDK binary not pinned at startup: ${formatClaudeSdkLoadError(err)}`
      );
    });

    runtime = createDaemonRuntime({
      wsClient,
      machineActionStreamFeed: init.machineActionStreamFeed,
      layers,
      agentLifecycleOutbox: init.agentLifecycleOutbox,
      workspaceStateOutbox: init.workspaceStateOutbox,
      agentProcessManagerService: init.agentProcessManagerService,
      commandHandlerSlot,
      onAgentStopCommand,
      pendingRowSlots,
      hostPowerProbe: createHostPowerProbe(),
      onNativeDeliveryReady: (manager) => {
        nativeDelivery = manager;
      },
      startupProgress,
    });

    const fleetOwner = createFleetOwnership({
      ...options.fleetOwnership,
      convexUrl: init.convexUrl,
      warn: (message) => console.warn(`[daemon] ${message}`),
      // Shutdown releases this PID lock before the finally block runs, so another
      // main daemon for the same URL can own the workspace host by then.
      hasNewOwner: () => {
        const owner = isDaemonRunning();
        return owner.running && owner.pid !== process.pid;
      },
    });
    fleet = fleetOwner;

    // The workspace host is an auxiliary process and its first start attempt
    // can take up to 10 seconds. Do not await it here: command readiness must
    // come first. A defect in its supervisor must never stop the main daemon
    // from serving this backend.
    // Why no early signal handler here: the runtime installs its SIGINT and
    // SIGTERM handlers before its first awaited step, and `startFleetDaemon`
    // spawns the child only after an awaited directory create. A signal that
    // lands before those handlers finds no child to orphan.
    void fleetOwner.start().catch((error) => {
      console.warn(
        `[daemon] The workspace host supervisor did not start: ${errorMessageOf(error)}`
      );
    });
    await runtime.run();
  } finally {
    if (runtime) await runtime.shutdown();
    if (fleet) {
      try {
        await fleet.stop();
      } catch (error) {
        console.warn(
          `[daemon] The workspace host supervisor did not stop: ${errorMessageOf(error)}`
        );
      }
    }
    if (inboundSources) await inboundSources.stopAll();
    setActiveAIGatewayRouting(undefined);
    try {
      await aiGateway.stop();
    } catch (error) {
      console.warn(`[daemon] AI gateway did not stop: ${errorMessageOf(error)}`);
    }
    if (localWeb) await localWeb.stop();
    persistence?.close();
    logServer.flush();
    logServer.close();
  }
}
