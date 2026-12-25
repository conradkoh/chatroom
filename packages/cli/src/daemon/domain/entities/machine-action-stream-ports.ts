/**
 * Dependency-inversion ports for the machine action stream use cases.
 *
 * Use cases own the ordering and lifecycle policy; inbound, infrastructure,
 * and entry adapters implement these interfaces. Keeping the port contracts
 * in the entity layer lets Convex/SQLite/Node adapters implement them without
 * importing the orchestration layer.
 */

import type {
  MachineActionSeq,
  MachineActionStreamAck,
  MachineActionStreamEntryLike,
  MachineActionStreamHead,
  MachineActionStreamPage,
  MachineSyncCursor,
  MachineSyncPosition,
} from './machine-action-stream.js';

/** Backend reads and identity-bound acknowledgement for one machine stream. */
export interface MachineActionStreamGateway<TEntry extends MachineActionStreamEntryLike> {
  /** Reads the current stream identity, allocated head, and backend-acknowledged cursor. */
  getHead(): Promise<MachineActionStreamHead>;
  /** Reads entries with `seq > afterSeq` in ascending order, bound to one stream identity. */
  listAfterSeq(afterSeq: MachineActionSeq, limit: number): Promise<MachineActionStreamPage<TEntry>>;
  /** Records the daemon's confirmed cursor; ignores progress for another stream identity. */
  acknowledge(
    streamId: string | null,
    appliedSeq: MachineActionSeq
  ): Promise<MachineActionStreamAck>;
}

/** Handles accepted stream entries for the stream cursor runner. */
export interface MachineActionApplier<TEntry extends MachineActionStreamEntryLike> {
  /** Clears stream-fed state when the stream incarnation resets. */
  reset(): Promise<void> | void;
  /** Accepts or applies one entry. Must persist before resolving so the cursor can advance. */
  apply(entry: TEntry): Promise<void>;
  /** Optional concurrency lane; undefined entries act as ordered barriers. */
  concurrencyKey?(entry: TEntry): string | undefined;
  /** Reports the applied cursor and last observed head to state projections. */
  updateSyncPosition?(position: MachineSyncPosition): void;
}

/** Durable cursor storage, satisfied by the inbox SQLite state store adapter. */
export interface MachineSyncCursorStore {
  get(key: { inboxType: string; scopeKey: string }): { readonly state: unknown } | null;
  save(key: { inboxType: string; scopeKey: string }, state: MachineSyncCursor): void;
}

/** Head-change watch injected into the stream consumer. */
export interface MachineActionStreamFeedPort {
  /** Subscribes to head notifications; returns an unsubscribe function. */
  subscribe(listener: (head: MachineActionStreamHead) => void): () => void;
}

/** Cancels one scheduled runtime callback. */
export type CancelScheduledTask = () => void;

/** Runtime services the use cases need, injected so they stay pure and testable. */
export interface MachineActionRuntimePort {
  now(): number;
  scheduleMicrotask(callback: () => void): void;
  /** Schedules a callback and returns its cancel function. */
  scheduleTimeout(delayMs: number, callback: () => void): CancelScheduledTask;
  logWarn(message: string, error?: unknown): void;
  logError(message: string, error?: unknown): void;
}
