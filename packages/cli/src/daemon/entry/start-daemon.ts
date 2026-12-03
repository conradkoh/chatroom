import {
  configureBreakoutGatewayHandoff,
  reconcileManagedBreakoutContainers,
  stopBreakoutGatewayRuntime,
} from './breakout-runtime.js';
import { createStartBackgroundCapabilitiesDiscoveryDeps } from './bridge/capabilities-bridge.js';
import { daemonSessionToLayers } from './daemon-layers.js';
import { createDaemonRuntime } from './daemon-runtime.js';
import { asConvexSessionId } from './daemon-types.js';
import { createDefaultEventRouterDeps } from './default-router-deps.js';
import { createDaemonDeps } from './deps.js';
import { executeChatroomStopCommand } from './execute-chatroom-stop-command.js';
import { initDaemon } from './init-daemon.js';
import { resolvePersistenceDbPath } from './persistence-path.js';
import { resolveLocalWebPort } from './resolve-local-web-port.js';
import { startAllSubscribers } from './subscriber-registry.js';
import { api, type Id } from '../../api.js';
import { getConvexWsClient } from '../../infrastructure/convex/client.js';
import { createLogServer, resolveLogsDbPath } from '../../infrastructure/log-server/index.js';
import { loadDaemonState } from '../../infrastructure/machine/daemon-state.js';
import { startBackgroundMachineCapabilitiesDiscovery } from '../domain/usecase/refresh-machine-capabilities.js';
import type { ClaimedMachineCommand } from '../infrastructure/convex/subscribers/machine-command-inbox.js';
import {
  formatClaudeSdkLoadError,
  resolvePathToClaudeCodeExecutable,
} from '../infrastructure/local/harness/services/claude-sdk/claude-sdk-package.js';
import { createPersistenceStore } from '../infrastructure/persistence/index.js';
import { createLogRepository } from '../infrastructure/repository/log-repository.js';
import { ingestChatroomEvent } from '../local-web/client/lib/socket.js';
import { startLocalWebServer } from '../local-web/server/create-local-web-server.js';
import { createEventStreamHub } from '../local-web/server/event-stream-hub.js';
import { rotateLocalWebToken } from '../local-web/server/local-web-token.js';
import { createLogStreamHub } from '../local-web/server/log-stream-hub.js';
import {
  createCliGatewayService,
  snapshotSenderAgent,
} from '../services/cli-gateway-service/index.js';
import type { AgentWorkManager } from '../services/service-interfaces.js';

export async function startDaemon(): Promise<void> {
  let resolveBoundPort!: (port: number) => void;
  const localWebPortReady = new Promise<number>((resolve) => {
    resolveBoundPort = resolve;
  });
  const logStreamHub = createLogStreamHub();
  const eventStreamHub = createEventStreamHub();
  const logServer = createLogServer(resolveLogsDbPath(), {
    onWrite: (entry) => logStreamHub.publish(entry),
  });
  let init: Awaited<ReturnType<typeof initDaemon>>;
  // Rotated once per daemon start, before any event can be ingested or any client can connect.
  let localWebToken = '';
  try {
    init = await initDaemon({
      logSink: logServer,
      logEvent: async (event) => {
        const port = await localWebPortReady;
        return ingestChatroomEvent(event, port, localWebToken);
      },
    });
  } catch (error) {
    logServer.close();
    throw error;
  }
  // `localWebPortReady` only resolves once the server is listening, which is after this line, so
  // the first `ingestChatroomEvent` always sees the rotated token.
  localWebToken = await rotateLocalWebToken(init.machineId);
  const wsClient = await getConvexWsClient();
  let nativeDelivery: AgentWorkManager | null = null;

  const persistence = createPersistenceStore(resolvePersistenceDbPath(init.machineId));
  const daemonDeps = createDaemonDeps({
    persistence,
    backend: init.backend,
    sessionId: init.sessionId,
    machineId: init.machineId,
    logEvent: init.logEvent,
  });

  const localWebPort = resolveLocalWebPort();
  // Snapshot = the harness/model of the agent running in this role's slot. An ambiguous
  // lookup (the role has slots in several working directories and no workingDir is passed)
  // returns undefined, so that handoff carries no snapshot. See
  // memory/architecture/handoff-sender-agent.md ("Known limits").
  const cliGateway = createCliGatewayService({
    backend: init.backend,
    port: localWebPort,
    taskService: init.taskService,
    resolveSenderAgent: (chatroomId, role) =>
      snapshotSenderAgent(init.agentProcessManager.getSlot(chatroomId, role)),
  });
  // The breakout gateway only reaches the backend through this handoff; install it before the
  // first room turn can start so the durable record completes before the room's CLI returns.
  configureBreakoutGatewayHandoff(cliGateway.handoff);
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
        /** In-memory task read model that native delivery reads. */
        taskInboxReadModel: init.taskService.debugState(chatroomId),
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
       * notification queue state lives in `chatroomWorkspaceTaskInbox`.
       */
      backendState,
    };
  };
  const localWeb = await startLocalWebServer(
    { host: '127.0.0.1', port: localWebPort },
    {
      token: localWebToken,
      persistence,
      streamHub: daemonDeps.streamHub,
      logRepo: createLogRepository(logServer.db),
      logStreamHub,
      eventStreamHub,
      backend: init.backend,
      sessionId: init.sessionId,
      debugState,
      cliGateway,
    }
  );
  resolveBoundPort(localWeb.port);

  const subscribers = startAllSubscribers({
    wsClient,
    sessionId: asConvexSessionId(init.sessionId),
    machineId: init.machineId,
    router: createDefaultEventRouterDeps(),
    onAgentStopCommand: (command) => {
      const stopCommand = command as ClaimedMachineCommand & {
        type: 'agent.stop';
        chatroomId: string;
        role?: string;
        workingDir?: string;
        finalizeChatroom?: boolean;
        teamSwitchChatroomId?: string;
      };
      if (!nativeDelivery)
        throw new Error('native task delivery is not ready; retrying agent.stop command');
      return executeChatroomStopCommand({
        apm: init.agentProcessManager,
        chatroomId: stopCommand.chatroomId,
        commandId: stopCommand.commandId,
        role: stopCommand.role,
        workingDir: stopCommand.workingDir,
        finalizeChatroom: stopCommand.finalizeChatroom,
        teamSwitch: stopCommand.teamSwitchChatroomId !== undefined,
        runSerializedForAgent: init.agentProcessManagerService.runSerializedForAgent,
        nativeDelivery,
        taskService: init.taskService,
      });
    },
  });

  // The token is the only credential the UI has; it is printed to the host terminal and never logged.
  console.log(`[daemon] Local web UI: http://127.0.0.1:${localWeb.port}/#token=${localWebToken}`);

  const layers = daemonSessionToLayers(init);
  init.agentProcessManagerService.startProcessing();
  startBackgroundMachineCapabilitiesDiscovery(
    createStartBackgroundCapabilitiesDiscoveryDeps(layers)
  );
  // At startup no turn of this process is in flight, so stray execs of live rooms are cleared.
  // Best effort: reconcile never throws and never blocks start.
  void reconcileManagedBreakoutContainers(init, { clearStrayExecs: true });
  // Pin the Claude SDK native binary now, while the install it came from is still in place.
  // Optional: a failure only means the claude-sdk harness is unavailable.
  resolvePathToClaudeCodeExecutable().catch((err: unknown) => {
    console.warn(
      `[daemon] Claude SDK binary not pinned at startup: ${formatClaudeSdkLoadError(err)}`
    );
  });

  const runtime = createDaemonRuntime({
    wsClient,
    layers,
    agentLifecycleOutbox: init.agentLifecycleOutbox,
    workspaceStateOutbox: init.workspaceStateOutbox,
    agentProcessManagerService: init.agentProcessManagerService,
    onNativeDeliveryReady: (manager) => {
      nativeDelivery = manager;
    },
  });

  try {
    await runtime.run();
  } finally {
    await runtime.shutdown();
    await subscribers.stopAll();
    await localWeb.stop();
    await stopBreakoutGatewayRuntime();
    persistence.close();
    logServer.flush();
    logServer.close();
  }
}
