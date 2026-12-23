import type { AgentConfigRegistry } from './agent-config-registry.js';
import type {
  AgentConfigStreamEntry,
  MachineSyncPosition,
} from '../../../domain/entities/machine-action-stream.js';
import type { MachineActionApplier } from '../../../inbound/action-stream/machine-action-stream.js';

/**
 * Machine action stream applier for the configuration entry kind. The registry
 * persists the applied configuration map before the stream cursor advances.
 */
export function createAgentConfigStreamApplier(
  registry: AgentConfigRegistry
): MachineActionApplier<AgentConfigStreamEntry> {
  return {
    prepare: () => registry.seedLegacy(),
    reset: () => registry.reset(),
    apply: async (entry) => {
      registry.applyStreamEvent(entry.event);
    },
    updateSyncPosition: (position: MachineSyncPosition) => {
      registry.updateSyncPosition(position);
    },
  };
}
