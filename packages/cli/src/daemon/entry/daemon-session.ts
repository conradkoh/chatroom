/**
 * Daemon session construction — builds the long-lived services, feeds, and outboxes of one daemon
 * session from the connected client. `init-daemon.ts` connects; this module wires the session.
 */

import { stat } from 'node:fs/promises';

import type { ConvexClient, ConvexHttpClient } from 'convex/browser';

import {
  createAgentLifecycleOutboxForSession,
  enqueueAgentLifecycleFact,
} from './agent-lifecycle-outbox-runtime.js';
import type { DaemonDeps } from './daemon-deps.js';
import type { DaemonSessionInit } from './daemon-types.js';
import { resolveTaskHandoffRepositoryPath } from './task-handoff-repository-path.js';
import { resolveTaskStateRepositoryPath } from './task-state-repository-path.js';
import {
  clearAgentPid,
  clearChatroomAgentPids,
  listAgentEntries,
  persistAgentPid,
  persistEventCursor,
  loadEventCursor,
} from '../../infrastructure/machine/index.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';
import {
  SpawnRateLimiter,
  HarnessSpawningService,
} from '../../infrastructure/services/harness-spawning/index.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { formatTimestamp } from '../../utils/format-timestamp.js';
import type { SessionId } from '../../utils/session-id.js';
import { harnessCapabilitiesFingerprint } from '../domain/entities/harness-capabilities-fingerprint.js';
import type {
  AgentCommandStreamEntry,
  MachineActionStreamEntry,
} from '../domain/entities/machine-action-stream.js';
import { createMachineActionStreamApplier } from '../domain/usecase/apply-machine-action-stream-entry.js';
import { createTaskChangeStreamApplier } from '../domain/usecase/apply-task-change-stream-entry.js';
import { classifyMachineActionScope } from '../domain/usecase/classify-machine-action-scope.js';
import { createScopedActionDispatcher } from '../domain/usecase/dispatch-scoped-machine-actions.js';
import { createMachineActionStream } from '../domain/usecase/sync-machine-action-stream.js';
import { createConvexMachineActionStreamGateway } from '../inbound/action-stream/convex-machine-action-stream-gateway.js';
import { createMachineActionStreamFeed } from '../inbound/action-stream/machine-action-stream-feed.js';
import { createInboundHandlerSlot } from '../inbound/handler-slot.js';
import {
  createWorkspaceMembershipFeed,
  type WorkspaceMembershipFeed,
} from '../inbound/state-feed/workspace-membership-feed.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';
import {
  createWorkspaceStateOutboxRegistry,
  createWorkspaceStateSend,
  encodeWorkspaceStateKey,
  WORKSPACE_STATE_KINDS,
  type WorkspaceStateOutboxRegistry,
} from '../infrastructure/outbox/index.js';
import {
  createInboxStateStore,
  createScopedActionQueueStore,
  resolveInboxDbPath,
} from '../infrastructure/repository/inbox-state/index.js';
import type { AgentLogSink } from '../infrastructure/repository/log/index.js';
import { createNodeMachineActionRuntime } from '../infrastructure/runtime/node-machine-action-runtime.js';
import {
  AgentProcessManager,
  createAgentProcessService,
} from '../services/agent-process-service/index.js';
import {
  createAgentConfigRegistry,
  createAgentConfigStreamApplier,
} from '../services/chatroom-workspace-configuration-service/index.js';
import {
  createInMemoryTaskDeliverySnapshotStore,
  createTaskService,
} from '../services/service-interfaces.js';
import {
  createTaskHandoffRepository,
  createTaskStateRepository,
} from '../services/task-service/index.js';
import {
  createWorkspaceService,
  DEFAULT_WORKSPACE_SYNC_POLICY,
  type WorkspaceAgentPresenceSource,
  type WorkspaceService,
  type WorkspaceServiceOutbox,
} from '../services/workspace-service/index.js';

// ─── Default Dependencies ───────────────────────────────────────────────────

/**
 * Create production dependency implementations wiring to real infrastructure.
 * This factory uses the module-level imports already available in this file.
 */
export function createDefaultDeps(): DaemonDeps {
  return {
    backend: {
      // Placeholder — initDaemon() binds the real client after connecting.
      mutation: async () => {
        throw new Error('Backend not initialized');
      },
      query: async () => {
        throw new Error('Backend not initialized');
      },
    },
    processes: {
      kill: (pid, signal) => process.kill(pid, signal),
    },
    fs: {
      stat,
    },
    machine: {
      clearAgentPid,
      clearChatroomAgentPids,
      persistAgentPid,
      listAgentEntries,
      persistEventCursor,
      loadEventCursor,
    },
    clock: {
      now: () => Date.now(),
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    spawning: new HarnessSpawningService({ rateLimiter: new SpawnRateLimiter() }),
    // Placeholder — initDaemon() creates the real instance after context is assembled.
    agentProcessManager: null as unknown as AgentProcessManager,
  };
}

/** Logs a rejected outbox call. The outbox keeps its own retry policy, so this only reports. */
function warnOnRejection(label: string, pending: Promise<unknown>): void {
  pending.catch((error: unknown) => {
    console.warn(`[${formatTimestamp()}] ⚠️  ${label}: ${getErrorMessage(error)}`);
  });
}

/**
 * Builds the workspace-state outbox and the WorkspaceService that feeds it. Membership comes from
 * the shared feed the daemon composition also hands to the git-request source. Activity comes from
 * the agent process manager.
 */
function createWorkspaceSync(args: {
  membershipFeed: WorkspaceMembershipFeed;
  sessionId: SessionId;
  machineId: string;
  backend: DaemonDeps['backend'];
  agentProcessManager: Pick<
    AgentProcessManager,
    'listWorkspacePresences' | 'subscribeAgentPresenceChanged'
  >;
}): { workspaceService: WorkspaceService; workspaceStateOutbox: WorkspaceStateOutboxRegistry } {
  const { membershipFeed, sessionId, machineId, backend, agentProcessManager } = args;
  const { outbox: outboxPolicy } = DEFAULT_WORKSPACE_SYNC_POLICY;
  const workspaceStateOutbox = createWorkspaceStateOutboxRegistry(
    machineId,
    createWorkspaceStateSend({ sessionId, machineId, backend }),
    {
      minIntervalMsByKind: outboxPolicy.minIntervalMsByKind,
      retryDelayMs: outboxPolicy.retryDelayMs,
      maxRetryDelayMs: outboxPolicy.maxRetryDelayMs,
    }
  );
  const outbox: WorkspaceServiceOutbox = {
    enqueue: (workingDir, unit) =>
      warnOnRejection(
        `workspace-state enqueue failed for ${workingDir}`,
        workspaceStateOutbox.enqueue(encodeWorkspaceStateKey(workingDir, unit.kind), unit)
      ),
    stopKeys: (workingDir) => {
      for (const kind of WORKSPACE_STATE_KINDS) {
        warnOnRejection(
          `workspace-state stop failed for ${workingDir}`,
          workspaceStateOutbox.stop(encodeWorkspaceStateKey(workingDir, kind))
        );
      }
    },
  };
  const workspaceService = createWorkspaceService({
    membershipFeed,
    agentPresence: {
      list: () => agentProcessManager.listWorkspacePresences(),
      subscribe: (onChange) => agentProcessManager.subscribeAgentPresenceChanged(onChange),
    } satisfies WorkspaceAgentPresenceSource,
    outbox,
    sessionId,
    machineId,
    backend,
  });
  return { workspaceService, workspaceStateOutbox };
}

export function assembleDaemonSessionInit(args: {
  client: ConvexHttpClient;
  wsClient: ConvexClient;
  typedSessionId: SessionId;
  machineId: string;
  config: MachineConfig;
  convexUrl: string;
  agentServices: Map<string, RemoteAgentService>;
  cachedModels: Record<string, string[]>;
  deps: DaemonDeps;
  logSink?: AgentLogSink | undefined;
  logEvent?: ((event: Record<string, unknown>) => Promise<void>) | undefined;
}): DaemonSessionInit {
  const {
    client,
    wsClient,
    typedSessionId,
    machineId,
    config,
    convexUrl,
    agentServices,
    cachedModels,
    deps,
    logSink,
    logEvent: logEventOption,
  } = args;
  const logEvent = logEventOption ?? (async () => undefined);

  deps.backend.mutation = (endpoint, args) => client.mutation(endpoint, args);
  deps.backend.query = (endpoint, args) => client.query(endpoint, args);
  const agentLifecycleOutbox = createAgentLifecycleOutboxForSession({
    sessionId: typedSessionId,
    machineId,
    backend: deps.backend,
  });
  deps.agentProcessManager = new AgentProcessManager({
    logEvent,
    logSink,
    agentServices,
    backend: deps.backend,
    sessionId: typedSessionId,
    machineId,
    processes: deps.processes,
    clock: deps.clock,
    fs: deps.fs,
    persistence: deps.machine,
    spawning: deps.spawning,
    convexUrl,
    lifecycleOutbox: {
      enqueue: (fact) => enqueueAgentLifecycleFact(agentLifecycleOutbox, machineId, fact),
    },
  });
  const agentProcessManagerService = createAgentProcessService({
    execution: deps.agentProcessManager,
  });
  const inboxStateStore = createInboxStateStore(resolveInboxDbPath(machineId));
  const agentConfigRegistry = createAgentConfigRegistry({
    machineId,
    store: inboxStateStore,
  });
  const snapshots = createInMemoryTaskDeliverySnapshotStore();
  const taskStateRepository = createTaskStateRepository(resolveTaskStateRepositoryPath(machineId));
  const taskService = createTaskService({
    sessionId: typedSessionId,
    machineId,
    convexUrl,
    backend: deps.backend,
    configurationService: agentConfigRegistry,
    handoffRepository: createTaskHandoffRepository(resolveTaskHandoffRepositoryPath(machineId)),
    taskStateRepository,
    snapshots,
    logEvent,
  });
  // The runtime registers the command stream handler before the stream starts.
  const commandStreamHandlerSlot = createInboundHandlerSlot<AgentCommandStreamEntry>();
  const actionExecutor = createMachineActionStreamApplier({
    config: createAgentConfigStreamApplier(agentConfigRegistry),
    command: {
      reset: () => undefined,
      apply: (entry) => commandStreamHandlerSlot.dispatch(entry),
    },
    task: createTaskChangeStreamApplier(taskService),
  });
  const actionDispatcherStore = createScopedActionQueueStore(inboxStateStore);
  const machineActionRuntime = createNodeMachineActionRuntime();
  const machineActionDispatcher = createScopedActionDispatcher<MachineActionStreamEntry>({
    machineId,
    store: actionDispatcherStore,
    execute: actionExecutor,
    classify: classifyMachineActionScope,
    runtime: machineActionRuntime,
    // Config is a cheap durable projection: apply it during ingest so the
    // stream cursor and config readiness never disagree. Side-effectful
    // commands and task changes are queued per scope.
    project: (entry) => {
      if (entry.kind !== 'agent_config') return false;
      agentConfigRegistry.applyStreamEvent(entry.event);
      return true;
    },
  });
  const baseMachineActionStream = createMachineActionStream({
    machineId,
    gateway: createConvexMachineActionStreamGateway(deps.backend, typedSessionId, machineId),
    store: inboxStateStore,
    applier: machineActionDispatcher.applier,
    runtime: machineActionRuntime,
  });
  const machineActionStream = {
    start: async (feed?: Parameters<typeof baseMachineActionStream.start>[0]) => {
      machineActionDispatcher.start();
      await baseMachineActionStream.start(feed);
    },
    stop: () => {
      baseMachineActionStream.stop();
      machineActionDispatcher.stop();
    },
    appliedSeq: () => baseMachineActionStream.appliedSeq(),
  };
  const machineActionStreamFeed = createMachineActionStreamFeed({
    wsClient,
    sessionId: typedSessionId,
    machineId,
  });
  const workspaceMembershipFeed = createWorkspaceMembershipFeed({
    wsClient,
    sessionId: typedSessionId,
    machineId,
  });
  const { workspaceService, workspaceStateOutbox } = createWorkspaceSync({
    membershipFeed: workspaceMembershipFeed,
    sessionId: typedSessionId,
    machineId,
    backend: deps.backend,
    agentProcessManager: deps.agentProcessManager,
  });

  return {
    client,
    sessionId: typedSessionId,
    machineId,
    config,
    convexUrl,
    backend: deps.backend,
    fs: deps.fs,
    machine: deps.machine,
    spawning: deps.spawning,
    agentProcessManager: deps.agentProcessManager,
    agentProcessManagerService,
    taskService,
    snapshots,
    taskStateRepository,
    agentConfigRegistry,
    machineActionStream,
    machineActionDispatcher,
    commandStreamHandlerSlot,
    machineActionStreamFeed,
    agentLifecycleOutbox,
    workspaceService,
    workspaceMembershipFeed,
    workspaceStateOutbox,
    agentServices,
    lastPushedModels: Object.keys(cachedModels).length > 0 ? cachedModels : null,
    lastPushedHarnessFingerprint: harnessCapabilitiesFingerprint(
      config.availableHarnesses,
      config.harnessVersions as Record<string, unknown>
    ),
    logger: console,
    logEvent,
  };
}
