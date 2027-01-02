/**
 * Daemon Stop Command
 *
 * Stop the running machine daemon. A requested stop is final: it writes the
 * run-scoped stop request for the current supervisor run, stops every daemon
 * process for this Convex URL, removes the PID file, stops the workspace host
 * daemon, and marks the supervisor state stopped with the failure cleared.
 */

import { isDaemonRunning, removePid, stopExistingDaemons } from './pid.js';
import {
  readSupervisorState,
  writeStopRequest,
  writeSupervisorState,
} from '../../infrastructure/machine/daemon-supervisor-state.js';
import type { DaemonSupervisorState } from '../../infrastructure/machine/daemon-supervisor-state.js';
import { stopFleetDaemon } from '../ephemeral/daemon-stop.js';
import type { StopFleetResult } from '../ephemeral/daemon-stop.js';

export type DaemonStopDeps = {
  isDaemonRunning: () => { running: boolean; pid: number | null };
  readSupervisorState: () => DaemonSupervisorState | null;
  writeStopRequest: (runId: string) => void;
  stopExistingDaemons: () => Promise<number[]>;
  removePid: () => void;
  stopFleetDaemon: () => Promise<StopFleetResult>;
  writeSupervisorState: (state: DaemonSupervisorState) => void;
  now: () => number;
};

export type DaemonStopResult = {
  running: boolean;
  pid: number | null;
  stopped: number[];
  fleet: StopFleetResult;
};

function defaultStopDeps(): DaemonStopDeps {
  return {
    isDaemonRunning,
    readSupervisorState: () => readSupervisorState(),
    writeStopRequest,
    stopExistingDaemons: () => stopExistingDaemons(),
    removePid,
    stopFleetDaemon: () => stopFleetDaemon(),
    writeSupervisorState,
    now: Date.now,
  };
}

/** Shared stop core used by `daemon stop`, `restart` and `update`. */
export async function stopDaemonCore(deps?: Partial<DaemonStopDeps>): Promise<DaemonStopResult> {
  const resolved: DaemonStopDeps = { ...defaultStopDeps(), ...deps };
  const { running, pid } = resolved.isDaemonRunning();
  const supervisorState = resolved.readSupervisorState();
  if (supervisorState !== null) {
    try {
      resolved.writeStopRequest(supervisorState.runId);
    } catch {
      // The stop signals still stop the daemon; the marker is best effort.
    }
  }
  const stopped = await resolved.stopExistingDaemons();
  resolved.removePid();
  const fleet = await resolved.stopFleetDaemon();
  if (supervisorState !== null) {
    resolved.writeSupervisorState({
      ...supervisorState,
      phase: 'stopped',
      failure: null,
      workerPid: null,
      updatedAt: resolved.now(),
    });
  }
  return { running, pid, stopped, fleet };
}

/**
 * Stop the daemon
 */
// fallow-ignore-next-line complexity
export async function daemonStop(deps?: Partial<DaemonStopDeps>): Promise<void> {
  const result = await stopDaemonCore(deps);

  if (!result.running && result.stopped.length === 0 && !result.fleet.wasRunning) {
    console.log(`⚪ Daemon is not running`);
    return;
  }

  if (result.stopped.length === 0 && result.pid !== null) {
    console.log(`Stopping daemon (PID: ${result.pid})...`);
  }

  console.log(`✅ Daemon stopped`);
  if (result.fleet.wasRunning) {
    console.log('✅ Workspace host daemon stopped');
  }
}
