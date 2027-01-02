/**
 * Machine daemon supervisor state and stop-request files.
 *
 * The supervisor owns `~/.chatroom/daemon-<urlHash>.supervisor.json` and is its
 * only writer. Stop requests are run-scoped (`<runId>.stop`) so an old worker's
 * marker cannot make a new supervisor treat a crash as a requested stop.
 *
 * File modes are owner-only: the directory is 0o700 and every file is 0o600.
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { processStartMarker } from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { convexUrlScopeHash } from '../convex/url-scope.js';

export type DaemonSupervisorPhase =
  'starting' | 'running' | 'waiting_restart' | 'failed' | 'stopped';

export type DaemonSupervisorLastFailure = {
  code: 'not_ready' | 'exited' | 'signalled';
  exitCode: number | null;
  signal: string | null;
};

export type DaemonSupervisorState = {
  version: 1;
  runId: string;
  supervisorPid: number;
  supervisorStartMarker: string | null;
  workerPid: number | null;
  phase: DaemonSupervisorPhase;
  restartCount: number;
  lastRestartAt: number | null;
  consecutiveCrashes: number;
  maxConsecutiveRestarts: number;
  lastFailure: DaemonSupervisorLastFailure | null;
  failure: { code: 'RESTART_LIMIT_REACHED'; detail: string } | null;
  updatedAt: number;
};

const CHATROOM_DIR_NAME = '.chatroom';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const SUPERVISOR_PHASES: readonly DaemonSupervisorPhase[] = [
  'starting',
  'running',
  'waiting_restart',
  'failed',
  'stopped',
];
const LAST_FAILURE_CODES: readonly DaemonSupervisorLastFailure['code'][] = [
  'not_ready',
  'exited',
  'signalled',
];

function chatroomDir(): string {
  return join(homedir(), CHATROOM_DIR_NAME);
}

function stateFileName(): string {
  return `daemon-${convexUrlScopeHash()}.supervisor.json`;
}

function stopRequestFileName(runId: string): string {
  return `daemon-${convexUrlScopeHash()}.${runId}.stop`;
}

/** Ensure `~/.chatroom` exists with owner-only access. */
export function ensureChatroomStateDir(): void {
  const dir = chatroomDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  }
}

/** `~/.chatroom/daemon-<urlHash>.supervisor.json` */
// fallow-ignore-next-line unused-export
export function getSupervisorStatePath(): string {
  return join(chatroomDir(), stateFileName());
}

/** `~/.chatroom/daemon-<urlHash>.log` — supervisor and worker stdout/stderr. */
export function getDaemonLogPath(): string {
  return join(chatroomDir(), `daemon-${convexUrlScopeHash()}.log`);
}

/** `~/.chatroom/daemon-<urlHash>.<runId>.stop` */
// fallow-ignore-next-line unused-export
export function getStopRequestPath(runId: string): string {
  return join(chatroomDir(), stopRequestFileName(runId));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isSupervisorPhase(value: unknown): value is DaemonSupervisorPhase {
  return typeof value === 'string' && SUPERVISOR_PHASES.includes(value as DaemonSupervisorPhase);
}

// fallow-ignore-next-line complexity
function parseLastFailure(value: unknown): DaemonSupervisorLastFailure | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (
    typeof value.code !== 'string' ||
    !LAST_FAILURE_CODES.includes(value.code as DaemonSupervisorLastFailure['code'])
  ) {
    return undefined;
  }
  if (!isNullableNumber(value.exitCode) || !isNullableString(value.signal)) return undefined;
  return {
    code: value.code as DaemonSupervisorLastFailure['code'],
    exitCode: value.exitCode,
    signal: value.signal,
  };
}

// fallow-ignore-next-line complexity
function parseFailure(
  value: unknown
): { code: 'RESTART_LIMIT_REACHED'; detail: string } | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (value.code !== 'RESTART_LIMIT_REACHED' || typeof value.detail !== 'string') return undefined;
  return { code: 'RESTART_LIMIT_REACHED', detail: value.detail };
}

// fallow-ignore-next-line complexity
function parseSupervisorState(value: unknown): DaemonSupervisorState | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (typeof value.runId !== 'string') return null;
  if (!isFiniteNumber(value.supervisorPid) || !isNullableString(value.supervisorStartMarker)) {
    return null;
  }
  if (!isNullableNumber(value.workerPid) || !isSupervisorPhase(value.phase)) return null;
  if (!isFiniteNumber(value.restartCount) || !isNullableNumber(value.lastRestartAt)) return null;
  if (!isFiniteNumber(value.consecutiveCrashes) || !isFiniteNumber(value.maxConsecutiveRestarts)) {
    return null;
  }
  if (!isFiniteNumber(value.updatedAt)) return null;
  const lastFailure = parseLastFailure(value.lastFailure);
  const failure = parseFailure(value.failure);
  if (lastFailure === undefined || failure === undefined) return null;
  return {
    version: 1,
    runId: value.runId,
    supervisorPid: value.supervisorPid,
    supervisorStartMarker: value.supervisorStartMarker,
    workerPid: value.workerPid,
    phase: value.phase,
    restartCount: value.restartCount,
    lastRestartAt: value.lastRestartAt,
    consecutiveCrashes: value.consecutiveCrashes,
    maxConsecutiveRestarts: value.maxConsecutiveRestarts,
    lastFailure,
    failure,
    updatedAt: value.updatedAt,
  };
}

/** Read the supervisor state file. Missing or malformed state is `null`. */
export function readSupervisorState(): DaemonSupervisorState | null {
  try {
    const content = readFileSync(getSupervisorStatePath(), 'utf-8');
    return parseSupervisorState(JSON.parse(content));
  } catch {
    return null;
  }
}

/** Atomically replace the supervisor state file with owner-only access. */
export function writeSupervisorState(state: DaemonSupervisorState): void {
  ensureChatroomStateDir();
  const path = getSupervisorStatePath();
  const tempPath = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tempPath, JSON.stringify(state, null, 2), { mode: FILE_MODE });
    renameSync(tempPath, path);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temp file may not exist.
    }
    throw error;
  }
}

/** Write the run-scoped stop request marker. */
export function writeStopRequest(runId: string): void {
  ensureChatroomStateDir();
  writeFileSync(getStopRequestPath(runId), '1\n', { mode: FILE_MODE });
}

/** True when the run-scoped stop request marker exists. */
export function hasStopRequest(runId: string): boolean {
  return existsSync(getStopRequestPath(runId));
}

/** Remove one run-scoped stop request marker. */
export function removeStopRequest(runId: string): void {
  try {
    unlinkSync(getStopRequestPath(runId));
  } catch {
    // Already removed.
  }
}

/** Remove every stop request marker for this Convex URL scope. */
// fallow-ignore-next-line complexity
export function removeStaleStopRequests(): void {
  const prefix = `daemon-${convexUrlScopeHash()}.`;
  let names: string[];
  try {
    names = readdirSync(chatroomDir());
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.stop')) continue;
    try {
      unlinkSync(join(chatroomDir(), name));
    } catch {
      // Already removed or not removable.
    }
  }
}

/** Clear the previous supervisor state and every stop request for this scope. */
export function clearSupervisorState(): void {
  try {
    unlinkSync(getSupervisorStatePath());
  } catch {
    // No previous state file.
  }
  removeStaleStopRequests();
}

export type SupervisorLivenessProbe = {
  isAlive(pid: number): boolean;
  marker(pid: number): string | null;
};

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the recorded supervisor process still runs with the recorded
 * identity. A markerless state falls back to the operating-system liveness
 * check.
 */
// fallow-ignore-next-line complexity
export function isSupervisorAlive(
  state: DaemonSupervisorState,
  probe?: SupervisorLivenessProbe
): boolean {
  const resolved = probe ?? { isAlive: defaultIsAlive, marker: processStartMarker };
  if (!resolved.isAlive(state.supervisorPid)) return false;
  if (state.supervisorStartMarker === null) return true;
  const marker = resolved.marker(state.supervisorPid);
  return marker !== null && marker === state.supervisorStartMarker;
}
