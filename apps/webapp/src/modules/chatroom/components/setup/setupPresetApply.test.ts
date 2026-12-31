import { describe, expect, it } from 'vitest';

import {
  describeSetupPresetResult,
  isSetupPresetModified,
  partitionSetupPresetEntries,
} from './setupPresetApply';

const ROLES = ['planner', 'builder', 'architect'];
const HARNESSES = ['cursor-sdk', 'opencode-sdk'];
const MODELS: Readonly<Record<string, readonly string[]>> = {
  'cursor-sdk': ['cursor-sdk/claude-sonnet', 'cursor-sdk/gpt-4o'],
  'opencode-sdk': ['opencode/claude-sonnet'],
};

function partition(overrides: Partial<Parameters<typeof partitionSetupPresetEntries>[0]> = {}) {
  return partitionSetupPresetEntries({
    entries: [
      { role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
      { role: 'builder', agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet' },
    ],
    ignoredRoles: [],
    unavailableRoles: [],
    rolesToShow: ROLES,
    reportedHarnesses: HARNESSES,
    modelsByHarness: MODELS,
    ...overrides,
  });
}

describe('partitionSetupPresetEntries', () => {
  it('applies entries whose harness and model are on the machine, matching roles case-insensitively', () => {
    const result = partition({
      entries: [
        { role: ' Planner ', agentHarness: 'cursor-sdk', model: ' cursor-sdk/claude-sonnet ' },
        { role: 'BUILDER', agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet' },
      ],
    });
    expect(result.overrides).toEqual([
      { role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
      { role: 'builder', agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet' },
    ]);
    expect(result.appliedRoles).toEqual(['planner', 'builder']);
  });

  it('keeps omitted roles out of overrides and lists them in rolesToShow order', () => {
    const result = partition();
    expect(result.omittedRoles).toEqual(['architect']);
    expect(result.overrides.map((o) => o.role)).not.toContain('architect');
  });

  it('marks a harness-not-installed role unavailable and emits no override for it', () => {
    const result = partition({
      entries: [
        { role: 'planner', agentHarness: 'pi-sdk', model: 'pi/some-model' },
        { role: 'builder', agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet' },
      ],
    });
    expect(result.unavailableRoles).toEqual(['planner']);
    expect(result.overrides.map((o) => o.role)).toEqual(['builder']);
    expect(result.omittedRoles).toEqual(['architect']);
  });

  it('marks a model-not-offered role unavailable and emits no override for it', () => {
    const result = partition({
      entries: [{ role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/nope' }],
    });
    expect(result.unavailableRoles).toEqual(['planner']);
    expect(result.overrides).toEqual([]);
  });

  it('marks a whitespace-only model unavailable because the trimmed model is not offered', () => {
    const result = partition({
      entries: [{ role: 'planner', agentHarness: 'cursor-sdk', model: '   ' }],
    });
    expect(result.unavailableRoles).toEqual(['planner']);
    expect(result.overrides).toEqual([]);
    expect(result.omittedRoles).toEqual(['builder', 'architect']);
  });

  it('treats an empty model catalog for the harness as model-not-offered', () => {
    const result = partition({
      entries: [{ role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' }],
      modelsByHarness: { 'cursor-sdk': [] },
    });
    expect(result.unavailableRoles).toEqual(['planner']);
    expect(result.overrides).toEqual([]);
  });

  it('ignores entries for roles outside rolesToShow and lists them in preset entry order', () => {
    const result = partition({
      entries: [
        { role: 'reviewer', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
        { role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
        { role: 'solo', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
      ],
      ignoredRoles: ['ghost'],
    });
    expect(result.ignoredEntryRoles).toEqual(['ghost', 'reviewer', 'solo']);
    expect(result.overrides.map((o) => o.role)).toEqual(['planner']);
  });

  it('carries caller unavailable roles into rolesToShow order without overriding them', () => {
    const result = partition({
      entries: [{ role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' }],
      unavailableRoles: ['architect', 'builder'],
    });
    expect(result.unavailableRoles).toEqual(['builder', 'architect']);
    expect(result.omittedRoles).toEqual([]);
  });
});

describe('describeSetupPresetResult', () => {
  it('builds the full-apply summary with tone success', () => {
    const result = partition({
      entries: [
        { role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
        { role: 'builder', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
      ],
      rolesToShow: ['planner', 'builder'],
    });
    expect(
      describeSetupPresetResult({ presetName: 'Deep work', partition: result, totalRoles: 2 })
    ).toEqual({
      tone: 'success',
      message: 'Preset "Deep work" applied to all 2 agents.',
    });
  });

  it('builds the partial summary with omitted and unavailable parts, tone warning', () => {
    const result = partition({
      entries: [
        { role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
        { role: 'builder', agentHarness: 'pi-sdk', model: 'pi/model' },
      ],
    });
    const summary = describeSetupPresetResult({
      presetName: 'Deep work',
      partition: result,
      totalRoles: 3,
    });
    expect(summary.tone).toBe('warning');
    expect(summary.message).toBe(
      'Preset "Deep work" applied to 1 of 3 agents. Agents not in this preset kept their current setup: architect. Agents that cannot use this preset on this machine kept their current setup: builder.'
    );
  });

  it('builds the omitted-only partial summary with tone success', () => {
    const result = partition();
    const summary = describeSetupPresetResult({
      presetName: 'Deep work',
      partition: result,
      totalRoles: 3,
    });
    expect(summary).toEqual({
      tone: 'success',
      message:
        'Preset "Deep work" applied to 2 of 3 agents. Agents not in this preset kept their current setup: architect.',
    });
  });

  it('builds the ignored part and warns when at least one role applied', () => {
    const result = partition({ ignoredRoles: ['reviewer'] });
    const summary = describeSetupPresetResult({
      presetName: 'Deep work',
      partition: result,
      totalRoles: 3,
    });
    expect(summary.tone).toBe('warning');
    expect(summary.message).toContain(
      'Preset entries for roles outside this team were ignored: reviewer.'
    );
  });

  it('builds the zero-applied summary with tone error when the preset has no entries', () => {
    const summary = describeSetupPresetResult({
      presetName: 'Deep work',
      partition: partition({ entries: [] }),
      totalRoles: 3,
    });
    expect(summary).toEqual({
      tone: 'error',
      message:
        'Preset "Deep work" could not be applied to any agent. Agents not in this preset kept their current setup: planner, builder, architect.',
    });
  });

  it('builds the zero-applied summary with tone error when every entry is unavailable', () => {
    const result = partition({
      entries: [{ role: 'planner', agentHarness: 'pi-sdk', model: 'pi/model' }],
    });
    const summary = describeSetupPresetResult({
      presetName: 'Deep work',
      partition: result,
      totalRoles: 3,
    });
    expect(summary.tone).toBe('error');
    expect(summary.message).toContain('Preset "Deep work" could not be applied to any agent.');
  });
});

describe('isSetupPresetModified', () => {
  const applied = [
    { role: 'planner', agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' },
    { role: 'builder', agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet' },
  ];

  it('returns false when roleConfigs matches every applied entry', () => {
    const roleConfigs = new Map([
      ['planner', { harness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' }],
      ['builder', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
      ['architect', { harness: 'cursor-sdk', model: 'cursor-sdk/gpt-4o' }],
    ]);
    expect(isSetupPresetModified({ appliedEntries: applied, roleConfigs })).toBe(false);
  });

  it('returns true when one applied role differs or is missing, and false when only an unpreset role differs', () => {
    const differing = new Map([
      ['planner', { harness: 'cursor-sdk', model: 'cursor-sdk/gpt-4o' }],
      ['builder', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
    ]);
    expect(isSetupPresetModified({ appliedEntries: applied, roleConfigs: differing })).toBe(true);

    const missing = new Map([
      ['builder', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
    ]);
    expect(isSetupPresetModified({ appliedEntries: applied, roleConfigs: missing })).toBe(true);

    const unpresetOnly = new Map([
      ['planner', { harness: 'cursor-sdk', model: ' cursor-sdk/claude-sonnet ' }],
      ['builder', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
      ['architect', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
    ]);
    expect(isSetupPresetModified({ appliedEntries: applied, roleConfigs: unpresetOnly })).toBe(
      false
    );
  });

  it('matches roleConfigs keys case-insensitively, trimmed', () => {
    const matching = new Map([
      [' Planner ', { harness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' }],
      ['BUILDER', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
    ]);
    expect(isSetupPresetModified({ appliedEntries: applied, roleConfigs: matching })).toBe(false);

    const differing = new Map([
      ['Planner', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
      ['builder', { harness: 'opencode-sdk', model: 'opencode/claude-sonnet' }],
    ]);
    expect(isSetupPresetModified({ appliedEntries: applied, roleConfigs: differing })).toBe(true);
  });
});
