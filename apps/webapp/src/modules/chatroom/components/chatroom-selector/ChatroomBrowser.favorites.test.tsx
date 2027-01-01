import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import { deriveChatroomState } from '@workspace/shared/domain/chatroom-activity-status';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomBrowser } from './ChatroomBrowser';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

const statusMap = new Map<string, ChatroomStatus>();

const { mockToggleFavorite } = vi.hoisted(() => ({
  mockToggleFavorite: vi.fn(async (_args: { chatroomId: string }) => undefined),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app',
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      toggleFavorite: { name: 'toggleFavorite' },
      getEphemeralEligibility: { name: 'getEphemeralEligibility' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: (ref?: { name?: string }) =>
    ref?.name === 'toggleFavorite' ? mockToggleFavorite : vi.fn().mockResolvedValue(undefined),
  useSessionQuery: () => undefined,
}));

vi.mock('../../hooks/useChatroomStatus', () => ({
  useChatroomStatus: (chatroomId: string) => ({
    status: statusMap.get(chatroomId),
    isLoading: false,
  }),
}));

vi.mock('../../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({ ephemeralChildrenByParentId: new Map() }),
}));

vi.mock('../../features/transfer/components/InterruptedImportNotice', () => ({
  InterruptedImportNotice: () => null,
}));

function makeStatus(chatroomId: string, activityStatus: ChatroomActivityStatus): ChatroomStatus {
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus: 'none',
    canStop: false,
  };
}

function makeChatroom(id: string, overrides: Partial<ChatroomWithStatus> = {}): ChatroomWithStatus {
  return {
    _id: id,
    _creationTime: Date.now() - 1_000,
    status: 'active',
    name: id,
    teamName: 'Team',
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
    ...overrides,
  } as ChatroomWithStatus;
}

function renderBrowser(chatrooms: ChatroomWithStatus[]) {
  return render(
    <ChatroomBrowser
      chatrooms={chatrooms}
      statuses={statusMap}
      activeEphemeralParentIds={new Set<string>()}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
    />
  );
}

const pendingToggleRef: { current: (chatroomId: string) => void } = { current: () => {} };

function StatefulBrowser({ initialChatrooms }: { initialChatrooms: ChatroomWithStatus[] }) {
  const [chatrooms, setChatrooms] = React.useState(initialChatrooms);
  pendingToggleRef.current = (chatroomId: string) =>
    setChatrooms((prev) =>
      prev.map((c) => (c._id === chatroomId ? { ...c, isFavorite: !c.isFavorite } : c))
    );
  return (
    <ChatroomBrowser
      chatrooms={chatrooms}
      statuses={statusMap}
      activeEphemeralParentIds={new Set<string>()}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
    />
  );
}

function renderedCardIds(): string[] {
  return screen
    .queryAllByTestId('chatroom-card-cell')
    .map((el) => el.getAttribute('data-chatroom-id') ?? '');
}

function cardIdsInFavorites(): string[] {
  const section = screen.queryByTestId('favorites-section');
  if (!section) return [];
  return within(section)
    .queryAllByTestId('chatroom-card-cell')
    .map((el) => el.getAttribute('data-chatroom-id') ?? '');
}

function tableRowIds(): string[] {
  return screen
    .queryAllByTestId('chatroom-table-row')
    .map((el) => el.getAttribute('data-chatroom-id') ?? '');
}

function cardIdsInSection(sectionName: string): string[] {
  const heading = screen.queryByRole('heading', { name: sectionName });
  if (!heading) return [];
  let container = heading.parentElement as HTMLElement | null;
  // The Active heading sits inside a label row; the other headings sit directly in their section.
  if (container && !container.querySelector('.grid')) {
    container = container.parentElement;
  }
  if (!container) return [];
  return within(container)
    .queryAllByTestId('chatroom-card-cell')
    .map((el) => el.getAttribute('data-chatroom-id') ?? '');
}

beforeEach(() => {
  statusMap.clear();
  mockToggleFavorite.mockReset();
  mockToggleFavorite.mockResolvedValue(undefined);
  pendingToggleRef.current = () => {};
});

describe('ChatroomBrowser favorites rendering', () => {
  it('renders a favorited active chatroom only in the Favorites section', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    statusMap.set('plain', makeStatus('plain', 'active'));
    renderBrowser([
      makeChatroom('fav', { name: 'Favorite room', isFavorite: true }),
      makeChatroom('plain', { name: 'Plain room' }),
    ]);

    expect(cardIdsInFavorites()).toEqual(['fav']);
    expect(cardIdsInSection('Active')).toEqual(['plain']);
    expect(renderedCardIds().filter((id) => id === 'fav')).toHaveLength(1);
  });

  it('renders a favorited idle chatroom only in the Favorites section', () => {
    statusMap.set('fav', makeStatus('fav', 'idle'));
    statusMap.set('plain', makeStatus('plain', 'idle'));
    const now = Date.now();
    renderBrowser([
      makeChatroom('fav', { name: 'Favorite room', isFavorite: true, lastActivityAt: now - 1_000 }),
      makeChatroom('plain', { name: 'Plain room', lastActivityAt: now - 1_000 }),
    ]);

    expect(cardIdsInFavorites()).toEqual(['fav']);
    expect(cardIdsInSection('Last Day')).toEqual(['plain']);
    expect(renderedCardIds().filter((id) => id === 'fav')).toHaveLength(1);
  });

  it('does not render a favorited active chatroom in the table view of the Current list', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    renderBrowser([makeChatroom('fav', { name: 'Favorite room', isFavorite: true })]);

    fireEvent.click(screen.getByTitle('Table view'));

    expect(tableRowIds()).toEqual([]);
  });

  it('renders a favorited completed chatroom in the Favorites section, not in the Complete list', () => {
    statusMap.set('fav-done', makeStatus('fav-done', 'completed'));
    renderBrowser([
      makeChatroom('fav-done', {
        name: 'Favorite done room',
        status: 'completed',
        isFavorite: true,
      }),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));

    expect(cardIdsInFavorites()).toEqual(['fav-done']);
    expect(renderedCardIds().filter((id) => id === 'fav-done')).toHaveLength(1);
  });

  it('renders an unfavorited chatroom again in its normal section', () => {
    statusMap.set('room', makeStatus('room', 'active'));
    const { rerender } = renderBrowser([makeChatroom('room', { name: 'Room', isFavorite: false })]);

    expect(cardIdsInSection('Active')).toEqual(['room']);

    rerender(
      <ChatroomBrowser
        chatrooms={[makeChatroom('room', { name: 'Room', isFavorite: true })]}
        statuses={statusMap}
        activeEphemeralParentIds={new Set<string>()}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
      />
    );
    expect(cardIdsInFavorites()).toEqual(['room']);
    expect(cardIdsInSection('Active')).toEqual([]);
  });
});

describe('ChatroomBrowser favorites visibility', () => {
  it('keeps Favorites visible on both tabs for favorites from either tab', () => {
    statusMap.set('fav-active', makeStatus('fav-active', 'active'));
    statusMap.set('fav-done', makeStatus('fav-done', 'completed'));
    statusMap.set('plain-done', makeStatus('plain-done', 'completed'));
    renderBrowser([
      makeChatroom('fav-active', { name: 'Favorite active', isFavorite: true }),
      makeChatroom('fav-done', { name: 'Favorite done', status: 'completed', isFavorite: true }),
      makeChatroom('plain-done', { name: 'Plain done', status: 'completed' }),
    ]);

    expect(cardIdsInFavorites()).toEqual(['fav-active', 'fav-done']);
    expect(cardIdsInSection('Active')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));

    expect(cardIdsInFavorites()).toEqual(['fav-active', 'fav-done']);
    expect(renderedCardIds()).toEqual(['fav-active', 'fav-done', 'plain-done']);
    expect(renderedCardIds().filter((id) => id === 'fav-active')).toHaveLength(1);
    expect(renderedCardIds().filter((id) => id === 'fav-done')).toHaveLength(1);
  });

  it('keeps Favorites visible during a search and filters it by the query', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    statusMap.set('other', makeStatus('other', 'active'));
    statusMap.set('plain', makeStatus('plain', 'active'));
    renderBrowser([
      makeChatroom('fav', { name: 'Alpha favorite', isFavorite: true }),
      makeChatroom('other', { name: 'Beta favorite', isFavorite: true }),
      makeChatroom('plain', { name: 'Alpha plain' }),
    ]);

    fireEvent.change(screen.getByPlaceholderText('Search chatrooms...'), {
      target: { value: 'alpha' },
    });

    expect(cardIdsInFavorites()).toEqual(['fav']);
    expect(cardIdsInSection('Active')).toEqual(['plain']);
    expect(renderedCardIds()).toEqual(['fav', 'plain']);
  });

  it('shows the matching-favorites message when only a favorite matches the search', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    renderBrowser([makeChatroom('fav', { name: 'Alpha favorite', isFavorite: true })]);

    fireEvent.change(screen.getByPlaceholderText('Search chatrooms...'), {
      target: { value: 'alpha' },
    });

    expect(cardIdsInFavorites()).toEqual(['fav']);
    expect(screen.getByText('All matching chatrooms are in Favorites')).toBeInTheDocument();
  });

  it('hides Favorites and shows the search empty message when no favorite matches', () => {
    statusMap.set('plain', makeStatus('plain', 'active'));
    renderBrowser([makeChatroom('plain', { name: 'Alpha plain' })]);

    fireEvent.change(screen.getByPlaceholderText('Search chatrooms...'), {
      target: { value: 'zzz' },
    });

    expect(screen.queryByTestId('favorites-section')).toBeNull();
    expect(screen.queryByText('Favorites')).toBeNull();
    expect(screen.getByText('No chatrooms match your search')).toBeInTheDocument();
  });

  it('treats a whitespace-only search query as no search', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    renderBrowser([makeChatroom('fav', { name: 'Alpha favorite', isFavorite: true })]);

    fireEvent.change(screen.getByPlaceholderText('Search chatrooms...'), {
      target: { value: '   ' },
    });

    expect(cardIdsInFavorites()).toEqual(['fav']);
    expect(screen.getByText('All current chatrooms are in Favorites')).toBeInTheDocument();
    expect(screen.queryByText('All matching chatrooms are in Favorites')).toBeNull();
  });

  it('keeps a completed favorite on the Current tab from explaining an empty Current list', () => {
    statusMap.set('fav-done', makeStatus('fav-done', 'completed'));
    renderBrowser([
      makeChatroom('fav-done', {
        name: 'Favorite done',
        status: 'completed',
        isFavorite: true,
      }),
    ]);

    expect(cardIdsInFavorites()).toEqual(['fav-done']);
    expect(screen.getByText('No current chatrooms')).toBeInTheDocument();
  });

  it('keeps Favorites as a card grid in table view and omits favorites from the table', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    statusMap.set('plain', makeStatus('plain', 'active'));
    renderBrowser([
      makeChatroom('fav', { name: 'Favorite room', isFavorite: true }),
      makeChatroom('plain', { name: 'Plain room' }),
    ]);

    fireEvent.click(screen.getByTitle('Table view'));

    expect(cardIdsInFavorites()).toEqual(['fav']);
    expect(tableRowIds()).toEqual(['plain']);
    expect(renderedCardIds()).toEqual(['fav']);
  });

  it('keeps the Favorites markup, classes, and order above the tab bar in both view modes', () => {
    statusMap.set('fav', makeStatus('fav', 'active'));
    renderBrowser([makeChatroom('fav', { name: 'Favorite room', isFavorite: true })]);

    const favorites = screen.getByTestId('favorites-section');
    expect(favorites).toHaveClass('mb-6');
    expect(within(favorites).getByRole('heading', { name: 'Favorites' })).toHaveClass('mb-3');
    expect(favorites.querySelector('.grid')?.className).toBe(
      'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 items-start'
    );
    expect(within(favorites).getByTestId('chatroom-card-cell')).toHaveClass('min-w-0');
    expect(
      favorites.compareDocumentPosition(screen.getByRole('button', { name: 'Complete' })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(screen.getByTitle('Table view'));

    const tableFavorites = screen.getByTestId('favorites-section');
    expect(
      tableFavorites.compareDocumentPosition(screen.getByRole('button', { name: 'Complete' })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});

type EmptyMatrixCase = {
  name: string;
  expected: string;
  tab: 'current' | 'complete';
  search: string;
  setup: () => ChatroomWithStatus[];
};

const EMPTY_MATRIX: EmptyMatrixCase[] = [
  {
    name: 'Current tab, no search, no favorite explains the empty list',
    expected: 'No current chatrooms',
    tab: 'current',
    search: '',
    setup: () => {
      statusMap.set('done', makeStatus('done', 'completed'));
      return [makeChatroom('done', { name: 'Done room', status: 'completed' })];
    },
  },
  {
    name: 'Current tab, no search, a matching active favorite explains the empty list',
    expected: 'All current chatrooms are in Favorites',
    tab: 'current',
    search: '',
    setup: () => {
      statusMap.set('fav', makeStatus('fav', 'active'));
      return [makeChatroom('fav', { name: 'Favorite room', isFavorite: true })];
    },
  },
  {
    name: 'Current tab, search, no matching favorite',
    expected: 'No chatrooms match your search',
    tab: 'current',
    search: 'zzz',
    setup: () => {
      statusMap.set('a', makeStatus('a', 'active'));
      statusMap.set('b', makeStatus('b', 'active'));
      return [makeChatroom('a', { name: 'Alpha room' }), makeChatroom('b', { name: 'Beta room' })];
    },
  },
  {
    name: 'Current tab, search, a matching favorite explains the empty list',
    expected: 'All matching chatrooms are in Favorites',
    tab: 'current',
    search: 'alpha',
    setup: () => {
      statusMap.set('fav', makeStatus('fav', 'active'));
      return [makeChatroom('fav', { name: 'Alpha favorite', isFavorite: true })];
    },
  },
  {
    name: 'Complete tab, no search, no favorite explains the empty list',
    expected: 'No completed chatrooms',
    tab: 'complete',
    search: '',
    setup: () => {
      statusMap.set('active', makeStatus('active', 'active'));
      return [makeChatroom('active', { name: 'Active room' })];
    },
  },
  {
    name: 'Complete tab, no search, a matching completed favorite explains the empty list',
    expected: 'All completed chatrooms are in Favorites',
    tab: 'complete',
    search: '',
    setup: () => {
      statusMap.set('fav', makeStatus('fav', 'completed'));
      return [
        makeChatroom('fav', { name: 'Favorite done', status: 'completed', isFavorite: true }),
      ];
    },
  },
  {
    name: 'Complete tab, search, no matching favorite',
    expected: 'No completed chatrooms match your search',
    tab: 'complete',
    search: 'zzz',
    setup: () => {
      statusMap.set('done', makeStatus('done', 'completed'));
      return [makeChatroom('done', { name: 'Done room', status: 'completed' })];
    },
  },
  {
    name: 'Complete tab, search, a matching favorite explains the empty list',
    expected: 'All matching chatrooms are in Favorites',
    tab: 'complete',
    search: 'alpha',
    setup: () => {
      statusMap.set('fav', makeStatus('fav', 'completed'));
      return [
        makeChatroom('fav', { name: 'Alpha favorite', status: 'completed', isFavorite: true }),
      ];
    },
  },
];

for (const view of ['grid', 'table'] as const) {
  describe(`ChatroomBrowser empty-message matrix (${view} view)`, () => {
    for (const row of EMPTY_MATRIX) {
      it(row.name, () => {
        const chatrooms = row.setup();
        renderBrowser(chatrooms);
        if (row.tab === 'complete') {
          fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
        }
        if (row.search !== '') {
          fireEvent.change(screen.getByPlaceholderText('Search chatrooms...'), {
            target: { value: row.search },
          });
        }
        if (view === 'table') {
          fireEvent.click(screen.getByTitle('Table view'));
        }

        expect(screen.getByText(row.expected)).toBeInTheDocument();
        expect(tableRowIds()).toEqual([]);
        expect(screen.queryByText('No chatrooms found in this tab')).toBeNull();
      });
    }
  });
}

describe('ChatroomBrowser favorite toggles', () => {
  it('moves an active room to Favorites on favorite and focuses the search input', async () => {
    statusMap.set('room', makeStatus('room', 'active'));
    render(<StatefulBrowser initialChatrooms={[makeChatroom('room', { name: 'Room' })]} />);
    const user = userEvent.setup();

    await user.click(screen.getByTitle('Add to favorites'));
    await waitFor(() => expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus());
    act(() => pendingToggleRef.current('room'));

    expect(mockToggleFavorite).toHaveBeenCalledWith({ chatroomId: 'room' });
    expect(cardIdsInFavorites()).toEqual(['room']);
    expect(cardIdsInSection('Active')).toEqual([]);
    expect(screen.getByText('All current chatrooms are in Favorites')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus();
  });

  it('returns an unfavorited active room to Active and focuses the search input', async () => {
    statusMap.set('room', makeStatus('room', 'active'));
    render(<StatefulBrowser initialChatrooms={[makeChatroom('room', { isFavorite: true })]} />);
    const user = userEvent.setup();

    await user.click(
      within(screen.getByTestId('favorites-section')).getByTitle('Remove from favorites')
    );
    await waitFor(() => expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus());
    act(() => pendingToggleRef.current('room'));

    expect(screen.queryByTestId('favorites-section')).toBeNull();
    expect(cardIdsInSection('Active')).toEqual(['room']);
    expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus();
  });

  it('returns an unfavorited idle room to its recency bucket', async () => {
    statusMap.set('idle', makeStatus('idle', 'idle'));
    const now = Date.now();
    render(
      <StatefulBrowser
        initialChatrooms={[
          makeChatroom('idle', {
            name: 'Idle favorite',
            isFavorite: true,
            lastActivityAt: now - 1_000,
          }),
        ]}
      />
    );
    const user = userEvent.setup();

    expect(cardIdsInFavorites()).toEqual(['idle']);
    await user.click(
      within(screen.getByTestId('favorites-section')).getByTitle('Remove from favorites')
    );
    await waitFor(() => expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus());
    act(() => pendingToggleRef.current('idle'));

    expect(screen.queryByTestId('favorites-section')).toBeNull();
    expect(cardIdsInSection('Last Day')).toEqual(['idle']);
    expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus();
  });

  it('returns an unfavorited completed room to the Complete grid on the Complete tab', async () => {
    statusMap.set('done', makeStatus('done', 'completed'));
    render(
      <StatefulBrowser
        initialChatrooms={[
          makeChatroom('done', { name: 'Done room', status: 'completed', isFavorite: true }),
        ]}
      />
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Complete' }));

    await user.click(
      within(screen.getByTestId('favorites-section')).getByTitle('Remove from favorites')
    );
    await waitFor(() => expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus());
    act(() => pendingToggleRef.current('done'));

    expect(screen.queryByTestId('favorites-section')).toBeNull();
    expect(renderedCardIds()).toEqual(['done']);
  });

  it('hides an unfavorited active room that belongs to the other tab', async () => {
    statusMap.set('room', makeStatus('room', 'active'));
    render(<StatefulBrowser initialChatrooms={[makeChatroom('room', { isFavorite: true })]} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Complete' }));
    expect(cardIdsInFavorites()).toEqual(['room']);

    await user.click(
      within(screen.getByTestId('favorites-section')).getByTitle('Remove from favorites')
    );
    await waitFor(() => expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus());
    act(() => pendingToggleRef.current('room'));

    expect(screen.queryByTestId('favorites-section')).toBeNull();
    expect(renderedCardIds()).toEqual([]);
    expect(screen.getByText('No completed chatrooms')).toBeInTheDocument();
  });

  it('moves a room from a table row to Favorites and focuses the search input', async () => {
    statusMap.set('room', makeStatus('room', 'active'));
    render(<StatefulBrowser initialChatrooms={[makeChatroom('room', { name: 'Room' })]} />);
    const user = userEvent.setup();
    await user.click(screen.getByTitle('Table view'));

    expect(tableRowIds()).toEqual(['room']);
    await user.click(
      within(screen.getByTestId('chatroom-table-row')).getByTitle('Add to favorites')
    );
    await waitFor(() => expect(screen.getByPlaceholderText('Search chatrooms...')).toHaveFocus());
    act(() => pendingToggleRef.current('room'));

    expect(tableRowIds()).toEqual([]);
    expect(cardIdsInFavorites()).toEqual(['room']);
    expect(renderedCardIds()).toEqual(['room']);
    expect(screen.getByText('All current chatrooms are in Favorites')).toBeInTheDocument();
  });

  it('keeps the room in its section and focus on the star when a tab toggle rejects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockToggleFavorite.mockRejectedValue(new Error('nope'));
    statusMap.set('room', makeStatus('room', 'active'));
    renderBrowser([makeChatroom('room', { name: 'Room' })]);
    const user = userEvent.setup();
    const star = screen.getByTitle('Add to favorites');

    await user.click(star);
    await waitFor(() => expect(consoleError).toHaveBeenCalled());

    expect(cardIdsInSection('Active')).toEqual(['room']);
    expect(screen.queryByTestId('favorites-section')).toBeNull();
    expect(star).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Failed to toggle favorite/i)).toBeNull();
    consoleError.mockRestore();
  });

  it('keeps a favorite in Favorites and focus on the star when a favorites toggle rejects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockToggleFavorite.mockRejectedValue(new Error('nope'));
    statusMap.set('room', makeStatus('room', 'active'));
    render(<StatefulBrowser initialChatrooms={[makeChatroom('room', { isFavorite: true })]} />);
    const user = userEvent.setup();
    const star = within(screen.getByTestId('favorites-section')).getByTitle(
      'Remove from favorites'
    );

    await user.click(star);
    await waitFor(() => expect(consoleError).toHaveBeenCalled());

    expect(cardIdsInFavorites()).toEqual(['room']);
    expect(cardIdsInSection('Active')).toEqual([]);
    expect(star).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    consoleError.mockRestore();
  });
});
