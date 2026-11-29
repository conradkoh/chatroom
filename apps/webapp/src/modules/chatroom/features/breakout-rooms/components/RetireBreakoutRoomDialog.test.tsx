import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RetireBreakoutRoomDialog } from './RetireBreakoutRoomDialog';

const mocks = vi.hoisted(() => ({
  createRoom: vi.fn(),
  retireRoom: vi.fn(),
  restartRoom: vi.fn(),
  markSeen: vi.fn(),
}));
vi.mock('../hooks/useBreakoutRoomActions', () => ({ useBreakoutRoomActions: () => mocks }));

const DESCRIPTION =
  "Running agents in this room stop, and its container stops. The room becomes read-only. Its conversation and workspace files are kept. Retired rooms can't be reopened in this version.";

function renderDialog(
  options: {
    room?: { chatroomId: string; name: string } | null;
    onOpenChange?: (open: boolean) => void;
    onRetired?: () => void;
  } = {}
) {
  const onOpenChange = options.onOpenChange ?? vi.fn();
  const onRetired = options.onRetired ?? vi.fn();
  render(
    <RetireBreakoutRoomDialog
      open
      onOpenChange={onOpenChange}
      room={
        'room' in options ? (options.room ?? null) : { chatroomId: 'room-2', name: 'Breakout 2' }
      }
      onRetired={onRetired}
    />
  );
  return { onOpenChange, onRetired };
}

describe('RetireBreakoutRoomDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.retireRoom.mockResolvedValue(undefined);
  });

  it('names the room and explains what retiring does', () => {
    renderDialog();

    expect(screen.getByText('Retire “Breakout 2”?')).toBeInTheDocument();
    expect(screen.getByText(DESCRIPTION)).toBeInTheDocument();
  });

  it('focuses Keep room first', async () => {
    renderDialog();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep room' })).toHaveFocus());
  });

  it('retires the room once and closes on success', async () => {
    const user = userEvent.setup();
    const { onOpenChange, onRetired } = renderDialog();

    await user.click(screen.getByTestId('retire-breakout-room-confirm'));

    await waitFor(() => expect(mocks.retireRoom).toHaveBeenCalledTimes(1));
    expect(mocks.retireRoom).toHaveBeenCalledWith('room-2');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onRetired).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open and offers another attempt after a failure', async () => {
    const user = userEvent.setup();
    mocks.retireRoom.mockRejectedValue(new Error('boom'));
    const { onOpenChange, onRetired } = renderDialog();

    await user.click(screen.getByTestId('retire-breakout-room-confirm'));

    const error = await screen.findByTestId('retire-breakout-room-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Could not retire this room. Try again.');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onRetired).not.toHaveBeenCalled();
    const confirm = screen.getByTestId('retire-breakout-room-confirm');
    expect(confirm).toHaveTextContent('Retire room');
    expect(confirm).toBeEnabled();
    expect(screen.getByTestId('retire-breakout-room-dialog')).toBeInTheDocument();
  });

  it('renders nothing when no room is targeted', () => {
    renderDialog({ room: null });

    expect(screen.queryByTestId('retire-breakout-room-dialog')).toBeNull();
  });
});
