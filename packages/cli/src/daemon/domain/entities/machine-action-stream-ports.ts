/**
 * Shared kernel port for machine action stream appliers.
 *
 * Daemon services implement this contract to consume configuration, command,
 * or task-change entries. The action-stream slice owns the consumer and
 * dispatcher use cases; keeping this port in global domain entities lets core
 * services implement it without importing the slice.
 */

import type { MachineActionStreamEntryLike, MachineSyncPosition } from './machine-action-stream.js';

/** Handles one accepted stream entry or projects stream position updates. */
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
