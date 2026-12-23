/**
 * Machine action stream consumer.
 *
 * Owns the one durable per-machine cursor in `inboxes.sqlite` and the ordered
 * apply loop for every stream kind. Entries advance in `seq` order: a gap
 * waits, and an entry at or below the cursor is a no-op. A contiguous run of
 * lane entries applies concurrently across distinct lanes and serially within
 * one lane; every other entry is an ordered barrier. The cursor advances only
 * after the full run resolves. The applier persists its service state before
 * the cursor advances, and the cursor is persisted before the backend
 * acknowledgement. A bound-consistent feed head replaces the per-sync head
 * read, and a head at the cursor skips the page read.
 *
 * The cursor and the applied prefix are bound to one stream incarnation. A
 * missing, unbound, or malformed cursor, an identity mismatch, or a same-
 * identity rewind clears the stream-fed applier state and replays from zero.
 *
 * A rejected sync (apply, reset, or read failure) holds the cursor and retries
 * with capped exponential backoff until success or `stop()`.
 */

import { z } from 'zod';

import type { MachineActionStreamFeed } from './machine-action-stream-feed.js';
import type {
  MachineActionSeq,
  MachineActionStreamAck,
  MachineActionStreamEntryLike,
  MachineActionStreamHead,
  MachineActionStreamPage,
  MachineSyncCursor,
  MachineSyncPosition,
} from '../../domain/entities/machine-action-stream.js';
import type { Unsubscribe } from '../core/types.js';

/** External backend reads and the identity-bound acknowledgement. */
export interface MachineActionStreamGateway<TEntry extends MachineActionStreamEntryLike> {
  getHead(): Promise<MachineActionStreamHead>;
  listAfterSeq(afterSeq: MachineActionSeq, limit: number): Promise<MachineActionStreamPage<TEntry>>;
  acknowledge(
    streamId: string | null,
    appliedSeq: MachineActionSeq
  ): Promise<MachineActionStreamAck>;
}

/** Routes one stream entry to the handler for its kind. */
export interface MachineActionApplier<TEntry extends MachineActionStreamEntryLike> {
  /** Clears stream-fed state. Must clear in-memory state synchronously before any await. */
  reset(): Promise<void> | void;
  /** Applies one entry. The cursor advances only after this resolves. */
  apply(entry: TEntry): Promise<void>;
  /**
   * Optional concurrency lane for a non-barrier entry.
   * Undefined entries act as ordered barriers. A contiguous run of lane entries
   * applies concurrently across distinct lanes and serially within one lane.
   */
  concurrencyKey?(entry: TEntry): string | undefined;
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
  /** Syncs to the head, then follows the feed head watch. */
  start(feed?: MachineActionStreamFeed): Promise<void>;
  /** Detaches the watch and stops acknowledgement retries; the persisted cursor stays. */
  stop(): void;
  /** Last applied stream position. */
  appliedSeq(): MachineActionSeq;
}

const MACHINE_ACTION_STREAM_PAGE_SIZE = 100;
const ACK_RETRY_DELAY_MS = 1_000;
const SYNC_RETRY_BASE_DELAY_MS = 1_000;
const SYNC_RETRY_MAX_DELAY_MS = 60_000;
const CURSOR_INBOX_TYPE = 'machine-action-stream';
/** Head re-reads after a page identity change before yielding to the next wake. */
const MAX_REOBSERVE_ATTEMPTS = 3;

/** Durable cursor record: the bound stream identity and the last applied position. */
const cursorSchema: z.ZodType<MachineSyncCursor> = z.object({
  streamId: z.string().min(1).nullable(),
  appliedSeq: z.number().int().nonnegative(),
});

/** Result of applying the contiguous entries in one stream page. */
interface PageApplyOutcome {
  readonly appliedAny: boolean;
  readonly reachedGap: boolean;
}

/** One lane entry with its concurrency lane key. */
interface LaneEntry<TEntry> {
  readonly entry: TEntry;
  readonly lane: string;
}

/** One ordered apply unit: a lane run, or a single barrier entry. */
type ApplyStep<TEntry> =
  | { readonly kind: 'run'; readonly lanes: readonly LaneEntry<TEntry>[] }
  | { readonly kind: 'barrier'; readonly entry: TEntry };

/** Contiguous steps of one page that start at the cursor, and any gap that stopped them. */
interface PagePlan<TEntry> {
  readonly steps: readonly ApplyStep<TEntry>[];
  readonly reachedGap: boolean;
}

/** Outcome of draining pages for one sync attempt. */
type DrainOutcome = 'complete' | 'reobserve' | 'abort';

/** A page ends the sync when it was partial, stalled, or stopped at a gap. */
function shouldStopPaging(outcome: PageApplyOutcome, hasMore: boolean): boolean {
  return !hasMore || !outcome.appliedAny || outcome.reachedGap;
}

/** Collects the contiguous lane run that starts at `start`; a barrier gives an empty run. */
function collectLaneRun<TEntry extends MachineActionStreamEntryLike>(
  entries: readonly TEntry[],
  start: number,
  startSeq: MachineActionSeq,
  laneOf: (entry: TEntry) => string | undefined
): LaneEntry<TEntry>[] {
  const run: LaneEntry<TEntry>[] = [];
  for (let index = start; index < entries.length; index += 1) {
    const candidate = entries[index];
    if (candidate.seq !== startSeq + run.length) break;
    const lane = laneOf(candidate);
    if (lane === undefined) break;
    run.push({ entry: candidate, lane });
  }
  return run;
}

/** Builds one step: the lane run at `start`, or the barrier entry there. */
function nextStep<TEntry extends MachineActionStreamEntryLike>(
  entries: readonly TEntry[],
  start: number,
  startSeq: MachineActionSeq,
  laneOf: (entry: TEntry) => string | undefined
): ApplyStep<TEntry> {
  const lanes = collectLaneRun(entries, start, startSeq, laneOf);
  if (lanes.length === 0) return { kind: 'barrier', entry: entries[start] };
  return { kind: 'run', lanes };
}

/** Counts the contiguous stream positions one step covers. */
function stepLength<TEntry>(step: ApplyStep<TEntry>): number {
  return step.kind === 'barrier' ? 1 : step.lanes.length;
}

/** Plans the contiguous steps for one page from `cursor`; a gap ends the plan. */
function planPage<TEntry extends MachineActionStreamEntryLike>(
  entries: readonly TEntry[],
  cursor: MachineActionSeq,
  laneOf: (entry: TEntry) => string | undefined
): PagePlan<TEntry> {
  const steps: ApplyStep<TEntry>[] = [];
  let index = 0;
  let nextSeq = cursor + 1;
  while (index < entries.length) {
    const entry = entries[index];
    if (entry.seq < nextSeq) {
      index += 1;
      continue;
    }
    if (entry.seq > nextSeq) return { steps, reachedGap: true };
    const step = nextStep(entries, index, nextSeq, laneOf);
    steps.push(step);
    const length = stepLength(step);
    index += length;
    nextSeq += length;
  }
  return { steps, reachedGap: false };
}

/**
 * True when the observed stream cannot continue the bound cursor: no durable
 * identity is bound, the identity changed, or the same stream rewound.
 */
function needsReset(
  boundStreamId: string | null | undefined,
  cursor: MachineActionSeq,
  observed: Pick<MachineActionStreamHead, 'streamId' | 'seq'>
): boolean {
  if (boundStreamId === undefined) return true;
  if (boundStreamId !== observed.streamId) return true;
  return observed.seq < cursor;
}

/**
 * A feed head is usable only when it matches the bound stream identity and
 * cannot imply a stale reset. A missing bound identity never matches: the feed
 * stream id is a string or null.
 */
function headFromFeed(
  fed: MachineActionStreamHead | undefined,
  boundStreamId: string | null | undefined,
  cursor: MachineActionSeq
): MachineActionStreamHead | undefined {
  return fed !== undefined && fed.streamId === boundStreamId && fed.seq >= cursor ? fed : undefined;
}

/**
 * Restores the durable cursor bound to a stream incarnation. A missing record
 * (fresh machine), an unbound record without `streamId`, or a malformed record
 * returns null so the consumer resets and replays from zero.
 */
function loadCursor(
  store: MachineSyncCursorStore,
  key: { inboxType: string; scopeKey: string }
): MachineSyncCursor | null {
  const record = store.get(key);
  if (record === null) return null;
  const parsed = cursorSchema.safeParse(record.state);
  if (!parsed.success) {
    console.warn(
      `[MachineActionStream] ignoring unbound or malformed durable cursor: ${parsed.error.message}`
    );
    return null;
  }
  return parsed.data;
}

export function createMachineActionStream<TEntry extends MachineActionStreamEntryLike>(
  deps: MachineActionStreamDeps<TEntry>
): MachineActionStream {
  const cursorKey = { inboxType: CURSOR_INBOX_TYPE, scopeKey: deps.machineId };
  const pageSize = deps.pageSize ?? MACHINE_ACTION_STREAM_PAGE_SIZE;
  const restored = loadCursor(deps.store, cursorKey);
  let cursor = restored?.appliedSeq ?? 0;
  /** Bound stream incarnation; undefined means no durable identity is bound yet. */
  let boundStreamId: string | null | undefined = restored?.streamId;
  let knownHeadSeq: number | undefined;
  /** Highest cursor the backend confirmed; a fresh start reads it from `getHead`. */
  let acknowledgedSeq = 0;
  let ackRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let syncRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let syncRetryDelayMs = SYNC_RETRY_BASE_DELAY_MS;
  let syncFailureCount = 0;
  let ackInFlight = false;
  let ackAgain = false;
  let stopped = false;
  let stopFeed: Unsubscribe | undefined;
  let syncChain = Promise.resolve();
  /** Feed head delivered while the sync chain was busy; consumed once by the next sync. */
  let pendingHead: MachineActionStreamHead | undefined;

  const reportPosition = (): void => {
    deps.applier.updateSyncPosition?.({ appliedSeq: cursor, headSeq: knownHeadSeq });
  };

  /**
   * Raises the known stream head and acknowledged cursor; neither moves
   * backwards. After a reset clears both, this rebases them from the observed
   * head instead of carrying the old maxima.
   */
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
    !stopped &&
    boundStreamId !== undefined &&
    ackRetryTimer === undefined &&
    cursor > acknowledgedSeq;

  const scheduleAckRetry = (): void => {
    if (!canScheduleAckRetry()) return;
    const timer = setTimeout(() => {
      ackRetryTimer = undefined;
      void acknowledgeCursor();
    }, ACK_RETRY_DELAY_MS);
    timer.unref?.();
    ackRetryTimer = timer;
  };

  const clearSyncRetry = (): void => {
    if (syncRetryTimer !== undefined) clearTimeout(syncRetryTimer);
    syncRetryTimer = undefined;
  };

  /** Schedules one retry of the held sync after the current backoff delay. */
  const scheduleSyncRetry = (): void => {
    if (stopped || syncRetryTimer !== undefined) return;
    const delay = syncRetryDelayMs;
    syncRetryDelayMs = Math.min(syncRetryDelayMs * 2, SYNC_RETRY_MAX_DELAY_MS);
    const timer = setTimeout(() => {
      syncRetryTimer = undefined;
      void enqueueSync();
    }, delay);
    timer.unref?.();
    syncRetryTimer = timer;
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

  /**
   * Clears the stream-fed applier state and binds a new stream incarnation at
   * cursor zero. The in-memory cursor and reported position reset before any
   * await, so reads report `syncing` instead of a stale `ready` or `absent`.
   * The consumer stays unbound until the reset and its persistence succeed, so a
   * failed reset applies and acknowledges nothing.
   */
  const resetTo = async (observed: MachineActionStreamHead): Promise<void> => {
    boundStreamId = undefined;
    cursor = 0;
    knownHeadSeq = undefined;
    acknowledgedSeq = 0;
    clearAckRetry();
    // The applier clears its in-memory state synchronously before any await.
    reportPosition();
    await deps.applier.reset();
    deps.store.save(cursorKey, { streamId: observed.streamId, appliedSeq: 0 });
    boundStreamId = observed.streamId;
    observeHead(observed);
  };

  /** Persists the bound cursor after an entry applies; an unbound cursor is never persisted. */
  const persistCursor = (): void => {
    if (boundStreamId === undefined) return;
    deps.store.save(cursorKey, { streamId: boundStreamId, appliedSeq: cursor });
  };

  /** Tells the backend which bound cursor is applied, retrying until it confirms. */
  const acknowledgeCursor = async (): Promise<void> => {
    if (ackInFlight) {
      ackAgain = true;
      return;
    }
    if (boundStreamId === undefined || cursor <= acknowledgedSeq) {
      clearAckRetry();
      return;
    }
    const acknowledgedStreamId = boundStreamId;
    ackInFlight = true;
    try {
      const ack = await deps.gateway.acknowledge(acknowledgedStreamId, cursor);
      if (ack.streamId !== acknowledgedStreamId || boundStreamId !== acknowledgedStreamId) {
        // The stream incarnation changed: record no progress, and mark the
        // cursor unbound so the next sync resets and replays the new stream.
        if (boundStreamId === acknowledgedStreamId) boundStreamId = undefined;
        clearAckRetry();
        return;
      }
      recordAcknowledged(ack.acknowledgedSeq);
    } catch (error) {
      console.warn('[MachineActionStream] cursor acknowledgement failed:', error);
      scheduleAckRetry();
    } finally {
      ackInFlight = false;
      flushQueuedAck();
    }
  };

  /** Advances the durable cursor and reports the new position. */
  const advanceCursor = (seq: MachineActionSeq): void => {
    cursor = seq;
    persistCursor();
    reportPosition();
  };

  /** Runs one contiguous lane run; every lane settles before a rejection rethrows. */
  const applyLaneRun = async (run: readonly LaneEntry<TEntry>[]): Promise<void> => {
    const lanes = new Map<string, TEntry[]>();
    for (const { entry, lane } of run) {
      const existing = lanes.get(lane);
      if (existing) existing.push(entry);
      else lanes.set(lane, [entry]);
    }
    const results = await Promise.allSettled(
      [...lanes.values()].map(async (laneEntries) => {
        for (const laneEntry of laneEntries) await deps.applier.apply(laneEntry);
      })
    );
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (rejected) throw rejected.reason;
  };

  /** Applies one planned step, then advances the cursor past it. */
  const applyStep = async (step: ApplyStep<TEntry>): Promise<void> => {
    if (step.kind === 'barrier') {
      await deps.applier.apply(step.entry);
      advanceCursor(step.entry.seq);
      return;
    }
    await applyLaneRun(step.lanes);
    advanceCursor(step.lanes[step.lanes.length - 1].entry.seq);
  };

  /** Applies the contiguous entries of one page; a gap stops the prefix. */
  const applyPage = async (page: MachineActionStreamPage<TEntry>): Promise<PageApplyOutcome> => {
    const laneOf = (entry: TEntry): string | undefined => deps.applier.concurrencyKey?.(entry);
    const plan = planPage(page.entries, cursor, laneOf);
    let appliedAny = false;
    for (const step of plan.steps) {
      if (stopped) break;
      await applyStep(step);
      appliedAny = true;
    }
    return { appliedAny, reachedGap: plan.reachedGap };
  };

  /**
   * Reads and applies pages until the prefix stops. A page from another stream
   * incarnation ends the attempt before any entry applies; a null identity with
   * entries is malformed and stops without apply or acknowledgement.
   */
  const drainPages = async (): Promise<DrainOutcome> => {
    for (;;) {
      if (stopped) return 'complete';
      const page = await deps.gateway.listAfterSeq(cursor, pageSize);
      if (boundStreamId === undefined || page.streamId !== boundStreamId) return 'reobserve';
      if (page.streamId === null && page.entries.length > 0) {
        console.warn(
          '[MachineActionStream] page returned entries without a stream identity; stopping sync'
        );
        return 'abort';
      }
      if (page.entries.length === 0) return 'complete';
      const outcome = await applyPage(page);
      if (shouldStopPaging(outcome, page.hasMore)) return 'complete';
    }
  };

  /**
   * One sync: read the head (or reuse a bound-consistent feed head) and reset
   * when the cursor is unbound, the identity changed, or the same stream
   * rewound. Then apply the contiguous prefix, persist the cursor after each
   * entry or lane run, and acknowledge the bound cursor. A page with a
   * changed identity sends the sync back to read the head again. A gap stops
   * the prefix where it is.
   */
  const syncOnce = async (fedHead?: MachineActionStreamHead): Promise<void> => {
    let reobservations = 0;
    let candidate = fedHead;
    for (;;) {
      const fed = headFromFeed(candidate, boundStreamId, cursor);
      const head = fed ?? (await deps.gateway.getHead());
      candidate = undefined;
      if (needsReset(boundStreamId, cursor, head)) {
        await resetTo(head);
      } else {
        observeHead(head);
      }
      // A bound-consistent feed head at the cursor has no new entry to read.
      if (fed !== undefined && head.seq === cursor) break;
      const outcome = await drainPages();
      if (outcome === 'complete') break;
      if (outcome === 'abort') return;
      reobservations += 1;
      if (reobservations > MAX_REOBSERVE_ATTEMPTS) return;
    }
    await acknowledgeCursor();
  };

  /** Queues one sync behind the in-flight one; a failure schedules a capped-backoff retry. */
  const enqueueSync = (): Promise<void> => {
    syncChain = syncChain
      .then(() => {
        if (stopped) return undefined;
        const fed = pendingHead;
        pendingHead = undefined;
        return syncOnce(fed);
      })
      .then(() => {
        clearSyncRetry();
        syncRetryDelayMs = SYNC_RETRY_BASE_DELAY_MS;
        syncFailureCount = 0;
      })
      .catch((error) => {
        if (stopped) return;
        syncFailureCount += 1;
        console.error(
          `[MachineActionStream] sync failed at seq ${cursor + 1} (attempt ${syncFailureCount}); retrying in ${syncRetryDelayMs}ms:`,
          error
        );
        scheduleSyncRetry();
      });
    return syncChain;
  };

  return {
    start: async (feed) => {
      stopped = false;
      await enqueueSync();
      if (stopped || !feed) return;
      stopFeed = feed.subscribe((head) => {
        // A head for a changed or rewound stream must not raise the position;
        // the queued sync resets instead.
        if (!needsReset(boundStreamId, cursor, head)) observeHead(head);
        pendingHead = head;
        void enqueueSync();
      });
    },
    stop: () => {
      stopped = true;
      stopFeed?.();
      stopFeed = undefined;
      pendingHead = undefined;
      clearAckRetry();
      clearSyncRetry();
      syncRetryDelayMs = SYNC_RETRY_BASE_DELAY_MS;
      syncFailureCount = 0;
    },
    appliedSeq: () => cursor,
  };
}
