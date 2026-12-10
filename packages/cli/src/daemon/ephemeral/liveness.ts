/**
 * Fleet daemon liveness.
 *
 * The PID file is the authority on whether a fleet daemon should exist. Signal
 * 0 checks a process without sending a signal. Every command checks liveness
 * before it trusts the socket or the state file.
 */

import { readFileSync } from 'node:fs';

import { pidPath } from './paths.js';
import { FleetCauseError } from './runtime/errors.js';

export function readFleetPid(homeDir?: string): number | null {
  try {
    const content = readFileSync(pidPath(homeDir), 'utf8').trim();
    const pid = Number.parseInt(content, 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** True when a PID file names a live process. */
export function isFleetDaemonAlive(homeDir?: string): boolean {
  const pid = readFleetPid(homeDir);
  return pid !== null && isProcessRunning(pid);
}

/**
 * Throw when a live fleet daemon owns the state, so the caller must use the
 * channel. The daemon-less fallback is safe only when the PID is provably dead.
 */
export function assertFleetDaemonAbsent(homeDir?: string): void {
  if (isFleetDaemonAlive(homeDir)) {
    throw new FleetCauseError(
      'daemon-not-running',
      'The fleet daemon is running but not answering.',
      ['Run: chatroom ephemeral daemon status', 'Then run: chatroom ephemeral daemon stop']
    );
  }
}
