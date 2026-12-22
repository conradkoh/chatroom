/**
 * Composite machine action stream applier.
 *
 * Routes one stream entry to the applier for its kind. The configuration
 * applier owns the durable applied map and sync position; the command applier
 * runs one start, restart, or stop command and resolves before the cursor
 * advances.
 */

import type { MachineActionApplier } from './machine-action-stream.js';
import type {
  AgentCommandStreamEntry,
  AgentConfigStreamEntry,
  MachineActionStreamEntry,
} from '../../domain/entities/machine-action-stream.js';

export interface MachineActionStreamApplierDeps {
  readonly config: MachineActionApplier<AgentConfigStreamEntry>;
  readonly command: MachineActionApplier<AgentCommandStreamEntry>;
}

export function createMachineActionStreamApplier(
  deps: MachineActionStreamApplierDeps
): MachineActionApplier<MachineActionStreamEntry> {
  return {
    prepare: async () => {
      await deps.config.prepare?.();
      await deps.command.prepare?.();
    },
    reset: async () => {
      await deps.config.reset();
      await deps.command.reset();
    },
    apply: async (entry: MachineActionStreamEntry) => {
      if (entry.kind === 'agent_config') {
        await deps.config.apply(entry);
        return;
      }
      await deps.command.apply(entry);
    },
    updateSyncPosition: (position) => {
      deps.config.updateSyncPosition?.(position);
    },
  };
}
