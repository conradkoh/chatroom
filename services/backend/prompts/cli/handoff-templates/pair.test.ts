import { describe, expect, test } from 'vitest';

import {
  formatHandoffPairLabel,
  formatHandoffTemplateCommand,
  formatHandoffTemplateKey,
  isTeamPresetId,
  legacyRoleFlagsMessage,
  missingPairMessage,
  normalizeHandoffRole,
  type HandoffTemplatePair,
} from './pair';

describe('pair-key primitives', () => {
  test('normalizes role tokens', () => {
    expect(normalizeHandoffRole(' Planner ')).toBe('planner');
    expect(normalizeHandoffRole('   ')).toBeUndefined();
  });

  test('formats one key and command per pair', () => {
    const pair: HandoffTemplatePair = { teamId: 'duo', fromRole: 'planner', toRole: 'builder' };
    expect(formatHandoffTemplateKey(pair)).toBe('duo:planner->builder');
    expect(formatHandoffTemplateCommand('view-template', pair)).toBe(
      'chatroom handoff view-template --from="planner" --to="builder" --team-id="duo"'
    );
  });

  test('formats pair labels and validates team presets', () => {
    expect(formatHandoffPairLabel({ fromRole: 'planner', toRole: 'builder' })).toBe(
      '`planner` → `builder`'
    );
    expect(isTeamPresetId('duo')).toBe(true);
    expect(isTeamPresetId('tri')).toBe(false);
  });

  test('pair errors and legacy rewrites omit mode flags', () => {
    expect(missingPairMessage('view-template', '--from, --to')).toContain(
      '--from="planner" --to="builder" --team-id="duo"'
    );
    expect(
      legacyRoleFlagsMessage('view-template', {
        teamId: 'duo',
        legacyRole: 'planner',
        legacyNextRole: 'builder',
      })
    ).toContain('--from="planner" --to="builder" --team-id="duo"');
    expect(
      legacyRoleFlagsMessage('view-template', {
        teamId: 'duo',
        legacyRole: 'planner',
        legacyNextRole: 'builder',
      })
    ).not.toContain('--mode');
  });
});
