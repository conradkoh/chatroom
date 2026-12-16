import { describe, expect, it } from 'vitest';

import {
  describePresetApplySummary,
  describePresetPlanLead,
  findPresetByName,
  validatePresetName,
} from './presetCopy';

const slot = (
  role: string,
  outcome: 'unchanged' | 'saved' | 'restarted' | 'failed',
  message?: string
) => ({
  role,
  outcome,
  ...(message === undefined ? {} : { reason: { code: 'favourite_invalid' as const, message } }),
});

describe('validatePresetName', () => {
  it('rejects an empty and a whitespace-only name', () => {
    expect(validatePresetName({ raw: '', maxLength: 40 })).toEqual({
      ok: false,
      message: 'Enter a preset name.',
    });
    expect(validatePresetName({ raw: '   ', maxLength: 40 })).toEqual({
      ok: false,
      message: 'Enter a preset name.',
    });
  });

  it('accepts exactly 40 characters and rejects 41', () => {
    expect(validatePresetName({ raw: 'x'.repeat(40), maxLength: 40 })).toEqual({ ok: true });
    expect(validatePresetName({ raw: 'x'.repeat(41), maxLength: 40 })).toEqual({
      ok: false,
      message: 'Use 40 characters or fewer.',
    });
  });

  it('trims before counting', () => {
    expect(validatePresetName({ raw: `  ${'x'.repeat(40)}  `, maxLength: 40 })).toEqual({
      ok: true,
    });
  });
});

describe('findPresetByName', () => {
  it('collides without case and returns the stored preset', () => {
    const presets = [{ name: 'Deep' }, { name: 'Focus' }];
    expect(findPresetByName(presets, '  deep ')).toEqual({ name: 'Deep' });
    expect(findPresetByName(presets, 'DEEP')).toEqual({ name: 'Deep' });
  });

  it('returns null when nothing matches', () => {
    expect(findPresetByName([{ name: 'Deep' }], 'Wide')).toBeNull();
  });
});

describe('describePresetPlanLead', () => {
  it('counts changes and still-same roles', () => {
    expect(
      describePresetPlanLead([{ kind: 'change' }, { kind: 'change' }, { kind: 'unchanged' }])
    ).toBe('2 agents will change and 1 is already the same.');
  });

  it('reports an untouchable role', () => {
    expect(describePresetPlanLead([{ kind: 'failed' }])).toBe('1 role cannot be applied.');
  });

  it('counts the failed legacy role beside the changing agents', () => {
    expect(
      describePresetPlanLead([
        { kind: 'change' },
        { kind: 'change' },
        { kind: 'change' },
        { kind: 'failed' },
      ])
    ).toBe('3 agents will change and 1 role cannot be applied.');
  });

  it('reports an all-unchanged plan', () => {
    expect(describePresetPlanLead([{ kind: 'unchanged' }])).toBe(
      'Every agent already matches this preset.'
    );
  });
});

describe('describePresetApplySummary', () => {
  it('joins only non-zero counts in the fixed order', () => {
    const view = describePresetApplySummary({
      name: 'Deep work',
      slots: [slot('coordinator', 'restarted'), slot('prime', 'saved'), slot('refine', 'failed')],
    });
    expect(view.countsLine).toBe('1 restarted · 1 saved (not running) · 1 failed');
    expect(view.hasFailure).toBe(true);
  });

  it('labels every role and appends the failure reason', () => {
    const view = describePresetApplySummary({
      name: 'Deep work',
      slots: [slot('coordinator', 'restarted'), slot('prime', 'failed', 'model unavailable')],
    });
    expect(view.rows.map((row) => [row.role, row.label])).toEqual([
      ['coordinator', 'RESTARTED'],
      ['prime', 'FAILED'],
    ]);
    expect(view.rows[1]?.reason).toBe('model unavailable');
    expect(view.rows[0]?.className).toBe('text-chatroom-status-info');
  });

  it('reports a failed slot as a failure', () => {
    const view = describePresetApplySummary({
      name: 'Deep work',
      slots: [slot('verifier', 'failed', 'Role "verifier" is not part of the active team')],
    });
    expect(view.hasFailure).toBe(true);
  });

  it('renders only the counts line when every slot is unchanged', () => {
    const view = describePresetApplySummary({
      name: 'Noop',
      slots: [slot('coordinator', 'unchanged'), slot('prime', 'unchanged')],
    });
    expect(view.countsLine).toBe('Every agent already matched this preset.');
    expect(view.rows).toEqual([]);
    expect(view.hasFailure).toBe(false);
  });
});
