import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { TeamSwitchConfirmDialogProps } from './TeamSwitchConfirmDialog';
import {
  TrioMigrationPromptDialog,
  type TrioMigrationPromptProps,
} from './TrioMigrationPromptDialog';

const EFFECTS = [
  'Copies your Trio favourite models to Trio v2 on every machine. Existing Trio v2 favourites stay.',
  'Stops any running or starting agents in this chatroom.',
  'Starts nothing automatically. Start the new team when you are ready.',
];

const NOTE = 'You can still switch teams later in Settings → Team or the Agents panel.';

function confirmDialogProps(
  overrides: Partial<TeamSwitchConfirmDialogProps> = {}
): TeamSwitchConfirmDialogProps {
  return {
    open: false,
    phase: 'idle',
    teamName: 'Trio v2',
    agentCount: 0,
    onConfirm: vi.fn(),
    onTryAgain: vi.fn(),
    onRetry: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

function makeProps(overrides: Partial<TrioMigrationPromptProps> = {}): TrioMigrationPromptProps {
  return {
    open: true,
    errorMessage: null,
    busyAction: null,
    locked: false,
    confirmDialogProps: confirmDialogProps(),
    onMove: vi.fn(),
    onDismiss: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

describe('TrioMigrationPromptDialog', () => {
  it('renders the offer copy, team change panels, effects, note, and both buttons', () => {
    render(<TrioMigrationPromptDialog {...makeProps()} />);

    expect(screen.getByTestId('trio-migration-prompt')).toBeInTheDocument();
    expect(screen.getByText('Move this chatroom to Trio v2?')).toBeInTheDocument();
    expect(
      screen.getByText('Trio is retired. Trio v2 is the new team for this chatroom.')
    ).toBeInTheDocument();

    expect(screen.getByText('Current')).toBeInTheDocument();
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByText('Trio')).toBeInTheDocument();
    expect(screen.getByText('Trio v2')).toBeInTheDocument();
    expect(screen.getByText('coordinator · specifier · builder')).toBeInTheDocument();
    expect(screen.getByText('coordinator · prime · refine')).toBeInTheDocument();

    for (const effect of EFFECTS) {
      expect(screen.getByText(effect)).toBeInTheDocument();
    }
    expect(screen.getByText(NOTE)).toBeInTheDocument();

    expect(screen.getByTestId('trio-migration-move')).toHaveTextContent('Move to Trio v2');
    expect(screen.getByTestId('trio-migration-dismiss')).toHaveTextContent("Don't ask again");
    expect(screen.getByTestId('trio-migration-close')).toHaveAttribute('aria-label', 'Close');
  });

  it('pins the industrial dialog surface and responsive footer classes', () => {
    render(<TrioMigrationPromptDialog {...makeProps()} />);

    const dialog = screen.getByTestId('trio-migration-prompt');
    expect(dialog).toHaveClass('grid', 'rounded-none', 'border-2', 'border-chatroom-border-strong');
    expect(dialog).toHaveClass('bg-chatroom-bg-primary', 'sm:max-w-lg');

    const move = screen.getByTestId('trio-migration-move');
    const dismiss = screen.getByTestId('trio-migration-dismiss');
    expect(move).toHaveClass('w-full', 'sm:w-auto');
    expect(dismiss).toHaveClass('w-full', 'sm:w-auto');

    const footer = move.parentElement;
    expect(footer).toHaveClass(
      'flex',
      'flex-col-reverse',
      'gap-2',
      'border-t',
      'border-chatroom-border',
      'pt-4',
      'sm:flex-row',
      'sm:justify-end'
    );

    const teamChange = screen.getByTestId('trio-migration-team-change');
    expect(teamChange).toHaveClass('flex', 'items-stretch', 'gap-2');
    expect(teamChange.children).toHaveLength(3);
    expect(teamChange.children[0]).toHaveClass(
      'min-w-0',
      'flex-1',
      'border',
      'border-chatroom-border',
      'bg-chatroom-bg-tertiary',
      'p-2.5'
    );
    expect(teamChange.children[2]).toHaveClass(
      'min-w-0',
      'flex-1',
      'border',
      'border-chatroom-border',
      'bg-chatroom-bg-tertiary',
      'p-2.5'
    );
  });

  it('calls onMove, onDismiss, and onClose from their controls', () => {
    const props = makeProps();
    render(<TrioMigrationPromptDialog {...props} />);

    fireEvent.click(screen.getByTestId('trio-migration-move'));
    expect(props.onMove).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('trio-migration-dismiss'));
    expect(props.onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('trio-migration-close'));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('shows Moving… and disables every control while busyAction is move', () => {
    render(<TrioMigrationPromptDialog {...makeProps({ busyAction: 'move', locked: true })} />);

    const move = screen.getByTestId('trio-migration-move');
    expect(move).toHaveTextContent('Moving…');
    expect(move).toBeDisabled();
    expect(move).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('trio-migration-dismiss')).toBeDisabled();
    expect(screen.getByTestId('trio-migration-close')).toBeDisabled();
    expect(screen.getByTestId('trio-migration-dismiss')).toHaveTextContent("Don't ask again");
  });

  it('shows Saving… and disables every control while busyAction is dismiss', () => {
    render(<TrioMigrationPromptDialog {...makeProps({ busyAction: 'dismiss', locked: true })} />);

    const dismiss = screen.getByTestId('trio-migration-dismiss');
    expect(dismiss).toHaveTextContent('Saving…');
    expect(dismiss).toBeDisabled();
    expect(dismiss).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('trio-migration-move')).toBeDisabled();
    expect(screen.getByTestId('trio-migration-close')).toBeDisabled();
    expect(screen.getByTestId('trio-migration-move')).toHaveTextContent('Move to Trio v2');
  });

  it('ignores Escape and the disabled Close control while locked', () => {
    const props = makeProps({ locked: true });
    render(<TrioMigrationPromptDialog {...props} />);

    fireEvent.keyDown(screen.getByTestId('trio-migration-prompt'), { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();

    const close = screen.getByTestId('trio-migration-close');
    expect(close).toBeDisabled();
    fireEvent.click(close);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape when unlocked', () => {
    const props = makeProps();
    render(<TrioMigrationPromptDialog {...props} />);

    fireEvent.keyDown(screen.getByTestId('trio-migration-prompt'), { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the inline error above the footer and keeps both buttons enabled', () => {
    const props = makeProps({ errorMessage: "Couldn't switch teams." });
    render(<TrioMigrationPromptDialog {...props} />);

    const error = screen.getByTestId('trio-migration-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent("Couldn't switch teams.");
    expect(screen.getByTestId('trio-migration-move')).toBeEnabled();
    expect(screen.getByTestId('trio-migration-dismiss')).toBeEnabled();

    // The error box sits between the note and the footer: no button moves inside it.
    const move = screen.getByTestId('trio-migration-move');
    const footer = move.parentElement as HTMLElement;
    expect(error.compareDocumentPosition(footer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(footer).not.toContainElement(error);
  });

  it('embeds the confirmation dialog above the prompt', () => {
    const onCancel = vi.fn();
    render(
      <TrioMigrationPromptDialog
        {...makeProps({
          locked: true,
          confirmDialogProps: confirmDialogProps({
            open: true,
            phase: 'confirming',
            agentCount: 2,
            onCancel,
          }),
        })}
      />
    );

    const confirmDialog = screen.getByTestId('team-switch-dialog');
    expect(confirmDialog).toBeInTheDocument();
    expect(screen.getByText('Switch to Trio v2?')).toBeInTheDocument();
    expect(screen.getByText('2 agents are running or starting.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Switching teams stops every agent in this chatroom. Nothing restarts automatically; start the new team when you are ready.'
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('team-switch-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders nothing while closed', () => {
    render(<TrioMigrationPromptDialog {...makeProps({ open: false })} />);
    expect(screen.queryByTestId('trio-migration-prompt')).toBeNull();
  });
});
