/**
 * The mirror port that the fleet use cases depend on.
 *
 * The use cases never touch the outbox, Convex or timers. They call this port
 * after a local write, and a port failure warning is the only visible effect.
 *
 * Two real adapters:
 * - `daemonSyncPort` runs inside the fleet daemon and asks for an immediate
 *   flush after the enqueue.
 * - `queueOnlySyncPort` runs in a CLI command with no daemon and only enqueues,
 *   so the next daemon boot drains the entry.
 */

import type { OutboxPayload } from './outbox-entry-schema.js';
import { enqueueDelete, enqueueUpsert } from './outbox-store.js';
import type { FleetSync } from './sync-service.js';

/** Ask an immediate flush after each enqueue. The command never waits on it. */
const FLUSH_AFTER_ENQUEUE_MS = 5_000;

export interface MachineSyncPort {
  enqueueUpsert(machineId: string, payload: OutboxPayload): Promise<void>;
  enqueueDelete(machineId: string): Promise<void>;
}

/** Daemon adapter: persist the entry, then nudge the sync service. */
export function daemonSyncPort(
  sync: FleetSync,
  convexUrl: string,
  homeDir?: string
): MachineSyncPort {
  return {
    async enqueueUpsert(machineId, payload) {
      await enqueueUpsert(machineId, payload, convexUrl, homeDir);
      void sync.flushNow(FLUSH_AFTER_ENQUEUE_MS);
    },
    async enqueueDelete(machineId) {
      await enqueueDelete(machineId, convexUrl, homeDir);
      void sync.flushNow(FLUSH_AFTER_ENQUEUE_MS);
    },
  };
}

/** Command adapter: persist only. The next daemon boot drains the entry. */
export function queueOnlySyncPort(convexUrl: string, homeDir?: string): MachineSyncPort {
  return {
    async enqueueUpsert(machineId, payload) {
      await enqueueUpsert(machineId, payload, convexUrl, homeDir);
    },
    async enqueueDelete(machineId) {
      await enqueueDelete(machineId, convexUrl, homeDir);
    },
  };
}
