import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutRoomList } from './BreakoutRoomList';
import type { BreakoutRoomRow } from '../lib/breakoutCopy';

function room(id: string, name: string): BreakoutRoomRow {
  return {
    chatroomId: id as never,
    name,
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
  };
}

const ROOMS = [
  room('room-1', 'Breakout 1'),
  room('room-2', 'Breakout 2'),
  room('room-3', 'Breakout 3'),
];

function renderList() {
  render(
    <BreakoutRoomList
      rooms={ROOMS}
      restartDisabledReason={null}
      onOpenRoom={vi.fn()}
      onRestart={vi.fn()}
      onRetire={vi.fn()}
    />
  );
  return screen.getAllByTestId('breakout-room-row');
}

describe('BreakoutRoomList', () => {
  it('keeps exactly one row in the tab order and moves focus with ArrowDown/ArrowUp', async () => {
    const user = userEvent.setup();
    const rows = renderList();

    rows[0].focus();
    expect(rows[0]).toHaveFocus();
    expect(rows[0]).toHaveAttribute('tabindex', '0');
    expect(rows[1]).toHaveAttribute('tabindex', '-1');

    await user.keyboard('{ArrowDown}');
    expect(rows[1]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(rows[2]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(rows[2]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(rows[1]).toHaveFocus();
  });

  it('jumps to the first and last row with Home and End', async () => {
    const user = userEvent.setup();
    const rows = renderList();

    rows[1].focus();
    await user.keyboard('{End}');
    expect(rows[2]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(rows[0]).toHaveFocus();
  });

  it('opens a room from its row', async () => {
    const user = userEvent.setup();
    const onOpenRoom = vi.fn();
    render(
      <BreakoutRoomList
        rooms={ROOMS}
        restartDisabledReason={null}
        onOpenRoom={onOpenRoom}
        onRestart={vi.fn()}
        onRetire={vi.fn()}
      />
    );
    await user.click(screen.getAllByTestId('breakout-room-row')[1]);
    expect(onOpenRoom).toHaveBeenCalledWith('room-2');
  });
});
