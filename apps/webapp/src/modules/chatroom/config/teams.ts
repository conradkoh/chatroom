import {
  SELECTABLE_TEAM_PRESET_IDS,
  type SelectableTeamPresetId,
  type TeamPresetId,
} from '@workspace/shared/domain/team-kind';
import {
  DEFAULT_TEAM_PRESET_ID,
  getPermanentRolesForPreset,
  TEAM_PRESETS,
} from '@workspace/shared/domain/team-presets';

export interface TeamDefinition {
  name: string;
  description: string;
  roles: string[];
  entryPoint: string;
}

export interface TeamsConfig {
  defaultTeam: TeamPresetId;
  teams: Record<SelectableTeamPresetId, TeamDefinition>;
}

const TEAM_PICKER_DESCRIPTIONS = {
  duo: 'A planner and builder working as a pair, planner as coordinator',
  solo: 'A single agent working independently',
  'trio-v2': 'A coordinator, prime, and refine — Prime implements, Refine stabilises',
} satisfies Record<SelectableTeamPresetId, string>;

export const TEAMS_CONFIG = {
  defaultTeam: DEFAULT_TEAM_PRESET_ID,
  // Picker projection: retired presets stay resolvable but are hidden from pickers.
  // Cast reason: `Object.fromEntries` erases the key union; the cast restores it.
  teams: Object.fromEntries(
    SELECTABLE_TEAM_PRESET_IDS.map((teamId) => [
      teamId,
      {
        name: TEAM_PRESETS[teamId].name,
        description: TEAM_PICKER_DESCRIPTIONS[teamId],
        roles: [...getPermanentRolesForPreset(teamId)],
        entryPoint: TEAM_PRESETS[teamId].entryPoint,
      },
    ])
  ) as Record<SelectableTeamPresetId, TeamDefinition>,
} satisfies TeamsConfig;
