import { fireEvent, render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it, vi } from 'vitest';

import type { BacklogItem } from '../backlog';
import { CompactBacklogItem } from './CompactBacklogItem';

function makeItem(overrides: Partial<BacklogItem> = {}): BacklogItem {
  return {
    _id: 'bl-1' as Id<'chatroom_backlog'>,
    chatroomId: 'room-1' as Id<'chatroom_rooms'>,
    createdBy: 'user',
    content: 'Fix the flaky upload retry',
    status: 'backlog',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('CompactBacklogItem breakout claim', () => {
  it('renders the claim literal for a claimed item', () => {
    render(
      <CompactBacklogItem
        item={makeItem({
          breakoutClaim: { chatroomId: 'room-9' as Id<'chatroom_rooms'>, roomName: 'Breakout 3' },
        })}
        onClick={vi.fn()}
      />
    );

    expect(screen.getByTestId('backlog-compact-breakout-claim')).toHaveTextContent(
      'In breakout: Breakout 3'
    );
  });

  it('renders no claim label for an unclaimed item', () => {
    render(<CompactBacklogItem item={makeItem()} onClick={vi.fn()} />);

    expect(screen.queryByTestId('backlog-compact-breakout-claim')).toBeNull();
  });

  it('still opens the item on click and on Enter', () => {
    const onClick = vi.fn();
    render(<CompactBacklogItem item={makeItem()} onClick={onClick} />);

    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
