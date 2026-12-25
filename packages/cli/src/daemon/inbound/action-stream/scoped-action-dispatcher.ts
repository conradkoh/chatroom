// fallow-ignore-file complexity

/**
 * Durable, scope-partitioned dispatcher for machine action stream entries.
 *
 * The stream cursor only waits for an entry to be persisted here. Handlers run
 * later in their own chatroom/workspace/machine scope, so a slow or failing
 * chatroom action cannot hold the machine stream cursor or other scopes.
 */

import { z } from 'zod';

import type { MachineActionApplier } from './machine-action-stream.js';
import type { MachineSyncPosition } from '../../domain/entities/machine-action-stream.js';

const QUEUE_INBOX_TYPE = 'machine-action-queue';
const ACCEPTED_INBOX_TYPE = 'machine-action-accepted';
const QUEUE_STATE_VERSION = 1;
const DEFAULT_HANDLER_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;
const DEFAULT_MAX_DEAD_LETTERS_PER_SCOPE = 20;

export interface ActionQueueKey {
  readonly inboxType: string;
  readonly scopeKey: string;
}

/** Durable store surface needed by the dispatcher; satisfied by InboxStateStore. */
export interface ActionQueueStore {
  get<TState = unknown>(key: ActionQueueKey): { readonly state: TState } | null;
  save<TState>(key: ActionQueueKey, state: TState): void;
  query<TState = unknown>(options: {
    inboxType: string;
  }): { readonly scopeKey: string; readonly state: TState }[];
}

/** Entry shape needed for ordering. */
export interface SequencedActionEntry {
  readonly seq: number;
  readonly kind: string;
}

export interface StoredQueueEntry<TEntry> {
  readonly seq: number;
  readonly entry: TEntry;
  readonly attempts: number;
  readonly enqueuedAt: number;
  readonly lastError?: string | undefined;
}

export interface StoredDeadLetter<TEntry> {
  readonly seq: number;
  readonly entry: TEntry;
  readonly attempts: number;
  readonly failedAt: number;
  readonly error: string;
}

interface StoredScopeState<TEntry> {
  readonly version: typeof QUEUE_STATE_VERSION;
  readonly entries: readonly StoredQueueEntry<TEntry>[];
  readonly deadLetters: readonly StoredDeadLetter<TEntry>[];
}

export interface ScopedActionDispatcherOptions<TEntry extends SequencedActionEntry> {
  readonly machineId: string;
  readonly store: ActionQueueStore;
  /** Executes a queued action. May be called concurrently across scopes and lanes. */
  readonly execute: MachineActionApplier<TEntry>;
  /** Maps an entry to its independent scope plus optional concurrency lane. */
  readonly classify: (entry: TEntry) => {
    readonly scopeKey: string;
    readonly laneKey?: string | undefined;
  };
  /**
   * Optional synchronous projection that completes the entry during ingest.
   * Returning true means the entry was fully handled and must not be queued.
   */
  readonly project?: ((entry: TEntry) => boolean) | undefined;
  readonly handlerTimeoutMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly retryDelayMs?: ((attempt: number) => number) | undefined;
  readonly maxDeadLettersPerScope?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ScopedActionDispatcherDebugState {
  readonly started: boolean;
  readonly lastAcceptedSeq: number;
  readonly scopeCount: number;
  readonly pendingCount: number;
  readonly deadLetterCount: number;
  readonly scopes: readonly {
    readonly scopeKey: string;
    readonly pending: number;
    readonly deadLetters: number;
    readonly oldestPendingSeq: number | null;
  }[];
}

export interface ScopedActionDispatcher<TEntry extends SequencedActionEntry> {
  readonly applier: MachineActionApplier<TEntry>;
  start(): void;
  stop(): void;
  debugState(): ScopedActionDispatcherDebugState;
}

const storedQueueEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  entry: z.unknown(),
  attempts: z.number().int().nonnegative(),
  enqueuedAt: z.number(),
  lastError: z.string().optional(),
});

const storedDeadLetterSchema = z.object({
  seq: z.number().int().nonnegative(),
  entry: z.unknown(),
  attempts: z.number().int().nonnegative(),
  failedAt: z.number(),
  error: z.string(),
});

const scopeStateSchema = z.object({
  version: z.literal(QUEUE_STATE_VERSION),
  entries: z.array(storedQueueEntrySchema),
  deadLetters: z.array(storedDeadLetterSchema),
});

const acceptedStateSchema = z.object({
  lastAcceptedSeq: z.number().int().nonnegative(),
});

interface ScopeRuntime<TEntry> {
  readonly scopeKey: string;
  state: StoredScopeState<TEntry>;
  pumpScheduled: boolean;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  readonly inFlightSeqs: Set<number>;
  readonly inFlightLanes: Map<string, number>;
  barrierInFlight: boolean;
}

function emptyScopeState<TEntry>(): StoredScopeState<TEntry> {
  return { version: QUEUE_STATE_VERSION, entries: [], deadLetters: [] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultRetryDelayMs(attempt: number): number {
  return Math.min(
    DEFAULT_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1),
    DEFAULT_RETRY_MAX_DELAY_MS
  );
}

function runHandlerWithTimeout(work: Promise<void>, timeoutMs: number): Promise<void> {
  // Attach a rejection sink before racing: an abandoned timeout must not
  // surface as an unhandled rejection.
  void work.catch(() => undefined);
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`action handler timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    work.then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function parseScopeState<TEntry>(scopeKey: string, raw: unknown): StoredScopeState<TEntry> | null {
  const parsed = scopeStateSchema.safeParse(raw);
  if (!parsed.success) {
    console.warn(
      `[machine-action-dispatcher] ignoring malformed queue state for ${scopeKey}: ${parsed.error.message}`
    );
    return null;
  }
  const entries = parsed.data.entries
    .map((entry) => ({ ...entry, entry: entry.entry as TEntry }))
    .sort((left, right) => left.seq - right.seq);
  const deadLetters = parsed.data.deadLetters.map((dead) => ({
    ...dead,
    entry: dead.entry as TEntry,
  }));
  return { version: QUEUE_STATE_VERSION, entries, deadLetters };
}

/**
 * Creates a durable scope dispatcher and its applier adapter.
 * `start()` loads persisted scopes and resumes work; `stop()` clears retry timers.
 */
export function createScopedActionDispatcher<TEntry extends SequencedActionEntry>(
  options: ScopedActionDispatcherOptions<TEntry>
): ScopedActionDispatcher<TEntry> {
  const now = options.now ?? (() => Date.now());
  const handlerTimeoutMs = options.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
  const maxDeadLetters = options.maxDeadLettersPerScope ?? DEFAULT_MAX_DEAD_LETTERS_PER_SCOPE;
  const acceptedKey: ActionQueueKey = {
    inboxType: ACCEPTED_INBOX_TYPE,
    scopeKey: options.machineId,
  };
  const runtimes = new Map<string, ScopeRuntime<TEntry>>();
  let started = false;
  let lastAcceptedSeq = loadAcceptedSeq(options.store, acceptedKey);

  const persistScope = (runtime: ScopeRuntime<TEntry>): void => {
    options.store.save({ inboxType: QUEUE_INBOX_TYPE, scopeKey: runtime.scopeKey }, runtime.state);
  };

  const persistScopeSafe = (runtime: ScopeRuntime<TEntry>): void => {
    try {
      persistScope(runtime);
    } catch (error) {
      console.warn(
        `[machine-action-dispatcher] failed to persist queue ${runtime.scopeKey}: ${errorMessage(error)}`
      );
    }
  };

  const persistAcceptedSeq = (seq: number): void => {
    options.store.save(acceptedKey, { lastAcceptedSeq: seq });
    lastAcceptedSeq = seq;
  };

  const createRuntime = (
    scopeKey: string,
    state: StoredScopeState<TEntry>
  ): ScopeRuntime<TEntry> => ({
    scopeKey,
    state,
    pumpScheduled: false,
    retryTimer: undefined,
    inFlightSeqs: new Set(),
    inFlightLanes: new Map(),
    barrierInFlight: false,
  });

  const getRuntime = (scopeKey: string): ScopeRuntime<TEntry> => {
    const existing = runtimes.get(scopeKey);
    if (existing) return existing;
    const record = options.store.get({
      inboxType: QUEUE_INBOX_TYPE,
      scopeKey,
    });
    const state = record
      ? (parseScopeState<TEntry>(scopeKey, record.state) ?? emptyScopeState<TEntry>())
      : emptyScopeState<TEntry>();
    const runtime = createRuntime(scopeKey, state);
    runtimes.set(scopeKey, runtime);
    return runtime;
  };

  const removeEntry = (runtime: ScopeRuntime<TEntry>, seq: number): void => {
    runtime.state = {
      ...runtime.state,
      entries: runtime.state.entries.filter((entry) => entry.seq !== seq),
    };
  };

  const releaseEntry = (runtime: ScopeRuntime<TEntry>, seq: number, lane?: string): void => {
    runtime.inFlightSeqs.delete(seq);
    if (lane === undefined) {
      runtime.barrierInFlight = false;
      return;
    }
    if (runtime.inFlightLanes.get(lane) === seq) runtime.inFlightLanes.delete(lane);
  };

  const deadLetter = (
    runtime: ScopeRuntime<TEntry>,
    queued: StoredQueueEntry<TEntry>,
    error: string
  ): void => {
    console.warn(
      `[machine-action-dispatcher] dead-lettered ${runtime.scopeKey} seq=${queued.seq} after ${queued.attempts} attempts: ${error}`
    );
    const deadLetters = [
      ...runtime.state.deadLetters,
      {
        seq: queued.seq,
        entry: queued.entry,
        attempts: queued.attempts,
        failedAt: now(),
        error,
      },
    ].slice(-maxDeadLetters);
    runtime.state = {
      ...runtime.state,
      entries: runtime.state.entries.filter((entry) => entry.seq !== queued.seq),
      deadLetters,
    };
  };

  const handleFailure = (
    runtime: ScopeRuntime<TEntry>,
    queued: StoredQueueEntry<TEntry>,
    error: unknown
  ): void => {
    const message = errorMessage(error);
    const current = runtime.state.entries.find((entry) => entry.seq === queued.seq);
    if (!current) return;
    const updated: StoredQueueEntry<TEntry> = {
      ...current,
      attempts: current.attempts + 1,
      lastError: message,
    };
    runtime.state = {
      ...runtime.state,
      entries: runtime.state.entries.map((entry) => (entry.seq === updated.seq ? updated : entry)),
    };
    if (updated.attempts >= maxAttempts) {
      deadLetter(runtime, updated, message);
      persistScopeSafe(runtime);
      schedulePump(runtime);
      return;
    }
    persistScopeSafe(runtime);
    if (!started) return;
    if (runtime.retryTimer !== undefined) clearTimeout(runtime.retryTimer);
    runtime.retryTimer = setTimeout(
      () => {
        runtime.retryTimer = undefined;
        schedulePump(runtime);
      },
      Math.max(0, retryDelayMs(updated.attempts))
    );
    runtime.retryTimer.unref?.();
  };

  const runEntry = async (
    runtime: ScopeRuntime<TEntry>,
    queued: StoredQueueEntry<TEntry>,
    lane: string | undefined
  ): Promise<void> => {
    let failure: unknown;
    try {
      const work = Promise.resolve().then(() => options.execute.apply(queued.entry));
      await runHandlerWithTimeout(work, handlerTimeoutMs);
    } catch (error) {
      failure = error;
    }
    releaseEntry(runtime, queued.seq, lane);
    if (failure === undefined) {
      removeEntry(runtime, queued.seq);
      persistScopeSafe(runtime);
      schedulePump(runtime);
      return;
    }
    handleFailure(runtime, queued, failure);
  };

  const startLaneEntry = (
    runtime: ScopeRuntime<TEntry>,
    queued: StoredQueueEntry<TEntry>,
    lane: string
  ): void => {
    runtime.inFlightSeqs.add(queued.seq);
    runtime.inFlightLanes.set(lane, queued.seq);
    void runEntry(runtime, queued, lane);
  };

  const startBarrierEntry = (
    runtime: ScopeRuntime<TEntry>,
    queued: StoredQueueEntry<TEntry>
  ): void => {
    runtime.inFlightSeqs.add(queued.seq);
    runtime.barrierInFlight = true;
    void runEntry(runtime, queued, undefined);
  };

  const pumpScope = (runtime: ScopeRuntime<TEntry>): void => {
    if (!started || runtime.retryTimer !== undefined) return;
    const entries = runtime.state.entries;
    if (entries.length === 0) return;
    const firstBarrierIndex = entries.findIndex(
      (queued) => options.classify(queued.entry).laneKey === undefined
    );
    if (firstBarrierIndex === 0) {
      const barrier = entries[0];
      if (
        barrier === undefined ||
        runtime.barrierInFlight ||
        runtime.inFlightSeqs.has(barrier.seq) ||
        runtime.inFlightLanes.size > 0
      ) {
        return;
      }
      startBarrierEntry(runtime, barrier);
      return;
    }

    const laneLimit = firstBarrierIndex === -1 ? entries.length : firstBarrierIndex;
    for (let index = 0; index < laneLimit; index += 1) {
      const queued = entries[index];
      if (queued === undefined || runtime.inFlightSeqs.has(queued.seq)) continue;
      const { laneKey } = options.classify(queued.entry);
      if (laneKey === undefined) break;
      if (runtime.inFlightLanes.has(laneKey)) continue;
      startLaneEntry(runtime, queued, laneKey);
    }
  };

  const schedulePump = (runtime: ScopeRuntime<TEntry>): void => {
    if (!started || runtime.pumpScheduled) return;
    runtime.pumpScheduled = true;
    queueMicrotask(() => {
      runtime.pumpScheduled = false;
      pumpScope(runtime);
    });
  };

  const loadRuntimes = (): void => {
    const records = options.store.query({
      inboxType: QUEUE_INBOX_TYPE,
    });
    for (const record of records) {
      if (runtimes.has(record.scopeKey)) continue;
      const state = parseScopeState<TEntry>(record.scopeKey, record.state);
      if (!state) continue;
      runtimes.set(record.scopeKey, createRuntime(record.scopeKey, state));
    }
  };

  const applyEntry = (entry: TEntry): void => {
    if (entry.seq <= lastAcceptedSeq) return;
    if (options.project?.(entry) === true) {
      persistAcceptedSeq(entry.seq);
      return;
    }
    const { scopeKey } = options.classify(entry);
    const runtime = getRuntime(scopeKey);
    if (runtime.state.entries.some((queued) => queued.seq === entry.seq)) {
      persistAcceptedSeq(entry.seq);
      return;
    }
    runtime.state = {
      ...runtime.state,
      entries: [
        ...runtime.state.entries,
        { seq: entry.seq, entry, attempts: 0, enqueuedAt: now() },
      ].sort((left, right) => left.seq - right.seq),
    };
    persistScope(runtime);
    persistAcceptedSeq(entry.seq);
    schedulePump(runtime);
  };

  const applier: MachineActionApplier<TEntry> = {
    reset: async () => {
      await options.execute.reset();
      options.store.save(acceptedKey, { lastAcceptedSeq: 0 });
      lastAcceptedSeq = 0;
      for (const runtime of runtimes.values()) schedulePump(runtime);
    },
    apply: (entry) => {
      applyEntry(entry);
      return Promise.resolve();
    },
    ...(options.execute.updateSyncPosition === undefined
      ? {}
      : {
          updateSyncPosition: (position: MachineSyncPosition) =>
            options.execute.updateSyncPosition?.(position),
        }),
  };

  return {
    applier,
    start: () => {
      if (started) return;
      started = true;
      loadRuntimes();
      for (const runtime of runtimes.values()) schedulePump(runtime);
    },
    stop: () => {
      started = false;
      for (const runtime of runtimes.values()) {
        if (runtime.retryTimer !== undefined) clearTimeout(runtime.retryTimer);
        runtime.retryTimer = undefined;
      }
    },
    debugState: (): ScopedActionDispatcherDebugState => {
      const scopes = [...runtimes.values()]
        .filter(
          (runtime) => runtime.state.entries.length > 0 || runtime.state.deadLetters.length > 0
        )
        .map((runtime) => ({
          scopeKey: runtime.scopeKey,
          pending: runtime.state.entries.length,
          deadLetters: runtime.state.deadLetters.length,
          oldestPendingSeq: runtime.state.entries[0]?.seq ?? null,
        }));
      return {
        started,
        lastAcceptedSeq,
        scopeCount: scopes.length,
        pendingCount: scopes.reduce((total, scope) => total + scope.pending, 0),
        deadLetterCount: scopes.reduce((total, scope) => total + scope.deadLetters, 0),
        scopes,
      };
    },
  };
}

function loadAcceptedSeq(store: ActionQueueStore, key: ActionQueueKey): number {
  const record = store.get(key);
  if (!record) return 0;
  const parsed = acceptedStateSchema.safeParse(record.state);
  if (!parsed.success) {
    console.warn(
      `[machine-action-dispatcher] ignoring malformed accepted cursor: ${parsed.error.message}`
    );
    return 0;
  }
  return parsed.data.lastAcceptedSeq;
}
