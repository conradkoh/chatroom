import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BreakoutRoomsActivityBarItem } from './BreakoutRoomsActivityBarItem';
import type { BreakoutAvailability } from '../lib/breakoutCopy';

const mocks = vi.hoisted(() => ({
  count: undefined as number | undefined,
  availability: undefined as BreakoutAvailability | undefined,
}));

vi.mock('../hooks/useBreakoutRooms', () => ({
  useBreakoutAttentionCount: () => mocks.count,
  useBreakoutAvailability: () => mocks.availability,
}));

function availability(overrides: Partial<BreakoutAvailability> = {}): BreakoutAvailability {
  return {
    parentChatroomId: 'parent-1' as never,
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    dockerState: 'ready',
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentials: {
      anthropic: { configured: true },
      opencode: { configured: false },
    },
    credentialCommands: {
      anthropic: 'chatroom machine breakout-credential set',
      opencode: 'chatroom machine breakout-credential set --provider opencode',
    },
    ...overrides,
  };
}

function renderItem(onClick: () => void = () => {}) {
  return render(
    <BreakoutRoomsActivityBarItem
      parentChatroomId={'parent-1' as never}
      isActive={false}
      onClick={onClick}
    />
  );
}

describe('BreakoutRoomsActivityBarItem', () => {
  beforeEach(() => {
    mocks.count = undefined;
    mocks.availability = undefined;
  });

  it('renders the plain label while both queries are loading', () => {
    renderItem();

    const button = screen.getByRole('button', { name: 'Breakout Rooms' });
    expect(button).toHaveAttribute('title', 'Breakout Rooms');
    expect(screen.queryByTestId('activity-item-badge')).toBeNull();
    expect(screen.queryByTestId('activity-item-indicator')).toBeNull();
  });

  it('hides the badge at a zero count', () => {
    mocks.count = 0;
    mocks.availability = availability();
    renderItem();

    expect(screen.queryByTestId('activity-item-badge')).toBeNull();
    expect(screen.getByRole('button', { name: 'Breakout Rooms' })).toBeInTheDocument();
  });

  it('shows the attention count as an amber badge', () => {
    mocks.count = 2;
    mocks.availability = availability();
    renderItem();

    expect(screen.getByTestId('activity-item-badge')).toHaveTextContent('2');
    expect(screen.getByTestId('activity-item-badge').className).toContain(
      'bg-chatroom-status-warning'
    );
    expect(screen.getByRole('button', { name: 'Breakout Rooms, 2 need you' })).toBeInTheDocument();
  });

  it('caps the badge label above 99', () => {
    mocks.count = 120;
    mocks.availability = availability();
    renderItem();

    expect(screen.getByTestId('activity-item-badge')).toHaveTextContent('99+');
  });

  it('shows a red indicator and the short Docker reason when the engine is down', () => {
    mocks.availability = availability({ dockerState: 'engine_down' });
    renderItem();

    const indicator = screen.getByTestId('activity-item-indicator');
    expect(indicator.className).toContain('bg-chatroom-status-error');
    const button = screen.getByRole('button', {
      name: 'Breakout Rooms, Docker not ready: Docker engine not responding',
    });
    expect(button).toHaveAttribute(
      'title',
      'Breakout Rooms, Docker not ready: Docker engine not responding'
    );
  });

  it('combines the count and the Docker reason in one label', () => {
    mocks.count = 2;
    mocks.availability = availability({ dockerState: 'not_installed' });
    renderItem();

    expect(
      screen.getByRole('button', {
        name: 'Breakout Rooms, 2 need you, Docker not ready: Docker not installed',
      })
    ).toBeInTheDocument();
  });

  it('calls onClick once when clicked', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderItem(onClick);

    await user.click(screen.getByRole('button', { name: 'Breakout Rooms' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
