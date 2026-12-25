// fallow-ignore-file complexity

/**
 * Durable, scope-partitioned machine action dispatcher use case.
 *
 * The action stream cursor only waits for this dispatcher to durably accept an
 * entry. Handlers run later in independent chatroom, workspace, or machine
 * scopes, so a slow or failing scope cannot freeze the stream cursor or other
 * scopes.
 *
 * Ordering inside one scope:
 * - Entries stay sorted by `seq`.
 * - Lane entries may run concurrently across different lanes, but a lane has
 *   at most one in-flight entry.
 * - A barrier (no lane key) waits for every earlier entry in the scope and
 *   blocks every later entry until it finishes.
 *
 * Failure policy inside one scope:
 * - A failed handler increments its attempt count and pauses the scope for a
 *   capped backoff before retrying.
 * - Once `maxAttempts` is reached, the entry moves to a bounded dead-letter
 *   list and the scope continues with later entries.
 * - A hung handler is timed out and follows the same failure path.
 *
 * Dependencies are injected: durable queue store, entry executor, scope
 * classifier, optional synchronous projector, runtime timers/clock/logger.
 */

import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';
import type { CancelScheduledTask, MachineActionRuntimePort } from '../entities/ports.js';
import {
  MACHINE_ACTION_SCOPE_QUEUE_VERSION,
  type ActionScopeClassifier,
  type ActionScopePolicy,
  type ActionProjector,
  type DeadLetterMachineAction,
  type MachineActionScopeQueueState,
  type QueuedMachineAction,
  type ScopedActionDispatcher,
  type ScopedActionDispatcherDebugState,
  type ScopedActionQueueStore,
  type SequencedActionEntry,
} from '../entities/scope-queue.js';

const DEFAULT_HANDLER_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;
const DEFAULT_MAX_DEAD_LETTERS_PER_SCOPE = 20;

export interface ScopedActionDispatcherOptions<TEntry extends SequencedActionEntry> {
  readonly machineId: string;
  readonly store: ScopedActionQueueStore;
  /** Executes one queued action. Called concurrently across scopes and lanes. */
  readonly execute: MachineActionApplier<TEntry>;
  /** Maps an entry to its independent scope and optional concurrency lane. */
  readonly classify: ActionScopeClassifier<TEntry>;
  /** Optional synchronous projection during ingest; true means handled, do not queue. */
  readonly project?: ActionProjector<TEntry> | undefined;
  /** Injected timers, clock, and logger. */
  readonly runtime: MachineActionRuntimePort;
  /** Maximum time one handler may run before it is treated as failed. */
  readonly handlerTimeoutMs?: number | undefined;
  /** Maximum attempts before an entry is dead-lettered. */
  readonly maxAttempts?: number | undefined;
  /** Computes retry delay from the failed attempt count. */
  readonly retryDelayMs?: ((attempt: number) => number) | undefined;
  /** Dead letters retained per scope for diagnostics. */
  readonly maxDeadLettersPerScope?: number | undefined;
}

/** In-memory scheduler state for one scope queue. */
interface ScopeRuntime<TEntry extends SequencedActionEntry> {
  readonly scopeKey: string;
  state: MachineActionScopeQueueState<TEntry>;
  pumpScheduled: boolean;
  retryTimer: CancelScheduledTask | undefined;
  readonly inFlightSeqs: Set<number>;
  /** laneKey -> seq currently occupying that lane */
  readonly inFlightLanes: Map<string, number>;
  barrierInFlight: boolean;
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

function emptyScopeState<
  TEntry extends SequencedActionEntry,
>(): MachineActionScopeQueueState<TEntry> {
  return {
    version: MACHINE_ACTION_SCOPE_QUEUE_VERSION,
    entries: [],
    deadLetters: [],
  };
}

/**
 * Runs `work` with a timeout. The timeout rejects the caller, ignores the
 * abandoned result, and attaches a rejection sink so late failures are safe.
 */
function runWithTimeout(
  work: Promise<void>,
  timeoutMs: number,
  runtime: MachineActionRuntimePort
): Promise<void> {
  void work.catch(() => undefined);
  return new Promise((resolve, reject) => {
    let settled = false;
    let cancelTimer: CancelScheduledTask = () => undefined;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      cancelTimer();
      settle();
    };
    cancelTimer = runtime.scheduleTimeout(timeoutMs, () => {
      finish(() => reject(new Error(`action handler timed out after ${timeoutMs}ms`)));
    });
    work.then(
      () => finish(resolve),
      (error: unknown) => finish(() => reject(error))
    );
  });
}

/**
 * Creates the durable scoped action dispatcher.
 *
 * Call `start()` after the daemon registers its command/task handlers so
 * persisted scopes can resume. `stop()` pauses scheduling and cancels retry
 * timers while keeping durable queue state intact for the next start.
 */
export function createScopedActionDispatcher<TEntry extends SequencedActionEntry>(
  options: ScopedActionDispatcherOptions<TEntry>
): ScopedActionDispatcher<TEntry> {
  return new ScopedMachineActionDispatcher(options);
}

class ScopedMachineActionDispatcher<
  TEntry extends SequencedActionEntry,
> implements ScopedActionDispatcher<TEntry> {
  readonly applier: MachineActionApplier<TEntry>;
  private readonly machineId: string;
  private readonly store: ScopedActionQueueStore;
  private readonly execute: MachineActionApplier<TEntry>;
  private readonly classify: ActionScopeClassifier<TEntry>;
  private readonly project: ActionProjector<TEntry> | undefined;
  private readonly runtime: MachineActionRuntimePort;
  private readonly handlerTimeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: (attempt: number) => number;
  private readonly maxDeadLetters: number;
  /** Runtime state per scope key; values are loaded lazily and persisted on every change. */
  private readonly scopes = new Map<string, ScopeRuntime<TEntry>>();
  private started = false;
  private lastAcceptedSeq: number;

  constructor(options: ScopedActionDispatcherOptions<TEntry>) {
    this.machineId = options.machineId;
    this.store = options.store;
    this.execute = options.execute;
    this.classify = options.classify;
    this.project = options.project;
    this.runtime = options.runtime;
    this.handlerTimeoutMs = options.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
    this.maxDeadLetters = options.maxDeadLettersPerScope ?? DEFAULT_MAX_DEAD_LETTERS_PER_SCOPE;
    this.lastAcceptedSeq = this.store.loadAcceptedSeq(this.machineId);
    this.applier = this.createApplier(options);
  }

  // ─── Public lifecycle and diagnostics ────────────────────────────────────

  start(): void {
    if (this.started) return;
    this.started = true;
    this.loadPersistedScopes();
    for (const scope of this.scopes.values()) this.schedulePump(scope);
  }

  stop(): void {
    this.started = false;
    for (const scope of this.scopes.values()) {
      scope.retryTimer?.();
      scope.retryTimer = undefined;
    }
  }

  debugState(): ScopedActionDispatcherDebugState {
    const scopes = [...this.scopes.values()]
      .filter((scope) => scope.state.entries.length > 0 || scope.state.deadLetters.length > 0)
      .map((scope) => ({
        scopeKey: scope.scopeKey,
        pending: scope.state.entries.length,
        deadLetters: scope.state.deadLetters.length,
        oldestPendingSeq: scope.state.entries[0]?.seq ?? null,
      }));
    return {
      started: this.started,
      lastAcceptedSeq: this.lastAcceptedSeq,
      scopeCount: scopes.length,
      pendingCount: scopes.reduce((total, scope) => total + scope.pending, 0),
      deadLetterCount: scopes.reduce((total, scope) => total + scope.deadLetters, 0),
      scopes,
    };
  }

  // ─── Stream-applier adapter ──────────────────────────────────────────────

  private createApplier(
    options: ScopedActionDispatcherOptions<TEntry>
  ): MachineActionApplier<TEntry> {
    const updateSyncPosition = options.execute.updateSyncPosition;
    return {
      reset: () => this.reset(),
      apply: (entry) => {
        this.acceptEntry(entry);
        return Promise.resolve();
      },
      ...(updateSyncPosition === undefined
        ? {}
        : {
            updateSyncPosition: (position) => {
              updateSyncPosition(position);
            },
          }),
    };
  }

  /** Stream reset: clear downstream projections and allow entries to be replayed. */
  private async reset(): Promise<void> {
    await this.execute.reset();
    this.store.saveAcceptedSeq(this.machineId, 0);
    this.lastAcceptedSeq = 0;
    for (const scope of this.scopes.values()) this.schedulePump(scope);
  }

  /**
   * Accepts one stream entry during ingest.
   * The write to the scope queue and accepted-seq record is synchronous, so the
   * cursor can advance immediately once this returns.
   */
  private acceptEntry(entry: TEntry): void {
    if (entry.seq <= this.lastAcceptedSeq) return;
    if (this.project?.(entry) === true) {
      this.saveAcceptedSeq(entry.seq);
      return;
    }
    const { scopeKey } = this.classify(entry);
    const scope = this.getOrLoadScope(scopeKey);
    if (scope.state.entries.some((queued) => queued.seq === entry.seq)) {
      // A replay after a crash between queue persistence and accepted-seq save.
      this.saveAcceptedSeq(entry.seq);
      return;
    }
    scope.state = {
      ...scope.state,
      entries: [
        ...scope.state.entries,
        { seq: entry.seq, entry, attempts: 0, enqueuedAt: this.runtime.now() },
      ].sort((left, right) => left.seq - right.seq),
    };
    this.store.saveScope(scopeKey, scope.state);
    this.saveAcceptedSeq(entry.seq);
    this.schedulePump(scope);
  }

  private saveAcceptedSeq(seq: number): void {
    this.store.saveAcceptedSeq(this.machineId, seq);
    this.lastAcceptedSeq = seq;
  }

  // ─── Scope loading and persistence ───────────────────────────────────────

  private loadPersistedScopes(): void {
    for (const scopeKey of this.store.listScopeKeys()) {
      if (!this.scopes.has(scopeKey)) this.getOrLoadScope(scopeKey);
    }
  }

  private getOrLoadScope(scopeKey: string): ScopeRuntime<TEntry> {
    const existing = this.scopes.get(scopeKey);
    if (existing) return existing;
    const state = this.store.loadScope<TEntry>(scopeKey) ?? emptyScopeState<TEntry>();
    const scope: ScopeRuntime<TEntry> = {
      scopeKey,
      state,
      pumpScheduled: false,
      retryTimer: undefined,
      inFlightSeqs: new Set(),
      inFlightLanes: new Map(),
      barrierInFlight: false,
    };
    this.scopes.set(scopeKey, scope);
    return scope;
  }

  private persistScopeSafe(scope: ScopeRuntime<TEntry>): void {
    try {
      this.store.saveScope(scope.scopeKey, scope.state);
    } catch (error) {
      this.runtime.logWarn(
        `[machine-action-dispatcher] failed to persist queue ${scope.scopeKey}: ${errorMessage(error)}`
      );
    }
  }

  private removeEntry(scope: ScopeRuntime<TEntry>, seq: number): void {
    scope.state = {
      ...scope.state,
      entries: scope.state.entries.filter((entry) => entry.seq !== seq),
    };
  }

  // ─── Pumping one scope ───────────────────────────────────────────────────

  private schedulePump(scope: ScopeRuntime<TEntry>): void {
    if (!this.started || scope.pumpScheduled) return;
    scope.pumpScheduled = true;
    this.runtime.scheduleMicrotask(() => {
      scope.pumpScheduled = false;
      this.pumpScope(scope);
    });
  }

  private pumpScope(scope: ScopeRuntime<TEntry>): void {
    if (!this.started || scope.retryTimer !== undefined) return;
    const entries = scope.state.entries;
    if (entries.length === 0) return;
    const firstBarrierIndex = entries.findIndex(
      (queued) => this.classify(queued.entry).laneKey === undefined
    );
    if (firstBarrierIndex === 0) {
      const barrier = entries[0];
      if (
        barrier !== undefined &&
        !scope.barrierInFlight &&
        !scope.inFlightSeqs.has(barrier.seq) &&
        scope.inFlightLanes.size === 0
      ) {
        this.startBarrier(scope, barrier);
      }
      return;
    }
    const laneLimit = firstBarrierIndex === -1 ? entries.length : firstBarrierIndex;
    for (let index = 0; index < laneLimit; index += 1) {
      const queued = entries[index];
      if (queued === undefined || scope.inFlightSeqs.has(queued.seq)) continue;
      const policy = this.classify(queued.entry);
      if (policy.laneKey === undefined) break;
      if (scope.inFlightLanes.has(policy.laneKey)) continue;
      this.startLane(scope, queued, policy);
    }
  }

  private startLane(
    scope: ScopeRuntime<TEntry>,
    queued: QueuedMachineAction<TEntry>,
    policy: ActionScopePolicy
  ): void {
    const laneKey = policy.laneKey ?? '';
    scope.inFlightSeqs.add(queued.seq);
    scope.inFlightLanes.set(laneKey, queued.seq);
    void this.executeEntry(scope, queued, laneKey);
  }

  private startBarrier(scope: ScopeRuntime<TEntry>, queued: QueuedMachineAction<TEntry>): void {
    scope.inFlightSeqs.add(queued.seq);
    scope.barrierInFlight = true;
    void this.executeEntry(scope, queued, undefined);
  }

  private releaseInFlight(
    scope: ScopeRuntime<TEntry>,
    seq: number,
    laneKey: string | undefined
  ): void {
    scope.inFlightSeqs.delete(seq);
    if (laneKey === undefined) {
      scope.barrierInFlight = false;
      return;
    }
    if (scope.inFlightLanes.get(laneKey) === seq) scope.inFlightLanes.delete(laneKey);
  }

  // ─── Executing one queued entry ──────────────────────────────────────────

  private async executeEntry(
    scope: ScopeRuntime<TEntry>,
    queued: QueuedMachineAction<TEntry>,
    laneKey: string | undefined
  ): Promise<void> {
    let failure: unknown;
    try {
      const work = Promise.resolve().then(() => this.execute.apply(queued.entry));
      await runWithTimeout(work, this.handlerTimeoutMs, this.runtime);
    } catch (error) {
      failure = error;
    }
    this.releaseInFlight(scope, queued.seq, laneKey);
    if (failure === undefined) {
      this.removeEntry(scope, queued.seq);
      this.persistScopeSafe(scope);
      this.schedulePump(scope);
      return;
    }
    this.handleFailure(scope, queued, failure);
  }

  private handleFailure(
    scope: ScopeRuntime<TEntry>,
    queued: QueuedMachineAction<TEntry>,
    error: unknown
  ): void {
    const message = errorMessage(error);
    const current = scope.state.entries.find((entry) => entry.seq === queued.seq);
    if (current === undefined) return;
    const updated: QueuedMachineAction<TEntry> = {
      ...current,
      attempts: current.attempts + 1,
      lastError: message,
    };
    scope.state = {
      ...scope.state,
      entries: scope.state.entries.map((entry) => (entry.seq === updated.seq ? updated : entry)),
    };
    if (updated.attempts >= this.maxAttempts) {
      this.deadLetter(scope, updated, message);
      this.persistScopeSafe(scope);
      this.schedulePump(scope);
      return;
    }
    this.persistScopeSafe(scope);
    if (!this.started) return;
    scope.retryTimer?.();
    const delay = Math.max(0, this.retryDelayMs(updated.attempts));
    scope.retryTimer = this.runtime.scheduleTimeout(delay, () => {
      scope.retryTimer = undefined;
      this.schedulePump(scope);
    });
  }

  private deadLetter(
    scope: ScopeRuntime<TEntry>,
    queued: QueuedMachineAction<TEntry>,
    error: string
  ): void {
    this.runtime.logWarn(
      `[machine-action-dispatcher] dead-lettered ${scope.scopeKey} seq=${queued.seq} after ${queued.attempts} attempts: ${error}`
    );
    const deadLetter: DeadLetterMachineAction<TEntry> = {
      seq: queued.seq,
      entry: queued.entry,
      attempts: queued.attempts,
      failedAt: this.runtime.now(),
      error,
    };
    scope.state = {
      ...scope.state,
      entries: scope.state.entries.filter((entry) => entry.seq !== queued.seq),
      deadLetters: [...scope.state.deadLetters, deadLetter].slice(-this.maxDeadLetters),
    };
  }
}
