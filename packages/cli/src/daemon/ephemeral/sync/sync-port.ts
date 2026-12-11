/**
 * The backend port that the fleet use cases depend on.
 *
 * The use cases never touch the outbox, Convex or timers. They call this port
 * after a local write, and a port failure warning is the only visible effect.
 * Slice 3 has one operation: queue a delete.
 *
 * Two real adapters:
 * - `daemonSyncPort` runs inside the fleet daemon and drains a delete before it
 *   reports the outcome.
 * - `queueOnlySyncPort` runs in a CLI command with no daemon. It only enqueues,
 *   so the next daemon boot drains the entry and the delete is pending.
 */

import type { BackendDeleteOutcome } from '../protocol.js';
import { enqueueDelete } from './outbox-store.js';
import type { FleetSync } from './sync-service.js';

/** Ask an immediate flush after each enqueue. The command never waits on it. */
const FLUSH_AFTER_ENQUEUE_MS = 5_000;

export interface MachineSyncPort {
  /**
   * Queue one delete. The daemon adapter waits for its bounded flush and reports
   * the outcome; the command adapter reports it as pending.
   */
  enqueueDelete(machineId: string): Promise<BackendDeleteOutcome>;
}

/** Daemon adapter: persist the entry, then flush and report the delete outcome. */
export function daemonSyncPort(
  sync: FleetSync,
  convexUrl: string,
  homeDir?: string
): MachineSyncPort {
  return {
    async enqueueDelete(machineId) {
      await enqueueDelete(machineId, convexUrl, homeDir);
      return await sync.flushDelete(machineId, FLUSH_AFTER_ENQUEUE_MS);
    },
  };
}

/** Command adapter: persist only. The next daemon boot drains the entry. */
export function queueOnlySyncPort(convexUrl: string, homeDir?: string): MachineSyncPort {
  return {
    async enqueueDelete(machineId) {
      await enqueueDelete(machineId, convexUrl, homeDir);
      return { status: 'pending' };
    },
  };
}
