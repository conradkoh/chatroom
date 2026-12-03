import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueuePanel } from './CommandQueuePanel';

const mocks = vi.hoisted(() => ({
  commands: [] as unknown[],
  deleteCommand: vi.fn(),
  deleteAll: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: unknown) =>
    String(ref).includes('machineCommandInbox') ? mocks.commands : undefined,
  useSessionMutation: (ref: unknown) =>
    String(ref).includes('deleteAll') ? mocks.deleteAll : mocks.deleteCommand,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    daemon: {
      machineCommandInbox: {
        list: 'daemon:machineCommandInbox:list',
        deleteCommand: 'daemon:machineCommandInbox:deleteCommand',
        deleteAll: 'daemon:machineCommandInbox:deleteAll',
      },
    },
  },
}));

function stopCommand(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'cmd-1',
    _creationTime: 1,
    machineId: 'm1',
    status: 'pending',
    deadline: Date.now() + 60_000,
    createdAt: Date.now(),
    command: { type: 'agent.stop', roomId: 'room-1', workingDir: '/repo' },
    ...overrides,
  };
}

describe('CommandQueuePanel team-switch stops', () => {
  beforeEach(() => {
    mocks.commands = [];
    mocks.deleteCommand.mockReset();
    mocks.deleteAll.mockReset();
  });

  const openQueue = () => {
    render(<CommandQueuePanel machineId="m1" />);
    fireEvent.click(screen.getByTestId('command-queue-panel'));
  };

  it('disables the per-row delete for a marked team-switch stop', () => {
    mocks.commands = [stopCommand({ teamSwitchChatroomId: 'room-1' })];
    openQueue();

    const dialog = screen.getByRole('dialog');
    const deleteButton = within(dialog).getByRole('button', {
      name: 'Team-switch stop cannot be cleared until the daemon confirms',
    });
    expect(deleteButton).toBeDisabled();
    expect(deleteButton).toHaveAttribute(
      'title',
      'Team-switch stop cannot be cleared until the daemon confirms'
    );
  });

  it('keeps an ordinary stop row deletable', () => {
    mocks.commands = [stopCommand()];
    openQueue();

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Delete Stop agents' })).toBeEnabled();
  });

  it('reports the retained stop count after a flush that skips the marker', async () => {
    mocks.commands = [stopCommand({ teamSwitchChatroomId: 'room-1' })];
    mocks.deleteAll.mockResolvedValue({ deleted: 0, retainedStops: 1, deletedCount: 0 });
    openQueue();

    fireEvent.click(screen.getByRole('button', { name: 'Flush queue' }));
    const confirmDialog = screen.getByRole('alertdialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Flush queue' }));

    await waitFor(() =>
      expect(screen.getByTestId('command-queue-feedback')).toHaveTextContent(
        '1 team-switch stop kept until the daemon confirms.'
      )
    );
    expect(mocks.deleteAll).toHaveBeenCalledWith({ machineId: 'm1' });
  });

  it('reports removed commands and retained stops together', async () => {
    mocks.commands = [
      stopCommand({ teamSwitchChatroomId: 'room-1' }),
      stopCommand({ _id: 'cmd-2' }),
    ];
    mocks.deleteAll.mockResolvedValue({ deleted: 1, retainedStops: 1, deletedCount: 1 });
    openQueue();

    fireEvent.click(screen.getByRole('button', { name: 'Flush queue' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Flush queue' })
    );

    await waitFor(() =>
      expect(screen.getByTestId('command-queue-feedback')).toHaveTextContent(
        'Removed 1 queued command. 1 team-switch stop kept until the daemon confirms.'
      )
    );
  });
});
