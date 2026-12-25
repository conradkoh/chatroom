/**
 * Port contracts owned by the action-stream slice.
 *
 * The slice's adapters (Convex, SQLite, Node runtime) implement these
 * interfaces. Core services only see the shared `MachineActionApplier` port
 * in global domain entities, so they never depend on this slice.
 */

import type {
  MachineActionSeq,
  MachineActionStreamAck,
  MachineActionStreamEntryLike,
  MachineActionStreamHead,
  MachineActionStreamPage,
  MachineSyncCursor,
} from '../../../domain/entities/machine-action-stream.js';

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

/** Durable cursor storage, satisfied by the inbox SQLite state adapter. */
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

/** Runtime services injected into the use cases so they stay pure and testable. */
export interface MachineActionRuntimePort {
  now(): number;
  scheduleMicrotask(callback: () => void): void;
  /** Schedules a callback and returns its cancel function. */
  scheduleTimeout(delayMs: number, callback: () => void): CancelScheduledTask;
  logWarn(message: string, error?: unknown): void;
  logError(message: string, error?: unknown): void;
}
