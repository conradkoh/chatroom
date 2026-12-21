import { describe, expect, test } from 'vitest';

import {
  RETIRED_TEAM_PRESET_IDS,
  SELECTABLE_TEAM_PRESET_IDS,
  TEAM_PRESET_IDS,
  type SelectableTeamPresetId,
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

  test('keeps Trio out of the selectable preset type', () => {
    // @ts-expect-error - Trio is retired and is not a SelectableTeamPresetId.
    const trioAsSelectable: SelectableTeamPresetId = 'trio';
    expect(trioAsSelectable).toBe('trio');
  });
});
