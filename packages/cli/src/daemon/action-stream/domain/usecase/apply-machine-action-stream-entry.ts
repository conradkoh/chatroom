/**
 * Entry-kind router for the machine action stream.
 *
 * The stream consumer and scoped dispatcher call this runner to execute one
 * accepted entry. Configuration, command, and task-change handlers are injected
 * as ports, so the router owns only routing and the legacy lane hint.
 */

import { classifyMachineActionScope } from './classify-machine-action-scope.js';
import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';
import type {
  AgentCommandStreamEntry,
  AgentConfigStreamEntry,
  MachineActionStreamEntry,
  TaskChangeStreamEntry,
} from '../../../domain/entities/machine-action-stream.js';

export interface MachineActionStreamApplierDeps {
  readonly config: MachineActionApplier<AgentConfigStreamEntry>;
  readonly command: MachineActionApplier<AgentCommandStreamEntry>;
  readonly task: MachineActionApplier<TaskChangeStreamEntry>;
}

/**
 * Legacy concurrency hint for callers that still plan stream pages directly.
 * Ordinary starts use the shared chatroom slot lane; restarts and team-switch
 * commands stay barriers. The scoped dispatcher classifies lanes separately.
 */
function commandConcurrencyKey(entry: AgentCommandStreamEntry): string | undefined {
  return classifyMachineActionScope(entry).laneKey;
}

/**
 * Creates the composite action applier that routes each entry kind to its
 * injected handler and forwards stream position updates to the config handler.
 */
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
