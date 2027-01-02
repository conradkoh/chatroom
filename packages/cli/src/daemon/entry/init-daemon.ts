/**
 * Daemon Initialization — validates auth and connects to Convex.
 */
// fallow-ignore-file complexity

import { BACKEND_ERROR_CODES } from '@workspace/backend/config/errorCodes.js';
import type { ConvexHttpClient } from 'convex/browser';
import { Cause, Effect, Ref, Schedule, Duration } from 'effect';

import { daemonSessionToLayers } from './daemon-layers.js';
import { assembleDaemonSessionInit, createDefaultDeps } from './daemon-session.js';
import type { DaemonSessionInit } from './daemon-types.js';
import {
  clearStaleSpawnedPidsEffect,
  reapOrphanCommandRunsEffect,
} from './handlers/daemon-restart-cleanup.js';
import { logStartupEffect } from './handlers/daemon-startup-log.js';
import type { DaemonStartupProgress } from './startup-progress.js';
import { api } from '../../api.js';
import { formatIdentityRotationNotice } from '../../commands/machine/identity-change-notice.js';
import { acquireLockWithRetry, releaseLock } from '../../commands/machine/pid.js';
import {
  checkSessionOwner,
  formatBackendCredentialOwnerLines,
  formatOwnerMismatchLines,
} from '../../infrastructure/auth/owner-check.js';
import { getSessionId, getOtherSessionUrls } from '../../infrastructure/auth/storage.js';
import {
  getConvexUrl,
  getConvexClient,
  getConvexWsClient,
} from '../../infrastructure/convex/client.js';
import { formatConvexUrlMismatchWarning } from '../../infrastructure/convex/spawn-env.js';
import { clearSupervisorState } from '../../infrastructure/machine/daemon-supervisor-state.js';
import {
  ensureMachineRegistered,
  loadMachineConfig,
  rotateMachineIdentity,
} from '../../infrastructure/machine/index.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';
import { formatAuthLoginCommand } from '../../utils/cli-command-formatting.js';
import { getConvexErrorCode, getErrorMessage } from '../../utils/convex-error.js';
import { isNetworkError, formatConnectivityError } from '../../utils/error-formatting.js';
import { formatTimestamp } from '../../utils/format-timestamp.js';
import { asConvexSessionId, type SessionId } from '../../utils/session-id.js';
import { sanitizeForTerminal } from '../../utils/terminal-safety.js';
import { initHarnessRegistry } from '../infrastructure/local/harness/registry.js';
import { getAllHarnesses } from '../infrastructure/local/harness/services/index.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';
import { cleanOrphanTempFiles } from '../infrastructure/local/process/output-store.js';
import type { AgentLogSink } from '../infrastructure/repository/log/index.js';
import { reapOrphanedProcessGroupsEffect } from '../services/service-interfaces.js';

// ─── Private Helpers ────────────────────────────────────────────────────────

/** How often (ms) to poll for auth file changes when waiting for login. */
const AUTH_POLL_INTERVAL_MS = 2000;
/** Maximum time (ms) to wait for authentication before giving up. */
const AUTH_WAIT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

const waitForAuthenticationEffect = (
  _convexUrl: string,
  startupProgress: DaemonStartupProgress | undefined,
  excludeSessionId?: SessionId
): Effect.Effect<string, unknown, never> =>
  Effect.gen(function* () {
    const startTime = Date.now();
    while (Date.now() - startTime < AUTH_WAIT_TIMEOUT_MS) {
      yield* Effect.sleep(Duration.millis(AUTH_POLL_INTERVAL_MS));
      const sessionId = yield* Effect.tryPromise({
        try: () => getSessionId(),
        catch: (e) => e,
      });
      if (sessionId && sessionId !== excludeSessionId) {
        console.log(`\n✅ Authentication detected. Resuming daemon initialization...`);
        return sessionId;
      }
    }
    return yield* Effect.sync(() => {
      startupProgress?.record('auth-machine', 'authentication timed out', {
        level: 'error',
        error: 'no session after 5 minutes',
      });
      console.error(`\n❌ Authentication timeout (5 minutes). Exiting.`);
      releaseLock();
      process.exit(1);
    });
  });

const validateAuthenticationEffect = (
  convexUrl: string,
  ownerUserId: string | undefined,
  startupProgress: DaemonStartupProgress | undefined
): Effect.Effect<string, unknown, never> =>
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

    console.error(
      `\nRun: ${formatAuthLoginCommand(convexUrl, sanitizeForTerminal(ownerUserId ?? '<userId>'))}`
    );
    console.log(`\n⏳ Waiting for authentication (timeout: 5 minutes)...`);
    return yield* waitForAuthenticationEffect(convexUrl, startupProgress);
  });

const validateSessionEffect = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  convexUrl: string,
  ownerUserId: string | undefined,
  startupProgress: DaemonStartupProgress | undefined
): Effect.Effect<SessionId, unknown, never> =>
  Effect.gen(function* () {
    const queryValidation = (session: SessionId) =>
      Effect.tryPromise({
        try: () =>
          client.query(api.cliAuth.validateSession, { sessionId: asConvexSessionId(session) }),
        catch: (e) => e,
      }).pipe(Effect.map((validation) => checkSessionOwner(validation, ownerUserId)));

    const loginCommand = formatAuthLoginCommand(
      convexUrl,
      sanitizeForTerminal(ownerUserId ?? '<userId>')
    );

    const printBackendOwnerWhenAbsent = (check: {
      readonly userId: string;
      readonly userName?: string | undefined;
    }) => {
      if (ownerUserId !== undefined) return;
      for (const line of formatBackendCredentialOwnerLines(check)) console.log(line);
    };

    const first = yield* queryValidation(sessionId);
    if (first.ok) {
      printBackendOwnerWhenAbsent(first);
      return sessionId;
    }

    if (first.kind === 'owner-mismatch') {
      for (const line of formatOwnerMismatchLines(first)) console.error(line);
      console.error(`\n   Run: chatroom auth logout`);
      console.error(`   Then: ${loginCommand}`);
    } else {
      console.error(`❌ Session invalid: ${first.reason}`);
      console.error(`\nRun: ${loginCommand}`);
    }
    console.log(`\n⏳ Waiting for re-authentication (timeout: 5 minutes)...`);

    const newSessionId = yield* waitForAuthenticationEffect(convexUrl, startupProgress, sessionId);
    const typedNewSession = newSessionId as SessionId;

    const second = yield* queryValidation(typedNewSession);
    if (second.ok) {
      printBackendOwnerWhenAbsent(second);
      return typedNewSession;
    }

    const failureDetail =
      second.kind === 'owner-mismatch'
        ? `credential owner mismatch (expected ${second.expectedUserId}, actual ${second.actualUserId})`
        : second.reason;

    yield* Effect.sync(() => {
      startupProgress?.record('auth-machine', 'session validation failed', {
        level: 'error',
        error: failureDetail,
      });
      if (second.kind === 'owner-mismatch') {
        for (const line of formatOwnerMismatchLines(second)) console.error(line);
        console.error(`\n   Run: chatroom auth logout`);
        console.error(`   Then: ${loginCommand}`);
      } else {
        console.error(`❌ New session is also invalid: ${second.reason}`);
        console.error(`\nRun: ${loginCommand}`);
      }
      releaseLock();
      process.exit(1);
    });
    // Unreachable in production: process.exit above never returns.
    return yield* Effect.die(new Error(failureDetail));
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
const failDaemonStartup = (
  startupProgress: DaemonStartupProgress | undefined,
  label: string,
  error: unknown
): Effect.Effect<never> =>
  Effect.gen(function* () {
    startupProgress?.record('auth-machine', label, { level: 'error', error });
    console.error(`❌ ${label}: ${getErrorMessage(error)}`);
    yield* Effect.sync(() => {
      releaseLock();
      process.exit(1);
    });
    return yield* Effect.die(error);
  });

/** A network failure stays in the typed channel so the retry loop owns it. */
const failOrRetry = (
  startupProgress: DaemonStartupProgress | undefined,
  error: unknown
): Effect.Effect<never, unknown> =>
  isNetworkError(error)
    ? Effect.fail(error)
    : failDaemonStartup(startupProgress, 'Machine registration failed', error);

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
  rotationUsed: Ref.Ref<boolean>,
  startupProgress: DaemonStartupProgress | undefined
): Effect.Effect<MachineConfig, unknown, never> =>
  Effect.gen(function* () {
    const first = yield* attemptMachineRegister(client, sessionId, config);
    if (first.ok) return config;

    const alreadyRotated = yield* Ref.get(rotationUsed);
    const isOwnershipConflict =
      getConvexErrorCode(first.error) === BACKEND_ERROR_CODES.MACHINE_OWNED_BY_ANOTHER_USER;
    if (!isOwnershipConflict || alreadyRotated) {
      return yield* failOrRetry(startupProgress, first.error);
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
      return yield* failDaemonStartup(
        startupProgress,
        'Machine identity reset failed',
        rotation.error
      );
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
      return yield* failOrRetry(startupProgress, second.error);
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
  ownerUserId: string | undefined,
  rotationUsed: Ref.Ref<boolean>,
  startupProgress: DaemonStartupProgress | undefined
): Effect.Effect<ConnectOnceResult, unknown, never> =>
  Effect.gen(function* () {
    const typedSessionId = yield* validateSessionEffect(
      client,
      sessionId as SessionId,
      convexUrl,
      ownerUserId,
      startupProgress
    );
    const initialConfig = yield* setupMachineEffect();

    initHarnessRegistry();
    const agentServices = new Map<string, RemoteAgentService>(
      getAllHarnesses().map((s) => [s.id, s])
    );

    const config = yield* registerMachineEffect(
      client,
      typedSessionId,
      initialConfig,
      rotationUsed,
      startupProgress
    );
    const { machineId } = config;
    const cachedModels = yield* fetchCachedMachineModelsEffect(client, typedSessionId, machineId);
    yield* connectDaemonEffect(client, typedSessionId, machineId, startupProgress);

    return { typedSessionId, config, machineId, agentServices, cachedModels };
  });

/** Mark the daemon online after connecting to the backend. */
const connectDaemonEffect = (
  client: ConvexHttpClient,
  sessionId: SessionId,
  machineId: string,
  startupProgress: DaemonStartupProgress | undefined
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
        startupProgress?.record('auth-machine', 'daemon online update failed', {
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
  convexUrl: string,
  ownerUserId: string | undefined,
  startupProgress: DaemonStartupProgress | undefined
): Effect.Effect<ConnectResult, never, never> =>
  Effect.gen(function* () {
    const retrySec = CONNECTION_RETRY_INTERVAL_MS / 1000;
    const attemptRef = yield* Ref.make(0);
    // One rotation per startup process, shared by every network retry attempt.
    const rotationUsed = yield* Ref.make(false);

    const connectOnce = Effect.gen(function* () {
      yield* Ref.update(attemptRef, (n) => n + 1);
      return yield* connectOnceEffect(
        client,
        sessionId,
        convexUrl,
        ownerUserId,
        rotationUsed,
        startupProgress
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(attemptRef), (currentAttempt) => {
          if (isNetworkError(error))
            return Effect.fail(new NetworkRetryError(error, currentAttempt));
          startupProgress?.record('auth-machine', 'authentication or machine registration failed', {
            level: 'error',
            error,
          });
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
export const initDaemonEffect = (
  options: InitDaemonOptions
): Effect.Effect<DaemonSessionInit, unknown, never> =>
  Effect.gen(function* () {
    const { ownerUserId, logSink, logEvent, startupProgress } = options;
    // Best-effort: attach the local machine id before the first entry, so early
    // progress is visible while authentication and registration run.
    const localMachineId = yield* Effect.promise(async () => {
      try {
        return (await loadMachineConfig())?.machineId;
      } catch {
        return undefined;
      }
    });
    if (localMachineId) startupProgress?.bindMachineId(localMachineId);

    const lockAcquired = yield* Effect.tryPromise({
      try: () => acquireLockWithRetry(),
      catch: (error) => {
        startupProgress?.record('lock-cleanup', 'startup lock acquire failed', {
          level: 'error',
          error,
        });
        return error;
      },
    });
    if (!lockAcquired) {
      startupProgress?.record('lock-cleanup', 'startup lock is held by another process', {
        level: 'error',
      });
      return yield* Effect.sync(() => {
        process.exit(1);
      });
    }

    // A foreground start owns its own life cycle: clear a previous supervisor's
    // failed state so the status cannot inherit it. A supervised worker leaves
    // the supervisor state untouched.
    if (process.env.CHATROOM_DAEMON_SUPERVISED !== '1') {
      yield* Effect.sync(() => {
        try {
          clearSupervisorState();
        } catch {
          // Best effort: the state file may be unreadable or read-only.
        }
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
        startupProgress?.record('lock-cleanup', 'startup cleanup failed', {
          level: 'error',
          error,
        });
        return error;
      },
    });
    startupProgress?.record('lock-cleanup', 'startup lock acquired and cleanup complete');

    const convexUrl = getConvexUrl();
    console.log(`[${formatTimestamp()}] 🌐 Resolved Convex URL: ${convexUrl}`);
    const mismatchWarning = formatConvexUrlMismatchWarning(convexUrl);
    if (mismatchWarning) console.warn(`[${formatTimestamp()}] ${mismatchWarning}`);

    const sessionId = yield* validateAuthenticationEffect(convexUrl, ownerUserId, startupProgress);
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
      yield* connectWithRetryEffect(client, sessionId, convexUrl, ownerUserId, startupProgress);
    startupProgress?.bindMachineId(machineId);
    startupProgress?.record('auth-machine', 'authentication and machine registration complete');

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
      logSink,
      logEvent,
    });

    yield* logStartupEffect(cachedModels).pipe(Effect.provide(daemonSessionToLayers(init)));
    init.agentProcessManagerService.startProcessing();
    yield* cleanPreviousDaemonStateEffect(init);

    return init;
  });

/** Thin wrapper — daemon-start/index.ts and tests still import this. */
export type InitDaemonOptions = {
  ownerUserId?: string | undefined;
  logSink?: AgentLogSink | undefined;
  logEvent?: ((event: Record<string, unknown>) => Promise<void>) | undefined;
  startupProgress?: DaemonStartupProgress | undefined;
};
export async function initDaemon(options: InitDaemonOptions): Promise<DaemonSessionInit> {
  return Effect.runPromise(initDaemonEffect(options));
}
