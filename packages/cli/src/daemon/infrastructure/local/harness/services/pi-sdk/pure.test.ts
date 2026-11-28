import { describe, expect, it } from 'vitest';

import {
  expandPiModelVariantIds,
  getSupportedPiThinkingLevels,
  parsePiSpawnModel,
  resolvePiThinkingLevel,
} from './pure.js';

/** The real `opencode-go/deepseek-v4.1-flash` catalog shape. */
const DEEPSEEK_V41_FLASH = {
  reasoning: true,
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
};

describe('parsePiSpawnModel', () => {
  it('extracts thinking from bracket model string', () => {
    expect(parsePiSpawnModel('anthropic/claude-sonnet[thinking=xhigh]')).toEqual({
      model: 'anthropic/claude-sonnet',
      thinking: 'xhigh',
    });
  });

  it('reconstructs provider/model when bracket is on model id only', () => {
    expect(parsePiSpawnModel('openai/gpt-5.6-luna[thinking=high]')).toEqual({
      model: 'openai/gpt-5.6-luna',
      thinking: 'high',
    });
  });

  it('returns plain model when no brackets', () => {
    expect(parsePiSpawnModel('anthropic/claude-sonnet')).toEqual({
      model: 'anthropic/claude-sonnet',
    });
  });
});

describe('resolvePiThinkingLevel', () => {
  it('returns valid thinking levels', () => {
    expect(resolvePiThinkingLevel('xhigh')).toBe('xhigh');
    expect(resolvePiThinkingLevel('high')).toBe('high');
    expect(resolvePiThinkingLevel('max')).toBe('max');
  });

  it('returns undefined for invalid levels', () => {
    expect(resolvePiThinkingLevel('turbo')).toBeUndefined();
    expect(resolvePiThinkingLevel(undefined)).toBeUndefined();
  });
});

describe('getSupportedPiThinkingLevels', () => {
  it('keeps only the mapped levels for deepseek-v4.1-flash', () => {
    expect(getSupportedPiThinkingLevels(DEEPSEEK_V41_FLASH)).toEqual(['low', 'high', 'max']);
  });

  it('returns only off for a non-reasoning model', () => {
    expect(getSupportedPiThinkingLevels({ reasoning: false })).toEqual(['off']);
    expect(
      getSupportedPiThinkingLevels({
        reasoning: false,
        thinkingLevelMap: { high: 'high' },
      })
    ).toEqual(['off']);
  });

  it('returns the base levels for a reasoning model with no level map', () => {
    expect(getSupportedPiThinkingLevels({ reasoning: true })).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
    ]);
  });

  it('includes xhigh and max only when explicitly mapped', () => {
    expect(
      getSupportedPiThinkingLevels({
        reasoning: true,
        thinkingLevelMap: { xhigh: 'xhigh' },
      })
    ).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);

    expect(
      getSupportedPiThinkingLevels({
        reasoning: true,
        thinkingLevelMap: { max: 'max', off: null },
      })
    ).toEqual(['minimal', 'low', 'medium', 'high', 'max']);
  });
});

describe('expandPiModelVariantIds', () => {
  it('emits the base id plus one row per supported level', () => {
    expect(expandPiModelVariantIds('opencode-go/deepseek-v4.1-flash', DEEPSEEK_V41_FLASH)).toEqual([
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[thinking=low]',
      'opencode-go/deepseek-v4.1-flash[thinking=high]',
      'opencode-go/deepseek-v4.1-flash[thinking=max]',
    ]);
  });

  it('emits only the base id for a non-reasoning model', () => {
    expect(expandPiModelVariantIds('opencode/big-pickle', { reasoning: false })).toEqual([
      'opencode/big-pickle',
    ]);
  });

  it('emits base plus off..high for a reasoning model with no level map', () => {
    expect(expandPiModelVariantIds('anthropic/claude-sonnet', { reasoning: true })).toEqual([
      'anthropic/claude-sonnet',
      'anthropic/claude-sonnet[thinking=off]',
      'anthropic/claude-sonnet[thinking=minimal]',
      'anthropic/claude-sonnet[thinking=low]',
      'anthropic/claude-sonnet[thinking=medium]',
      'anthropic/claude-sonnet[thinking=high]',
    ]);
  });

  it('keeps a bare model id as the base for the provider-model list path', () => {
    expect(expandPiModelVariantIds('deepseek-v4.1-flash', DEEPSEEK_V41_FLASH)).toEqual([
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash[thinking=low]',
      'deepseek-v4.1-flash[thinking=high]',
      'deepseek-v4.1-flash[thinking=max]',
    ]);
  });
});
