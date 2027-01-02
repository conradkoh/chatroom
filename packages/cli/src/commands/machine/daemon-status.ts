/**
 * Daemon Status Command
 *
 * Read-only status of the machine daemon: the shared nine-state derivation,
 * versions, restart history, prerequisites and failure cause. It reads the
 * supervisor state file, peeks the PID file without deleting it, probes
 * `/health`, reads the credential state, and fetches the latest CLI version.
 * It writes no file and starts no process.
 */

import { execFile } from 'node:child_process';

import {
  CHATROOM_CLI_LATEST_URL,
  DAEMON_STATE_LABELS,
  deriveDaemonStatus,
  deriveDaemonUrlIssue,
  describeDaemonFailure,
  describePrerequisiteReason,
  formatLastRestart,
  getDaemonFallbackCommand,
  isHttpDaemonUrl,
  isLocalDaemonHost,
  parseVersion,
  visiblePrerequisiteRows,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonAuthView,
  DaemonHealthView,
  DaemonState,
  DaemonStatusFacts,
  DaemonStatusSnapshot,
  DaemonSupervisorView,
} from '@workspace/shared/domain/daemon-lifecycle';

import { probeDaemonHealth } from './daemon-health.js';
import { peekDaemonRunning } from './pid.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';
import {
  isSupervisorAlive,
  readSupervisorState,
} from '../../infrastructure/machine/daemon-supervisor-state.js';
import type { DaemonSupervisorState } from '../../infrastructure/machine/daemon-supervisor-state.js';
import { getVersion } from '../../version.js';
import { createDefaultAuthStatusDeps } from '../auth-status/index.js';
import { collectAuthStatusData } from '../auth-status/status-data.js';

export type DaemonOutputFormat = 'text' | 'json';

export type DaemonStatusOptions = {
  format?: string | undefined;
  daemonUrl?: string | undefined;
  ownerUserId?: string | undefined;
};

export type DaemonStatusDeps = {
  probeHealth(daemonUrl: string): Promise<DaemonHealthView>;
  readSupervisor(): Promise<{ state: DaemonSupervisorState | null; alive: boolean }>;
  peekPid(): { running: boolean; pid: number | null };
  readAuth(): Promise<DaemonAuthView | null>;
  checkNpm(): Promise<boolean>;
  readLatestVersion(): Promise<string | null>;
  getCliVersion(): string;
  getNodeVersion(): string;
  platform: NodeJS.Platform;
  now(): number;
};

const HEALTH_TIMEOUT_MS = 2_000;
const VERSION_CHECK_TIMEOUT_MS = 5_000;

const EMPTY_HEALTH: DaemonHealthView = {
  reachable: false,
  serviceMatched: false,
  version: null,
  pid: null,
};

export function parseDaemonFormat(value: string | undefined): DaemonOutputFormat {
  if (value === undefined || value === 'text') return 'text';
  if (value === 'json') return 'json';
  throw new Error('--format must be text or json');
}

export function isRunningDaemonState(state: DaemonState): boolean {
  return state === 'running_and_current' || state === 'running_and_update_available';
}

export function resolveDaemonUrlOption(
  daemonUrl: string | undefined,
  resolvePort: () => number = resolveLocalWebPort
): string {
  return daemonUrl ?? `http://127.0.0.1:${resolvePort()}`;
}

function execFileWithTimeout(
  command: string,
  args: readonly string[],
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { timeout: timeoutMs }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function checkNpmAvailable(): Promise<boolean> {
  try {
    await execFileWithTimeout('npm', ['--version'], VERSION_CHECK_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

// fallow-ignore-next-line complexity
async function fetchLatestVersion(): Promise<string | null> {
  try {
    const response = await fetch(CHATROOM_CLI_LATEST_URL, {
      signal: AbortSignal.timeout(VERSION_CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return null;
    const version = (body as { version?: unknown }).version;
    if (typeof version !== 'string' || version.length === 0) return null;
    return parseVersion(version) ?? version;
  } catch {
    return null;
  }
}

async function readDefaultAuth(): Promise<DaemonAuthView | null> {
  try {
    const deps = await createDefaultAuthStatusDeps();
    const data = await collectAuthStatusData(deps, { timeoutMs: VERSION_CHECK_TIMEOUT_MS });
    return {
      authenticated: data.authenticated,
      session: data.session,
      userId: data.userId,
      machineOwnership: data.machineOwnership,
    };
  } catch {
    return { authenticated: false, session: 'unavailable', userId: null, machineOwnership: null };
  }
}

export function createDefaultDaemonStatusDeps(): DaemonStatusDeps {
  return {
    probeHealth: (daemonUrl) => probeDaemonHealth(daemonUrl, { timeoutMs: HEALTH_TIMEOUT_MS }),
    readSupervisor: async () => {
      const state = readSupervisorState();
      return { state, alive: state !== null && isSupervisorAlive(state) };
    },
    peekPid: () => peekDaemonRunning(),
    readAuth: readDefaultAuth,
    checkNpm: checkNpmAvailable,
    readLatestVersion: fetchLatestVersion,
    getCliVersion: getVersion,
    getNodeVersion: () => process.version,
    platform: process.platform,
    now: Date.now,
  };
}

function supervisorView(
  state: DaemonSupervisorState | null,
  alive: boolean
): DaemonSupervisorView | null {
  if (state === null) return null;
  return {
    alive,
    phase: state.phase,
    restartCount: state.restartCount,
    lastRestartAt: state.lastRestartAt,
    consecutiveCrashes: state.consecutiveCrashes,
    limit: state.maxConsecutiveRestarts,
    failure: state.failure,
  };
}

export type DaemonStatusFactsInput = {
  daemonUrl: string;
  expectedOwnerUserId: string | null;
};

export async function collectDaemonStatusFacts(
  input: DaemonStatusFactsInput,
  deps: DaemonStatusDeps
): Promise<DaemonStatusFacts> {
  const probeAllowed = isHttpDaemonUrl(input.daemonUrl) && isLocalDaemonHost(input.daemonUrl);
  const [health, supervisorRead, auth, npmAvailable, latestVersion] = await Promise.all([
    probeAllowed ? deps.probeHealth(input.daemonUrl) : Promise.resolve(EMPTY_HEALTH),
    deps.readSupervisor(),
    deps.readAuth(),
    deps.checkNpm(),
    deps.readLatestVersion(),
  ]);
  const pid = deps.peekPid();
  return {
    daemonUrl: input.daemonUrl,
    daemonUrlIssue: deriveDaemonUrlIssue(input.daemonUrl, health),
    inAppActions: deps.platform === 'darwin' || deps.platform === 'linux',
    cliVersion: deps.getCliVersion(),
    cliSupported: true,
    nodeVersion: deps.getNodeVersion(),
    npmAvailable,
    health,
    pidFileLive: pid.running,
    supervisor: supervisorView(supervisorRead.state, supervisorRead.alive),
    auth,
    expectedOwnerUserId: input.expectedOwnerUserId,
    latestVersion,
  };
}

// fallow-ignore-next-line complexity
export function formatDaemonStatusText(snapshot: DaemonStatusSnapshot): string {
  const lines = [
    `Status: ${DAEMON_STATE_LABELS[snapshot.state]}`,
    `Checked URL: ${snapshot.daemonUrl}`,
    `Installed CLI: ${snapshot.cliVersion ?? 'unknown'}`,
    `Daemon version: ${snapshot.daemonVersion ?? 'unknown'}`,
    `Automatic restarts: ${snapshot.restart.count}`,
    `Last restart: ${formatLastRestart(snapshot.restart.lastRestartAt)}`,
  ];
  for (const row of visiblePrerequisiteRows(snapshot)) {
    if (row.reason === null) continue;
    lines.push(
      `Prerequisite: ${row.id} (${row.reason}) — ${describePrerequisiteReason(row.reason, snapshot.daemonUrl)}`
    );
  }
  if (snapshot.failure !== null && snapshot.failure.code !== 'PREREQUISITE_MISSING') {
    const detail = snapshot.failure.detail;
    const token = detail === null ? snapshot.failure.code : `${snapshot.failure.code} (${detail})`;
    lines.push(
      `Cause: ${token} — ${describeDaemonFailure(snapshot.failure.code, detail, snapshot.restart.limit)}`
    );
  }
  const fallback = getDaemonFallbackCommand(snapshot);
  if (fallback !== null) lines.push(`Run: ${fallback}`);
  return lines.join('\n');
}

// fallow-ignore-next-line complexity
export async function daemonStatus(
  options?: DaemonStatusOptions,
  deps?: DaemonStatusDeps
): Promise<{ exitCode: 0 | 1; snapshot: DaemonStatusSnapshot }> {
  const format = parseDaemonFormat(options?.format);
  const resolvedDeps = deps ?? createDefaultDaemonStatusDeps();
  const daemonUrl = resolveDaemonUrlOption(options?.daemonUrl);
  const facts = await collectDaemonStatusFacts(
    { daemonUrl, expectedOwnerUserId: options?.ownerUserId ?? null },
    resolvedDeps
  );
  const snapshot = deriveDaemonStatus(facts);
  if (format === 'json') console.log(JSON.stringify(snapshot));
  else console.log(formatDaemonStatusText(snapshot));
  return { exitCode: 0, snapshot };
}
