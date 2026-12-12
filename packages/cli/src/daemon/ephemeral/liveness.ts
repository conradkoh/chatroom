/**
 * Fleet daemon liveness.
 *
 * The PID file is the authority on whether a fleet daemon should exist. A live
 * PID alone is not proof: after a reboot or a PID reuse, the file can name an
 * unrelated process. The file therefore carries a second line with the
 * process start time from `ps` and a third line with the CLI version. Every
 * check and every signal requires the PID and the matching start marker. The
 * version lets a main daemon replace a child that an earlier CLI left behind.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { pidPath } from './paths.js';
import { FleetCauseError } from './runtime/errors.js';

export interface FleetPidRecord {
  pid: number;
  /** Process start time from `ps -o lstart=`, empty when the file has no marker. */
  marker: string;
  /** CLI version that wrote the file. Absent on a file from an older CLI. */
  version?: string;
}

/** Read the PID, start marker and version from one PID file path. */
// fallow-ignore-next-line unused-export complexity
export function readPidRecordAt(path: string): FleetPidRecord | null {
  try {
    const [pidLine = '', markerLine = '', versionLine = ''] = readFileSync(path, 'utf8').split(
      '\n'
    );
    const pid = Number.parseInt(pidLine.trim(), 10);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    const version = versionLine.trim();
    return {
      pid,
      marker: markerLine.trim(),
      ...(version.length === 0 ? {} : { version }),
    };
  } catch {
    return null;
  }
}

/** Read the PID and its identity lines from the current scope. */
export function readFleetPidRecord(homeDir?: string, convexUrl?: string): FleetPidRecord | null {
  return readPidRecordAt(pidPath(homeDir, convexUrl));
}

/** The PID in the file, without an identity check. Prefer `isFleetDaemonAlive` for trust. */
export function readFleetPid(homeDir?: string, convexUrl?: string): number | null {
  return readFleetPidRecord(homeDir, convexUrl)?.pid ?? null;
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the start marker of one live process.
 *
 * The marker is the `ps` start time, so a reused PID yields a different
 * marker. Returns null when the process is gone or the platform cannot answer.
 */
export function processStartMarker(pid: number): string | null {
  if (process.platform === 'win32') return null;
  try {
    const output = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
      timeout: 2_000,
    });
    const marker = output.trim();
    return marker.length > 0 ? marker : null;
  } catch {
    return null;
  }
}

/** True only when the PID is live and its start marker matches the file. */
export function isFleetDaemonRecord(record: FleetPidRecord): boolean {
  if (!isProcessRunning(record.pid)) return false;
  if (record.marker.length === 0) return false;
  return processStartMarker(record.pid) === record.marker;
}

/** True when the PID file names the live fleet daemon, not merely a live PID. */
export function isFleetDaemonAlive(homeDir?: string, convexUrl?: string): boolean {
  const record = readFleetPidRecord(homeDir, convexUrl);
  return record !== null && isFleetDaemonRecord(record);
}

/**
 * Signal the daemon only after its identity is verified. Returns false when the
 * record names anything else, so a stale file is never signalled.
 */
// fallow-ignore-next-line unused-export
export function signalPidRecord(record: FleetPidRecord, signal: NodeJS.Signals): boolean {
  if (!isFleetDaemonRecord(record)) return false;
  try {
    process.kill(record.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Signal the fleet daemon for one scope only after its identity is verified.
 * Tests pass their temporary home so they never signal a real daemon.
 */
export function signalFleetDaemon(
  signal: NodeJS.Signals,
  homeDir?: string,
  convexUrl?: string
): boolean {
  const record = readFleetPidRecord(homeDir, convexUrl);
  if (record === null) return false;
  return signalPidRecord(record, signal);
}

/**
 * Throw when a live fleet daemon owns the state, so the caller must use the
 * channel. The daemon-less fallback is safe only when the PID is provably dead.
 */
export function assertFleetDaemonAbsent(homeDir?: string, convexUrl?: string): void {
  if (isFleetDaemonAlive(homeDir, convexUrl)) {
    throw new FleetCauseError(
      'daemon-not-running',
      'The fleet daemon is running but not answering.',
      ['Run: chatroom ephemeral daemon status', 'Then run: chatroom ephemeral daemon stop']
    );
  }
}
