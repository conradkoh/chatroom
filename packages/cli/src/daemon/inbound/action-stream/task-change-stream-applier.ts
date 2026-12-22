/**
 * Task change stream applier.
 *
 * Routes `task_change` entries into the daemon task store through the injected
 * handler. Entries the daemon itself projected (`origin: 'daemon_projection'`)
 * are its own echo and apply nothing, while still advancing the stream cursor.
 */
import type { MachineActionApplier } from './machine-action-stream.js';
import type { TaskChangeStreamEntry } from '../../domain/entities/machine-action-stream.js';

/** Consumer of ordered task changes: the task service owns the durable store. */
export interface TaskChangeStreamHandler {
  /** Applies one ordered task change to the durable store and derived state. */
  applyTaskChange(entry: TaskChangeStreamEntry): void;
  /** Clears the stream-fed task state so a rebound stream replays from zero. */
  resetTaskStreamState(): void;
}

export function createTaskChangeStreamApplier(
  handler: TaskChangeStreamHandler
): MachineActionApplier<TaskChangeStreamEntry> {
  return {
    reset: () => handler.resetTaskStreamState(),
    apply: async (entry) => {
      // The daemon's own projection echo reflects local state it already has.
      if (entry.origin === 'daemon_projection') return;
      handler.applyTaskChange(entry);
    },
  };
}
