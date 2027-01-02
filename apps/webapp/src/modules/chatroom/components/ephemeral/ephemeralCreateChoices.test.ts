import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralCreatePresetOptionsResult } from '@workspace/backend/src/domain/usecase/agent/agent-model-presets';
import { describe, expect, it } from 'vitest';

import {
  createChoiceArgs,
  optionsAnswerTeamChoice,
  resolvePresetChoice,
} from './ephemeralCreateChoices';

const PRESET_RELEASE = 'preset-release' as Id<'chatroom_agentModelPresets'>;
const PRESET_FAST = 'preset-fast' as Id<'chatroom_agentModelPresets'>;

const TRIO_AVAILABLE: EphemeralCreatePresetOptionsResult = {
  available: true,
  teamKind: 'trio-v2',
  parentTeamKind: 'trio-v2',
  inheritAvailable: true,
  inheritedPreset: { presetId: PRESET_RELEASE, name: 'Release' },
  presets: [
    { presetId: PRESET_RELEASE, name: 'Release' },
    { presetId: PRESET_FAST, name: 'Fast trio' },
  ],
};

const DUO_AVAILABLE: EphemeralCreatePresetOptionsResult = {
  available: true,
  teamKind: 'duo',
  parentTeamKind: 'trio-v2',
  inheritAvailable: false,
  inheritedPreset: null,
  presets: [{ presetId: PRESET_FAST, name: 'Duo pair' }],
};

const UNAVAILABLE: EphemeralCreatePresetOptionsResult = {
  available: false,
  reason: 'workspace-missing',
};

describe('optionsAnswerTeamChoice', () => {
  it('does not settle before the options read resolves', () => {
    expect(optionsAnswerTeamChoice(undefined, 'inherit')).toBe(false);
    expect(optionsAnswerTeamChoice(undefined, 'duo')).toBe(false);
  });

  it('settles an unavailable result for every team choice', () => {
    expect(optionsAnswerTeamChoice(UNAVAILABLE, 'inherit')).toBe(true);
    expect(optionsAnswerTeamChoice(UNAVAILABLE, 'duo')).toBe(true);
  });

  it('matches the inherit choice only on the parent team kind', () => {
    expect(optionsAnswerTeamChoice(TRIO_AVAILABLE, 'inherit')).toBe(true);
    expect(optionsAnswerTeamChoice(DUO_AVAILABLE, 'inherit')).toBe(false);
  });

  it('matches a chosen team only on its own team kind', () => {
    expect(optionsAnswerTeamChoice(DUO_AVAILABLE, 'duo')).toBe(true);
    expect(optionsAnswerTeamChoice(TRIO_AVAILABLE, 'duo')).toBe(false);
    expect(optionsAnswerTeamChoice(DUO_AVAILABLE, 'solo')).toBe(false);
    expect(optionsAnswerTeamChoice(TRIO_AVAILABLE, 'trio-v2')).toBe(true);
  });
});

describe('resolvePresetChoice', () => {
  it('defaults to inherit for the inherit team choice with no options yet', () => {
    expect(resolvePresetChoice('inherit', null, undefined)).toEqual({ kind: 'inherit' });
  });

  it('reports loading for a chosen team with no options yet', () => {
    expect(resolvePresetChoice('duo', null, undefined)).toEqual({ kind: 'loading' });
  });

  it('keeps the inherit choice settled when the result answers another team choice', () => {
    expect(resolvePresetChoice('inherit', null, DUO_AVAILABLE)).toEqual({ kind: 'inherit' });
  });

  it('reports loading for a chosen team until its own result arrives', () => {
    expect(resolvePresetChoice('duo', null, TRIO_AVAILABLE)).toEqual({ kind: 'loading' });
  });

  it('defaults to inherit when inherit is available and no pick is set', () => {
    expect(resolvePresetChoice('inherit', null, TRIO_AVAILABLE)).toEqual({ kind: 'inherit' });
    expect(resolvePresetChoice('trio-v2', null, TRIO_AVAILABLE)).toEqual({ kind: 'inherit' });
  });

  it('defaults to none when inherit is not available and no pick is set', () => {
    expect(resolvePresetChoice('duo', null, DUO_AVAILABLE)).toEqual({ kind: 'none' });
  });

  it('returns the picked preset when the current listing holds it', () => {
    expect(resolvePresetChoice('inherit', PRESET_FAST, TRIO_AVAILABLE)).toEqual({
      kind: 'preset',
      presetId: PRESET_FAST,
      name: 'Fast trio',
    });
    expect(resolvePresetChoice('duo', PRESET_FAST, DUO_AVAILABLE)).toEqual({
      kind: 'preset',
      presetId: PRESET_FAST,
      name: 'Duo pair',
    });
  });

  it('returns none for an explicit none pick even when inherit is available', () => {
    expect(resolvePresetChoice('inherit', 'none', TRIO_AVAILABLE)).toEqual({ kind: 'none' });
    expect(resolvePresetChoice('duo', 'none', DUO_AVAILABLE)).toEqual({ kind: 'none' });
  });

  it('maps an explicit inherit pick to none when inherit is not available', () => {
    expect(resolvePresetChoice('duo', 'inherit', DUO_AVAILABLE)).toEqual({ kind: 'none' });
  });

  it('falls back to inherit when a picked preset is absent and inherit applies', () => {
    const options: EphemeralCreatePresetOptionsResult = {
      ...TRIO_AVAILABLE,
      presets: [{ presetId: PRESET_FAST, name: 'Fast trio' }],
    };
    expect(resolvePresetChoice('inherit', PRESET_RELEASE, options)).toEqual({ kind: 'inherit' });
  });

  it('falls back to none when a picked preset is absent and inherit does not apply', () => {
    expect(resolvePresetChoice('duo', PRESET_RELEASE, DUO_AVAILABLE)).toEqual({ kind: 'none' });
  });

  it('defaults to inherit for every team choice when the listing is unavailable', () => {
    expect(resolvePresetChoice('inherit', null, UNAVAILABLE)).toEqual({ kind: 'inherit' });
    expect(resolvePresetChoice('duo', null, UNAVAILABLE)).toEqual({ kind: 'inherit' });
    expect(resolvePresetChoice('solo', null, UNAVAILABLE)).toEqual({ kind: 'inherit' });
  });

  it('keeps none and drops an unverifiable preset when the listing is unavailable', () => {
    expect(resolvePresetChoice('duo', 'none', UNAVAILABLE)).toEqual({ kind: 'none' });
    expect(resolvePresetChoice('duo', PRESET_RELEASE, UNAVAILABLE)).toEqual({ kind: 'inherit' });
  });
});

describe('createChoiceArgs', () => {
  it('returns null while the preset choice is loading', () => {
    expect(createChoiceArgs('duo', { kind: 'loading' })).toBeNull();
  });

  it('omits both keys for the inherit default', () => {
    const args = createChoiceArgs('inherit', { kind: 'inherit' });
    expect(args).toEqual({});
    expect(args).not.toHaveProperty('teamPresetId');
    expect(args).not.toHaveProperty('agentModelPresetId');
  });

  it('emits only the team key when only the team changed', () => {
    const args = createChoiceArgs('duo', { kind: 'inherit' });
    expect(args).toEqual({ teamPresetId: 'duo' });
    expect(args).not.toHaveProperty('agentModelPresetId');
  });

  it("emits 'none' for the no-preset choice", () => {
    expect(createChoiceArgs('inherit', { kind: 'none' })).toEqual({ agentModelPresetId: 'none' });
    expect(createChoiceArgs('duo', { kind: 'none' })).toEqual({
      teamPresetId: 'duo',
      agentModelPresetId: 'none',
    });
  });

  it('emits the picked preset id with or without a team choice', () => {
    expect(
      createChoiceArgs('inherit', { kind: 'preset', presetId: PRESET_RELEASE, name: 'Release' })
    ).toEqual({ agentModelPresetId: PRESET_RELEASE });
    expect(
      createChoiceArgs('duo', { kind: 'preset', presetId: PRESET_FAST, name: 'Duo pair' })
    ).toEqual({ teamPresetId: 'duo', agentModelPresetId: PRESET_FAST });
  });
});
