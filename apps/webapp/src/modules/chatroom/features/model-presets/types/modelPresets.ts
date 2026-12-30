/**
 * Shared types for the model preset feature.
 *
 * Read the shapes straight from the generated API; do not restate them. Slot
 * order is the backend's entry order, and the limits are the only source for
 * the 40-character and 20-preset bounds.
 */

import type { api } from '@workspace/backend/convex/_generated/api';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';

export type AgentModelPresetListResult = FunctionReturnType<
  typeof api.agentModelPresets.listAgentModelPresets
>;
export type AgentModelPresetSummary = AgentModelPresetListResult['presets'][number];
export type ActiveAgentModelPreset = NonNullable<AgentModelPresetListResult['activePreset']>;

export type AgentModelPresetPreviewResult = FunctionReturnType<
  typeof api.agentModelPresets.getAgentModelPresetApplyPlan
>;
export type AgentModelPresetPreviewSlot = AgentModelPresetPreviewResult['slots'][number];

export type WriteAgentModelPresetResult = FunctionReturnType<
  typeof api.agentModelPresets.writeAgentModelPreset
>;
export type DeleteAgentModelPresetResult = FunctionReturnType<
  typeof api.agentModelPresets.deleteAgentModelPreset
>;
export type ApplyAgentModelPresetResult = FunctionReturnType<
  typeof api.agentModelPresets.applyAgentModelPreset
>;
export type AgentModelPresetSlotResult = Extract<
  ApplyAgentModelPresetResult,
  { outcome: 'complete' }
>['slots'][number];

export type AssignmentToken = { teamStructureId: string; updatedAt: number };
export type AgentModelPresetLimitValues = AgentModelPresetListResult['limits'];

export type AgentModelPresetEditorSeedsResult = FunctionReturnType<
  typeof api.agentModelPresets.getAgentModelPresetEditorSeeds
>;
/**
 * One editor row, seeded per active team role in team order. The backend
 * seed narrows `agentHarness` to its known harness union; the editor widens
 * it to a plain string because the harness picker also offers machine-
 * reported harnesses. The write mutation re-validates the value.
 */
export interface PresetEditorSeedRow {
  role: string;
  agentType: 'remote' | 'custom';
  agentHarness: string;
  model: string;
  /** True for an optional (ephemeral) team role that may be omitted from a preset. */
  optional: boolean;
}

type WriteAgentModelPresetArgs = FunctionArgs<typeof api.agentModelPresets.writeAgentModelPreset>;

/** One submitted preset entry. Remote rows only, in team role order. */
export type PresetEditorEntry = NonNullable<WriteAgentModelPresetArgs['entries']>[number];

/** The pinned edit target: the seeded preset identity and its revision. */
export type PresetEditTarget = NonNullable<WriteAgentModelPresetArgs['edit']>;
