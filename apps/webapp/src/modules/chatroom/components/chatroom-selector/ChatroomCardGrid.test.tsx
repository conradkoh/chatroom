import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomCardGrid } from './ChatroomCardGrid';
import {
  ChatroomListingProvider,
  type ChatroomWithStatus,
  type ListedEphemeralChild,
} from '../../context/ChatroomListingContext';

const { sessionQueryMocks, mockUseQueries } = vi.hoisted(() => ({
  sessionQueryMocks: {} as Record<string, unknown>,
  mockUseQueries: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app',
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listByUser: { name: 'chatrooms:listByUser' },
      listFavoriteIds: { name: 'chatrooms:listFavoriteIds' },
      listUnreadStatus: { name: 'chatrooms:listUnreadStatus' },
      listOwnedEphemeralChildren: { name: 'chatrooms:listOwnedEphemeralChildren' },
      toggleFavorite: { name: 'chatrooms:toggleFavorite' },
      retryEphemeralChatroom: { name: 'chatrooms:retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'chatrooms:deleteEphemeralChatroom' },
      markAsRead: { name: 'chatrooms:markAsRead' },
      markAsUnread: { name: 'chatrooms:markAsUnread' },
      retryEphemeralCompletionCleanup: { name: 'chatrooms:retryEphemeralCompletionCleanup' },
      getLifecycleImpacts: { name: 'chatrooms:getLifecycleImpacts' },
      getEphemeralEligibility: { name: 'chatrooms:getEphemeralEligibility' },
      complete: { name: 'chatrooms:complete' },
    },
    commands: { stopAllCommandRunsForChatroom: { name: 'commands:stopAllCommandRuns' } },
    agents: {
      applyTopAgentFavorites: { name: 'agents:applyTopAgentFavorites' },
      requestChatroomAgentOperation: { name: 'agents:requestChatroomAgentOperation' },
      getAgentFavoritePlan: { name: 'agents:getAgentFavoritePlan' },
      getChatroomStatus: { name: 'agents:getChatroomStatus' },
    },
  },
}));

vi.mock('convex/react', () => ({
  useConvex: () => ({
    query: vi.fn(async () => ({ activeTeam: null, workspaceCount: 1, offers: [] })),
  }),
  useQueries: mockUseQueries,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (queryRef: { name?: string }) => sessionQueryMocks[queryRef.name ?? ''],
  useSessionMutation: () => vi.fn(async () => undefined),
  useSessionId: () => ['session-1', () => {}],
}));

vi.mock('../../hooks/useChatroomStatus', () => ({
  useChatroomStatus: () => ({ status: undefined, isLoading: true }),
  useChatroomStatusMap: () => ({ statuses: new Map(), isLoading: false }),
}));

vi.mock('../LifecycleConfirmDialog', () => ({
  LifecycleConfirmDialog: () => null,
}));

const PARENT_ID = 'chr_parent_1234567890';

function mainChatroom(id: string, name: string): ChatroomWithStatus {
  return {
    _id: id,
    _creationTime: 1,
    status: 'active',
    name,
    teamName: 'Team',
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
  };
}

function listedChild(chatroomId: string, parentChatroomId = PARENT_ID): ListedEphemeralChild {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    completed: false,
    archived: false,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 0,
  };
}

function renderGrid({
  onSelect = vi.fn(),
  chatrooms = [mainChatroom(PARENT_ID, 'Alpha')],
  activeTab = 'current' as const,
  showInAnyTab = false,
  focusAfterFavoriteToggle,
}: {
  onSelect?: (chatroomId: string) => void;
  chatrooms?: ChatroomWithStatus[];
  activeTab?: 'current' | 'complete';
  showInAnyTab?: boolean;
  focusAfterFavoriteToggle?: () => void;
} = {}) {
  const onNewEphemeralChatroom = vi.fn();
  render(
    <ChatroomListingProvider>
      <ChatroomCardGrid
        chatrooms={chatrooms}
        onSelect={onSelect}
        activeTab={activeTab}
        showInAnyTab={showInAnyTab}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        focusAfterFavoriteToggle={focusAfterFavoriteToggle}
      />
    </ChatroomListingProvider>
  );
  return { onSelect, onNewEphemeralChatroom };
}

describe('ChatroomCardGrid', () => {
  beforeEach(() => {
    sessionQueryMocks['chatrooms:listByUser'] = [];
    sessionQueryMocks['chatrooms:listFavoriteIds'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:getEphemeralEligibility'] = undefined;
    mockUseQueries.mockReturnValue({});
  });

  it('keeps the existing column classes and min-w-0 top-aligned cells', () => {
    renderGrid();

    const cell = screen.getByTestId('chatroom-card-cell');
    const grid = cell.parentElement as HTMLElement;
    expect(grid.className).toContain(
      'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4'
    );
    expect(grid.className).toContain('items-start');
    expect(cell.className).toContain('min-w-0');
  });

  it('nests the parent child group inside the same grid cell', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
    renderGrid();

    const cell = screen.getByTestId('chatroom-card-cell');
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(cell).toContainElement(group);
    expect(group).toHaveAttribute('data-parent-chatroom-id', PARENT_ID);
    expect(screen.getAllByTestId('ephemeral-child-row')).toHaveLength(1);
  });

  it('renders the child group inside the bordered card surface below the parent button', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
    renderGrid();

    const cell = screen.getByTestId('chatroom-card-cell');
    const surface = screen.getByTestId('chatroom-card-surface');
    const group = screen.getByTestId('listing-ephemeral-children');
    const parentButton = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;

    expect(cell).toContainElement(surface);
    expect(surface).toContainElement(group);
    expect(surface.className).toContain('border-2');
    expect(parentButton.parentElement).toBe(surface);
    expect(parentButton.nextElementSibling).toBe(group);
    expect(group.parentElement).toBe(surface);
    expect(cell.children).toHaveLength(1);
    expect(group).toHaveAttribute('data-surface', 'card');
    expect(group).toHaveClass('border-t', 'border-chatroom-border', 'ml-4', 'border-l');
    expect(group).not.toHaveClass('lg:hidden');
    expect(screen.getAllByTestId('ephemeral-child-row')).toHaveLength(1);
  });

  it('does not select the parent when a child row is clicked', async () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
    const { onSelect } = renderGrid();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'chr_child_a copy' }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('chr_child_a');
  });

  it('renders no group element for a parent with zero children and keeps the cell to one card', () => {
    renderGrid();

    const cell = screen.getByTestId('chatroom-card-cell');
    expect(screen.queryByTestId('listing-ephemeral-children')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ephemeral-child-row')).not.toBeInTheDocument();
    expect(cell.children).toHaveLength(1);
  });

  it('selects the parent card and marks it busy while its children stay visible', async () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
    const { onSelect } = renderGrid();
    const user = userEvent.setup();
    const parentCard = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;

    await user.click(parentCard);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(PARENT_ID);
    expect(parentCard).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('listing-ephemeral-children')).toBeInTheDocument();
  });

  it('forwards showInAnyTab so a completed card renders on the Current tab', () => {
    renderGrid({
      chatrooms: [{ ...mainChatroom(PARENT_ID, 'Done'), status: 'completed' }],
      activeTab: 'current',
      showInAnyTab: true,
    });

    expect(screen.getAllByTestId('chatroom-card-cell')).toHaveLength(1);
  });

  it('hides a completed card on the Current tab when showInAnyTab is not set', () => {
    renderGrid({
      chatrooms: [{ ...mainChatroom(PARENT_ID, 'Done'), status: 'completed' }],
      activeTab: 'current',
    });

    expect(screen.queryByTestId('chatroom-card-cell')).toBeNull();
  });
});
