import {
  TEAM_PRESETS as sharedTeamPresets,
  getTeamStructure as getSharedTeamStructure,
} from '@workspace/shared/domain/team-presets';
import { describe, expect, test } from 'vitest';

import {
  DEFAULT_TEAM_PRESET_ID,
  TEAM_PRESETS,
  getTeamPreset,
  getTeamStructure,
  listTeamPresetIds,
} from './team-presets';

describe('team presets', () => {
  test('matches the supported duo, solo, and trio team shapes', () => {
    expect(TEAM_PRESETS.duo).toMatchObject({
      name: 'Duo',
      roles: [
        'planner',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'builder',
      ],
      entryPoint: 'planner',
    });
    expect(TEAM_PRESETS.solo).toMatchObject({
      name: 'Solo',
      roles: [
        'solo',
        'product-manager',
        'architect',
        'prompt-engineer',
        'triage',
        'uiux-engineer',
        'verifier',
      ],
      entryPoint: 'solo',
    });
    expect(TEAM_PRESETS.trio).toMatchObject({
      name: 'Trio',
      roles: [
        'coordinator',
        'product-manager',
        'architect',
        'prompt-engineer',
        'researcher',
        'triage',
        'reviewer',
        'uiux-engineer',
        'game-asset-designer',
        'verifier',
        'specifier',
        'builder',
      ],
      entryPoint: 'coordinator',
    });
    expect(DEFAULT_TEAM_PRESET_ID).toBe('trio-v2');
  });

  test('lists and resolves known preset IDs', () => {
    expect(listTeamPresetIds()).toEqual(['duo', 'solo', 'trio', 'trio-v2']);
    expect(getTeamPreset('duo')).toBe(TEAM_PRESETS.duo);
    expect(getTeamPreset('trio')).toBe(TEAM_PRESETS.trio);
    expect(getTeamPreset('unknown')).toBeUndefined();
  });

  test('resolves the trio-v2 structure by canonical and versioned id', () => {
    expect(getTeamPreset('trio-v2@1')).toBe(TEAM_PRESETS['trio-v2']);
    expect(getSharedTeamStructure({ teamId: 'trio-v2' })).toEqual(
      getSharedTeamStructure({ teamId: 'trio-v2@1' })
    );
    expect(
      getTeamStructure({ teamId: 'trio-v2' })
        .roles.filter((role) => !role.optional)
        .map((role) => role.role)
    ).toEqual(['coordinator', 'prime', 'refine']);
  });

  test('backend facade uses the shared preset definitions and structure resolver', () => {
    expect(TEAM_PRESETS).toBe(sharedTeamPresets);
    expect(getTeamPreset('duo')).toBe(sharedTeamPresets.duo);
    expect(getTeamPreset('solo')).toBe(sharedTeamPresets.solo);
    for (const teamId of ['duo', 'solo'] as const) {
      expect(getTeamStructure({ teamId })).toEqual(getSharedTeamStructure({ teamId }));
    }
  });
});
