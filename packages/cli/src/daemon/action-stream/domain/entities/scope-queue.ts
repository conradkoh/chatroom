/**
 * Pure entities for the durable, scope-partitioned action queue.
 *
 * Entries are accepted into a scope queue during stream ingest. Each scope
 * later runs its queue with its own lane/barrier ordering, retry budget, and
 * dead-letter list, so a slow scope never blocks the stream cursor or another
 * scope.
 */

import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';

/** Current persisted schema version for one scope queue row. */
export const MACHINE_ACTION_SCOPE_QUEUE_VERSION = 1 as const;

/** Minimal entry contract needed for ordering. */
export interface SequencedActionEntry {
  readonly seq: number;
  readonly kind: string;
}

/** Where one entry runs and which concurrency lane it belongs to. */
export interface ActionScopePolicy {
  /** Independent processing scope: chatroom, workspace, or machine. */
  readonly scopeKey: string;
  /** Entries with the same lane run serially; undefined marks a scope barrier. */
  readonly laneKey?: string | undefined;
}

/** Classifies one stream entry into its scope and lane. */
export type ActionScopeClassifier<TEntry extends SequencedActionEntry> = (
  entry: TEntry
) => ActionScopePolicy;

/** Returns true when the entry was fully projected during ingest and needs no queued handler. */
export type ActionProjector<TEntry extends SequencedActionEntry> = (entry: TEntry) => boolean;

/** One accepted entry waiting for, or retrying in, a scope queue. */
export interface QueuedMachineAction<TEntry extends SequencedActionEntry> {
  readonly seq: number;
  readonly entry: TEntry;
  readonly attempts: number;
  readonly enqueuedAt: number;
  readonly lastError?: string | undefined;
}

/** One entry that exhausted its retry budget in its scope. */
export interface DeadLetterMachineAction<TEntry extends SequencedActionEntry> {
  readonly seq: number;
  readonly entry: TEntry;
  readonly attempts: number;
  readonly failedAt: number;
  readonly error: string;
}

/** Persisted queue state for one scope. */
export interface MachineActionScopeQueueState<TEntry extends SequencedActionEntry> {
  readonly version: typeof MACHINE_ACTION_SCOPE_QUEUE_VERSION;
  readonly entries: readonly QueuedMachineAction<TEntry>[];
  readonly deadLetters: readonly DeadLetterMachineAction<TEntry>[];
}

/** Durable store port for accepted-sequence and per-scope queues. */
export interface ScopedActionQueueStore {
  loadAcceptedSeq(machineId: string): number;
  saveAcceptedSeq(machineId: string, seq: number): void;
  /** Loads one scope's queue; null when no durable queue exists for that scope. */
  loadScope<TEntry extends SequencedActionEntry>(
    scopeKey: string
  ): MachineActionScopeQueueState<TEntry> | null;
  saveScope<TEntry extends SequencedActionEntry>(
    scopeKey: string,
    state: MachineActionScopeQueueState<TEntry>
  ): void;
  /** Returns every scope key with persisted queue state so startup can resume it. */
  listScopeKeys(): string[];
}

/** Diagnostic view of the dispatcher exposed by `chatroom debug`. */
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

/** Public API of the scoped action dispatcher use case. */
export interface ScopedActionDispatcher<TEntry extends SequencedActionEntry> {
  /** Stream-cursor adapter: accepts entries during ingest and exposes reset/update hooks. */
  readonly applier: MachineActionApplier<TEntry>;
  /** Loads persisted scopes and resumes dispatching them. Idempotent. */
  start(): void;
  /** Stops scheduling new work and clears retry timers; in-flight handlers settle on their own. */
  stop(): void;
  debugState(): ScopedActionDispatcherDebugState;
}
