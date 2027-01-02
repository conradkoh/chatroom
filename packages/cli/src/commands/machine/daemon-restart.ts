/**
 * `chatroom machine daemon restart`
 *
 * A managed restart: requested stop of the scoped daemon, then a new detached
 * supervisor starts a fresh run with the restart count reset. It waits up to
 * `DAEMON_ACTION_WAIT_MS` for the daemon to run and returns the final snapshot.
 */

import { createUnknownDaemonSnapshot } from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonStatusSnapshot } from '@workspace/shared/domain/daemon-lifecycle';

import type { DaemonActionDeps } from './daemon-action-deps.js';
import {
  DETACHED_START_REFUSAL,
  createDefaultDaemonActionDeps,
  printDaemonCommandResult,
} from './daemon-action-deps.js';
import { daemonStartBackgroundCore } from './daemon-start/background.js';
import {
  isRunningDaemonState,
  parseDaemonFormat,
  resolveDaemonUrlOption,
} from './daemon-status.js';

export type DaemonRestartOptions = {
  ownerUserId?: string | undefined;
  daemonUrl?: string | undefined;
  format?: string | undefined;
};

export type DaemonActionResult = {
  exitCode: 0 | 1;
  snapshot: DaemonStatusSnapshot;
};

/** Reusable restart core: requested stop, then a new supervised start. */
export async function daemonRestartCore(
  options: DaemonRestartOptions,
  deps: DaemonActionDeps
): Promise<DaemonActionResult> {
  await deps.stopDaemon();
  return daemonStartBackgroundCore(options, deps, 'restart');
}

export async function daemonRestart(
  options: DaemonRestartOptions = {},
  deps?: DaemonActionDeps
): Promise<DaemonActionResult> {
  const format = parseDaemonFormat(options.format);
  const resolvedDeps = deps ?? createDefaultDaemonActionDeps();
  const daemonUrl = resolveDaemonUrlOption(options.daemonUrl, resolvedDeps.resolvePort);
  if (resolvedDeps.platform === 'win32') {
    console.error(DETACHED_START_REFUSAL);
    return { exitCode: 1, snapshot: createUnknownDaemonSnapshot(daemonUrl, false) };
  }
  const result = await daemonRestartCore({ ...options, daemonUrl }, resolvedDeps);
  const ok = isRunningDaemonState(result.snapshot.state);
  printDaemonCommandResult({ ok, snapshot: result.snapshot }, format);
  return { exitCode: ok ? 0 : 1, snapshot: result.snapshot };
}
