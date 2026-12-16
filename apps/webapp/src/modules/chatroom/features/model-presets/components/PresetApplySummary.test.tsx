import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { PresetApplySummary } from './PresetApplySummary';
import type { AgentModelPresetSlotResult } from '../types/modelPresets';

const slot = (
  role: string,
  outcome: AgentModelPresetSlotResult['outcome'],
  message?: string
): AgentModelPresetSlotResult =>
  ({
    role,
    outcome,
    ...(message ? { reason: { code: 'favourite_model_unavailable', message } } : {}),
  }) as AgentModelPresetSlotResult;

describe('PresetApplySummary', () => {
  it('renders the header and the ordered non-zero counts', () => {
    const { container } = render(
      <PresetApplySummary
        summary={{
          name: 'Deep work',
          slots: [
            slot('coordinator', 'restarted'),
            slot('prime', 'restarted'),
            slot('refine', 'saved'),
            slot('specifier', 'unchanged'),
            slot('reviewer', 'failed', 'Model unavailable on this machine'),
          ],
        }}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByTestId('preset-apply-summary')).toBeInTheDocument();
    expect(screen.getByText('Applied “Deep work”')).toBeInTheDocument();
    expect(
      screen.getByText('2 restarted · 1 saved (not running) · 1 unchanged · 1 failed')
    ).toBeInTheDocument();
    expect(screen.getByTestId('preset-apply-summary')).toHaveAttribute('role', 'alert');
    expect(container.querySelector('[data-tone="error"]')).not.toBeNull();
  });

  it('labels every applied role in backend order with its outcome colour', () => {
    render(
      <PresetApplySummary
        summary={{
          name: 'Deep work',
          slots: [
            slot('coordinator', 'restarted'),
            slot('prime', 'saved'),
            slot('refine', 'unchanged'),
            slot('verifier', 'failed', 'Role "verifier" is not part of the active team'),
          ],
        }}
        onDismiss={vi.fn()}
      />
    );

    const rows = screen.getAllByTestId(/^preset-summary-slot-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'preset-summary-slot-coordinator',
      'preset-summary-slot-prime',
      'preset-summary-slot-refine',
      'preset-summary-slot-verifier',
    ]);

    expect(within(rows[0]!).getByText('RESTARTED')).toHaveClass('text-chatroom-status-info');
    expect(within(rows[1]!).getByText('SAVED')).toHaveClass('text-chatroom-status-success');
    expect(within(rows[2]!).getByText('UNCHANGED')).toHaveClass('text-chatroom-text-muted');
    expect(within(rows[3]!).getByText('FAILED')).toHaveClass('text-chatroom-status-error');
    expect(rows[3]).toHaveTextContent('— Role "verifier" is not part of the active team');
  });

  it('uses the status role and no rows when every slot is unchanged', () => {
    render(
      <PresetApplySummary
        summary={{
          name: 'Deep work',
          slots: [slot('coordinator', 'unchanged'), slot('prime', 'unchanged')],
        }}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByTestId('preset-apply-summary')).toHaveAttribute('role', 'status');
    expect(screen.getByText('Every agent already matched this preset.')).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^preset-summary-slot-/)).toHaveLength(0);
  });

  it('dismisses from the header control', async () => {
    const onDismiss = vi.fn();
    render(
      <PresetApplySummary
        summary={{ name: 'Deep work', slots: [slot('prime', 'saved')] }}
        onDismiss={onDismiss}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss apply summary' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
