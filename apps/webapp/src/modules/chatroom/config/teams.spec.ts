import { SELECTABLE_TEAM_PRESET_IDS } from '@workspace/shared/domain/team-kind';
import { getPermanentRolesForPreset, TEAM_PRESETS } from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import { TEAMS_CONFIG } from './teams';

describe('TEAMS_CONFIG canonical picker projection', () => {
  test('offers only selectable presets, in canonical order', () => {
    expect(SELECTABLE_TEAM_PRESET_IDS).toEqual(['duo', 'solo', 'trio-v2']);
    expect(Object.keys(TEAMS_CONFIG.teams)).toEqual(SELECTABLE_TEAM_PRESET_IDS);
    expect(TEAMS_CONFIG.teams).not.toHaveProperty('trio');
    expect(TEAMS_CONFIG.defaultTeam).toBe('trio-v2');
    for (const teamId of SELECTABLE_TEAM_PRESET_IDS) {
      expect(TEAMS_CONFIG.teams[teamId]).toMatchObject({
        name: TEAM_PRESETS[teamId].name,
        entryPoint: TEAM_PRESETS[teamId].entryPoint,
      });
    }
  });

  test('shows only permanent roles in the picker and retains pinned builtin assignments', () => {
    expect(TEAMS_CONFIG.teams.duo.roles).toEqual(['planner', 'builder']);
    expect(TEAMS_CONFIG.teams.solo.roles).toEqual(['solo']);
    expect(TEAMS_CONFIG.teams['trio-v2'].roles).toEqual(['coordinator', 'prime', 'refine']);
    for (const teamId of SELECTABLE_TEAM_PRESET_IDS) {
      expect(TEAMS_CONFIG.teams[teamId].roles).toEqual(getPermanentRolesForPreset(teamId));
    }
  });

  test('retains presentation descriptions independently of full structure descriptions', () => {
    expect(TEAMS_CONFIG.teams.duo.description).toBe(
      'A planner and builder working as a pair, planner as coordinator'
    );
    expect(TEAMS_CONFIG.teams.solo.description).toBe('A single agent working independently');
    expect(TEAMS_CONFIG.teams['trio-v2'].name).toBe('Trio v2');
    expect(TEAMS_CONFIG.teams['trio-v2'].description).toBe(
      'A coordinator, prime, and refine — Prime implements, Refine stabilises'
    );
    expect(TEAMS_CONFIG.teams['trio-v2'].entryPoint).toBe('coordinator');
  });
});
