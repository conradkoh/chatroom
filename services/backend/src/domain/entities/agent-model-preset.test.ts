import { describe, expect, it } from 'vitest';

import {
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
    expect(isAgentModelPresetNameValid('a'.repeat(40))).toBe(true);
  });

  it('rejects an empty, whitespace-only or 41-character name', () => {
    expect(isAgentModelPresetNameValid('')).toBe(false);
    expect(isAgentModelPresetNameValid('   ')).toBe(false);
    expect(isAgentModelPresetNameValid('a'.repeat(41))).toBe(false);
  });

  it('trims before counting', () => {
    expect(isAgentModelPresetNameValid(`  ${'a'.repeat(40)}  `)).toBe(true);
  });

  it('folds case for the uniqueness key', () => {
    expect(agentModelPresetNameKey(' Deep ')).toBe(agentModelPresetNameKey('deep'));
  });
});
