import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  BreakoutDisplayStatus,
  BreakoutLifecycle,
} from '@workspace/backend/src/domain/entities/breakout-room';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutRoomListItem, type BreakoutRoomListItemProps } from './BreakoutRoomListItem';
import type { BreakoutRoomRow } from '../lib/breakoutCopy';

/** A valid lifecycle for each display status, so a row fixture is always coherent. */
const LIFECYCLE_FOR: Record<BreakoutDisplayStatus, BreakoutLifecycle> = {
  starting: 'provisioning',
  running: 'running',
  waiting_for_you: 'running',
  idle: 'running',
  stopped: 'stopped',
  failed: 'failed',
  retired: 'retired',
  machine_offline: 'running',
};

function room(overrides: Partial<BreakoutRoomRow> = {}): BreakoutRoomRow {
  return {
    chatroomId: 'room-1' as never,
    name: 'Breakout 2',
    teamStructureId: 'trio',
    teamName: 'trio',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    machineOnline: true,
    lifecycle: 'running',
    displayStatus: 'running',
    needsUser: false,
    attentionReasons: [],
    createdAt: 1,
    lifecycleUpdatedAt: 1,
    ...overrides,
  };
}

function renderRow(
  overrides: Partial<BreakoutRoomRow> = {},
  props: Partial<BreakoutRoomListItemProps> = {}
) {
  const handlers = { onOpen: vi.fn(), onRestart: vi.fn(), onRetire: vi.fn() };
  render(
    <ul>
      <BreakoutRoomListItem
        room={room(overrides)}
        isCurrent={false}
        restartDisabledReason={null}
        now={Date.now()}
        {...handlers}
        {...props}
      />
    </ul>
  );
  return handlers;
}

describe('BreakoutRoomListItem', () => {
  it.each([
    ['starting', 'Starting'],
    ['running', 'Running'],
    ['waiting_for_you', 'Waiting for you'],
    ['idle', 'Idle'],
    ['stopped', 'Stopped'],
    ['failed', 'Failed'],
    ['machine_offline', 'Machine offline'],
  ] as const)('shows the %s status label', (displayStatus, label) => {
    renderRow({ displayStatus, lifecycle: LIFECYCLE_FOR[displayStatus] });
    expect(screen.getByTestId('breakout-room-status')).toHaveTextContent(label);
  });

  it('shows name, team and machine and opens the room', async () => {
    const user = userEvent.setup();
    const handlers = renderRow();
    expect(screen.getByText('Breakout 2')).toBeInTheDocument();
    expect(screen.getByText('trio · laptop-m2')).toBeInTheDocument();
    await user.click(screen.getByTestId('breakout-room-row'));
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
  });

  it.each(['running', 'stopped', 'failed'] as const)(
    'renders Restart only for stopped and failed (%s)',
    (lifecycle) => {
      renderRow({ lifecycle, displayStatus: lifecycle });
      const restart = screen.queryByTestId('breakout-room-restart');
      if (lifecycle === 'stopped' || lifecycle === 'failed') {
        expect(restart).toBeInTheDocument();
      } else {
        expect(restart).toBeNull();
      }
    }
  );

  it('shows Restart for a stalled provisioning room and disables it with a reason', () => {
    renderRow(
      { lifecycle: 'provisioning', displayStatus: 'starting', lifecycleUpdatedAt: 1 },
      { now: 600_002, restartDisabledReason: 'Docker is not ready.' }
    );
    const restart = screen.getByTestId('breakout-room-restart');
    expect(restart).toBeDisabled();
    expect(restart).toHaveAttribute('title', 'Docker is not ready.');
  });

  it('does not show Restart for a fresh provisioning room', () => {
    renderRow(
      { lifecycle: 'provisioning', displayStatus: 'starting', lifecycleUpdatedAt: 600_000 },
      { now: 600_001 }
    );
    expect(screen.queryByTestId('breakout-room-restart')).toBeNull();
  });

  it('disables Restart with the reason as its title', () => {
    renderRow(
      { lifecycle: 'failed', displayStatus: 'failed' },
      { restartDisabledReason: 'Docker is not ready.' }
    );
    const restart = screen.getByTestId('breakout-room-restart');
    expect(restart).toBeDisabled();
    expect(restart).toHaveAttribute('title', 'Docker is not ready.');
  });

  it('calls onRestart when Restart is enabled', async () => {
    const user = userEvent.setup();
    const handlers = renderRow({ lifecycle: 'stopped', displayStatus: 'stopped' });
    await user.click(screen.getByTestId('breakout-room-restart'));
    expect(handlers.onRestart).toHaveBeenCalledTimes(1);
  });

  it('shows the Needs you chip only when the room needs the user', () => {
    renderRow({ needsUser: false });
    expect(screen.queryByTestId('breakout-room-needs-you')).toBeNull();
  });

  it('shows the Needs you chip and retires from the row menu', async () => {
    const user = userEvent.setup();
    const handlers = renderRow({
      needsUser: true,
      displayStatus: 'waiting_for_you',
      attentionReasons: ['handoff_to_user'],
    });
    expect(screen.getByTestId('breakout-room-needs-you')).toHaveTextContent('Needs you');

    await user.click(screen.getByTestId('breakout-room-actions'));
    await user.click(await screen.findByTestId('breakout-room-retire'));
    expect(handlers.onRetire).toHaveBeenCalledTimes(1);
  });

  it('marks the current room', () => {
    renderRow({}, { isCurrent: true });
    expect(screen.getByTestId('breakout-room-row')).toHaveAttribute('aria-current', 'true');
  });
});
