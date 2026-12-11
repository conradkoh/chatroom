/**
 * `chatroom ephemeral daemon start`.
 *
 * Spawn one detached `daemon run` process, then wait for a real `status`
 * round trip before reporting success. A second start reports the running
 * process and spawns nothing. When two starts race, only one child acquires
 * the PID lock; the loser parent reports the winner instead of claiming a
 * second start.
 */

import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { closeSync, chmodSync, openSync } from 'node:fs';

import { waitForFleetReady } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { isFleetDaemonAlive, readFleetPid } from '../../daemon/ephemeral/liveness.js';
import {
  FILE_MODE,
  ensureFleetDir,
  fleetDir,
  logPath,
  socketPath,
} from '../../daemon/ephemeral/paths.js';
import { formatError } from '../../utils/error-formatting.js';

const READY_TIMEOUT_MS = 10_000;
const READY_POLL_MS = 100;

/** Function port for the detached daemon spawn. Tests pass a recording stub. */
export type ProcessSpawner = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export interface FleetDaemonStartOptions {
  /** Alternate path root. Defaults to the current user's home directory. */
  homeDir?: string;
  /** Spawn implementation. Defaults to `node:child_process.spawn`. */
  spawn?: ProcessSpawner;
  /**
   * Exit 1 when the daemon cannot start. Defaults to true.
   * A supervised caller passes false, so a fleet failure cannot restart-loop it.
   */
  fatal?: boolean;
}

// fallow-ignore-next-line complexity
export async function fleetDaemonStart(options: FleetDaemonStartOptions = {}): Promise<void> {
  const { homeDir } = options;
  const spawnProcess = options.spawn ?? spawn;
  const fatal = options.fatal ?? true;

  const fail = (message: string, suggestions: string[]): void => {
    if (!fatal) {
      console.warn(`⚠️  ${message}`);
      for (const suggestion of suggestions) {
        console.warn(`   ${suggestion}`);
      }
      return;
    }
    formatError(message, suggestions);
    process.exit(1);
  };

  if (isFleetDaemonAlive(homeDir)) {
    console.log(`✅ Fleet daemon already running (PID: ${readFleetPid(homeDir)})`);
    console.log(`   Channel: ${socketPath(homeDir)}`);
    return;
  }

  await ensureFleetDir(homeDir);
  const entry = process.argv[1];
  if (entry === undefined) {
    fail('Cannot resolve the CLI entry point.', ['Run: chatroom ephemeral daemon start']);
    return;
  }

  const log = logPath(homeDir);
  const logFd = openSync(log, 'a', FILE_MODE);
  chmodSync(log, FILE_MODE);

  const child = spawnProcess(process.execPath, [entry, 'ephemeral', 'daemon', 'run'], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
  });
  closeSync(logFd);
  child.unref();

  const ready = await waitForFleetReady(READY_TIMEOUT_MS, READY_POLL_MS, homeDir);
  if (!ready) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
    fail('The fleet daemon did not accept connections.', [
      `See ${log}`,
      'Run: chatroom ephemeral daemon status',
    ]);
    return;
  }

  const runningPid = readFleetPid(homeDir);
  // A concurrent start may have won the PID lock. That child exits and this
  // parent reports the winner instead of claiming it started the daemon.
  if (runningPid !== null && child.pid !== undefined && runningPid !== child.pid) {
    console.log(`✅ Fleet daemon already running (PID: ${runningPid})`);
    console.log(`   Channel: ${socketPath(homeDir)}`);
    return;
  }

  console.log('✅ Fleet daemon started');
  console.log(`   PID: ${runningPid}`);
  console.log(`   Channel: ${socketPath(homeDir)}`);
  console.log(`   State dir: ${fleetDir(homeDir)}`);
}
