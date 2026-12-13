/**
 * Fleet daemon lifecycle.
 *
 * The PID file is acquired with `O_EXCL` so two `daemon run` processes cannot
 * both own the fleet. Readiness is a real `status` round trip over the channel,
 * never a fixed sleep. Shutdown stops every ephemeral machine and marks every
 * record stopped. A hard kill leaves `running` records; the next start flips
 * them to `orphaned` so `list` reports them and `delete` still works.
 */

import * as fs from 'node:fs/promises';

import { getVersion } from '../../../version.js';
import type { BaseDeps, DaemonDeps } from '../deps.js';
import { isFleetDaemonRecord, processStartMarker, readFleetPidRecord } from '../liveness.js';
import { FILE_MODE, ensureFleetDir, pidPath } from '../paths.js';
import { FleetCauseError } from '../runtime/errors.js';
import type { FleetRuntimeMachine } from '../runtime/runtime-port.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';

/** Acquire the single fleet-daemon lock. A stale PID file is replaced. */
// fallow-ignore-next-line complexity
export async function acquireFleetSingleton(
  homeDir?: string,
  convexUrl?: string
): Promise<{ acquired: boolean; pid: number }> {
  await ensureFleetDir(homeDir, convexUrl);
  const path = pidPath(homeDir, convexUrl);
  const marker = processStartMarker(process.pid);
  if (marker === null) {
    throw new FleetCauseError(
      'state-unreadable',
      'Cannot read the daemon start time; refusing to claim the fleet lock.',
      ['Check that the ps command is available and retry.']
    );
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

/** Flip every record that a previous process left running to `orphaned`. */
export async function markPreviousRunOrphans(deps: BaseDeps): Promise<number> {
  let count = 0;
  await updateFleetState(
    (state) => {
      for (const record of Object.values(state.machines)) {
        if (record.recordedState !== 'running') continue;
        record.recordedState = 'orphaned';
        record.recordedAt = new Date().toISOString();
        count++;
      }
      return state;
    },
    deps.homeDir,
    deps.convexUrl
  );

  return count;
}

// fallow-ignore-next-line complexity
async function stopRuntimeMachines(
  deps: DaemonDeps,
  machines: FleetRuntimeMachine[]
): Promise<number> {
  let count = 0;
  for (const machine of machines) {
    if (machine.status !== 'running') continue;
    try {
      await deps.runtime.stop(machine.id);
      count++;
    } catch (error) {
      deps.warn?.(`Could not stop ${machine.id}: ${(error as Error).message}`);
    }
  }
  return count;
}

async function stopRecordedMachines(deps: DaemonDeps): Promise<number> {
  const { state } = await readFleetState(deps.homeDir, deps.convexUrl);
  let count = 0;
  for (const record of Object.values(state.machines)) {
    try {
      await deps.runtime.stop(record.id);
      count++;
    } catch {
      // The Docker container may already be gone.
    }
  }
  return count;
}

/** Stop every ephemeral machine and mark every record stopped. Returns the stopped count. */
// fallow-ignore-next-line complexity
export async function stopAllAndMarkStopped(deps: DaemonDeps): Promise<number> {
  let stopped = 0;
  let machines: FleetRuntimeMachine[] = [];
  // The scope's fleet id is the Docker filter. State is the fallback when the
  // daemon did not pass the id (for example the stop command after a kill).
  const fleetId =
    deps.fleetId ?? (await readFleetState(deps.homeDir, deps.convexUrl)).state.fleetId;
  try {
    machines = await deps.runtime.listFleetMachines(fleetId);
    stopped = await stopRuntimeMachines(deps, machines);
  } catch {
    deps.warn?.('Cannot reach the Docker runtime; stopping recorded machines only.');
    stopped = await stopRecordedMachines(deps);
  }

  await updateFleetState(
    (state) => {
      for (const record of Object.values(state.machines)) {
        record.recordedState = 'stopped';
        record.recordedAt = new Date().toISOString();
      }
      return state;
    },
    deps.homeDir,
    deps.convexUrl
  );

  return stopped;
}
