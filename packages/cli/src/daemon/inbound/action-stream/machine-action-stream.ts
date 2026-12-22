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

const MACHINE_ACTION_STREAM_PAGE_SIZE = 100;
const ACK_RETRY_DELAY_MS = 1_000;
const CURSOR_INBOX_TYPE = 'machine-action-stream';

const cursorSchema: z.ZodType<MachineSyncCursor> = z.object({
  appliedSeq: z.number().int().nonnegative(),
});

/** Result of applying the contiguous entries in one stream page. */
interface PageApplyOutcome {
  readonly appliedAny: boolean;
  readonly reachedGap: boolean;
}

/** Result of trying to apply one stream entry. */
type EntryOutcome = 'applied' | 'skip' | 'gap' | 'stopped';

/** A page ends the sync when it was partial, stalled, or stopped at a gap. */
function shouldStopPaging(outcome: PageApplyOutcome, hasMore: boolean): boolean {
  return !hasMore || !outcome.appliedAny || outcome.reachedGap;
}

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

  const canScheduleAckRetry = (): boolean =>
    !stopped && ackRetryTimer === undefined && cursor > acknowledgedSeq;

  const scheduleAckRetry = (): void => {
    if (!canScheduleAckRetry()) return;
    const timer = setTimeout(() => {
      ackRetryTimer = undefined;
      void acknowledgeCursor();
    }, ACK_RETRY_DELAY_MS);
    timer.unref?.();
    ackRetryTimer = timer;
  };

  const recordAcknowledged = (acknowledged: number): void => {
    if (acknowledged > acknowledgedSeq) acknowledgedSeq = acknowledged;
    clearAckRetry();
  };

  const flushQueuedAck = (): void => {
    if (!ackAgain) return;
    ackAgain = false;
    void acknowledgeCursor();
  };

  /** Tells the backend which cursor is applied, retrying until it confirms. */
  const acknowledgeCursor = async (): Promise<void> => {
    if (ackInFlight) {
      ackAgain = true;
      return;
    }
    if (cursor <= acknowledgedSeq) {
      clearAckRetry();
      return;
    }
    ackInFlight = true;
    try {
      recordAcknowledged((await deps.gateway.acknowledge(cursor)).acknowledgedSeq);
    } catch (error) {
      console.warn('[MachineActionStream] cursor acknowledgement failed:', error);
      scheduleAckRetry();
    } finally {
      ackInFlight = false;
      flushQueuedAck();
    }
  };

  /** Applies the contiguous entries of one page; a gap stops the prefix. */
  const applyPage = async (page: MachineActionStreamPage<TEntry>): Promise<PageApplyOutcome> => {
    const outcomes: EntryOutcome[] = [];
    for (const entry of page.entries) {
      const outcome = await applyPageEntry(entry);
      outcomes.push(outcome);
      if (outcome === 'stopped' || outcome === 'gap') break;
    }
    return {
      appliedAny: outcomes.includes('applied'),
      reachedGap: outcomes.includes('gap'),
    };
  };

  /** Applies one entry only when it is the next contiguous position. */
  const applyPageEntry = async (entry: TEntry): Promise<EntryOutcome> => {
    if (stopped) return 'stopped';
    if (entry.seq <= cursor) return 'skip'; // duplicate or replayed entry
    if (entry.seq !== cursor + 1) return 'gap'; // wait for the missing position
    await deps.applier.apply(entry);
    cursor = entry.seq;
    deps.store.save(cursorKey, { appliedSeq: cursor });
    reportPosition();
    return 'applied';
  };

  /** Fetches and applies one page; true ends the sync loop. */
  const syncPageOnce = async (): Promise<boolean> => {
    if (stopped) return true;
    const page = await deps.gateway.listAfterSeq(cursor, pageSize);
    if (page.entries.length === 0) return true;
    const outcome = await applyPage(page);
    return shouldStopPaging(outcome, page.hasMore);
  };

  /**
   * One sync: prepare the applier (one-time legacy seed), read the head and
   * the entries after the cursor, apply the contiguous prefix, persist the
   * cursor after each entry, then acknowledge the cursor. A gap stops the
   * prefix where it is.
   */
  const syncOnce = async (): Promise<void> => {
    await prepareOnce();
    observeHead(await deps.gateway.getHead());
    for (;;) {
      const finished = await syncPageOnce();
      if (finished) break;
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
