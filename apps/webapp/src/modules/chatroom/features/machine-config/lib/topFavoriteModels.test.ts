import { describe, expect, it } from 'vitest';

import { describeApplyTopFavoritesResult, type ApplyTopFavoritesResult } from './topFavoriteModels';

const plannerTop = { agentHarness: 'claude-sdk' as const, model: 'opus' };
const builderTop = { agentHarness: 'opencode-sdk' as const, model: 'gpt' };

describe('describeApplyTopFavoritesResult', () => {
  it('reports success with requested and saved counts', () => {
    const result: ApplyTopFavoritesResult = {
      applied: [
        { role: 'planner', entry: plannerTop, outcome: 'requested' },
        { role: 'builder', entry: builderTop, outcome: 'saved' },
        { role: 'reviewer', entry: builderTop, outcome: 'unchanged' },
      ],
      failed: [],
    };

    expect(describeApplyTopFavoritesResult(result)).toEqual({
      kind: 'success',
      message:
        'Applied top favourite model to 3 agent(s): 1 requested, 1 saved, 1 already up to date.',
    });
  });

  it('reports two requested agents', () => {
    const result: ApplyTopFavoritesResult = {
      applied: [
        { role: 'planner', entry: plannerTop, outcome: 'requested' },
        { role: 'builder', entry: builderTop, outcome: 'requested' },
      ],
      failed: [],
    };

    expect(describeApplyTopFavoritesResult(result)).toEqual({
      kind: 'success',
      message: 'Applied top favourite model to 2 agent(s): 2 requested.',
    });
  });

  it('reports when every agent is already up to date', () => {
    const result: ApplyTopFavoritesResult = {
      applied: [
        { role: 'planner', entry: plannerTop, outcome: 'unchanged' },
        { role: 'builder', entry: builderTop, outcome: 'unchanged' },
      ],
      failed: [],
    };

    expect(describeApplyTopFavoritesResult(result)).toEqual({
      kind: 'success',
      message: 'Every agent already uses its top favourite model.',
    });
  });

  it('reports a partial failure with the outcome breakdown of other agents', () => {
    const result: ApplyTopFavoritesResult = {
      applied: [{ role: 'builder', entry: builderTop, outcome: 'requested' }],
      failed: [{ role: 'planner', message: 'boom' }],
    };

    expect(describeApplyTopFavoritesResult(result)).toEqual({
      kind: 'error',
      message:
        'Failed to apply top favourite model for planner (boom). Applied to 1 other agent(s): 1 requested.',
    });
  });

  it('reports every failure when nothing applied', () => {
    const result: ApplyTopFavoritesResult = {
      applied: [],
      failed: [
        { role: 'planner', message: 'a' },
        { role: 'builder', message: 'b' },
      ],
    };

    expect(describeApplyTopFavoritesResult(result)).toEqual({
      kind: 'error',
      message: 'Failed to apply top favourite model for planner (a), builder (b)',
    });
  });
});
