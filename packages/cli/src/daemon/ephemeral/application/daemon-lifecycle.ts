/**
 * Workspace-host daemon lifecycle.
 *
 * The PID file is acquired with `O_EXCL` so two `daemon run` processes cannot
 * both own one host scope. The PID file carries the process start marker and
 * CLI version, so a reused PID or a child from another version is never
 * mistaken for the live host. The scope directory and stale socket file remain
 * under the existing path root.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';

import { getVersion } from '../../../version.js';
import { FILE_MODE, ensureFleetDir, pidPath, socketPath } from '../paths.js';

export interface FleetPidRecord {
  pid: number;
  /** Process start time from `ps -o lstart=`, empty when the file has no marker. */
  marker: string;
  /** CLI version that wrote the file. Absent on a file from an older CLI. */
  version?: string;
}

/** Read the PID, start marker and version from one PID file path. */
// fallow-ignore-next-line complexity
function readPidRecordAt(path: string): FleetPidRecord | null {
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

/** True when the PID file names the live workspace host daemon, not merely a live PID. */
export function isFleetDaemonAlive(homeDir?: string, convexUrl?: string): boolean {
  const record = readFleetPidRecord(homeDir, convexUrl);
  return record !== null && isFleetDaemonRecord(record);
}

/**
 * Signal the daemon only after its identity is verified. Returns false when the
 * record names anything else, so a stale file is never signalled.
 */
function signalPidRecord(record: FleetPidRecord, signal: NodeJS.Signals): boolean {
  if (!isFleetDaemonRecord(record)) return false;
  try {
    process.kill(record.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Signal the workspace host daemon for one scope only after its identity is
 * verified. Tests pass their temporary home so they never signal a real daemon.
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

/** Acquire the single workspace-host lock. A stale PID file is replaced. */
// fallow-ignore-next-line complexity
export async function acquireFleetSingleton(
  homeDir?: string,
  convexUrl?: string
): Promise<{ acquired: boolean; pid: number }> {
  await ensureFleetDir(homeDir, convexUrl);
  const path = pidPath(homeDir, convexUrl);
  const marker = processStartMarker(process.pid);
  if (marker === null) {
    throw new Error('Cannot read the daemon start time; refusing to claim the host lock.');
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await fs.open(path, 'wx', FILE_MODE);
      await handle.writeFile(`${process.pid}\n${marker}\n${getVersion()}\n`);
      await handle.close();
      return { acquired: true, pid: process.pid };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = readFleetPidRecord(homeDir, convexUrl);
      // Only a live process with the recorded start marker holds the lock.
      if (existing !== null && isFleetDaemonRecord(existing)) {
        return { acquired: false, pid: existing.pid };
      }
      // Stale file: remove it and try once more.
      await fs.rm(path, { force: true });
    }
  }

  return { acquired: false, pid: readFleetPidRecord(homeDir, convexUrl)?.pid ?? 0 };
}

/** Remove the PID and stale socket files for one scope. */
export async function cleanupFleetFiles(homeDir?: string, convexUrl?: string): Promise<void> {
  await fs.rm(pidPath(homeDir, convexUrl), { force: true });
  await fs.rm(socketPath(homeDir, convexUrl), { force: true });
}
