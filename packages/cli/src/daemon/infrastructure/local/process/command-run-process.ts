/**
 * Command-run process host — the tracked-process adapter behind the command-run use case.
 *
 * Owns the one `ProcessManager` instance for a daemon session plus the spawner deps. The command-run
 * use case reads and changes tracked runs only through this host.
 */

import { killProcess, killTrackedProcess } from './killer.js';
import type { ProcessManager } from './manager.js';
import {
  spawnCommandProcess,
  type OrphanPidPort,
  type RunObservationPort,
  type SpawnDeps,
} from './spawner.js';
import type { RunningProcess } from './state.js';
import type { BackendOps } from '../../../../infrastructure/deps/index.js';
import type { SessionId } from '../../../../utils/session-id.js';

/** Orphan pid registry the host clears once every command stopped. */
export interface CommandRunOrphanPidPort extends OrphanPidPort {
  clearAll(): void;
}

export interface CommandRunProcessHostDeps {
  /** The one process registry for this daemon session. */
  manager: ProcessManager;
  /** Observed-run state that gates log tail flushes. */
  observedRuns: RunObservationPort;
  /** Orphan pid registry this host adds its child pids to. */
  orphanPids: CommandRunOrphanPidPort;
  /** Spawn identity for the command environment, run rows, and output flushes. */
  session: {
    sessionId: SessionId;
    machineId: string;
    convexUrl: string;
    backend: BackendOps;
  };
}

/** Clears the flush interval and the soft-timeout timer of one tracked run. */
function clearRunTimers(tracked: RunningProcess): void {
  clearInterval(tracked.flushTimer);
  if (tracked.softTimeoutTimer) {
    clearTimeout(tracked.softTimeoutTimer);
    tracked.softTimeoutTimer = null;
  }
}

/** Builds the process host over one manager instance. */
export function createCommandRunProcessHost(deps: CommandRunProcessHostDeps) {
  const { manager } = deps;
  const spawnDeps: SpawnDeps = {
    ...deps.session,
    processManager: manager,
    observedRuns: deps.observedRuns,
    orphanPids: deps.orphanPids,
  };

  return {
    has: (runId: string): boolean => manager.has(runId),
    get: (runId: string) => manager.get(runId),
    getByCommand: (commandKey: string) => manager.getByCommand(commandKey),
    getAll: () => manager.getAll(),
    get size(): number {
      return manager.size;
    },
    unregister: (runId: string, commandKey: string): void => manager.unregister(runId, commandKey),
    clear: (): void => manager.clear(),
    markPendingStop: (runId: string): void => manager.markPendingStop(runId),
    hasPendingStop: (runId: string): boolean => manager.hasPendingStop(runId),
    consumePendingStop: (runId: string): boolean => manager.consumePendingStop(runId),
    evictStalePendingStops: (): void => manager.evictStalePendingStops(),
    terminateRun: async (runId: string, intent: 'killed' | 'stopped'): Promise<void> => {
      const tracked = manager.get(runId);
      if (!tracked) return;
      tracked.terminationIntent = intent;
      clearRunTimers(tracked);
      await killTrackedProcess(manager, tracked);
    },
    signalRun: (runId: string, signal: 'SIGTERM' | 'SIGKILL'): void => {
      const tracked = manager.get(runId);
      if (!tracked) return;
      clearRunTimers(tracked);
      killProcess(tracked.process, signal);
    },
    startRun: async (
      event: {
        workingDir: string;
        commandName: string;
        script: string;
        runId: string;
      },
      commandKey: string
    ) => {
      const tracked = await spawnCommandProcess(spawnDeps, event, commandKey);
      return { ...tracked, pid: tracked.process.pid };
    },
    clearTrackedPids: (): void => deps.orphanPids.clearAll(),
  };
}
