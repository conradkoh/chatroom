import { describe, expect, it } from 'vitest';

import {
  describePresetApplySummary,
  describePresetPlanLead,
  describePresetPlanSlotStatus,
  findPresetByName,
  validatePresetName,
} from './presetCopy';

const slot = (
  role: string,
  outcome: 'unchanged' | 'saved' | 'requested' | 'failed',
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

describe('describePresetPlanSlotStatus', () => {
  it('labels and colours each non-failed kind', () => {
    expect(describePresetPlanSlotStatus({ kind: 'change' })).toEqual({
      label: 'Will change',
      className: 'text-chatroom-status-warning',
    });
    expect(describePresetPlanSlotStatus({ kind: 'configure' })).toEqual({
      label: 'Will be configured',
      className: 'text-chatroom-status-info',
    });
    expect(describePresetPlanSlotStatus({ kind: 'unchanged' })).toEqual({
      label: 'Already the same',
      className: 'text-chatroom-text-muted',
    });
  });

  it('renders the backend reason verbatim for a failed slot', () => {
    expect(
      describePresetPlanSlotStatus({
        kind: 'failed',
        reason: {
          code: 'favourite_model_unavailable',
          message: 'Model unavailable on this machine',
        },
      })
    ).toEqual({
      label: 'Model unavailable on this machine',
      className: 'text-chatroom-status-error',
    });
  });

  it('falls back to the generic label when a failed slot has no usable reason', () => {
    expect(describePresetPlanSlotStatus({ kind: 'failed' })).toEqual({
      label: 'Cannot be applied',
      className: 'text-chatroom-status-error',
    });
    expect(
      describePresetPlanSlotStatus({
        kind: 'failed',
        reason: { code: 'favourite_model_unavailable', message: '' },
      })
    ).toEqual({ label: 'Cannot be applied', className: 'text-chatroom-status-error' });
  });

  it('ignores a reason on a non-failed slot', () => {
    expect(
      describePresetPlanSlotStatus({
        kind: 'change',
        reason: {
          code: 'favourite_model_unavailable',
          message: 'Model unavailable on this machine',
        },
      })
    ).toEqual({ label: 'Will change', className: 'text-chatroom-status-warning' });
  });
});

describe('describePresetApplySummary', () => {
  it('joins only non-zero counts in the fixed order', () => {
    const view = describePresetApplySummary({
      name: 'Deep work',
      slots: [slot('coordinator', 'requested'), slot('prime', 'saved'), slot('refine', 'failed')],
    });
    expect(view.countsLine).toBe('1 requested · 1 saved · 1 failed');
    expect(view.hasFailure).toBe(true);
  });

  it('labels every role and appends the failure reason', () => {
    const view = describePresetApplySummary({
      name: 'Deep work',
      slots: [slot('coordinator', 'requested'), slot('prime', 'failed', 'model unavailable')],
    });
    expect(view.rows.map((row) => [row.role, row.label])).toEqual([
      ['coordinator', 'REQUESTED'],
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
