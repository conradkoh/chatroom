/**
 * Fleet mirror sync service.
 *
 * Owns the outbox drain loop inside the fleet daemon. It drains on boot,
 * immediately after an enqueue (through the port), on a scan interval, on a
 * heartbeat, and within a short deadline on shutdown.
 *
 * The service never makes a `chatroom ephemeral` command wait for the backend.
 * Every backend call happens in this service, after the local command already
 * reported its own result. A failed call keeps its outbox entry and backs off;
 * a permanent conflict drops the entry and warns once.
 */

import { classifyFailure, describeFailure, MachineSyncRetryable } from './failure.js';
import type { OutboxEntry } from './outbox-entry-schema.js';
import {
  enqueueUpsert as enqueueOutboxUpsert,
  listOutboxEntries,
  readOutboxEntry,
  recordFailure,
  removeOutboxEntryIfKind,
} from './outbox-store.js';
import type { MachineSyncClient } from './sync-client.js';
import { machineIdForRecord, payloadForRecord } from './sync-payload.js';
import { getErrorMessage } from '../../../utils/convex-error.js';
import type { MirrorDeleteOutcome } from '../protocol.js';
import type { MachineRecord } from '../state/state-store.js';
import { readFleetState } from '../state/state-store.js';

const SYNC_HEARTBEAT_MS = 60_000;
const SYNC_SCAN_MS = 30_000;
// Exported so the retry contract is asserted in tests, not duplicated there.
// fallow-ignore-next-line unused-export
export const SYNC_MAX_BACKOFF_MS = 300_000;
// fallow-ignore-next-line unused-export
export const SHUTDOWN_FLUSH_MS = 5_000;

const BASE_BACKOFF_MS = 1_000;
const MAX_ERROR_LENGTH = 500;

export interface FleetSync {
  start(): void;
  stop(): Promise<void>;
  /** Drain until the entry list is empty or the deadline passes. Never throws. */
  flushNow(deadlineMs: number): Promise<void>;
  /**
   * Drain inside the deadline and report the mirror outcome for one delete. A
   * missing session reports `skipped`; a surviving entry reports `pending`.
   */
  flushDelete(machineId: string, deadlineMs: number): Promise<MirrorDeleteOutcome>;
}

export interface FleetSyncArgs {
  homeDir?: string;
  client: MachineSyncClient;
  convexUrl: string;
  hostname: string;
  os: string;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  warn: (message: string) => void;
}

function errorDescription(error: unknown): string {
  return describeFailure(error).slice(0, MAX_ERROR_LENGTH);
}

// fallow-ignore-next-line complexity
export function createFleetSync(args: FleetSyncArgs): FleetSync {
  const { homeDir, client, convexUrl, hostname, os, now, sleep, warn } = args;

  let started = false;
  let stopped = false;
  let scanTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let chain: Promise<void> = Promise.resolve();

  function backoffDelay(attempts: number): number {
    return Math.min(BASE_BACKOFF_MS * 2 ** attempts, SYNC_MAX_BACKOFF_MS);
  }

  async function sendEntry(entry: OutboxEntry): Promise<unknown> {
    if (entry.kind === 'delete') return await client.deleteEphemeralMachine(entry.machineId);
    return await client.writeEphemeralMachine({
      machineId: entry.machineId,
      ...entry.payload,
    });
  }

  // fallow-ignore-next-line complexity
  async function handleDeliveryFailure(entry: OutboxEntry, error: unknown): Promise<void> {
    const failure = classifyFailure(error);
    if (failure === 'converged') {
      await removeOutboxEntryIfKind(entry.machineId, entry.kind, entry.updatedAt, homeDir);
      return;
    }
    if (failure === 'permanent') {
      await removeOutboxEntryIfKind(entry.machineId, entry.kind, entry.updatedAt, homeDir);
      warn(`Dropped the mirror ${entry.kind} for ${entry.machineId}: ${errorDescription(error)}`);
      return;
    }

    const retryAfterMs = error instanceof MachineSyncRetryable ? error.retryAfterMs : undefined;
    const delay = Math.max(backoffDelay(entry.attempts), retryAfterMs ?? 0);
    await recordFailure(
      { ...entry, attempts: entry.attempts + 1 },
      errorDescription(error),
      now() + delay,
      homeDir
    );
  }

  async function deliverEntry(entry: OutboxEntry): Promise<void> {
    try {
      await sendEntry(entry);
      await removeOutboxEntryIfKind(entry.machineId, entry.kind, entry.updatedAt, homeDir);
    } catch (error) {
      await handleDeliveryFailure(entry, error);
    }
  }

  async function drainEntry(entry: OutboxEntry): Promise<void> {
    if (entry.convexUrl !== convexUrl) {
      await removeOutboxEntryIfKind(entry.machineId, entry.kind, entry.updatedAt, homeDir).catch(
        () => undefined
      );
      warn(
        `Dropped the mirror ${entry.kind} for ${entry.machineId}: it targets a different backend.`
      );
      return;
    }
    if (entry.nextAttemptAt > now()) return;
    try {
      await deliverEntry(entry);
    } catch (error) {
      warn(`Could not update the mirror outbox: ${getErrorMessage(error)}`);
    }
  }

  async function readEntries(): Promise<OutboxEntry[] | null> {
    try {
      return await listOutboxEntries(homeDir);
    } catch (error) {
      warn(`Could not read the mirror outbox: ${getErrorMessage(error)}`);
      return null;
    }
  }

  // fallow-ignore-next-line complexity
  async function drainOnce(deadline: number | undefined): Promise<void> {
    const entries = await readEntries();
    if (entries === null) return;
    for (const entry of entries) {
      if (deadline !== undefined && now() >= deadline) return;
      await drainEntry(entry);
    }
  }

  /** Serialize drains so two intervals never send the same entry at once. */
  function queueDrain(deadline?: number): Promise<void> {
    chain = chain.then(
      () => drainOnce(deadline),
      () => drainOnce(deadline)
    );
    return chain;
  }

  async function enqueueHeartbeatRecord(record: MachineRecord): Promise<void> {
    const machineId = machineIdForRecord(record);
    try {
      await enqueueOutboxUpsert(
        machineId,
        payloadForRecord(record, { hostname, os }),
        convexUrl,
        homeDir
      );
    } catch (error) {
      warn(`Could not queue the mirror write for ${machineId}: ${getErrorMessage(error)}`);
    }
  }

  async function heartbeat(): Promise<void> {
    let read: Awaited<ReturnType<typeof readFleetState>>;
    try {
      read = await readFleetState(homeDir);
    } catch (error) {
      warn(`Could not read the fleet state for the mirror heartbeat: ${getErrorMessage(error)}`);
      return;
    }
    if (read.warning !== undefined) warn(read.warning);
    for (const record of Object.values(read.state.machines)) {
      await enqueueHeartbeatRecord(record);
    }
  }

  async function heartbeatThenDrain(): Promise<void> {
    await heartbeat();
    await queueDrain();
  }

  async function flushNow(deadlineMs: number): Promise<void> {
    const deadline = now() + deadlineMs;
    await queueDrain(deadline);
  }

  /**
   * Report the mirror outcome for one delete. Without a stored session nothing
   * can reach the backend, so the mirror is skipped. Otherwise the drain runs
   * and the outbox entry decides: gone means deleted, present means pending.
   */
  async function flushDelete(machineId: string, deadlineMs: number): Promise<MirrorDeleteOutcome> {
    let hasSession: boolean;
    try {
      hasSession = await client.hasSession();
    } catch {
      // The delete is queued; the daemon retries, so report it as pending.
      return { status: 'pending' };
    }
    if (!hasSession) {
      return { status: 'skipped', reason: 'no stored CLI session for the backend' };
    }
    await flushNow(deadlineMs);
    return (await readOutboxEntry(machineId, homeDir)) === null
      ? { status: 'deleted' }
      : { status: 'pending' };
  }

  function clearTimers(): void {
    if (scanTimer !== null) clearInterval(scanTimer);
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    scanTimer = null;
    heartbeatTimer = null;
  }

  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    clearTimers();
    try {
      // Bound shutdown even when a backend call hangs.
      await Promise.race([flushNow(SHUTDOWN_FLUSH_MS), sleep(SHUTDOWN_FLUSH_MS)]);
    } catch {
      // Shutdown never reports a mirror failure to the caller.
    }
  }

  return {
    start(): void {
      if (started || stopped) return;
      started = true;
      void queueDrain();
      void heartbeatThenDrain();
      scanTimer = setInterval(() => {
        void queueDrain();
      }, SYNC_SCAN_MS);
      heartbeatTimer = setInterval(() => {
        void heartbeatThenDrain();
      }, SYNC_HEARTBEAT_MS);
    },
    stop,
    flushNow,
    flushDelete,
  };
}
