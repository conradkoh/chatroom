/**
 * `chatroom ephemeral daemon start`.
 *
 * Spawn one detached `daemon run` process, then wait for a real `status`
 * round trip before reporting success. A second start reports the running
 * process and spawns nothing.
 */

import { spawn } from 'node:child_process';
import { closeSync, chmodSync, openSync } from 'node:fs';

import { waitForFleetReady } from '../../daemon/ephemeral/application/daemon-lifecycle.js';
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

// fallow-ignore-next-line complexity
export async function fleetDaemonStart(): Promise<void> {
  if (isFleetDaemonAlive()) {
    console.log(`✅ Fleet daemon already running (PID: ${readFleetPid()})`);
    console.log(`   Channel: ${socketPath()}`);
    return;
  }

  await ensureFleetDir();
  const entry = process.argv[1];
  if (entry === undefined) {
    formatError('Cannot resolve the CLI entry point.', ['Run: chatroom ephemeral daemon start']);
    process.exit(1);
  }

  const log = logPath();
  const logFd = openSync(log, 'a', FILE_MODE);
  chmodSync(log, FILE_MODE);

  const child = spawn(process.execPath, [entry, 'ephemeral', 'daemon', 'run'], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
  });
  closeSync(logFd);
  child.unref();

  const ready = await waitForFleetReady(READY_TIMEOUT_MS, READY_POLL_MS);
  if (!ready) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
    formatError('The fleet daemon did not accept connections.', [
      `See ${log}`,
      'Run: chatroom ephemeral daemon status',
    ]);
    process.exit(1);
  }

  console.log('✅ Fleet daemon started');
  console.log(`   PID: ${readFleetPid()}`);
  console.log(`   Channel: ${socketPath()}`);
  console.log(`   State dir: ${fleetDir()}`);
}
