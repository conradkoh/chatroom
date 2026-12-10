/**
 * The mirror port that the fleet use cases depend on.
 *
 * The use cases never touch the outbox, Convex or timers. They call this port
 * after a local write, and a port failure warning is the only visible effect.
 *
 * Two real adapters:
 * - `daemonSyncPort` runs inside the fleet daemon and drains a delete before it
 *   reports the mirror outcome.
 * - `queueOnlySyncPort` runs in a CLI command with no daemon. It only enqueues,
 *   so the next daemon boot drains the entry and the mirror is pending.
 */

import type { MirrorDeleteOutcome } from '../protocol.js';
import type { OutboxPayload } from './outbox-entry-schema.js';
import { enqueueDelete, enqueueUpsert } from './outbox-store.js';
import type { FleetSync } from './sync-service.js';

/** Ask an immediate flush after each enqueue. The command never waits on it. */
const FLUSH_AFTER_ENQUEUE_MS = 5_000;

export interface MachineSyncPort {
  enqueueUpsert(machineId: string, payload: OutboxPayload): Promise<void>;
  /**
   * Queue one delete. The daemon adapter waits for its bounded flush and reports
   * the mirror outcome; the command adapter reports it as pending.
   */
  enqueueDelete(machineId: string): Promise<MirrorDeleteOutcome>;
}

/** Daemon adapter: persist the entry, then flush and report the delete outcome. */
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
      return await sync.flushDelete(machineId, FLUSH_AFTER_ENQUEUE_MS);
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
      return { status: 'pending' };
    },
  };
}
