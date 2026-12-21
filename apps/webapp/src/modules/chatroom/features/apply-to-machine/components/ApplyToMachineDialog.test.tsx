import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyToMachineDialog, type ApplyToMachineDialogProps } from './ApplyToMachineDialog';
import {
  APPLY_TO_MACHINE_COPY,
  sameTeamConsequence,
  switchConsequence,
} from '../lib/applyToMachineCopy';
import type {
  ApplyToMachineStartResult,
  ApplyToMachineUnavailableCode,
} from '../types/applyToMachine';

const STARTED: ApplyToMachineStartResult = { outcome: 'started', runId: 'run-1' as never };

interface DialogOverrides {
  sourceTeamName?: string;
  workspaceLabel?: string;
  hasSavedSettings?: boolean;
  start?: () => Promise<ApplyToMachineStartResult>;
}

function renderDialog(overrides: DialogOverrides = {}) {
  const onClose = vi.fn();
  const onStarted = vi.fn();
  const start = overrides.start ?? vi.fn(async () => STARTED);

  function Controlled() {
    const [open, setOpen] = useState(true);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const props: ApplyToMachineDialogProps = {
      open,
      sourceTeamName: overrides.sourceTeamName ?? 'Duo',
      workspaceLabel: overrides.workspaceLabel ?? 'host-a:/repo',
      hasSavedSettings: overrides.hasSavedSettings ?? true,
      finalFocusRef: triggerRef,
      onClose: () => {
        setOpen(false);
        onClose();
      },
      onStarted: () => {
        setOpen(false);
        onStarted();
      },
      start,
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
  return { ...view, onClose, onStarted, start };
}

const confirmButton = () => screen.getByTestId('apply-to-machine-confirm');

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

  it('shows the source team and workspace, the run note, and both consequences', () => {
    renderDialog();

    const source = screen.getByTestId('apply-to-machine-source');
    expect(source).toHaveTextContent('Team');
    expect(source).toHaveTextContent('Duo');
    expect(source).toHaveTextContent('Workspace');
    expect(source).toHaveTextContent('host-a:/repo');
    expect(screen.getByText(APPLY_TO_MACHINE_COPY.dialogRunNote)).toBeInTheDocument();
    expect(screen.getByText(switchConsequence('Duo'))).toBeInTheDocument();
    expect(screen.getByText(sameTeamConsequence('Duo'))).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent('Apply to chatrooms on this machine');
  });

  it('renders no plan counts, target list, stale phase, or review-again button', () => {
    renderDialog();

    expect(screen.queryByTestId('apply-to-machine-counts')).toBeNull();
    expect(screen.queryByTestId('apply-to-machine-target')).toBeNull();
    expect(screen.queryByTestId('apply-to-machine-stale')).toBeNull();
    expect(screen.queryByTestId('apply-to-machine-review-again')).toBeNull();
  });

  it('renders the no-saved-settings note only when hasSavedSettings is false', () => {
    renderDialog();
    expect(screen.queryByTestId('apply-to-machine-no-settings-note')).toBeNull();
  });

  it('shows the no-saved-settings note for a source without saved settings', () => {
    renderDialog({ hasSavedSettings: false });

    expect(screen.getByTestId('apply-to-machine-no-settings-note')).toHaveTextContent(
      'This chatroom has no saved agent settings, so only the team will be copied.'
    );
  });

  it('cancels without calling start and returns focus to the final focus target', async () => {
    const { onClose, start } = renderDialog();
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(screen.getByTestId('apply-to-machine-cancel'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(start).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open dialog' })).toHaveFocus());
  });

  it('closes on Escape when idle', async () => {
    const { onClose, start } = renderDialog();
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(start).not.toHaveBeenCalled();
  });

  it('calls start once, shows Starting… with aria-busy, and disables both buttons while pending', async () => {
    let resolve!: (value: ApplyToMachineStartResult) => void;
    const start = vi.fn(
      () =>
        new Promise<ApplyToMachineStartResult>((done) => {
          resolve = done;
        })
    );
    const { onClose } = renderDialog({ start });
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(confirmButton());

    expect(start).toHaveBeenCalledTimes(1);
    expect(confirmButton()).toBeDisabled();
    expect(confirmButton()).toHaveAttribute('aria-busy', 'true');
    expect(confirmButton()).toHaveTextContent('Starting…');
    expect(confirmButton().querySelector('svg')).toHaveClass('animate-spin');
    expect(screen.getByTestId('apply-to-machine-cancel')).toBeDisabled();

    await userEvent.click(confirmButton());
    expect(start).toHaveBeenCalledTimes(1);

    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    resolve({ outcome: 'in_progress' });
    await waitFor(() => expect(confirmButton()).toBeEnabled());
  });

  it.each<[string, ApplyToMachineStartResult]>([
    ['started', { outcome: 'started', runId: 'run-1' as never }],
    ['existing', { outcome: 'existing', runId: 'run-1' as never }],
  ])('calls onStarted and not onClose for %s', async (_label, result) => {
    const { onStarted, onClose } = renderDialog({ start: vi.fn(async () => result) });
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(confirmButton());

    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each<[ApplyToMachineUnavailableCode, string]>([
    ['no_team', 'Select a team in this chatroom first.'],
    [
      'no_workspace',
      'This chatroom has no active workspace. Open a workspace on the machine first.',
    ],
    ['machine_not_owned', "This workspace's machine is not registered to you."],
  ])(
    'renders the %s unavailable copy in an alert and keeps the dialog open',
    async (code, copy) => {
      const { onStarted } = renderDialog({
        start: vi.fn(async () => ({
          outcome: 'unavailable' as const,
          unavailable: { code, message: 'backend text' },
        })),
      });
      await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

      await userEvent.click(confirmButton());

      const alert = await screen.findByTestId('apply-to-machine-start-error');
      expect(alert).toHaveAttribute('role', 'alert');
      expect(alert).toHaveTextContent(copy);
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(confirmButton()).toBeEnabled();
      expect(onStarted).not.toHaveBeenCalled();
    }
  );

  it('renders the in-progress copy in the same alert', async () => {
    renderDialog({ start: vi.fn(async () => ({ outcome: 'in_progress' as const })) });
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(confirmButton());

    const alert = await screen.findByTestId('apply-to-machine-start-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('An apply to machine is already running on this machine.');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
  });

  it('renders the fallback for a rejected start and keeps the dialog open', async () => {
    const { onStarted } = renderDialog({
      start: vi.fn(async () => {
        throw new Error('transport');
      }),
    });
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(confirmButton());

    const alert = await screen.findByTestId('apply-to-machine-start-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Could not start the apply. Try again.');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('retries a second confirm after an error and calls onStarted on success', async () => {
    const start = vi
      .fn<() => Promise<ApplyToMachineStartResult>>()
      .mockRejectedValueOnce(new Error('transport'))
      .mockResolvedValueOnce(STARTED);
    const { onStarted } = renderDialog({ start });
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.click(confirmButton());
    expect(await screen.findByTestId('apply-to-machine-start-error')).toBeInTheDocument();

    await userEvent.click(confirmButton());

    expect(start).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  });

  it('moves from Cancel to the primary with Tab and confirms with Enter', async () => {
    const { start, onStarted } = renderDialog();
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    await userEvent.tab();
    expect(confirmButton()).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    expect(start).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  });
});
