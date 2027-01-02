/**
 * `chatroom machine daemon start --background`
 *
 * Spawns one detached supervisor that owns the daemon worker, then waits up to
 * `DAEMON_ACTION_WAIT_MS` for the daemon to run or fail. The supervisor and
 * worker survive this command's exit.
 */

import { chmodSync, closeSync, openSync } from 'node:fs';

import {
  DAEMON_ACTION_WAIT_MS,
  daemonHttpPort,
  deriveDaemonStatus,
  formatDaemonStartCommand,
  isHttpDaemonUrl,
  isLocalDaemonHost,
  withActionFailure,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonFailureCode,
  DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';

import { buildChatroomSpawnEnv } from '../../../infrastructure/convex/spawn-env.js';
import {
  ensureChatroomStateDir,
  getDaemonLogPath,
} from '../../../infrastructure/machine/daemon-supervisor-state.js';
import type { DaemonActionDeps } from '../daemon-action-deps.js';
import {
  DETACHED_START_REFUSAL,
  createDefaultDaemonActionDeps,
  printDaemonCommandResult,
} from '../daemon-action-deps.js';
import {
  collectDaemonStatusFacts,
  isRunningDaemonState,
  parseDaemonFormat,
  resolveDaemonUrlOption,
} from '../daemon-status.js';

export type DaemonStartBackgroundOptions = {
  ownerUserId?: string | undefined;
  daemonUrl?: string | undefined;
  format?: string | undefined;
};

export type DaemonBackgroundResult = {
  exitCode: 0 | 1;
  snapshot: DaemonStatusSnapshot;
};

/** The action that waits for the daemon. It selects the failure code. */
export type DaemonBackgroundAction = 'start' | 'restart';

type DaemonNonRunningCause = 'stopped' | 'timeout';

const ACTION_FAILURE_CODES: Record<
  DaemonBackgroundAction,
  Record<DaemonNonRunningCause, DaemonFailureCode>
> = {
  start: { stopped: 'START_FAILED', timeout: 'START_TIMEOUT' },
  restart: { stopped: 'RESTART_FAILED', timeout: 'RESTART_TIMEOUT' },
};

const WAIT_POLL_MS = 250;
const LOG_FILE_MODE = 0o600;

/** An existing cause, such as RESTART_LIMIT_REACHED, stays visible. */
function keepsExistingFailure(snapshot: DaemonStatusSnapshot): boolean {
  return snapshot.state === 'failed' && snapshot.failure !== null;
}

function notRunningResult(
  action: DaemonBackgroundAction,
  cause: DaemonNonRunningCause,
  snapshot: DaemonStatusSnapshot
): DaemonBackgroundResult {
  return {
    exitCode: 1,
    snapshot: withActionFailure(snapshot, {
      code: ACTION_FAILURE_CODES[action][cause],
      detail: null,
      fallbackCommand: formatDaemonStartCommand(snapshot.ownerUserId),
    }),
  };
}

/**
 * Core of the background start. It never prints; `restart` and `update` reuse
 * it and print one combined result.
 */
// fallow-ignore-next-line complexity
export async function daemonStartBackgroundCore(
  options: DaemonStartBackgroundOptions,
  deps: DaemonActionDeps,
  action: DaemonBackgroundAction
): Promise<DaemonBackgroundResult> {
  const daemonUrl = resolveDaemonUrlOption(options.daemonUrl, deps.resolvePort);
  const expectedOwnerUserId = options.ownerUserId ?? null;
  const factsInput = { daemonUrl, expectedOwnerUserId };
  const urlValid = isHttpDaemonUrl(daemonUrl) && isLocalDaemonHost(daemonUrl);
  const port = urlValid ? daemonHttpPort(daemonUrl) : null;
  if (!urlValid || port === null) {
    const snapshot = deriveDaemonStatus(await collectDaemonStatusFacts(factsInput, deps.status));
    return { exitCode: 1, snapshot };
  }

  const entry = deps.resolveEntry();
  if (entry === undefined) {
    throw new Error('Cannot resolve the CLI entry point.');
  }

  const previousRunId = (await deps.status.readSupervisor()).state?.runId ?? null;

  ensureChatroomStateDir();
  const logPath = getDaemonLogPath();
  const logFd = openSync(logPath, 'a', LOG_FILE_MODE);
  chmodSync(logPath, LOG_FILE_MODE);
  let child;
  try {
    const args = [
      entry,
      'machine',
      'daemon',
      'supervise',
      '--daemon-url',
      daemonUrl,
      ...(options.ownerUserId === undefined ? [] : ['--owner-user-id', options.ownerUserId]),
    ];
    child = deps.spawn(process.execPath, args, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: buildChatroomSpawnEnv(deps.convexUrl(), { CHATROOM_LOCAL_WEB_PORT: String(port) }),
    });
  } finally {
    closeSync(logFd);
  }
  child.unref();

  const deadline = deps.now() + DAEMON_ACTION_WAIT_MS;
  for (;;) {
    const facts = await collectDaemonStatusFacts(factsInput, deps.status);
    const snapshot = deriveDaemonStatus(facts);
    if (isRunningDaemonState(snapshot.state)) return { exitCode: 0, snapshot };
    const supervisor = facts.supervisor;
    if (snapshot.state === 'failed' || (supervisor !== null && !supervisor.alive)) {
      // A previous run's terminal state must not decide the outcome before the
      // spawned supervisor writes its own state.
      const currentRunId = (await deps.status.readSupervisor()).state?.runId ?? null;
      const stale = previousRunId !== null && currentRunId === previousRunId;
      if (!stale) {
        return keepsExistingFailure(snapshot)
          ? { exitCode: 1, snapshot }
          : notRunningResult(action, 'stopped', snapshot);
      }
    }
    if (deps.now() >= deadline) return notRunningResult(action, 'timeout', snapshot);
    await deps.sleep(WAIT_POLL_MS);
  }
}

export async function daemonStartBackground(
  options: DaemonStartBackgroundOptions,
  deps?: DaemonActionDeps
): Promise<{ exitCode: 0 | 1 }> {
  const format = parseDaemonFormat(options.format);
  const resolvedDeps = deps ?? createDefaultDaemonActionDeps();
  if (resolvedDeps.platform === 'win32') {
    console.error(DETACHED_START_REFUSAL);
    return { exitCode: 1 };
  }
  const result = await daemonStartBackgroundCore(options, resolvedDeps, 'start');
  printDaemonCommandResult(
    { ok: isRunningDaemonState(result.snapshot.state), snapshot: result.snapshot },
    format
  );
  return { exitCode: result.exitCode };
}
