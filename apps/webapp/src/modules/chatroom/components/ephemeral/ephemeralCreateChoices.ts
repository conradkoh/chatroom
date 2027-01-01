import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralCreatePresetOptionsResult } from '@workspace/backend/src/domain/usecase/agent/agent-model-presets';
import type { SelectableTeamPresetId } from '@workspace/shared/domain/team-kind';

/** The team choice: inherit the parent team, or one selectable builtin team preset. */
export type EphemeralTeamChoice = 'inherit' | SelectableTeamPresetId;

/** An explicit preset pick. `null` in the form means "no pick since the last team change". */
export type EphemeralPresetPick = 'inherit' | 'none' | Id<'chatroom_agentModelPresets'>;

/** The preset control value for the current team choice and options result. */
export type EphemeralPresetChoice =
  | { kind: 'loading' }
  | { kind: 'inherit' }
  | { kind: 'none' }
  | { kind: 'preset'; presetId: Id<'chatroom_agentModelPresets'>; name: string };

/** The two optional create arguments, ready to spread into the create call. */
export interface EphemeralCreateChoiceArgs {
  /** A selectable team preset id. Omit to inherit the parent active team. */
  teamPresetId?: SelectableTeamPresetId;
  /** Omit to inherit the parent selection; `'none'` writes no selection; an id selects one preset. */
  agentModelPresetId?: 'none' | Id<'chatroom_agentModelPresets'>;
}

/**
 * True when the options result answers the given team choice. A result from an
 * earlier team choice is not settled: an inherited read shows the parent kind,
 * and a chosen read shows the chosen kind.
 */
// fallow-ignore-next-line unused-export
export function optionsAnswerTeamChoice(
  options: EphemeralCreatePresetOptionsResult | undefined,
  teamChoice: EphemeralTeamChoice
): options is EphemeralCreatePresetOptionsResult {
  if (options === undefined) return false;
  if (!options.available) return true;
  const expected = teamChoice === 'inherit' ? options.parentTeamKind : teamChoice;
  return options.teamKind === expected;
}

/** The resolved preset control value. A pick the listing no longer holds falls back to the default. */
// fallow-ignore-next-line complexity
export function resolvePresetChoice(
  teamChoice: EphemeralTeamChoice,
  pick: EphemeralPresetPick | null,
  options: EphemeralCreatePresetOptionsResult | undefined
): EphemeralPresetChoice {
  if (!optionsAnswerTeamChoice(options, teamChoice)) {
    // An inherited team choice never waits for the options read.
    return teamChoice === 'inherit' ? { kind: 'inherit' } : { kind: 'loading' };
  }
  const fallback: EphemeralPresetChoice =
    !options.available || options.inheritAvailable ? { kind: 'inherit' } : { kind: 'none' };
  if (pick === null) return fallback;
  if (pick === 'inherit') {
    return options.available && !options.inheritAvailable ? { kind: 'none' } : { kind: 'inherit' };
  }
  if (pick === 'none') return { kind: 'none' };
  if (options.available) {
    const preset = options.presets.find((candidate) => candidate.presetId === pick);
    if (preset !== undefined) {
      return { kind: 'preset', presetId: preset.presetId, name: preset.name };
    }
  }
  return fallback;
}

/** The create arguments for the current choices. `null` while a value is not resolved. */
// fallow-ignore-next-line complexity
export function createChoiceArgs(
  teamChoice: EphemeralTeamChoice,
  preset: EphemeralPresetChoice
): EphemeralCreateChoiceArgs | null {
  if (preset.kind === 'loading') return null;
  const args: EphemeralCreateChoiceArgs = {};
  if (teamChoice !== 'inherit') args.teamPresetId = teamChoice;
  if (preset.kind === 'none') args.agentModelPresetId = 'none';
  else if (preset.kind === 'preset') args.agentModelPresetId = preset.presetId;
  return args;
}
