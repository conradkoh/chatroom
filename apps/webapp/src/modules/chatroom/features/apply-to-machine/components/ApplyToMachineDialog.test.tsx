import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyToMachineDialog, type ApplyToMachineDialogProps } from './ApplyToMachineDialog';
import { sameTeamConsequence, switchConsequence } from '../lib/applyToMachineCopy';
import type {
  ApplyToMachinePlan,
  ApplyToMachinePlanCounts,
  ApplyToMachinePlanTarget,
  ApplyToMachineResult,
} from '../types/applyToMachine';

const ZERO_COUNTS: ApplyToMachinePlanCounts = {
  teamSwitched: 0,
  agentSettingsUpdated: 0,
  alreadyMatching: 0,
  skipped: 0,
  runningAgentsToStop: 0,
  runningAgentsToRestart: 0,
};

const TARGETS: ApplyToMachinePlanTarget[] = [
  { chatroomId: 'room-alpha' as never, displayName: 'Alpha', kind: 'team_switch' },
  { chatroomId: 'room-beta' as never, displayName: 'Beta', kind: 'update' },
  { chatroomId: 'room-gamma' as never, displayName: 'Gamma', kind: 'unchanged' },
  {
    chatroomId: 'room-delta' as never,
    displayName: 'Delta',
    kind: 'skipped',
    reason: 'A team switch is still stopping the previous agents',
  },
];

const PLAN: ApplyToMachinePlan = {
  source: {
    teamStructureId: 'duo@1',
    teamName: 'Duo',
    workspaceLabel: 'host-a:/repo',
    hasSavedSettings: true,
  },
  targets: TARGETS,
  counts: {
    teamSwitched: 1,
    agentSettingsUpdated: 1,
    alreadyMatching: 1,
    skipped: 1,
    runningAgentsToStop: 2,
    runningAgentsToRestart: 1,
  },
  token: 'review-token',
  unavailable: null,
};

const COMPLETE: Extract<ApplyToMachineResult, { outcome: 'complete' }> = {
  outcome: 'complete',
  targets: [
    { chatroomId: 'room-alpha' as never, displayName: 'Alpha', outcome: 'team_switched' },
    { chatroomId: 'room-beta' as never, displayName: 'Beta', outcome: 'restarted' },
  ],
};

interface DialogOverrides {
  plan?: ApplyToMachinePlan | 'loading';
  isLoading?: boolean;
  unavailableReason?: string | null;
  isApplying?: boolean;
  apply?: () => Promise<ApplyToMachineResult>;
}

function renderDialog(overrides: DialogOverrides = {}) {
  const onClose = vi.fn();
  const onApplied = vi.fn();
  const onApplyStart = vi.fn();
  const apply = overrides.apply ?? vi.fn(async () => COMPLETE);

  function Controlled() {
    const [open, setOpen] = useState(true);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const props: ApplyToMachineDialogProps = {
      open,
      plan: overrides.plan === 'loading' ? undefined : (overrides.plan ?? PLAN),
      isLoading: overrides.isLoading ?? overrides.plan === 'loading',
      unavailableReason: overrides.unavailableReason ?? null,
      isApplying: overrides.isApplying ?? false,
      finalFocusRef: triggerRef,
      onClose: () => {
        setOpen(false);
        onClose();
      },
      onApplyStart,
      onApplied,
      apply,
    };
    return (
      <>
        <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
          Open dialog
        </button>
        <ApplyToMachineDialog {...props} />
      </>
    );
  }

  const view = render(<Controlled />);
  return { ...view, onClose, onApplied, onApplyStart, apply };
}

describe('ApplyToMachineDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('names the dialog and focuses Cancel first', async () => {
    renderDialog();

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Apply to other chatrooms on this machine?')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());
  });

  it('shows the source team and workspace notes and the exact counts', () => {
    renderDialog();

    expect(screen.getByTestId('apply-to-machine-source')).toHaveTextContent('Team');
    expect(screen.getByTestId('apply-to-machine-source')).toHaveTextContent('Duo');
    expect(screen.getByTestId('apply-to-machine-source')).toHaveTextContent('Workspace');
    expect(screen.getByTestId('apply-to-machine-source')).toHaveTextContent('host-a:/repo');
    expect(screen.getByTestId('apply-to-machine-counts')).toHaveTextContent(
      '1 team switched · 1 agent settings updated · 1 already matching · 1 skipped'
    );
    expect(screen.getByTestId('apply-to-machine-counts')).toHaveTextContent(
      '2 running agents will stop · 1 running agent will restart'
    );
  });

  it('omits the agent counts line when no running agent stops or restarts', () => {
    renderDialog({
      plan: { ...PLAN, counts: { ...ZERO_COUNTS, teamSwitched: 1, runningAgentsToStop: 0 } },
    });

    expect(screen.getByTestId('apply-to-machine-counts')).toHaveTextContent('1 team switched');
    expect(screen.getByTestId('apply-to-machine-counts')).not.toHaveTextContent(
      'running agent will'
    );
  });

  it('lists every target in order with its label and the skipped reason', () => {
    renderDialog();

    const rows = screen.getAllByTestId('apply-to-machine-target');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Alpha');
    expect(rows[0]).toHaveTextContent('switches team');
    expect(rows[1]).toHaveTextContent('Beta');
    expect(rows[1]).toHaveTextContent('updates agent settings');
    expect(rows[2]).toHaveTextContent('Gamma');
    expect(rows[2]).toHaveTextContent('already matches');
    expect(rows[3]).toHaveTextContent('Delta');
    expect(rows[3]).toHaveTextContent('skipped');
    expect(rows[3]).toHaveTextContent('— A team switch is still stopping the previous agents');
  });

  it('states both consequence sentences when a team switches', () => {
    renderDialog();

    expect(screen.getByText(switchConsequence('Duo'))).toBeInTheDocument();
    expect(screen.getByText(sameTeamConsequence('Duo'))).toBeInTheDocument();
  });

  it('omits the switch consequence when no target switches team', () => {
    renderDialog({ plan: { ...PLAN, counts: { ...PLAN.counts, teamSwitched: 0 } } });

    expect(screen.queryByText(switchConsequence('Duo'))).toBeNull();
    expect(screen.getByText(sameTeamConsequence('Duo'))).toBeInTheDocument();
  });

  it('uses the singular primary label for one changed chatroom', () => {
    renderDialog({
      plan: { ...PLAN, counts: { ...ZERO_COUNTS, teamSwitched: 1, runningAgentsToStop: 1 } },
    });

    expect(screen.getByTestId('apply-to-machine-confirm')).toHaveTextContent('Apply to 1 chatroom');
  });

  it('uses the plural primary label for several changed chatrooms', () => {
    renderDialog();

    expect(screen.getByTestId('apply-to-machine-confirm')).toHaveTextContent(
      'Apply to 2 chatrooms'
    );
  });

  it('runs no mutation on open and applies once the primary is pressed', async () => {
    const { apply, onApplied, onApplyStart, onClose } = renderDialog();

    expect(apply).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));

    expect(apply).toHaveBeenCalledTimes(1);
    expect(onApplyStart).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith(COMPLETE));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows Applying… with a spinner and disables both buttons while applying', async () => {
    const { onClose } = renderDialog({ isApplying: true });

    const confirm = screen.getByTestId('apply-to-machine-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('Applying…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm.querySelector('svg')).toHaveClass('animate-spin');
    expect(screen.getByTestId('apply-to-machine-cancel')).toBeDisabled();

    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows the checking line and a disabled primary while the plan reads', () => {
    renderDialog({ plan: 'loading' });

    expect(screen.getByRole('status')).toHaveTextContent('Checking chatrooms…');
    expect(screen.getByTestId('apply-to-machine-confirm')).toBeDisabled();
    expect(screen.getByTestId('apply-to-machine-cancel')).toBeEnabled();
    expect(screen.queryByTestId('apply-to-machine-source')).toBeNull();
  });

  it('shows the plan unavailable reason as an alert and disables the primary', () => {
    renderDialog({
      plan: {
        ...PLAN,
        targets: [],
        counts: ZERO_COUNTS,
        token: '',
        unavailable: { code: 'no_team', message: 'Select a team in this chatroom first.' },
      },
      unavailableReason: 'Select a team in this chatroom first.',
    });

    const alert = screen.getByTestId('apply-to-machine-plan-unavailable');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Select a team in this chatroom first.');
    expect(screen.getByTestId('apply-to-machine-confirm')).toBeDisabled();
    expect(screen.getByTestId('apply-to-machine-cancel')).toBeEnabled();
  });

  it('shows a plan query error through describeError and disables the primary', () => {
    renderDialog({
      plan: { ...PLAN, unavailable: null },
      unavailableReason: 'Could not check the other chatrooms. Try again.',
    });

    expect(screen.getByTestId('apply-to-machine-plan-unavailable')).toHaveTextContent(
      'Could not check the other chatrooms. Try again.'
    );
    expect(screen.getByTestId('apply-to-machine-confirm')).toBeDisabled();
  });

  it('shows the stale-source message and Review again, and returns to the plan on recheck', async () => {
    const { onApplied } = renderDialog({
      apply: vi.fn(async () => ({ outcome: 'stale_source' as const })),
    });

    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));

    expect(await screen.findByTestId('apply-to-machine-stale')).toHaveTextContent(
      'The current chatroom changed while you were reviewing. Nothing was applied.'
    );
    expect(screen.getByTestId('apply-to-machine-review-again')).toHaveTextContent('Review again');
    expect(screen.queryByTestId('apply-to-machine-confirm')).toBeNull();
    expect(screen.getByTestId('apply-to-machine-cancel')).toBeEnabled();
    expect(onApplied).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('apply-to-machine-review-again'));

    expect(screen.queryByTestId('apply-to-machine-stale')).toBeNull();
    expect(screen.getByTestId('apply-to-machine-confirm')).toBeEnabled();
  });

  it('shows a thrown error through describeError, keeps the dialog open, and re-enables the primary', async () => {
    const { onClose } = renderDialog({
      apply: vi.fn(async () => {
        throw new Error('transport');
      }),
    });

    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));

    const alert = await screen.findByTestId('apply-to-machine-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Could not apply to the other chatrooms. Try again.');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('apply-to-machine-confirm')).toBeEnabled();
  });

  it('clears the error on close and shows the idle dialog on reopen', async () => {
    renderDialog({
      apply: vi.fn(async () => {
        throw new Error('transport');
      }),
    });

    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));
    expect(await screen.findByTestId('apply-to-machine-error')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('apply-to-machine-cancel'));
    await userEvent.click(screen.getByRole('button', { name: 'Open dialog' }));

    expect(await screen.findByTestId('apply-to-machine-confirm')).toBeEnabled();
    expect(screen.queryByTestId('apply-to-machine-error')).toBeNull();
  });

  it('shows the backend error message for a coded apply failure', async () => {
    const appError = Object.assign(new Error('x'), {
      data: { code: 'ACCESS_DENIED', message: 'You do not have access to this chatroom' },
    });
    renderDialog({
      apply: vi.fn(async () => {
        throw appError;
      }),
    });

    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));

    expect(await screen.findByTestId('apply-to-machine-error')).toHaveTextContent(
      'You do not have access to this chatroom'
    );
  });

  it('returns focus to the final focus target when it closes', async () => {
    const { onClose } = renderDialog();
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(screen.getByTestId('apply-to-machine-cancel'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open dialog' })).toHaveFocus());
  });
});
