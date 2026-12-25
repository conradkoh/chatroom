// fallow-ignore-file complexity
/**
 * Machine action stream consumer use case.
 *
 * Responsibilities:
 * 1. Maintain the single durable cursor bound to one stream incarnation.
 * 2. Read entries in `seq` order, hold gaps, and reset/replay when the stream
 *    identity changes, the stream rewinds, or the cursor is malformed.
 * 3. Hand each planned step to the injected applier. The cursor persists after
 *    every accepted/applied step, then the cursor is acknowledged to Convex.
 * 4. Retry failed acknowledgement and syncs with capped backoff.
 *
 * All I/O and scheduling is injected via ports: the backend gateway, cursor
 * store, entry applier, head feed, and runtime timer/logger.
 */

import {
  planMachineActionStreamPage,
  shouldStopMachineActionStreamPaging,
  type MachineActionApplyStep,
  type MachineActionLaneEntry,
} from './plan-machine-action-stream-page.js';
import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';
import type {
  MachineActionSeq,
  MachineActionStreamEntryLike,
  MachineActionStreamHead,
  MachineActionStreamPage,
  MachineSyncCursor,
} from '../../../domain/entities/machine-action-stream.js';
import type {
  CancelScheduledTask,
  MachineActionRuntimePort,
  MachineActionStreamFeedPort,
  MachineActionStreamGateway,
  MachineSyncCursorStore,
} from '../entities/ports.js';
import { parseMachineSyncCursor } from '../entities/stream-cursor.js';

export interface MachineActionStreamDeps<TEntry extends MachineActionStreamEntryLike> {
  readonly machineId: string;
  readonly gateway: MachineActionStreamGateway<TEntry>;
  readonly store: MachineSyncCursorStore;
  readonly applier: MachineActionApplier<TEntry>;
  readonly runtime: MachineActionRuntimePort;
  /** Maximum entries requested per page; defaults to 100. */
  readonly pageSize?: number | undefined;
}

export interface MachineActionStream {
  /** Performs the initial sync, then follows the injected head feed until stop. */
  start(feed?: MachineActionStreamFeedPort): Promise<void>;
  /** Detaches the feed, cancels retries, and leaves the persisted cursor intact. */
  stop(): void;
  /** Last accepted/applied stream position. */
  appliedSeq(): MachineActionSeq;
}

const DEFAULT_PAGE_SIZE = 100;
const ACK_RETRY_DELAY_MS = 1_000;
const SYNC_RETRY_BASE_DELAY_MS = 1_000;
const SYNC_RETRY_MAX_DELAY_MS = 60_000;
const CURSOR_INBOX_TYPE = 'machine-action-stream';
/** Maximum head re-reads after a page identity change before yielding to the next wake. */
const MAX_REOBSERVE_ATTEMPTS = 3;

/** Outcome of draining one sync attempt across pages. */
type DrainOutcome = 'complete' | 'reobserve' | 'abort';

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
 * cannot imply a stale reset. A missing bound identity never matches.
 */
function headFromFeed(
  fed: MachineActionStreamHead | undefined,
  boundStreamId: string | null | undefined,
  cursor: MachineActionSeq
): MachineActionStreamHead | undefined {
  return fed !== undefined && fed.streamId === boundStreamId && fed.seq >= cursor ? fed : undefined;
}

/**
 * Loads the durable cursor and validates it as a pure entity check.
 * Missing, malformed, or unbound records return null and trigger a reset/replay.
 */
function loadCursor(
  store: MachineSyncCursorStore,
  key: { inboxType: string; scopeKey: string },
  runtime: MachineActionRuntimePort
): MachineSyncCursor | null {
  const record = store.get(key);
  if (record === null) return null;
  const cursor = parseMachineSyncCursor(record.state);
  if (cursor === null) {
    runtime.logWarn('[MachineActionStream] ignoring unbound or malformed durable cursor');
    return null;
  }
  return cursor;
}

/**
 * Creates the per-machine action stream consumer.
 * The returned object owns cursor state and retry timers until `stop()`.
 */
export function createMachineActionStream<TEntry extends MachineActionStreamEntryLike>(
  deps: MachineActionStreamDeps<TEntry>
): MachineActionStream {
  const { runtime } = deps;
  const cursorKey = { inboxType: CURSOR_INBOX_TYPE, scopeKey: deps.machineId };
  const pageSize = deps.pageSize ?? DEFAULT_PAGE_SIZE;
  const restored = loadCursor(deps.store, cursorKey, runtime);

  // ─── Cursor and sync state ───────────────────────────────────────────────

  let cursor = restored?.appliedSeq ?? 0;
  /** Bound stream incarnation; undefined means the consumer must rebind and replay. */
  let boundStreamId: string | null | undefined = restored?.streamId;
  let knownHeadSeq: number | undefined;
  /** Highest cursor Convex confirmed; a fresh start reads it from getHead. */
  let acknowledgedSeq = 0;
  let cancelAckRetryTimer: CancelScheduledTask | undefined;
  let cancelSyncRetryTimer: CancelScheduledTask | undefined;
  let syncRetryDelayMs = SYNC_RETRY_BASE_DELAY_MS;
  let syncFailureCount = 0;
  let ackInFlight = false;
  let ackAgain = false;
  let stopped = false;
  let unsubscribeFeed: (() => void) | undefined;
  let syncChain = Promise.resolve();
  /** Head delivered while a sync is in flight; consumed once by the next queued sync. */
  let pendingHead: MachineActionStreamHead | undefined;

  const reportPosition = (): void => {
    deps.applier.updateSyncPosition?.({ appliedSeq: cursor, headSeq: knownHeadSeq });
  };

  const observeHead = (head: MachineActionStreamHead): void => {
    if (knownHeadSeq === undefined || head.seq > knownHeadSeq) knownHeadSeq = head.seq;
    if (head.acknowledgedSeq > acknowledgedSeq) acknowledgedSeq = head.acknowledgedSeq;
    reportPosition();
  };

  // ─── Retry timer helpers ─────────────────────────────────────────────────

  const clearAckRetry = (): void => {
    cancelAckRetryTimer?.();
    cancelAckRetryTimer = undefined;
  };

  const scheduleAckRetry = (): void => {
    if (
      stopped ||
      boundStreamId === undefined ||
      cancelAckRetryTimer !== undefined ||
      cursor <= acknowledgedSeq
    ) {
      return;
    }
    cancelAckRetryTimer = runtime.scheduleTimeout(ACK_RETRY_DELAY_MS, () => {
      cancelAckRetryTimer = undefined;
      void acknowledgeCursor();
    });
  };

  const clearSyncRetry = (): void => {
    cancelSyncRetryTimer?.();
    cancelSyncRetryTimer = undefined;
  };

  const scheduleSyncRetry = (): void => {
    if (stopped || cancelSyncRetryTimer !== undefined) return;
    const delay = syncRetryDelayMs;
    syncRetryDelayMs = Math.min(syncRetryDelayMs * 2, SYNC_RETRY_MAX_DELAY_MS);
    cancelSyncRetryTimer = runtime.scheduleTimeout(delay, () => {
      cancelSyncRetryTimer = undefined;
      void enqueueSync();
    });
  };

  // ─── Cursor persistence and acknowledgement ──────────────────────────────

  const persistCursor = (): void => {
    if (boundStreamId === undefined) return;
    deps.store.save(cursorKey, { streamId: boundStreamId, appliedSeq: cursor });
  };

  const advanceCursor = (seq: MachineActionSeq): void => {
    cursor = seq;
    persistCursor();
    reportPosition();
  };

  /**
   * Rebinds to a new/rewound stream incarnation at cursor zero.
   * In-memory state clears before awaiting the applier reset so readers see
   * `syncing` instead of stale `ready`/`absent` state.
   */
  const resetTo = async (observed: MachineActionStreamHead): Promise<void> => {
    boundStreamId = undefined;
    cursor = 0;
    knownHeadSeq = undefined;
    acknowledgedSeq = 0;
    clearAckRetry();
    reportPosition();
    await deps.applier.reset();
    deps.store.save(cursorKey, { streamId: observed.streamId, appliedSeq: 0 });
    boundStreamId = observed.streamId;
    observeHead(observed);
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

  /** Acknowledges the bound cursor, coalescing callers and retrying on failure. */
  async function acknowledgeCursor(): Promise<void> {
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
        // The stream incarnation changed: record no progress and force a reset/rebind later.
        if (boundStreamId === acknowledgedStreamId) boundStreamId = undefined;
        clearAckRetry();
        return;
      }
      recordAcknowledged(ack.acknowledgedSeq);
    } catch (error) {
      runtime.logWarn('[MachineActionStream] cursor acknowledgement failed:', error);
      scheduleAckRetry();
    } finally {
      ackInFlight = false;
      flushQueuedAck();
    }
  }

  // ─── Applying planned steps ─────────────────────────────────────────────

  /** Runs one lane run: different lanes overlap, while one lane keeps seq order. */
  const applyLaneRun = async (run: readonly MachineActionLaneEntry<TEntry>[]): Promise<void> => {
    const lanes = new Map<string, TEntry[]>();
    for (const { entry, laneKey } of run) {
      const existing = lanes.get(laneKey);
      if (existing) existing.push(entry);
      else lanes.set(laneKey, [entry]);
    }
    const results = await Promise.allSettled(
      [...lanes.values()].map(async (laneEntries) => {
        for (const laneEntry of laneEntries) await deps.applier.apply(laneEntry);
      })
    );
    const rejected = results.find((result) => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  };

  const applyStep = async (step: MachineActionApplyStep<TEntry>): Promise<void> => {
    if (step.kind === 'barrier') {
      await deps.applier.apply(step.entry);
      advanceCursor(step.entry.seq);
      return;
    }
    await applyLaneRun(step.entries);
    const last = step.entries.at(-1);
    if (last !== undefined) advanceCursor(last.entry.seq);
  };

  /** Applies the contiguous prefix of one page, stopping at the first gap. */
  const applyPage = async (
    page: MachineActionStreamPage<TEntry>
  ): Promise<{ appliedAny: boolean; reachedGap: boolean }> => {
    const plan = planMachineActionStreamPage(page.entries, cursor, (entry) =>
      deps.applier.concurrencyKey?.(entry)
    );
    let appliedAny = false;
    for (const step of plan.steps) {
      if (stopped) break;
      await applyStep(step);
      appliedAny = true;
    }
    return { appliedAny, reachedGap: plan.reachedGap };
  };

  /** Drains pages in order until complete, identity change (reobserve), or malformed page. */
  const drainPages = async (): Promise<DrainOutcome> => {
    for (;;) {
      if (stopped) return 'complete';
      const page = await deps.gateway.listAfterSeq(cursor, pageSize);
      if (boundStreamId === undefined || page.streamId !== boundStreamId) return 'reobserve';
      if (page.streamId === null && page.entries.length > 0) {
        runtime.logWarn(
          '[MachineActionStream] page returned entries without a stream identity; stopping sync'
        );
        return 'abort';
      }
      if (page.entries.length === 0) return 'complete';
      const outcome = await applyPage(page);
      if (shouldStopMachineActionStreamPaging(outcome, page.hasMore)) return 'complete';
    }
  };

  /** One sync pass: observe head, reset if needed, drain pages, acknowledge. */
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
      if (fed !== undefined && head.seq === cursor) break;
      const outcome = await drainPages();
      if (outcome === 'complete') break;
      if (outcome === 'abort') return;
      reobservations += 1;
      if (reobservations > MAX_REOBSERVE_ATTEMPTS) return;
    }
    await acknowledgeCursor();
  };

  /** Serializes sync passes behind one chain; failures schedule capped-backoff retry. */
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
        runtime.logError(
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
      unsubscribeFeed = feed.subscribe((head) => {
        // A changed or rewound stream may not raise the reported position; the
        // queued sync resets and replays instead.
        if (!needsReset(boundStreamId, cursor, head)) observeHead(head);
        pendingHead = head;
        void enqueueSync();
      });
    },
    stop: () => {
      stopped = true;
      unsubscribeFeed?.();
      unsubscribeFeed = undefined;
      pendingHead = undefined;
      clearAckRetry();
      clearSyncRetry();
      syncRetryDelayMs = SYNC_RETRY_BASE_DELAY_MS;
      syncFailureCount = 0;
    },
    appliedSeq: () => cursor,
  };
}
