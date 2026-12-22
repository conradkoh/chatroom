/**
 * Machine Infrastructure
 *
 * Public API for machine identity and configuration management.
 * Only exports symbols that are used by consumers outside this module.
 */

// Types
export type { AgentHarness, HarnessVersionInfo } from './types.js';

// Storage (static machine config)
export {
  ensureMachineRegistered,
  getMachineId,
  getMachineConfigPath,
  loadMachineConfig,
  rotateMachineIdentity,
  type EnsureMachineRegisteredOptions,
  type RotatedMachineIdentity,
} from './storage.js';

// Daemon state (runtime PID tracking — separate from machine.json)
export {
  clearAgentPid,
  clearChatroomAgentPids,
  loadDaemonState,
  listAgentEntries,
  persistAgentPid,
  persistEventCursor,
  loadEventCursor,
} from './daemon-state.js';
