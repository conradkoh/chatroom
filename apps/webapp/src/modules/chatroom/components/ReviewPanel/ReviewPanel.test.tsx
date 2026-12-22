import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReviewPanel } from './ReviewPanel';
import type { BacklogItem } from '../backlog';

const { mockItems, mockMutation } = vi.hoisted(() => ({
  mockItems: vi.fn(),
  mockMutation: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => mockItems(),
  useSessionMutation: () => mockMutation,
}));

vi.mock('../../attachments', () => ({
  useAttachments: () => ({ add: vi.fn(), isAttached: () => false }),
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const ITEM: BacklogItem = {
  _id: 'bl-1' as BacklogItem['_id'],
  chatroomId: 'room-1' as BacklogItem['chatroomId'],
  createdBy: 'user',
  content: 'Review body with a [link](https://example.com/spec.html) and `apps/a/b.ts`',
  status: 'pending_user_review',
  createdAt: 1_000,
  updatedAt: 1_000,
};

beforeEach(() => {
  mockItems.mockReturnValue([ITEM]);
  mockMutation.mockResolvedValue(undefined);
});

describe('ReviewPanel', () => {
  it('renders one region named Review item content with no link stops inside', () => {
    render(<ReviewPanel isOpen onClose={vi.fn()} chatroomId={'room-1' as never} />);

    const region = screen.getByRole('region', { name: 'Review item content' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByRole('region')).toHaveLength(1);
    expect(within(region).queryByRole('link')).not.toBeInTheDocument();
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
  });
});
