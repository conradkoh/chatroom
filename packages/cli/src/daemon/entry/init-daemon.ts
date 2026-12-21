/**
 * Daemon Initialization — validates auth and connects to Convex.
 */
// fallow-ignore-file complexity

import { stat } from 'node:fs/promises';

import { BACKEND_ERROR_CODES } from '@workspace/backend/config/errorCodes.js';
import type { ConvexClient, ConvexHttpClient } from 'convex/browser';
import { Cause, Effect, Ref, Schedule, Duration } from 'effect';

import {
  createAgentLifecycleOutboxForSession,
  enqueueAgentLifecycleFact,
} from './agent-lifecycle-outbox-runtime.js';
import { harnessCapabilitiesFingerprint } from './capabilities-snapshot.js';
import type { DaemonDeps } from './daemon-deps.js';
import { daemonSessionToLayers } from './daemon-layers.js';
import { asConvexSessionId } from './daemon-types.js';
import type { DaemonSessionInit, SessionId } from './daemon-types.js';
import { formatTimestamp } from './daemon-utils.js';
import { reapOrphanedProcessGroupsEffect } from './handlers/orphan-tracker.js';
import { resolveTaskHandoffRepositoryPath } from './task-handoff-repository-path.js';
import { api } from '../../api.js';
import { DaemonEventBus } from './events/event-bus.js';
import { registerEventListenersEffect } from './events/register-listeners.js';
import {
  clearStaleSpawnedPidsEffect,
  reapOrphanCommandRunsEffect,
} from './handlers/daemon-restart-cleanup.js';
import { logStartupEffect } from './handlers/daemon-startup-log.js';
import { cleanOrphanTempFiles } from './handlers/process/output-store.js';
import type { DaemonStartupProgress } from './startup-progress.js';
import { formatIdentityRotationNotice } from '../../commands/machine/identity-change-notice.js';
import { acquireLockWithRetry, releaseLock } from '../../commands/machine/pid.js';
import { getSessionId, getOtherSessionUrls } from '../../infrastructure/auth/storage.js';
import {
  getConvexUrl,
  getConvexClient,
  getConvexWsClient,
} from '../../infrastructure/convex/client.js';
import { formatConvexUrlMismatchWarning } from '../../infrastructure/convex/spawn-env.js';
import type { AgentLogSink } from '../../infrastructure/log-server/index.js';
import {
  clearAgentPid,
  clearChatroomAgentPids,
  ensureMachineRegistered,
  listAgentEntries,
  loadMachineConfig,
  persistAgentPid,
  persistEventCursor,
  loadEventCursor,
  rotateMachineIdentity,
} from '../../infrastructure/machine/index.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';
import {
  SpawnRateLimiter,
  HarnessSpawningService,
} from '../../infrastructure/services/harness-spawning/index.js';
import { formatAuthLoginCommand } from '../../utils/cli-command-formatting.js';
import { getConvexErrorCode, getErrorMessage } from '../../utils/convex-error.js';
import { isNetworkError, formatConnectivityError } from '../../utils/error-formatting.js';
import { createAgentConfigInboxFeed } from '../inbound/state-feed/agent-config-inbox-feed.js';
import {
  createWorkspaceMembershipFeed,
  type WorkspaceMembershipFeed,
} from '../inbound/state-feed/workspace-membership-feed.js';
import { initHarnessRegistry } from '../infrastructure/local/harness/registry.js';
import { getAllHarnesses } from '../infrastructure/local/harness/services/index.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';
import {
  createWorkspaceStateOutboxRegistry,
  createWorkspaceStateSend,
  encodeWorkspaceStateKey,
  WORKSPACE_STATE_KINDS,
  type WorkspaceStateOutboxRegistry,
} from '../infrastructure/outbox/index.js';
import {
  AgentProcessManager,
  createAgentProcessService,
} from '../services/agent-process-service/index.js';
import { createAgentConfigRegistry } from '../services/chatroom-workspace-configuration-service/index.js';
import {
  createInMemoryTaskDeliverySnapshotStore,
  createTaskService,
} from '../services/service-interfaces.js';
import { createTaskHandoffRepository } from '../services/task-service/index.js';
import {
  createWorkspaceService,
  DEFAULT_WORKSPACE_SYNC_POLICY,
  type WorkspaceAgentPresenceSource,
  type WorkspaceService,
  type WorkspaceServiceOutbox,
} from '../services/workspace-service/index.js';

// ─── Private Helpers ────────────────────────────────────────────────────────

// ─── Model Discovery ────────────────────────────────────────────────────────

/**
 * Discover available models from a single harness.
 * Returns installed=false when the harness is not present on the machine.
 */
export async function discoverModelsForHarness(
  harness: string,
  service: RemoteAgentService
): Promise<{ harness: string; models: string[]; installed: boolean }> {
  const installed = await service.isInstalled();
  if (!installed) {
    return { harness, models: [], installed: false };
  }

  try {
    const models = await service.listModels();
    return { harness, models, installed: true };
  } catch (reason) {
    console.warn(
      JSON.stringify({
        event: 'discover-models-error',
        harness,
        reason: getErrorMessage(reason),
      })
    );
    return { harness, models: [], installed: true };
  }
}

/**
 * Discover available models from all installed remote agent services.
 * Non-critical: returns empty record on failure per harness.
 */
const discoverModelsEffect = (
  agentServices: Map<string, RemoteAgentService>
): Effect.Effect<Record<string, string[]>, never, never> =>
  Effect.gen(function* () {
    const discoverOne = ([harness, service]: [string, RemoteAgentService]) =>
      Effect.promise(() => discoverModelsForHarness(harness, service)).pipe(
        Effect.map((result) => {
          if (!result.installed) {
            return undefined;
          }
          return { harness: result.harness, models: result.models };
        })
      );

    const results = yield* Effect.forEach(Array.from(agentServices.entries()), discoverOne, {
      concurrency: 'unbounded',
    });

    const discovered: Record<string, string[]> = {};
    for (const result of results) {
      if (result) {
        discovered[result.harness] = result.models;
      }
    }
    return discovered;
  });

/** Thin wrapper — tests and models-refresh.ts still import this. */
export async function discoverModels(
  agentServices: Map<string, RemoteAgentService>
): Promise<Record<string, string[]>> {
  return Effect.runPromise(discoverModelsEffect(agentServices));
}

// ─── Default Dependencies ───────────────────────────────────────────────────

/**
 * Create production dependency implementations wiring to real infrastructure.
 * This factory uses the module-level imports already available in this file.
 */
function createDefaultDeps(): DaemonDeps {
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

/** How often (ms) to poll for auth file changes when waiting for login. */
const AUTH_POLL_INTERVAL_MS = 2000;
/** Maximum time (ms) to wait for authentication before giving up. */
const AUTH_WAIT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

const waitForAuthenticationEffect = (_convexUrl: string): Effect.Effect<string, unknown, never> =>
  Effect.gen(function* () {
    const startTime = Date.now();
    while (Date.now() - startTime < AUTH_WAIT_TIMEOUT_MS) {
      yield* Effect.sleep(Duration.millis(AUTH_POLL_INTERVAL_MS));
      const sessionId = yield* Effect.tryPromise({
        try: () => getSessionId(),
        catch: (e) => e,
      });
      if (sessionId) {
        console.log(`\n✅ Authentication detected. Resuming daemon initialization...`);
        return sessionId;
      }
    }
    return yield* Effect.sync(() => {
      activeStartupProgress?.record('auth-machine', 'authentication timed out', {
        level: 'error',
        error: 'no session after 5 minutes',
      });
      console.error(`\n❌ Authentication timeout (5 minutes). Exiting.`);
      releaseLock();
      process.exit(1);
    });
  });

const validateAuthenticationEffect = (convexUrl: string): Effect.Effect<string, unknown, never> =>
  Effect.gen(function* () {
    const sessionId = yield* Effect.tryPromise({
      try: () => getSessionId(),
      catch: (e) => e,
    });
    if (sessionId) {
      return sessionId;
    }

    const otherUrls = yield* Effect.tryPromise({
      try: () => getOtherSessionUrls(),
      catch: (e) => e,
    });
    console.error(`❌ Not authenticated for: ${convexUrl}`);

    if (otherUrls.length > 0) {
      console.error(`\n💡 You have sessions for other environments:`);
      for (const url of otherUrls) {
        console.error(`   • ${url}`);
      }
    }

    console.error(`\nRun: ${formatAuthLoginCommand(convexUrl)}`);
    console.log(`\n⏳ Waiting for authentication (timeout: 5 minutes)...`);
    return yield* waitForAuthenticationEffect(convexUrl);
  });

const validateSessionEffect = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  convexUrl: string
): Effect.Effect<SessionId, unknown, never> =>
  Effect.gen(function* () {
    const validation = yield* Effect.tryPromise({
      try: () =>
        client.query(api.cliAuth.validateSession, { sessionId: asConvexSessionId(sessionId) }),
      catch: (e) => e,
    });

    if (validation.valid) {
      return sessionId;
    }

    console.error(`❌ Session invalid: ${validation.reason}`);
    console.error(`\nRun: ${formatAuthLoginCommand(convexUrl)}`);
    console.log(`\n⏳ Waiting for re-authentication (timeout: 5 minutes)...`);

    const newSessionId = yield* waitForAuthenticationEffect(convexUrl);
    const typedNewSession = newSessionId as SessionId;

    const revalidation = yield* Effect.tryPromise({
      try: () =>
        client.query(api.cliAuth.validateSession, {
          sessionId: asConvexSessionId(typedNewSession),
        }),
      catch: (e) => e,
    });

    if (!revalidation.valid) {
      return yield* Effect.sync(() => {
        activeStartupProgress?.record('auth-machine', 'session validation failed', {
          level: 'error',
          error: revalidation.reason,
        });
        console.error(`❌ New session is also invalid: ${revalidation.reason}`);
        console.error(`\nRun: ${formatAuthLoginCommand(convexUrl)}`);
        releaseLock();
        process.exit(1);
      });
    }

    return typedNewSession;
  });

const setupMachineEffect = (): Effect.Effect<MachineConfig, unknown, never> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => ensureMachineRegistered({ allowCreate: true }),
      catch: (e) => e,
    });

    const config = yield* Effect.tryPromise({
      try: () => loadMachineConfig(),
      catch: (e) => e,
    });

    if (!config) {
      return yield* Effect.die(
        new Error('Machine config missing after ensureMachineRegistered — this should not happen')
      );
    }

    return config;
  });

/** One error-preserving `machines.register` attempt. */
type RegisterAttempt = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

const attemptMachineRegister = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  target: MachineConfig
): Effect.Effect<RegisterAttempt, never, never> =>
  Effect.tryPromise({
    try: async () => {
      await client.mutation(api.machines.register, {
        sessionId: asConvexSessionId(sessionId),
        machineId: target.machineId,
        hostname: target.hostname,
        os: target.os,
        availableHarnesses: target.availableHarnesses,
        harnessVersions: target.harnessVersions,
      });
    },
    // Keep the backend error intact: function-form tryPromise would replace it
    // with the fixed message "An error occurred in Effect.tryPromise".
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onSuccess: () => ({ ok: true as const }),
      onFailure: (error) => ({ ok: false as const, error }),
    })
  );

/** Print one real error, release the lock and exit 1. Never returns in production. */
const failDaemonStartup = (label: string, error: unknown): Effect.Effect<never> =>
  Effect.gen(function* () {
    activeStartupProgress?.record('auth-machine', label, { level: 'error', error });
    console.error(`❌ ${label}: ${getErrorMessage(error)}`);
    yield* Effect.sync(() => {
      releaseLock();
      process.exit(1);
    });
    return yield* Effect.die(error);
  });

/** A network failure stays in the typed channel so the retry loop owns it. */
const failOrRetry = (error: unknown): Effect.Effect<never, unknown> =>
  isNetworkError(error)
    ? Effect.fail(error)
    : failDaemonStartup('Machine registration failed', error);

/**
 * Register machine metadata with the backend — models are refreshed in the background.
 *
 * A foreign-owned local identity is rotated once per startup and retried once.
 * Any other non-network failure is fatal, so `markDaemonOnline` cannot produce
 * a second, misleading error.
 */
const registerMachineEffect = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  config: MachineConfig,
  rotationUsed: Ref.Ref<boolean>
): Effect.Effect<MachineConfig, unknown, never> =>
  Effect.gen(function* () {
    const first = yield* attemptMachineRegister(client, sessionId, config);
    if (first.ok) return config;

    const alreadyRotated = yield* Ref.get(rotationUsed);
    const isOwnershipConflict =
      getConvexErrorCode(first.error) === BACKEND_ERROR_CODES.MACHINE_OWNED_BY_ANOTHER_USER;
    if (!isOwnershipConflict || alreadyRotated) {
      return yield* failOrRetry(first.error);
    }

    yield* Ref.set(rotationUsed, true);
    const rotation = yield* Effect.tryPromise({
      try: () => rotateMachineIdentity(),
      catch: (error) => error,
    }).pipe(
      Effect.match({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (error) => ({ ok: false as const, error }),
      })
    );
    if (!rotation.ok) {
      return yield* failDaemonStartup('Machine identity reset failed', rotation.error);
    }

    yield* Effect.sync(() => {
      for (const line of formatIdentityRotationNotice({
        convexUrl: getConvexUrl(),
        previousMachineId: rotation.value.previous.machineId,
        nextMachineId: rotation.value.next.machineId,
        reason: getErrorMessage(first.error),
      })) {
        console.log(`[${formatTimestamp()}] ${line}`);
      }
    });

    const second = yield* attemptMachineRegister(client, sessionId, rotation.value.next);
    if (!second.ok) {
      return yield* failOrRetry(second.error);
    }
    return rotation.value.next;
  });

const fetchCachedMachineModelsEffect = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string
): Effect.Effect<Record<string, string[]>, never, never> =>
  Effect.tryPromise({
    try: () =>
      client.query(api.machines.getMachineModels, {
        sessionId: asConvexSessionId(sessionId),
        machineId,
      }),
    catch: (e) => e,
  }).pipe(
    Effect.map((result) => result?.availableModels ?? {}),
    Effect.catch(() => Effect.succeed({} as Record<string, string[]>))
  );

type ConnectOnceResult = {
  typedSessionId: SessionId;
  config: MachineConfig;
  machineId: string;
  agentServices: Map<string, RemoteAgentService>;
  cachedModels: Record<string, string[]>;
};

const connectOnceEffect = (
  client: ConvexHttpClient,
  sessionId: string,
  convexUrl: string,
  rotationUsed: Ref.Ref<boolean>
): Effect.Effect<ConnectOnceResult, unknown, never> =>
  Effect.gen(function* () {
    const typedSessionId = yield* validateSessionEffect(client, sessionId as SessionId, convexUrl);
    const initialConfig = yield* setupMachineEffect();

    initHarnessRegistry();
    const agentServices = new Map<string, RemoteAgentService>(
      getAllHarnesses().map((s) => [s.id, s])
    );

    const config = yield* registerMachineEffect(
      client,
      typedSessionId,
      initialConfig,
      rotationUsed
    );
    const { machineId } = config;
    const cachedModels = yield* fetchCachedMachineModelsEffect(client, typedSessionId, machineId);
    yield* connectDaemonEffect(client, typedSessionId, machineId);

    return { typedSessionId, config, machineId, agentServices, cachedModels };
  });

let activeLogSink: AgentLogSink | undefined;
let activeLogEvent: ((event: Record<string, unknown>) => Promise<void>) | undefined;
let activeStartupProgress: DaemonStartupProgress | undefined;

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

function assembleDaemonSessionInit(args: {
  client: ConvexHttpClient;
  wsClient: ConvexClient;
  typedSessionId: SessionId;
  machineId: string;
  config: MachineConfig;
  convexUrl: string;
  agentServices: Map<string, RemoteAgentService>;
  cachedModels: Record<string, string[]>;
  deps: DaemonDeps;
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
  } = args;

  deps.backend.mutation = (endpoint, args) => client.mutation(endpoint, args);
  deps.backend.query = (endpoint, args) => client.query(endpoint, args);
  const agentLifecycleOutbox = createAgentLifecycleOutboxForSession({
    sessionId: typedSessionId,
    machineId,
    backend: deps.backend,
  });
  deps.agentProcessManager = new AgentProcessManager({
    logEvent: activeLogEvent ?? (async () => undefined),
    logSink: activeLogSink,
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
  const agentConfigRegistry = createAgentConfigRegistry({
    sessionId: typedSessionId,
    machineId,
    backend: deps.backend,
  });
  const agentConfigInboxFeed = createAgentConfigInboxFeed({
    wsClient,
    sessionId: typedSessionId,
    machineId,
  });
  const workspaceMembershipFeed = createWorkspaceMembershipFeed({
    wsClient,
    sessionId: typedSessionId,
    machineId,
  });
  const snapshots = createInMemoryTaskDeliverySnapshotStore();
  const taskService = createTaskService({
    sessionId: typedSessionId,
    machineId,
    convexUrl,
    backend: deps.backend,
    configurationService: agentConfigRegistry,
    handoffRepository: createTaskHandoffRepository(resolveTaskHandoffRepositoryPath(machineId)),
    snapshots,
    logEvent: activeLogEvent ?? (async () => undefined),
    lifecycleOutbox: {
      enqueue: (fact) => enqueueAgentLifecycleFact(agentLifecycleOutbox, machineId, fact),
    },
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
    agentConfigRegistry,
    agentConfigInboxFeed,
    agentLifecycleOutbox,
    workspaceService,
    workspaceMembershipFeed,
    workspaceStateOutbox,
    events: new DaemonEventBus(),
    agentServices,
    lastPushedModels: Object.keys(cachedModels).length > 0 ? cachedModels : null,
    lastPushedHarnessFingerprint: harnessCapabilitiesFingerprint(
      config.availableHarnesses,
      config.harnessVersions as Record<string, unknown>
    ),
    logger: console,
    logEvent: activeLogEvent ?? (async () => undefined),
  };
}

/** Mark the daemon online after connecting to the backend. */
const connectDaemonEffect = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string
): Effect.Effect<void, unknown, never> =>
  Effect.tryPromise({
    try: () =>
      client.mutation(api.machines.markDaemonOnline, {
        sessionId: asConvexSessionId(sessionId),
        machineId,
      }),
    catch: (e) => e,
  }).pipe(
    Effect.catch((error) => {
      if (isNetworkError(error)) {
        // Do NOT log — connectOnce retry loop owns failure logging
        return Effect.fail(error);
      }
      return Effect.sync(() => {
        activeStartupProgress?.record('auth-machine', 'daemon online update failed', {
          level: 'error',
          error,
        });
        console.error(`❌ Failed to update daemon status: ${getErrorMessage(error)}`);
        releaseLock();
        process.exit(1);
      });
    })
  );

const cleanPreviousDaemonStateEffect = (
  init: DaemonSessionInit
): Effect.Effect<void, never, never> =>
  Effect.gen(function* () {
    yield* Effect.catchCause(
      Effect.gen(function* () {
        yield* clearStaleSpawnedPidsEffect().pipe(Effect.provide(daemonSessionToLayers(init)));
        console.log('   🧹 Queued stale agent PID cleanup');
      }),
      (cause) =>
        Effect.sync(() => {
          console.log(`   ⚠️  Failed to clear stale PIDs: ${getErrorMessage(Cause.squash(cause))}`);
        })
    );

    yield* Effect.catchCause(
      Effect.gen(function* () {
        const reapedCount = yield* reapOrphanCommandRunsEffect().pipe(
          Effect.provide(daemonSessionToLayers(init))
        );
        if (reapedCount > 0) {
          console.log(
            `   🧹 Reaped ${reapedCount} command run(s) from previous daemon run (marked as daemon-restart)`
          );
        }
      }),
      (cause) =>
        Effect.sync(() => {
          console.warn(
            `   ⚠️  Failed to reap orphan command runs: ${getErrorMessage(Cause.squash(cause))}`
          );
        })
    );
  });

// ─── Constants ──────────────────────────────────────────────────────────────

/** Fixed interval (ms) between connection retry attempts when backend is unreachable. */
// fallow-ignore-next-line unused-export
export const CONNECTION_RETRY_INTERVAL_MS = 10_000;

// ─── Tagged error for network retries ───────────────────────────────────────

/**
 * Wraps a network error so Effect.retry can distinguish it from fatal errors.
 * Only instances of this type trigger the retry loop in initDaemon.
 */
class NetworkRetryError {
  readonly _tag = 'NetworkRetryError' as const;
  constructor(
    readonly cause: unknown,
    readonly attempt: number
  ) {}
}

// ─── Connection Retry ────────────────────────────────────────────────────────

type ConnectResult = ConnectOnceResult & { attempt: number };

const connectWithRetryEffect = (
  client: ConvexHttpClient,
  sessionId: string,
  convexUrl: string
): Effect.Effect<ConnectResult, never, never> =>
  Effect.gen(function* () {
    const retrySec = CONNECTION_RETRY_INTERVAL_MS / 1000;
    const attemptRef = yield* Ref.make(0);
    // One rotation per startup process, shared by every network retry attempt.
    const rotationUsed = yield* Ref.make(false);

    const connectOnce = Effect.gen(function* () {
      yield* Ref.update(attemptRef, (n) => n + 1);
      return yield* connectOnceEffect(client, sessionId, convexUrl, rotationUsed);
    }).pipe(
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(attemptRef), (currentAttempt) => {
          if (isNetworkError(error))
            return Effect.fail(new NetworkRetryError(error, currentAttempt));
          activeStartupProgress?.record(
            'auth-machine',
            'authentication or machine registration failed',
            { level: 'error', error }
          );
          return Effect.die(error);
        })
      )
    );

    const retrySchedule = Schedule.fixed(Duration.millis(CONNECTION_RETRY_INTERVAL_MS));

    const connectWithRetry = connectOnce.pipe(
      Effect.tapError((retryErr) =>
        Effect.gen(function* () {
          const { cause, attempt: failedAttempt } = retryErr;
          if (failedAttempt === 1) {
            formatConnectivityError(cause, convexUrl);
            console.log(
              `[${formatTimestamp()}] ⏳ Backend not reachable. Retrying every ${retrySec}s...`
            );
          } else {
            console.log(
              `[${formatTimestamp()}] ❌ Backend still unreachable (attempt ${failedAttempt}, retrying in ${retrySec}s)`
            );
          }
        })
      ),
      Effect.retry(retrySchedule)
    );

    const result = yield* connectWithRetry.pipe(Effect.catch((e) => Effect.die(e)));
    const attempt = yield* Ref.get(attemptRef);

    if (attempt > 1) {
      console.log(`[${formatTimestamp()}] ✅ Backend reachable again at ${convexUrl}`);
    }

    return { ...result, attempt };
  });

// ─── Initialization ─────────────────────────────────────────────────────────

/**
 * Initialize the daemon: validate auth and connect to Convex.
 * Retries with a fixed 1-second interval on network errors.
 * Returns the DaemonSessionInit if successful, or exits the process on fatal failure.
 */
export const initDaemonEffect: Effect.Effect<DaemonSessionInit, unknown, never> = Effect.gen(
  function* () {
    // Best-effort: attach the local machine id before the first entry, so early
    // progress is visible while authentication and registration run.
    const localMachineId = yield* Effect.promise(async () => {
      try {
        return (await loadMachineConfig())?.machineId;
      } catch {
        return undefined;
      }
    });
    if (localMachineId) activeStartupProgress?.bindMachineId(localMachineId);

    const lockAcquired = yield* Effect.tryPromise({
      try: () => acquireLockWithRetry(),
      catch: (error) => {
        activeStartupProgress?.record('lock-cleanup', 'startup lock acquire failed', {
          level: 'error',
          error,
        });
        return error;
      },
    });
    if (!lockAcquired) {
      activeStartupProgress?.record('lock-cleanup', 'startup lock is held by another process', {
        level: 'error',
      });
      return yield* Effect.sync(() => {
        process.exit(1);
      });
    }

    const { reaped } = yield* reapOrphanedProcessGroupsEffect;
    if (reaped > 0) {
      console.log(
        `[${formatTimestamp()}] Reaped ${reaped} orphaned process group(s) from previous daemon run`
      );
    }

    yield* Effect.tryPromise({
      try: () => cleanOrphanTempFiles(),
      catch: (error) => {
        activeStartupProgress?.record('lock-cleanup', 'startup cleanup failed', {
          level: 'error',
          error,
        });
        return error;
      },
    });
    activeStartupProgress?.record('lock-cleanup', 'startup lock acquired and cleanup complete');

    const convexUrl = getConvexUrl();
    console.log(`[${formatTimestamp()}] 🌐 Resolved Convex URL: ${convexUrl}`);
    const mismatchWarning = formatConvexUrlMismatchWarning(convexUrl);
    if (mismatchWarning) console.warn(`[${formatTimestamp()}] ${mismatchWarning}`);

    const sessionId = yield* validateAuthenticationEffect(convexUrl);
    const client = yield* Effect.tryPromise({
      try: () => getConvexClient(),
      catch: (e) => e,
    });
    // Same singleton that startDaemon hands to the runtime; the workspace activity source subscribes on it.
    const wsClient = yield* Effect.tryPromise({
      try: () => getConvexWsClient(),
      catch: (e) => e,
    });

    const { typedSessionId, config, machineId, agentServices, cachedModels } =
      yield* connectWithRetryEffect(client, sessionId, convexUrl);
    activeStartupProgress?.bindMachineId(machineId);
    activeStartupProgress?.record(
      'auth-machine',
      'authentication and machine registration complete'
    );

    const init = assembleDaemonSessionInit({
      client,
      wsClient,
      typedSessionId,
      machineId,
      config,
      convexUrl,
      agentServices,
      cachedModels,
      deps: createDefaultDeps(),
    });

    yield* registerEventListenersEffect().pipe(Effect.provide(daemonSessionToLayers(init)));
    yield* logStartupEffect(cachedModels).pipe(Effect.provide(daemonSessionToLayers(init)));
    init.agentProcessManagerService.startProcessing();
    yield* cleanPreviousDaemonStateEffect(init);

    return init;
  }
);

/** Thin wrapper — daemon-start/index.ts and tests still import this. */
export type InitDaemonOptions = {
  logSink?: AgentLogSink | undefined;
  logEvent?: ((event: Record<string, unknown>) => Promise<void>) | undefined;
  startupProgress?: DaemonStartupProgress | undefined;
};
export async function initDaemon(options: InitDaemonOptions = {}): Promise<DaemonSessionInit> {
  activeLogSink = options.logSink;
  activeLogEvent = options.logEvent;
  activeStartupProgress = options.startupProgress;
  return Effect.runPromise(initDaemonEffect);
}
