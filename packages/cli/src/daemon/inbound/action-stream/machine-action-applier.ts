/**
 * Composite machine action stream applier.
 *
 * Routes one stream entry to the applier for its kind. The configuration
 * applier owns the durable applied map and sync position; the command applier
 * runs one start, restart, or stop command and resolves before the cursor
 * advances; the task applier applies one task change to the durable task store.
 * Ordinary start commands expose a concurrency lane keyed by agent slot; every
 * other entry stays an ordered barrier.
 */

import type { MachineActionApplier } from './machine-action-stream.js';
import type {
  AgentCommandStreamEntry,
  AgentConfigStreamEntry,
  MachineActionStreamEntry,
  TaskChangeStreamEntry,
} from '../../domain/entities/machine-action-stream.js';

export interface MachineActionStreamApplierDeps {
  readonly config: MachineActionApplier<AgentConfigStreamEntry>;
  readonly command: MachineActionApplier<AgentCommandStreamEntry>;
  readonly task: MachineActionApplier<TaskChangeStreamEntry>;
}

/**
 * Concurrent lane for an ordinary start command.
 * Restart-reason starts and every other kind stay strict barriers.
 */
function commandConcurrencyKey(entry: AgentCommandStreamEntry): string | undefined {
  const command = entry.command;
  if (command.type !== 'agent.requestStart') return undefined;
  if (command.reason === 'user.restart') return undefined;
  if (entry.teamSwitchChatroomId !== undefined) return undefined;
  return `agent:${command.chatroomId}:${command.role.toLowerCase()}:${command.workingDir}`;
}

export function createMachineActionStreamApplier(
  deps: MachineActionStreamApplierDeps
): MachineActionApplier<MachineActionStreamEntry> {
  return {
    reset: async () => {
      await deps.config.reset();
      await deps.command.reset();
      await deps.task.reset();
    },
    apply: async (entry: MachineActionStreamEntry) => {
      if (entry.kind === 'agent_config') {
        await deps.config.apply(entry);
        return;
      }
      if (entry.kind === 'task_change') {
        await deps.task.apply(entry);
        return;
      }
      await deps.command.apply(entry);
    },
    concurrencyKey: (entry) =>
      entry.kind === 'agent_command' ? commandConcurrencyKey(entry) : undefined,
    updateSyncPosition: (position) => {
      deps.config.updateSyncPosition?.(position);
    },
  };
}
