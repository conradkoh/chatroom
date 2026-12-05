import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BREAKOUT_SUPPORTED_HARNESSES } from '@workspace/backend/src/domain/entities/breakout-room';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutRoomHeader, type BreakoutRoomHeaderProps } from './BreakoutRoomHeader';
import type { BreakoutRoomContext } from '../lib/breakoutCopy';

function context(overrides: Partial<BreakoutRoomContext> = {}): BreakoutRoomContext {
  return {
    chatroomId: 'room-2' as never,
    parentChatroomId: 'parent-1' as never,
    parentName: 'Trio-parent',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    lifecycle: 'running',
    lifecycleUpdatedAt: 1,
    displayStatus: 'running',
    isReadOnly: false,
    canSend: true,
    supportedHarnesses: BREAKOUT_SUPPORTED_HARNESSES,
    ...overrides,
  };
}

function renderHeader(
  overrides: Partial<BreakoutRoomContext> = {},
  props: Partial<BreakoutRoomHeaderProps> = {}
) {
  const handlers = { onOpenParent: vi.fn(), onRestart: vi.fn(), onRetire: vi.fn() };
  render(
    <BreakoutRoomHeader
      context={context(overrides)}
      roomName="Breakout 2"
      stalled={false}
      restartDisabledReason={null}
      restartError={null}
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

describe('BreakoutRoomHeader', () => {
  it('renders the parent link, room name and running status', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader();

    expect(screen.getByTestId('breakout-room-name')).toHaveTextContent('Breakout 2');
    expect(screen.getByTestId('breakout-room-status')).toHaveTextContent('Running');

    await user.click(screen.getByRole('button', { name: 'Back to Trio-parent' }));
    expect(handlers.onOpenParent).toHaveBeenCalledTimes(1);
  });

  it('hides Restart and shows the room actions menu for a running room', () => {
    renderHeader();
    expect(screen.queryByTestId('breakout-header-restart')).toBeNull();
    expect(screen.getByTestId('breakout-header-actions')).toBeInTheDocument();
  });

  it.each(['stopped', 'failed'] as const)(
    'shows Restart for %s and disables it with a reason',
    (displayStatus) => {
      renderHeader(
        { lifecycle: displayStatus, displayStatus },
        { restartDisabledReason: 'Docker is not ready on this machine.' }
      );
      const restart = screen.getByTestId('breakout-header-restart');
      expect(restart).toBeDisabled();
      expect(restart).toHaveAttribute('title', 'Docker is not ready on this machine.');
    }
  );

  it('retires from the room actions menu', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader({ displayStatus: 'waiting_for_you' });
    await user.click(screen.getByTestId('breakout-header-actions'));
    await user.click(await screen.findByTestId('breakout-header-retire'));
    expect(handlers.onRetire).toHaveBeenCalledTimes(1);
  });

  it('is read-only for a retired room', () => {
    renderHeader({
      lifecycle: 'retired',
      displayStatus: 'retired',
      isReadOnly: true,
      canSend: false,
      cannotSendReason: 'retired',
    });
    expect(screen.getByTestId('breakout-room-status')).toHaveTextContent('Retired');
    expect(screen.queryByTestId('breakout-header-restart')).toBeNull();
    expect(screen.queryByTestId('breakout-header-actions')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to Trio-parent' })).toBeInTheDocument();
  });

  it('shows the provisioning status detail under the label', () => {
    renderHeader(
      { lifecycle: 'provisioning', displayStatus: 'starting' },
      { statusDetail: 'Copying workspace…' }
    );
    expect(screen.getByTestId('breakout-room-status-detail')).toHaveTextContent(
      'Copying workspace…'
    );
    expect(screen.queryByTestId('breakout-header-restart')).toBeNull();
    expect(screen.getByTestId('breakout-room-status-detail')).toHaveClass(
      'text-chatroom-text-secondary'
    );
  });

  it('places the failed status on a row below the room name', () => {
    renderHeader({ lifecycle: 'failed', displayStatus: 'failed' });

    expect(screen.getByTestId('breakout-room-name').parentElement).not.toBe(
      screen.getByTestId('breakout-room-status').parentElement
    );
  });

  it('allows the status detail to wrap', () => {
    renderHeader(
      { lifecycle: 'failed', displayStatus: 'failed' },
      { statusDetail: 'Docker engine is not reachable from this machine.' }
    );

    expect(screen.getByTestId('breakout-room-status-detail')).not.toHaveClass('truncate');
  });

  it('shows Restart and warning detail for a stalled start', () => {
    renderHeader(
      { lifecycle: 'provisioning', displayStatus: 'starting' },
      { stalled: true, statusDetail: 'Setup stalled' }
    );
    expect(screen.getByTestId('breakout-header-restart')).toBeInTheDocument();
    expect(screen.getByTestId('breakout-room-status-detail')).toHaveTextContent('Setup stalled');
    expect(screen.getByTestId('breakout-room-status-detail')).toHaveClass(
      'text-chatroom-status-warning'
    );
  });

  it('shows a restart error inline as an alert', () => {
    renderHeader(
      { lifecycle: 'failed', displayStatus: 'failed' },
      {
        statusDetail: 'Docker is not ready',
        restartError: 'Could not restart this room. Try again.',
      }
    );
    expect(screen.getByTestId('breakout-room-status-detail')).toHaveTextContent(
      'Docker is not ready'
    );
    expect(screen.getByTestId('breakout-room-status-detail')).toHaveClass(
      'text-chatroom-status-error'
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not restart this room. Try again.');
  });
});
