/**
 * Domain Model: Agent Model Preset
 *
 * A named harness and model configuration for the roles of one team structure.
 * Pure rules only: this file has no database or timer access.
 *
 * Scope is one user, one machine, and one canonical team kind (for example
 * `trio`). This is not a built-in `TeamPreset`; that noun belongs to the team
 * structures in `packages/shared/src/domain/team-presets.ts`.
 */

import type { AgentHarness } from './agent';

/** Trimmed display-name limit for one preset. */
export const AGENT_MODEL_PRESET_NAME_MAX_LENGTH = 40;

/** Most presets one user may hold per machine and team kind. */
export const AGENT_MODEL_PRESET_LIMIT = 20;

/** Bounded delete fan-out. Rows beyond the bound resolve as "No preset". */
export const AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT = 128;

/** One stored role entry: harness and model only. No machine, workspace or directory. */
export interface AgentModelPresetEntry {
  role: string;
  agentHarness: AgentHarness;
  model: string;
}

/** The limits the UI reads instead of holding its own constants. */
export interface AgentModelPresetLimits {
  nameMaxLength: number;
  presetLimit: number;
}

export const AGENT_MODEL_PRESET_LIMITS: AgentModelPresetLimits = {
  nameMaxLength: AGENT_MODEL_PRESET_NAME_MAX_LENGTH,
  presetLimit: AGENT_MODEL_PRESET_LIMIT,
};

/** Trim surrounding whitespace; this is the stored display value. */
export function normalizeAgentModelPresetName(raw: string): string {
  return raw.trim();
}

/** The case-insensitive uniqueness key. */
export function agentModelPresetNameKey(raw: string): string {
  return normalizeAgentModelPresetName(raw).toLowerCase();
}

/** True when the trimmed name is between 1 and 40 characters. */
export function isAgentModelPresetNameValid(raw: string): boolean {
  const name = normalizeAgentModelPresetName(raw);
  return name.length >= 1 && name.length <= AGENT_MODEL_PRESET_NAME_MAX_LENGTH;
}
