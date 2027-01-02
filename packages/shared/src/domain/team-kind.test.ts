import { describe, expect, test } from 'vitest';

import {
  RETIRED_TEAM_PRESET_IDS,
  SELECTABLE_TEAM_PRESET_IDS,
  TEAM_PRESET_IDS,
  isSelectableTeamPresetId,
} from './team-kind';

describe('team preset retired and selectable contract', () => {
  test('retires only Trio while keeping it resolvable', () => {
    expect(RETIRED_TEAM_PRESET_IDS).toEqual(['trio']);
    expect(TEAM_PRESET_IDS).toContain('trio');
  });

  test('offers only the non-retired presets to pickers, in canonical order', () => {
    expect(SELECTABLE_TEAM_PRESET_IDS).toEqual(['duo', 'solo', 'trio-v2']);
  });

  test('classifies every authored preset as retired or selectable exactly once', () => {
    expect([...RETIRED_TEAM_PRESET_IDS, ...SELECTABLE_TEAM_PRESET_IDS].sort()).toEqual(
      [...TEAM_PRESET_IDS].sort()
    );
  });

  test('accepts exactly the selectable preset ids', () => {
    expect(SELECTABLE_TEAM_PRESET_IDS.filter(isSelectableTeamPresetId)).toEqual([
      'duo',
      'solo',
      'trio-v2',
    ]);
    for (const id of ['trio', 'trio@1', 'duo@1', 'solo@1', 'trio-v2@1', '', 'custom-team']) {
      expect(isSelectableTeamPresetId(id)).toBe(false);
    }
  });
});
