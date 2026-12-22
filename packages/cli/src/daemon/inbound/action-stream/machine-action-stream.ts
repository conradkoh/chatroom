/**
 * Machine action stream consumer.
 *
 * Owns the one durable per-machine cursor in `inboxes.sqlite` and the ordered
 * apply loop for every stream kind. Entries apply strictly in `seq` order: a
 * gap waits, and an entry at or below the cursor is a no-op. The applier
 * persists its service state before the cursor advances, and the cursor is
 * persisted before the backend acknowledgement.
 */

import { z } from 'zod';

import type { MachineActionStreamFeed } from './machine-action-stream-feed.js';
import type {
  MachineActionSeq,
  MachineActionStreamHead,
  MachineSyncCursor,
  MachineSyncPosition,
  MachineActionStreamEntryLike,
} from '../../domain/entities/machine-action-stream.js';
import type { Unsubscribe } from '../core/types.js';

/** One page of stream entries after the cursor. */
export interface MachineActionStreamPage<TEntry extends MachineActionStreamEntryLike> {
  readonly entries: readonly TEntry[];
  readonly hasMore: boolean;
}

/** External backend reads and the monotonic acknowledgement. */
export interface MachineActionStreamGateway<TEntry extends MachineActionStreamEntryLike> {
  getHead(): Promise<MachineActionStreamHead>;
  listAfterSeq(afterSeq: MachineActionSeq, limit: number): Promise<MachineActionStreamPage<TEntry>>;
  acknowledge(
    appliedSeq: MachineActionSeq
  ): Promise<{ readonly acknowledgedSeq: MachineActionSeq }>;
}

/** Routes one stream entry to the handler for its kind. */
export interface MachineActionApplier<TEntry extends MachineActionStreamEntryLike> {
  /** Optional one-time preparation before the first sync (for example a legacy prefix seed). */
  prepare?(): Promise<void>;
  /** Applies one entry. The cursor advances only after this resolves. */
  apply(entry: TEntry): Promise<void>;
  /** Reports the applied cursor and the last observed head. */
  updateSyncPosition?(position: MachineSyncPosition): void;
}

/** Durable cursor storage in `inboxes.sqlite`, structurally satisfied by `InboxStateStore`. */
export interface MachineSyncCursorStore {
  get(key: { inboxType: string; scopeKey: string }): { readonly state: unknown } | null;
  save(key: { inboxType: string; scopeKey: string }, state: MachineSyncCursor): void;
}

export interface MachineActionStreamDeps<TEntry extends MachineActionStreamEntryLike> {
  readonly machineId: string;
  readonly gateway: MachineActionStreamGateway<TEntry>;
  readonly store: MachineSyncCursorStore;
  readonly applier: MachineActionApplier<TEntry>;
  /** Defaults to {@link MACHINE_ACTION_STREAM_PAGE_SIZE}. */
  readonly pageSize?: number | undefined;
}

export interface MachineActionStream {
  /** Prepares the applier, syncs to the head, then follows the feed head watch. */
  start(feed?: MachineActionStreamFeed): Promise<void>;
  /** Detaches the watch and stops acknowledgement retries; the persisted cursor stays. */
  stop(): void;
  /** Last applied stream position. */
  appliedSeq(): MachineActionSeq;
}

export const MACHINE_ACTION_STREAM_PAGE_SIZE = 100;
const ACK_RETRY_DELAY_MS = 1_000;
const CURSOR_INBOX_TYPE = 'machine-action-stream';

const cursorSchema: z.ZodType<MachineSyncCursor> = z.object({
  appliedSeq: z.number().int().nonnegative(),
});

/** Restores the durable cursor; a malformed record resets to zero and replays the stream. */
function loadCursor(
  store: MachineSyncCursorStore,
  key: { inboxType: string; scopeKey: string }
): MachineSyncCursor {
  const record = store.get(key);
  if (record === null) return { appliedSeq: 0 };
  const parsed = cursorSchema.safeParse(record.state);
  if (!parsed.success) {
    console.warn(
      `[MachineActionStream] ignoring malformed durable cursor: ${parsed.error.message}`
    );
    return { appliedSeq: 0 };
  }
  return parsed.data;
}

export function createMachineActionStream<TEntry extends MachineActionStreamEntryLike>(
  deps: MachineActionStreamDeps<TEntry>
): MachineActionStream {
  const cursorKey = { inboxType: CURSOR_INBOX_TYPE, scopeKey: deps.machineId };
  const pageSize = deps.pageSize ?? MACHINE_ACTION_STREAM_PAGE_SIZE;
  let cursor = loadCursor(deps.store, cursorKey).appliedSeq;
  let knownHeadSeq: number | undefined;
  /** Highest cursor the backend confirmed; a fresh start reads it from `getHead`. */
  let acknowledgedSeq = 0;
  let ackRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let ackInFlight = false;
  let ackAgain = false;
  let prepared = false;
  let stopped = false;
  let stopFeed: Unsubscribe | undefined;
  let syncChain = Promise.resolve();

  const reportPosition = (): void => {
    deps.applier.updateSyncPosition?.({ appliedSeq: cursor, headSeq: knownHeadSeq });
  };

  /** Raises the known stream head and acknowledged cursor; neither moves backwards. */
  const observeHead = (head: MachineActionStreamHead): void => {
    if (knownHeadSeq === undefined || head.seq > knownHeadSeq) knownHeadSeq = head.seq;
    if (head.acknowledgedSeq > acknowledgedSeq) acknowledgedSeq = head.acknowledgedSeq;
    reportPosition();
  };

  const clearAckRetry = (): void => {
    if (ackRetryTimer !== undefined) clearTimeout(ackRetryTimer);
    ackRetryTimer = undefined;
  };

  const scheduleAckRetry = (): void => {
    if (stopped || ackRetryTimer !== undefined || cursor <= acknowledgedSeq) return;
    const timer = setTimeout(() => {
      ackRetryTimer = undefined;
      void acknowledgeCursor();
    }, ACK_RETRY_DELAY_MS);
    timer.unref?.();
    ackRetryTimer = timer;
  };

  /** Tells the backend which cursor is applied, retrying until it confirms. */
  const acknowledgeCursor = async (): Promise<void> => {
    if (ackInFlight) {
      ackAgain = true;
      return;
    }
    const appliedSeq = cursor;
    if (appliedSeq <= acknowledgedSeq) {
      clearAckRetry();
      return;
    }
    ackInFlight = true;
    try {
      const ack = await deps.gateway.acknowledge(appliedSeq);
      if (ack.acknowledgedSeq > acknowledgedSeq) acknowledgedSeq = ack.acknowledgedSeq;
      clearAckRetry();
    } catch (error) {
      console.warn('[MachineActionStream] cursor acknowledgement failed:', error);
      scheduleAckRetry();
    } finally {
      ackInFlight = false;
      if (ackAgain) {
        ackAgain = false;
        void acknowledgeCursor();
      }
    }
  };

  /**
   * One sync: prepare the applier (one-time legacy seed), read the head and
   * the entries after the cursor, apply the contiguous prefix, persist the
   * cursor after each entry, then acknowledge the cursor. A gap stops the
   * prefix where it is.
   */
  const syncOnce = async (): Promise<void> => {
    await prepareOnce();
    const head = await deps.gateway.getHead();
    observeHead(head);
    for (;;) {
      if (stopped) return;
      const page = await deps.gateway.listAfterSeq(cursor, pageSize);
      if (page.entries.length === 0) break;
      let consumedAny = false;
      let gapHit = false;
      for (const entry of page.entries) {
        if (stopped) return;
        if (entry.seq <= cursor) continue; // duplicate or replayed entry
        if (entry.seq !== cursor + 1) {
          gapHit = true; // wait for the missing position
          break;
        }
        await deps.applier.apply(entry);
        cursor = entry.seq;
        deps.store.save(cursorKey, { appliedSeq: cursor });
        reportPosition();
        consumedAny = true;
      }
      if (gapHit || !page.hasMore || !consumedAny) break;
    }
    await acknowledgeCursor();
  };

  /** Queues one sync behind the in-flight one; a failure never breaks the chain. */
  const enqueueSync = (): Promise<void> => {
    syncChain = syncChain
      .then(() => (stopped ? undefined : syncOnce()))
      .catch((error) => {
        console.error('[MachineActionStream] sync failed:', error);
      });
    return syncChain;
  };

  const prepareOnce = async (): Promise<void> => {
    if (prepared) return;
    await deps.applier.prepare?.();
    prepared = true;
  };

  return {
    start: async (feed) => {
      stopped = false;
      await enqueueSync();
      if (stopped || !feed) return;
      stopFeed = feed.subscribe((head) => {
        // A head notification proves the stream is ahead before the sync runs.
        observeHead(head);
        void enqueueSync();
      });
    },
    stop: () => {
      stopped = true;
      stopFeed?.();
      stopFeed = undefined;
      clearAckRetry();
    },
    appliedSeq: () => cursor,
  };
}
