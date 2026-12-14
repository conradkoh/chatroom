import { describe, expect, it } from 'vitest';

import {
  AGENT_MODEL_PRESET_LIMITS,
  AGENT_MODEL_PRESET_LIMIT,
  AGENT_MODEL_PRESET_NAME_MAX_LENGTH,
  agentModelPresetNameKey,
  isAgentModelPresetNameValid,
  normalizeAgentModelPresetName,
} from './agent-model-preset';

describe('agent model preset name rules', () => {
  it('trims the stored name and preserves case', () => {
    expect(normalizeAgentModelPresetName('  Deep Work  ')).toBe('Deep Work');
  });

  it('accepts one character and exactly forty characters', () => {
    expect(isAgentModelPresetNameValid('a')).toBe(true);
    expect(isAgentModelPresetNameValid('a'.repeat(AGENT_MODEL_PRESET_NAME_MAX_LENGTH))).toBe(true);
  });

  it('rejects an empty, whitespace-only or 41-character name', () => {
    expect(isAgentModelPresetNameValid('')).toBe(false);
    expect(isAgentModelPresetNameValid('   ')).toBe(false);
    expect(isAgentModelPresetNameValid('a'.repeat(AGENT_MODEL_PRESET_NAME_MAX_LENGTH + 1))).toBe(
      false
    );
  });

  it('trims before counting', () => {
    expect(
      isAgentModelPresetNameValid(`  ${'a'.repeat(AGENT_MODEL_PRESET_NAME_MAX_LENGTH)}  `)
    ).toBe(true);
  });

  it('folds case for the uniqueness key', () => {
    expect(agentModelPresetNameKey(' Deep ')).toBe(agentModelPresetNameKey('deep'));
  });

  it('exports the fixed limits', () => {
    expect(AGENT_MODEL_PRESET_LIMITS).toEqual({ nameMaxLength: 40, presetLimit: 20 });
    expect(AGENT_MODEL_PRESET_NAME_MAX_LENGTH).toBe(40);
    expect(AGENT_MODEL_PRESET_LIMIT).toBe(20);
  });
});
