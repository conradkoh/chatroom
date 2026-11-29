import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UsePaginatedQueryResult } from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BreakoutRetiredSection } from './BreakoutRetiredSection';
import type { BreakoutRoomSummary } from '../lib/breakoutCopy';

const mocks = vi.hoisted(() => ({ paginated: vi.fn() }));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionPaginatedQuery: (query: unknown, args: unknown, options: unknown) =>
    mocks.paginated(query, args, options),
  useSessionQuery: () => undefined,
}));

const RETIRED: BreakoutRoomSummary = {
  chatroomId: 'room-0' as never,
  name: 'Breakout 0',
  teamName: 'duo',
  machineName: 'laptop-m2',
  retiredAt: Date.now() - 2 * 86_400_000,
  retiredReason: 'user',
};

function page(
  status: 'LoadingFirstPage' | 'CanLoadMore' | 'Exhausted',
  results: BreakoutRoomSummary[]
): UsePaginatedQueryResult<BreakoutRoomSummary> {
  const loadMore = vi.fn();
  if (status === 'LoadingFirstPage') return { results, status, isLoading: true, loadMore };
  return { results, status, isLoading: false, loadMore };
}

describe('BreakoutRetiredSection', () => {
  beforeEach(() => {
    mocks.paginated.mockReset();
    mocks.paginated.mockReturnValue(undefined);
  });

  it('skips the query while collapsed', () => {
    render(<BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={vi.fn()} />);
    expect(mocks.paginated).toHaveBeenLastCalledWith(expect.anything(), 'skip', {
      initialNumItems: 20,
    });
    expect(screen.getByTestId('breakout-retired-trigger')).toHaveTextContent('Retired');
  });

  it('loads the first page when opened and opens a retired room', async () => {
    const user = userEvent.setup();
    const onOpenRoom = vi.fn();
    render(
      <BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={onOpenRoom} />
    );

    mocks.paginated.mockReturnValue(page('Exhausted', [RETIRED]));
    await user.click(screen.getByTestId('breakout-retired-trigger'));

    expect(mocks.paginated).toHaveBeenLastCalledWith(
      expect.anything(),
      { parentChatroomId: 'parent-1' },
      { initialNumItems: 20 }
    );
    expect(screen.getByTestId('breakout-retired-trigger')).toHaveTextContent('Retired (1)');
    expect(screen.getByTestId('breakout-retired-row')).toHaveTextContent(
      'duo · laptop-m2 · retired'
    );

    await user.click(screen.getByTestId('breakout-retired-row'));
    expect(onOpenRoom).toHaveBeenCalledWith('room-0');
  });

  it('shows Load more only while more pages exist, and loads the next page', async () => {
    const user = userEvent.setup();
    const paged = page('CanLoadMore', [RETIRED]);
    mocks.paginated.mockReturnValue(paged);
    render(<BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={vi.fn()} />);

    await user.click(screen.getByTestId('breakout-retired-trigger'));
    await user.click(screen.getByTestId('breakout-retired-load-more'));

    expect(paged.loadMore).toHaveBeenCalledWith(20);
  });

  it('renders a labelled busy placeholder region with two two-bar rows', async () => {
    const user = userEvent.setup();
    mocks.paginated.mockReturnValue(undefined);
    render(<BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={vi.fn()} />);

    await user.click(screen.getByTestId('breakout-retired-trigger'));

    const region = screen.getByTestId('breakout-retired-loading');
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(region).toHaveAttribute('aria-label', 'Loading retired rooms');
    expect(region).toHaveClass('border-t', 'border-chatroom-border');

    const rows = Array.from(region.children) as HTMLElement[];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toHaveAttribute('aria-hidden', 'true');
      expect(row).toHaveClass('min-h-12', 'gap-0.5', 'px-3', 'py-2');
      expect(row).not.toHaveClass('border-b');
    }

    expect(region.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(4);
    expect(
      Array.from(region.querySelectorAll('[data-part]')).map((el) => el.getAttribute('data-part'))
    ).toEqual(['name', 'meta', 'name', 'meta']);

    const firstRowBlocks = Array.from(
      rows[0].querySelectorAll<HTMLElement>('[data-slot="skeleton"]')
    );
    const secondRowBlocks = Array.from(
      rows[1].querySelectorAll<HTMLElement>('[data-slot="skeleton"]')
    );
    expect(firstRowBlocks.every((block) => !block.className.includes('animation-delay'))).toBe(
      true
    );
    expect(
      secondRowBlocks.every((block) => block.className.includes('[animation-delay:150ms]'))
    ).toBe(true);
  });

  it('matches the loaded retired row geometry instead of its own literals', async () => {
    const user = userEvent.setup();

    // The loaded row is the contract: same direction, gap and padding, and no per-row divider.
    mocks.paginated.mockReturnValue(page('Exhausted', [RETIRED]));
    const loaded = render(
      <BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={vi.fn()} />
    );
    await user.click(screen.getByTestId('breakout-retired-trigger'));
    const loadedRow = screen.getByTestId('breakout-retired-row');
    loaded.unmount();

    mocks.paginated.mockReturnValue(undefined);
    render(<BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={vi.fn()} />);
    await user.click(screen.getByTestId('breakout-retired-trigger'));

    const region = screen.getByTestId('breakout-retired-loading');
    expect(region).toHaveClass('border-t', 'border-chatroom-border');

    const rows = screen.getAllByTestId('breakout-retired-loading-row');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      for (const token of [
        'flex',
        'w-full',
        'flex-col',
        'items-start',
        'gap-0.5',
        'px-3',
        'py-2',
      ]) {
        expect(loadedRow).toHaveClass(token);
        expect(row).toHaveClass(token);
      }
      // The loaded row has no per-row divider; neither does its placeholder.
      expect(row).not.toHaveClass('border-b');
      // The loaded row's 48px comes from its two 15px text lines. The bars total 20px, so
      // `min-h-12` (the same 48px) is what keeps the placeholder from collapsing to 36px.
      expect(loadedRow).not.toHaveClass('min-h-12');
      expect(row).toHaveClass('min-h-12');
    }
  });

  it('shows the empty copy when the opened section has no retired rooms', async () => {
    const user = userEvent.setup();
    mocks.paginated.mockReturnValue(page('Exhausted', []));
    render(<BreakoutRetiredSection parentChatroomId={'parent-1' as never} onOpenRoom={vi.fn()} />);
    await user.click(screen.getByTestId('breakout-retired-trigger'));
    expect(screen.getByTestId('breakout-retired-empty')).toHaveTextContent('No retired rooms.');
  });
});
