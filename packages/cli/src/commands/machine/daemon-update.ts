/**
 * `chatroom machine daemon update`
 *
 * Runs the existing CLI update steps, then restarts an active daemon so it
 * runs the new version. When no daemon is active the CLI updates and the
 * daemon stays stopped.
 */

import {
  CHATROOM_CLI_INSTALL_COMMAND,
  createUnknownDaemonSnapshot,
  deriveDaemonStatus,
  formatDaemonStartCommand,
  withActionFailure,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonFailureCode,
  DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';

import type { DaemonActionDeps } from './daemon-action-deps.js';
import {
  DETACHED_START_REFUSAL,
  createDefaultDaemonActionDeps,
  printDaemonCommandResult,
} from './daemon-action-deps.js';
import { daemonRestartCore } from './daemon-restart.js';
import type { DaemonActionResult, DaemonRestartOptions } from './daemon-restart.js';
import {
  collectDaemonStatusFacts,
  isRunningDaemonState,
  parseDaemonFormat,
  resolveDaemonUrlOption,
} from './daemon-status.js';
import type { DaemonStatusFactsInput } from './daemon-status.js';
import type { CliUpdateResult } from '../update/index.js';

export type DaemonUpdateOptions = DaemonRestartOptions;

type UpdateFailureCode = Extract<CliUpdateResult, { ok: false }>['code'];

const UPDATE_FAILURE_CODES: Record<UpdateFailureCode, DaemonFailureCode> = {
  npm_not_available: 'UPDATE_NPM_NOT_AVAILABLE',
  version_check_failed: 'UPDATE_VERSION_CHECK_FAILED',
  update_failed: 'UPDATE_INSTALL_FAILED',
};

async function buildSnapshot(
  input: DaemonStatusFactsInput,
  deps: DaemonActionDeps
): Promise<DaemonStatusSnapshot> {
  return deriveDaemonStatus(await collectDaemonStatusFacts(input, deps.status));
}

// fallow-ignore-next-line complexity
async function isDaemonActive(
  input: DaemonStatusFactsInput,
  deps: DaemonActionDeps
): Promise<boolean> {
  const facts = await collectDaemonStatusFacts(input, deps.status);
  const healthActive = facts.health.reachable && facts.health.serviceMatched;
  const supervisor = facts.supervisor;
  const supervisorActive =
    supervisor !== null &&
    supervisor.alive &&
    supervisor.phase !== 'stopped' &&
    supervisor.phase !== 'failed';
  return healthActive || supervisorActive || facts.pidFileLive;
}

// fallow-ignore-next-line complexity
export async function daemonUpdate(
  options: DaemonUpdateOptions = {},
  deps?: DaemonActionDeps
): Promise<DaemonActionResult> {
  const format = parseDaemonFormat(options.format);
  const resolvedDeps = deps ?? createDefaultDaemonActionDeps();
  const daemonUrl = resolveDaemonUrlOption(options.daemonUrl, resolvedDeps.resolvePort);
  const expectedOwnerUserId = options.ownerUserId ?? null;
  if (resolvedDeps.platform === 'win32') {
    console.error(DETACHED_START_REFUSAL);
    return { exitCode: 1, snapshot: createUnknownDaemonSnapshot(daemonUrl, false) };
  }

  const factsInput = { daemonUrl, expectedOwnerUserId };
  const wasActive = await isDaemonActive(factsInput, resolvedDeps);
  const outcome = await resolvedDeps.runUpdate();

  let result: DaemonActionResult;
  if (!outcome.ok) {
    const snapshot = await buildSnapshot(factsInput, resolvedDeps);
    result = {
      exitCode: 1,
      snapshot: withActionFailure(snapshot, {
        code: UPDATE_FAILURE_CODES[outcome.code],
        detail: outcome.message,
        fallbackCommand: CHATROOM_CLI_INSTALL_COMMAND,
      }),
    };
  } else if (wasActive) {
    const restarted = await daemonRestartCore(
      { ownerUserId: options.ownerUserId, daemonUrl },
      resolvedDeps
    );
    const running = isRunningDaemonState(restarted.snapshot.state);
    let snapshot = restarted.snapshot;
    const limitReached =
      snapshot.state === 'failed' && snapshot.failure?.code === 'RESTART_LIMIT_REACHED';
    if (!running && !limitReached) {
      snapshot = withActionFailure(snapshot, {
        code: 'UPDATE_RESTART_FAILED',
        detail: null,
        fallbackCommand: formatDaemonStartCommand(expectedOwnerUserId),
      });
    }
    result = { exitCode: running ? 0 : 1, snapshot };
  } else {
    result = { exitCode: 0, snapshot: await buildSnapshot(factsInput, resolvedDeps) };
  }

  printDaemonCommandResult({ ok: result.exitCode === 0, snapshot: result.snapshot }, format);
  return result;
}
