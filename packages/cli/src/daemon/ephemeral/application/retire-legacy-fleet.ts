/**
 * One-time retirement of the pre-scope fleet root.
 *
 * Before fleet scopes, one `~/.chatroom/fleet` root served every backend. That
 * directory can hold a live daemon, a socket, a fleet id, credentials, an
 * outbox and workspaces. After the upgrade no scoped command can reach it, so
 * the first fleet daemon start stops the legacy daemon, stops its running
 * containers, and renames the directory in place. The rename keeps the files
 * for manual recovery and makes the step idempotent: the next start returns
 * `absent`. Backend retention removes the orphan machine rows.
 */

import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { isFleetDaemonRecord, readPidRecordAt, signalPidRecord } from '../liveness.js';
import type { FleetPidRecord } from '../liveness.js';
import { legacyFleetDir } from '../paths.js';
import type { ContainerRuntime, FleetRuntimeMachine } from '../runtime/runtime-port.js';
import { readFleetStateFile } from '../state/state-store.js';

const EXIT_POLL_MS = 100;

/** Liveness and signal ports for the legacy daemon. */
export interface LegacyDaemonPort {
  /** True only when the record still names the live legacy daemon. */
  isAlive(record: FleetPidRecord): boolean;
  signal(record: FleetPidRecord, signal: NodeJS.Signals): boolean;
}

export interface RetireLegacyFleetOptions {
  runtime: ContainerRuntime;
  homeDir?: string;
  warn?: (message: string) => void;
  /** One clock for the timestamp and the exit deadline. Defaults to the wall clock. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Legacy daemon checks. Defaults to the verified PID record. */
  daemon?: LegacyDaemonPort;
  /** Graceful exit budget for a live legacy daemon. */
  exitTimeoutMs?: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Filesystem-safe timestamp for the retired directory name. */
function timestamp(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, '-');
}

async function stopLegacyDaemon(
  record: FleetPidRecord,
  daemon: LegacyDaemonPort,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
  exitTimeoutMs: number
): Promise<void> {
  if (!daemon.isAlive(record)) return;
  daemon.signal(record, 'SIGTERM');
  const deadline = now() + exitTimeoutMs;
  while (now() < deadline) {
    if (!daemon.isAlive(record)) return;
    await sleep(EXIT_POLL_MS);
  }
  daemon.signal(record, 'SIGKILL');
}

async function stopLegacyMachines(
  runtime: ContainerRuntime,
  machines: FleetRuntimeMachine[],
  warn: (message: string) => void
): Promise<void> {
  for (const machine of machines) {
    if (machine.status !== 'running') continue;
    try {
      await runtime.stop(machine.id);
    } catch (error) {
      warn(`Could not stop the legacy machine ${machine.id}: ${(error as Error).message}`);
    }
  }
}

/** Retire the legacy root once. Never throws. */
// fallow-ignore-next-line complexity
export async function retireLegacyFleet(
  options: RetireLegacyFleetOptions
): Promise<'absent' | 'retired' | 'failed'> {
  const {
    runtime,
    homeDir,
    now = Date.now,
    sleep = defaultSleep,
    exitTimeoutMs = 10_000,
  } = options;
  const daemon = options.daemon ?? { isAlive: isFleetDaemonRecord, signal: signalPidRecord };
  const warn = options.warn ?? ((): void => undefined);
  const legacy = legacyFleetDir(homeDir);
  if (!(await pathExists(legacy))) return 'absent';

  const record = readPidRecordAt(join(legacy, 'fleet.pid'));
  if (record !== null) {
    await stopLegacyDaemon(record, daemon, sleep, now, exitTimeoutMs);
  }

  const legacyState = await readFleetStateFile(join(legacy, 'state.json'));
  if (Object.keys(legacyState.state.machines).length > 0) {
    try {
      const machines = await runtime.listFleetMachines(legacyState.state.fleetId);
      await stopLegacyMachines(runtime, machines, warn);
    } catch (error) {
      warn(`Could not list the legacy fleet machines: ${(error as Error).message}`);
    }
  }

  const target = join(homeDir ?? homedir(), '.chatroom', `fleet-retired-${timestamp(now())}`);
  try {
    await fs.rename(legacy, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    warn(`Could not retire the legacy fleet directory: ${(error as Error).message}`);
    return 'failed';
  }

  warn(`Retired the legacy fleet directory to ${target}`);
  return 'retired';
}
