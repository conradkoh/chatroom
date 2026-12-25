/**
 * Task-change stream entry handler adapter.
 *
 * Task changes arrive in stream order. The durable task service owns the local
 * store and derived delivery state; this runner ignores the daemon's own
 * projection echo while still letting the stream cursor advance past it.
 */

import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';
import type { TaskChangeStreamEntry } from '../../../domain/entities/machine-action-stream.js';

/** Consumer of ordered task changes; implemented by the task service. */
export interface TaskChangeStreamHandler {
  /** Applies one ordered task change to the durable store and derived state. */
  applyTaskChange(entry: TaskChangeStreamEntry): void;
  /** Clears stream-fed task state so a rebound stream can replay from zero. */
  resetTaskStreamState(): void;
}

/** Wraps a task-change handler as a machine action stream applier. */
export function createTaskChangeStreamApplier(
  handler: TaskChangeStreamHandler
): MachineActionApplier<TaskChangeStreamEntry> {
  return {
    reset: () => handler.resetTaskStreamState(),
    apply: async (entry) => {
      if (entry.origin === 'daemon_projection') return;
      handler.applyTaskChange(entry);
    },
  };
}
