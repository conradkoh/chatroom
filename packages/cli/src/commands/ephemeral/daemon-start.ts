/**
 * `chatroom ephemeral daemon start` and the shared host start core.
 *
 * The core spawns one detached `daemon run` process for one Convex URL, then
 * waits for the verified PID file before reporting success. It adopts a live
 * child that runs the same CLI version and replaces one that runs a different
 * version. When two starts race, only one child acquires the scoped PID lock;
 * the loser parent reports the winner instead of claiming a second start. The
 * core never exits the process, so the main daemon can call it.
 */

import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { closeSync, chmodSync, openSync } from 'node:fs';

import { stopFleetDaemon } from './daemon-stop.js';
import type { FleetDaemonStopOptions, StopFleetResult } from './daemon-stop.js';
import {
  isFleetDaemonAlive,
  isFleetDaemonRecord,
  readFleetPid,
  readFleetPidRecord,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { FILE_MODE, ensureFleetDir, fleetDir, logPath } from '../../daemon/ephemeral/paths.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import { buildChatroomSpawnEnv } from '../../infrastructure/convex/spawn-env.js';
import { formatError } from '../../utils/error-formatting.js';
import { getVersion } from '../../version.js';

const READY_TIMEOUT_MS = 10_000;
const READY_POLL_MS = 100;

/** Function port for the detached daemon spawn. Tests pass a recording stub. */
export type ProcessSpawner = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export type FleetStartStatus = 'started' | 'already-running' | 'not-ready';

export interface FleetStartResult {
  status: FleetStartStatus;
  pid: number | null;
  convexUrl: string;
  stateDir: string;
  log: string;
}

export interface StartFleetDaemonOptions {
  /** Alternate path root. Defaults to the current user's home directory. */
  homeDir?: string;
  /** Backend URL for this scope. Defaults to the CLI Convex URL. */
  convexUrl?: string;
  /** Spawn implementation. Defaults to `node:child_process.spawn`. */
  spawn?: ProcessSpawner;
  /** CLI version for adoption. Defaults to the running CLI version. */
  version?: string;
  /** Stop implementation for a version replacement. */
  stop?: (options: FleetDaemonStopOptions) => Promise<StopFleetResult>;
  /** Readiness probe. Defaults to polling the verified PID file. */
  waitForReady?: (ms: number) => Promise<boolean>;
}

function startResult(
  status: FleetStartStatus,
  pid: number | null,
  convexUrl: string,
  homeDir: string | undefined
): FleetStartResult {
  return {
    status,
    pid,
    convexUrl,
    stateDir: fleetDir(homeDir, convexUrl),
    log: logPath(homeDir, convexUrl),
  };
}

/** Poll until the verified PID file names a live host daemon or time runs out. */
async function waitForHostReady(
  ms: number,
  homeDir: string | undefined,
  convexUrl: string
): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (isFleetDaemonAlive(homeDir, convexUrl)) return true;
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
  return isFleetDaemonAlive(homeDir, convexUrl);
}

/**
 * Start or adopt the workspace host daemon for one Convex URL.
 *
 * The caller decides how to report the result; this function never exits the
 * process.
 */
// fallow-ignore-next-line complexity
export async function startFleetDaemon(
  options: StartFleetDaemonOptions = {}
): Promise<FleetStartResult> {
  const { homeDir } = options;
  const convexUrl = options.convexUrl ?? getConvexUrl();
  const version = options.version ?? getVersion();
  const spawnProcess = options.spawn ?? spawn;
  const stop = options.stop ?? stopFleetDaemon;
  const waitForReady =
    options.waitForReady ?? ((ms: number) => waitForHostReady(ms, homeDir, convexUrl));

  await ensureFleetDir(homeDir, convexUrl);

  const record = readFleetPidRecord(homeDir, convexUrl);
  if (record !== null && isFleetDaemonRecord(record)) {
    if (record.version === version) {
      // A live child may be wedged before it accepts polls. Adopt it only
      // after one readiness probe; otherwise replace it once.
      if (await waitForReady(READY_TIMEOUT_MS)) {
        return startResult('already-running', record.pid, convexUrl, homeDir);
      }
    }
    // A child from another CLI version may carry fixed bugs. Replace it with
    // the normal stop path.
    await stop({ ...(homeDir === undefined ? {} : { homeDir }), convexUrl });
  }

  const entry = process.argv[1];
  if (entry === undefined) {
    throw new Error('Cannot resolve the CLI entry point. Run: chatroom ephemeral daemon start');
  }

  const log = logPath(homeDir, convexUrl);
  const logFd = openSync(log, 'a', FILE_MODE);
  chmodSync(log, FILE_MODE);

  let child: ChildProcess;
  try {
    child = spawnProcess(process.execPath, [entry, 'ephemeral', 'daemon', 'run'], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: buildChatroomSpawnEnv(convexUrl),
    });
  } finally {
    closeSync(logFd);
  }
  child.unref();

  const ready = await waitForReady(READY_TIMEOUT_MS);
  if (!ready) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
    return startResult('not-ready', child.pid ?? null, convexUrl, homeDir);
  }

  const runningPid = readFleetPid(homeDir, convexUrl);
  // A concurrent start may have won the PID lock. That child exits and this
  // parent reports the winner instead of claiming it started the daemon.
  if (runningPid !== null && child.pid !== undefined && runningPid !== child.pid) {
    return startResult('already-running', runningPid, convexUrl, homeDir);
  }

  return startResult('started', runningPid ?? child.pid ?? null, convexUrl, homeDir);
}

/** CLI wrapper for the manual standalone start. */
export async function fleetDaemonStart(): Promise<void> {
  let result: FleetStartResult;
  try {
    result = await startFleetDaemon();
  } catch (error) {
    formatError((error as Error).message, ['Run: chatroom ephemeral daemon start']);
    process.exit(1);
  }

  if (result.status === 'not-ready') {
    formatError('The workspace host daemon did not become ready.', [
      `See ${result.log}`,
      'Run: chatroom ephemeral daemon status',
    ]);
    process.exit(1);
  }

  if (result.status === 'already-running') {
    console.log(`✅ Workspace host daemon already running (PID: ${result.pid})`);
    return;
  }

  console.log('✅ Workspace host daemon started');
  console.log(`   PID: ${result.pid}`);
  console.log(`   State dir: ${result.stateDir}`);
}
