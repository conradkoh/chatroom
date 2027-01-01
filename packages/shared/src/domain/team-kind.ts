export const TEAM_PRESET_IDS = ['duo', 'solo', 'trio', 'trio-v2'] as const;
export type TeamPresetId = (typeof TEAM_PRESET_IDS)[number];

/**
 * Presets kept resolvable for existing rooms but hidden from team pickers.
 * Resolution, roles, prompts, and handoff rules stay unchanged.
 */
export const RETIRED_TEAM_PRESET_IDS = ['trio'] as const;
export type RetiredTeamPresetId = (typeof RETIRED_TEAM_PRESET_IDS)[number];
export type SelectableTeamPresetId = Exclude<TeamPresetId, RetiredTeamPresetId>;

const RETIRED_TEAM_PRESET_ID_SET: ReadonlySet<TeamPresetId> = new Set<TeamPresetId>(
  RETIRED_TEAM_PRESET_IDS
);

/** Presets a team picker may offer, in canonical order. */
export const SELECTABLE_TEAM_PRESET_IDS: readonly SelectableTeamPresetId[] = TEAM_PRESET_IDS.filter(
  (id): id is SelectableTeamPresetId => !RETIRED_TEAM_PRESET_ID_SET.has(id)
);

const SELECTABLE_TEAM_PRESET_ID_SET: ReadonlySet<string> = new Set(SELECTABLE_TEAM_PRESET_IDS);

/** True for a builtin team preset a picker may offer (`duo`, `solo`, `trio-v2`). */
export function isSelectableTeamPresetId(value: string): value is SelectableTeamPresetId {
  return SELECTABLE_TEAM_PRESET_ID_SET.has(value);
}
