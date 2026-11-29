import { render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it, vi } from 'vitest';

import { PendingReviewBacklogModalItem } from './PendingReviewBacklogModalItem';
import type { BacklogItem } from '../../backlog';

function makeItem(overrides: Partial<BacklogItem> = {}): BacklogItem {
  return {
    _id: 'bl-1' as Id<'chatroom_backlog'>,
    chatroomId: 'room-1' as Id<'chatroom_rooms'>,
    createdBy: 'user',
    content: 'Review the deploy',
    status: 'pending_user_review',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('PendingReviewBacklogModalItem breakout claim', () => {
  it('renders the claim literal for a claimed item', () => {
    render(
      <PendingReviewBacklogModalItem
        item={makeItem({
          breakoutClaim: { chatroomId: 'room-9' as Id<'chatroom_rooms'>, roomName: 'Breakout 3' },
        })}
        onClick={vi.fn()}
      />
    );

    expect(screen.getByTestId('backlog-pending-review-modal-breakout-claim')).toHaveTextContent(
      'In breakout: Breakout 3'
    );
  });

  it('renders no claim label for an unclaimed item', () => {
    render(<PendingReviewBacklogModalItem item={makeItem()} onClick={vi.fn()} />);

    expect(screen.queryByTestId('backlog-pending-review-modal-breakout-claim')).toBeNull();
  });
});
