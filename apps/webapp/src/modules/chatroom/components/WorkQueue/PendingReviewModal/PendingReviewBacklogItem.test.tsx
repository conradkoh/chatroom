import { fireEvent, render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it, vi } from 'vitest';

import { PendingReviewBacklogItem } from './PendingReviewBacklogItem';
import type { BacklogItem } from '../../backlog';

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

describe('PendingReviewBacklogItem', () => {
  it('opens the item on click and on Enter', () => {
    const onClick = vi.fn();
    render(<PendingReviewBacklogItem item={makeItem()} onClick={onClick} />);

    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('renders the Review badge and scoring badges with the label recipe', () => {
    render(
      <PendingReviewBacklogItem
        item={{ ...makeItem(), priority: 4, complexity: 'high', value: 'medium' }}
        onClick={vi.fn()}
      />
    );

    expect(screen.getByText('Review')).toHaveClass(
      'text-label',
      'font-bold',
      'uppercase',
      'tracking-wider'
    );
    expect(screen.getByText('P:4')).toHaveClass('text-label');
    expect(screen.getByText('C:H')).toHaveClass('text-label');
    expect(screen.getByText('V:M')).toHaveClass('text-label');
  });
});
