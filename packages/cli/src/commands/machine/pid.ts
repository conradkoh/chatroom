/**
 * PID File Management
 *
 * Manages the daemon PID file to prevent multiple instances
 * and enable clean shutdown.
 *
 * PID files are scoped per Convex URL so that multiple daemons
 * can run simultaneously for different environments.
 * File naming: daemon-<urlHash>.pid (e.g., daemon-a1b2c3d4.pid)
 */

import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { listMatchingDaemonPids } from './daemon-process-scan.js';
import { processStartMarker } from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import { convexUrlScopeHash } from '../../infrastructure/convex/url-scope.js';

const CHATROOM_DIR = join(homedir(), '.chatroom');

/**
 * Get the PID filename scoped to the current Convex URL.
 */
function getPidFileName(): string {
  return `daemon-${convexUrlScopeHash()}.pid`;
}

/**
 * Ensure the chatroom directory exists
 */
function ensureChatroomDir(): void {
  if (!existsSync(CHATROOM_DIR)) {
    // SECURITY: 0o700 restricts directory access to owner only.
    mkdirSync(CHATROOM_DIR, { recursive: true, mode: 0o700 });
  }
}

/**
 * Get the path to the PID file for the current Convex URL
 */
export function getPidFilePath(): string {
  return join(CHATROOM_DIR, getPidFileName());
}

/**
 * Check if a process with the given PID is running
 */
function isProcessRunning(pid: number): boolean {
  try {
    // Signal 0 doesn't actually send a signal, just checks if process exists
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the PID and its process start marker from the file.
 *
 * The marker proves identity after a PID reuse. A file from an older CLI has no
 * marker, so identity falls back to a live PID.
 */
// fallow-ignore-next-line complexity
function readPidRecord(): { pid: number; marker: string } | null {
  const pidPath = getPidFilePath();

  if (!existsSync(pidPath)) {
    return null;
  }

  try {
    const [pidLine = '', markerLine = ''] = readFileSync(pidPath, 'utf-8').split('\n');
    const pid = Number.parseInt(pidLine.trim(), 10);

    if (Number.isNaN(pid) || pid <= 0) {
      return null;
    }

    return { pid, marker: markerLine.trim() };
  } catch {
    return null;
  }
}

/**
 * Read the PID from the file
 *
 * @returns PID if file exists and is valid, null otherwise
 */
export function readPid(): number | null {
  return readPidRecord()?.pid ?? null;
}

/**
 * Write the current process PID and start marker to the file.
 *
 * The marker is a second line. `readPid` parses the first line only, so the
 * format stays compatible with an older CLI.
 */
export function writePid(): void {
  ensureChatroomDir();
  const pidPath = getPidFilePath();
  const marker = processStartMarker(process.pid) ?? '';
  writeFileSync(pidPath, `${process.pid}\n${marker}\n`, 'utf-8');
}

/**
 * Remove the PID file
 */
export function removePid(): void {
  const pidPath = getPidFilePath();

  try {
    if (existsSync(pidPath)) {
      unlinkSync(pidPath);
    }
  } catch {
    // Ignore errors - file might already be removed
  }
}

/**
 * Check if daemon is currently running
 *
 * @param isRunning Process probe. Defaults to the operating system process table;
 *   tests inject a probe so they never read a live PID.
 * @returns Object with running status and PID if running
 */
type PidCheck = { running: boolean; pid: number | null; stale: boolean };

// fallow-ignore-next-line complexity
function checkPidRecord(isRunning: (pid: number) => boolean): PidCheck {
  const record = readPidRecord();

  if (record === null) {
    return { running: false, pid: null, stale: false };
  }

  if (!isRunning(record.pid)) {
    return { running: false, pid: null, stale: true };
  }

  // A reused PID has a different start marker. A markerless file from an older
  // CLI falls back to the live PID.
  if (record.marker.length > 0 && processStartMarker(record.pid) !== record.marker) {
    return { running: false, pid: null, stale: true };
  }

  return { running: true, pid: record.pid, stale: false };
}

// fallow-ignore-next-line complexity
export function isDaemonRunning(isRunning: (pid: number) => boolean = isProcessRunning): {
  running: boolean;
  pid: number | null;
} {
  const check = checkPidRecord(isRunning);
  if (check.stale) {
    // Stale PID file - process is not running
    removePid();
  }
  return { running: check.running, pid: check.pid };
}

/**
 * Read-only variant of `isDaemonRunning` for status commands.
 *
 * It performs the same record, liveness and start-marker checks, but never
 * removes a stale PID file.
 */
export function peekDaemonRunning(isRunning: (pid: number) => boolean = isProcessRunning): {
  running: boolean;
  pid: number | null;
} {
  const check = checkPidRecord(isRunning);
  return { running: check.running, pid: check.pid };
}

/** Default interval between lock acquisition retries during daemon restart. */
const LOCK_RETRY_INTERVAL_MS = 500;

/** Max time to wait for a previous daemon instance to release the lock on restart. */
const LOCK_RETRY_MAX_WAIT_MS = 15_000;

/** How long to wait after SIGTERM before escalating leftover daemons to SIGKILL. */
const STOP_EXISTING_WAIT_MS = 8_000;

const STOP_EXISTING_POLL_MS = 100;

export type StopExistingDaemonsOptions = {
  listMatchingDaemonPids?: (() => number[]) | undefined;
  isRunning?: ((pid: number) => boolean) | undefined;
  signal?: ((pid: number, signal: NodeJS.Signals | 0) => void) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  log?: ((message: string) => void) | undefined;
  waitMs?: number | undefined;
};

function defaultSignal(pid: number, signal: NodeJS.Signals | 0): void {
  process.kill(pid, signal);
}

function uniquePositivePids(pids: Iterable<number>): number[] {
  return [...new Set(pids)].filter((pid) => Number.isFinite(pid) && pid > 0);
}

function signalBestEffort(
  pid: number,
  signal: NodeJS.Signals | 0,
  send: (pid: number, signal: NodeJS.Signals | 0) => void
): void {
  try {
    send(pid, signal);
  } catch {
    // Process already gone.
  }
}

/**
 * SIGTERM (then SIGKILL) every leftover daemon for this Convex URL.
 * Combines the PID-file holder with a process scan so orphaned copies die too.
 */
// fallow-ignore-next-line complexity
export async function stopExistingDaemons(options?: StopExistingDaemonsOptions): Promise<number[]> {
  const isRunning = options?.isRunning ?? isProcessRunning;
  const send = options?.signal ?? defaultSignal;
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options?.log ?? ((message: string) => console.error(message));
  const waitMs = options?.waitMs ?? STOP_EXISTING_WAIT_MS;
  const listPids = options?.listMatchingDaemonPids ?? listMatchingDaemonPids;

  const pidFilePid = readPid();
  const targets = uniquePositivePids([
    ...(pidFilePid !== null && isRunning(pidFilePid) ? [pidFilePid] : []),
    ...listPids(),
  ]).filter((pid) => pid !== process.pid && pid !== process.ppid);

  if (targets.length === 0) return [];

  for (const pid of targets) {
    log(`Stopping previous daemon (PID: ${pid})...`);
    signalBestEffort(pid, 'SIGTERM', send);
  }

  const deadline = Date.now() + waitMs;
  let remaining = targets.filter((pid) => isRunning(pid));
  while (remaining.length > 0 && Date.now() < deadline) {
    await sleep(STOP_EXISTING_POLL_MS);
    remaining = remaining.filter((pid) => isRunning(pid));
  }

  for (const pid of remaining) {
    log(`Process did not exit gracefully, forcing PID ${pid}...`);
    signalBestEffort(pid, 'SIGKILL', send);
  }

  return targets;
}

/**
 * Attempt to acquire the daemon lock without logging.
 */
function tryAcquireLock(isRunning?: (pid: number) => boolean): boolean {
  const { running } = isDaemonRunning(isRunning);

  if (running) {
    return false;
  }

  writePid();
  return true;
}

function logWaitingForShutdown(pid: number): void {
  console.error(
    `⏳ Waiting for previous daemon to shut down for ${getConvexUrl()} (PID: ${pid})...`
  );
}

function logDaemonAlreadyRunning(pid: number | null): void {
  console.error(`❌ Daemon already running for ${getConvexUrl()} (PID: ${pid})`);
}

// fallow-ignore-next-line complexity
async function waitForLockOrTimeout(
  deadline: number,
  intervalMs: number,
  sleep: (ms: number) => Promise<void>,
  isRunning?: (pid: number) => boolean
): Promise<boolean> {
  let loggedWait = false;

  while (Date.now() < deadline) {
    if (tryAcquireLock(isRunning)) {
      return true;
    }

    const { pid } = isDaemonRunning(isRunning);
    if (pid !== null && !loggedWait) {
      logWaitingForShutdown(pid);
      loggedWait = true;
    }

    await sleep(intervalMs);
  }

  return false;
}

/**
 * Acquire the daemon lock, replacing leftover instances for this Convex URL.
 *
 * Local restarts used to wait and then refuse to start, leaving orphan daemons
 * running. Start now SIGTERMs matching processes, retries the PID lock, and
 * only fails if something still holds it.
 *
 * @returns true if lock acquired, false if still held after max wait
 */
// fallow-ignore-next-line complexity
export async function acquireLockWithRetry(options?: {
  intervalMs?: number | undefined;
  maxWaitMs?: number | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  listMatchingDaemonPids?: (() => number[]) | undefined;
  isRunning?: ((pid: number) => boolean) | undefined;
  signal?: ((pid: number, signal: NodeJS.Signals | 0) => void) | undefined;
}): Promise<boolean> {
  const intervalMs = options?.intervalMs ?? LOCK_RETRY_INTERVAL_MS;
  const maxWaitMs = options?.maxWaitMs ?? LOCK_RETRY_MAX_WAIT_MS;
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  await stopExistingDaemons({
    listMatchingDaemonPids: options?.listMatchingDaemonPids,
    isRunning: options?.isRunning,
    signal: options?.signal,
    sleep,
    waitMs: maxWaitMs,
  });

  const deadline = Date.now() + maxWaitMs;
  if (await waitForLockOrTimeout(deadline, intervalMs, sleep, options?.isRunning)) {
    return true;
  }

  const { pid } = isDaemonRunning(options?.isRunning);
  logDaemonAlreadyRunning(pid);
  return false;
}

/**
 * Release the daemon lock (remove PID file)
 */
export function releaseLock(): void {
  removePid();
}
