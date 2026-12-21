import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ApplyToMachineSummary } from './ApplyToMachineSummary';
import type {
  ApplyToMachineResult,
  ApplyToMachineTargetOutcome,
  ApplyToMachineTargetResult,
} from '../types/applyToMachine';

function target(
  id: string,
  outcome: ApplyToMachineTargetOutcome,
  extra: Partial<ApplyToMachineTargetResult> = {}
): ApplyToMachineTargetResult {
  return {
    chatroomId: id as never,
    displayName: id.toUpperCase(),
    outcome,
    ...extra,
  };
}

function result(
  targets: ApplyToMachineTargetResult[]
): Extract<ApplyToMachineResult, { outcome: 'complete' }> {
  return { outcome: 'complete', targets };
}

describe('ApplyToMachineSummary', () => {
  it('renders the header, counts, and a status role when nothing failed', () => {
    const { container } = render(
      <ApplyToMachineSummary
        result={result([
          target('alpha', 'team_switched'),
          target('beta', 'restarted'),
          target('gamma', 'unchanged'),
          target('delta', 'skipped', { reason: 'Changed while you were reviewing — skipped.' }),
        ])}
        onDismiss={vi.fn()}
      />
    );

    const summary = screen.getByTestId('apply-to-machine-summary');
    expect(summary).toHaveAttribute('role', 'status');
    expect(summary).toHaveAttribute('data-tone', 'success');
    expect(summary).toHaveClass('border-chatroom-border');
    expect(container.querySelector('[data-tone="success"]')).not.toBeNull();
    expect(screen.getByText('Applied to chatrooms on this machine')).toBeInTheDocument();
    expect(
      screen.getByText('2 chatrooms changed · 1 already matched · 1 skipped')
    ).toBeInTheDocument();
  });

  it('switches to an alert role and error tone when a target fails', () => {
    render(
      <ApplyToMachineSummary
        result={result([
          target('alpha', 'failed', {
            failedRoles: [{ role: 'planner', reason: 'Model unavailable on this machine' }],
          }),
        ])}
        onDismiss={vi.fn()}
      />
    );

    const summary = screen.getByTestId('apply-to-machine-summary');
    expect(summary).toHaveAttribute('role', 'alert');
    expect(summary).toHaveAttribute('data-tone', 'error');
    expect(summary).toHaveClass('border-chatroom-status-error/40');
    expect(screen.getByText('No chatrooms changed')).toBeInTheDocument();
  });

  it('treats a failed role on a changed target as a failure', () => {
    render(
      <ApplyToMachineSummary
        result={result([
          target('alpha', 'updated', {
            failedRoles: [{ role: 'builder', reason: 'This role runs a custom agent' }],
          }),
        ])}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByTestId('apply-to-machine-summary')).toHaveAttribute('role', 'alert');
    expect(screen.getByText('1 chatroom changed')).toBeInTheDocument();
    const roleLine = screen.getByText('builder — This role runs a custom agent');
    expect(roleLine).toHaveClass('text-chatroom-status-error');
  });

  it('uses the singular changed count for one changed chatroom', () => {
    render(
      <ApplyToMachineSummary result={result([target('alpha', 'updated')])} onDismiss={vi.fn()} />
    );

    expect(screen.getByText('1 chatroom changed')).toBeInTheDocument();
  });

  it('omits zero count parts', () => {
    render(
      <ApplyToMachineSummary
        result={result([
          target('alpha', 'unchanged'),
          target('beta', 'unchanged'),
          target('gamma', 'skipped'),
        ])}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByText('2 already matched · 1 skipped')).toBeInTheDocument();
  });

  it('labels all seven outcomes with their theme token colours in result order', () => {
    const outcomes: [ApplyToMachineTargetOutcome, string, string][] = [
      ['team_switched', 'TEAM SWITCHED', 'text-chatroom-status-info'],
      ['updated', 'UPDATED', 'text-chatroom-status-success'],
      ['restarted', 'RESTARTED', 'text-chatroom-status-info'],
      ['saved', 'SAVED', 'text-chatroom-status-success'],
      ['failed', 'FAILED', 'text-chatroom-status-error'],
      ['skipped', 'SKIPPED', 'text-chatroom-text-muted'],
      ['unchanged', 'UNCHANGED', 'text-chatroom-text-muted'],
    ];
    render(
      <ApplyToMachineSummary
        result={result(outcomes.map(([outcome], index) => target(`room-${index}`, outcome)))}
        onDismiss={vi.fn()}
      />
    );

    outcomes.forEach(([, label, className], index) => {
      const row = screen.getByTestId(`apply-to-machine-summary-row-room-${index}`);
      expect(row).toHaveTextContent(`ROOM-${index}`);
      expect(within(row).getByText(label)).toHaveClass(className);
    });
  });

  it('renders the skipped stale-target row text after the SKIPPED label', () => {
    render(
      <ApplyToMachineSummary
        result={result([
          target('delta', 'skipped', { reason: 'Changed while you were reviewing — skipped.' }),
        ])}
        onDismiss={vi.fn()}
      />
    );

    const row = screen.getByTestId('apply-to-machine-summary-row-delta');
    expect(row).toHaveTextContent('DELTA');
    expect(row).toHaveTextContent('SKIPPED');
    expect(row).toHaveTextContent('— Changed while you were reviewing — skipped.');
  });

  it('dismisses from the header control', async () => {
    const onDismiss = vi.fn();
    render(
      <ApplyToMachineSummary result={result([target('alpha', 'updated')])} onDismiss={onDismiss} />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss apply summary' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
