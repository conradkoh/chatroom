/**
 * Fleet daemon lifecycle.
 *
 * The PID file is acquired with `O_EXCL` so two `daemon run` processes cannot
 * both own the fleet. Readiness is a real `status` round trip over the channel,
 * never a fixed sleep. Shutdown stops every fleet container and marks every
 * record stopped. A hard kill leaves `running` records; the next start flips
 * them to `orphaned` so `list` reports them and `delete` still works.
 */

import * as fs from 'node:fs/promises';

import type { BaseDeps, DaemonDeps } from '../deps.js';
import { isFleetDaemonRecord, processStartMarker, readFleetPidRecord } from '../liveness.js';
import { FILE_MODE, ensureFleetDir, pidPath } from '../paths.js';
import { FleetCauseError } from '../runtime/errors.js';
import type { FleetRuntimeContainer } from '../runtime/runtime-port.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';

/** Acquire the single fleet-daemon lock. A stale PID file is replaced. */
// fallow-ignore-next-line complexity
export async function acquireFleetSingleton(
  homeDir?: string
): Promise<{ acquired: boolean; pid: number }> {
  await ensureFleetDir(homeDir);
  const path = pidPath(homeDir);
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
      await handle.writeFile(`${process.pid}\n${marker}\n`);
      await handle.close();
      return { acquired: true, pid: process.pid };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = readFleetPidRecord(homeDir);
      // Only a live process with the recorded start marker holds the lock.
      if (existing !== null && isFleetDaemonRecord(existing)) {
        return { acquired: false, pid: existing.pid };
      }
      // Stale file: remove it and try once more.
      await fs.rm(path, { force: true });
    }
  }

  return { acquired: false, pid: readFleetPidRecord(homeDir)?.pid ?? 0 };
}

/** Flip every record that a previous process left running to `orphaned`. */
export async function markPreviousRunOrphans(deps: BaseDeps): Promise<number> {
  let count = 0;
  await updateFleetState((state) => {
    for (const record of Object.values(state.containers)) {
      if (record.recordedState !== 'running') continue;
      record.recordedState = 'orphaned';
      record.recordedAt = new Date().toISOString();
      count++;
    }
    return state;
  }, deps.homeDir);
  return count;
}

// fallow-ignore-next-line complexity
async function stopRuntimeContainers(
  deps: DaemonDeps,
  containers: FleetRuntimeContainer[]
): Promise<number> {
  let count = 0;
  for (const container of containers) {
    if (container.status !== 'running') continue;
    try {
      await deps.runtime.stop(container.id);
      count++;
    } catch (error) {
      deps.warn?.(`Could not stop ${container.id}: ${(error as Error).message}`);
    }
  }
  return count;
}

async function stopRecordedContainers(deps: DaemonDeps): Promise<number> {
  const { state } = await readFleetState(deps.homeDir);
  let count = 0;
  for (const record of Object.values(state.containers)) {
    try {
      await deps.runtime.stop(record.id);
      count++;
    } catch {
      // The container may already be gone.
    }
  }
  return count;
}

/** Stop every fleet container and mark every record stopped. Returns the stopped count. */
export async function stopAllAndMarkStopped(deps: DaemonDeps): Promise<number> {
  let stopped = 0;
  let containers: FleetRuntimeContainer[] = [];
  try {
    containers = await deps.runtime.listFleetContainers();
    stopped = await stopRuntimeContainers(deps, containers);
  } catch {
    deps.warn?.('Cannot reach the container runtime; stopping recorded containers only.');
    stopped = await stopRecordedContainers(deps);
  }

  await updateFleetState((state) => {
    for (const record of Object.values(state.containers)) {
      record.recordedState = 'stopped';
      record.recordedAt = new Date().toISOString();
    }
    return state;
  }, deps.homeDir);

  return stopped;
}
