export const TEAM_PRESET_IDS = ['duo', 'solo', 'trio', 'trio-v2'] as const;
export type TeamPresetId = (typeof TEAM_PRESET_IDS)[number];
