import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListingEphemeralChildren } from './ListingEphemeralChildren';
import {
  ChatroomListingProvider,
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
      retryEphemeralArchiveCleanup: { name: 'chatrooms:retryEphemeralArchiveCleanup' },
      getLifecycleImpacts: { name: 'chatrooms:getLifecycleImpacts' },
      archive: { name: 'chatrooms:archive' },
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

vi.mock('../LifecycleConfirmDialog', () => ({
  LifecycleConfirmDialog: () => null,
}));

const PARENT_ID = 'chr_parent_1234567890';

function listedChild(
  chatroomId: string,
  overrides: Partial<ListedEphemeralChild> = {}
): ListedEphemeralChild {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: PARENT_ID as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    archived: false,
    hasUnread: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

function renderChildren(onOpen = vi.fn(), parentChatroomId = PARENT_ID) {
  render(
    <ChatroomListingProvider>
      <ListingEphemeralChildren parentChatroomId={parentChatroomId} onOpen={onOpen} />
    </ChatroomListingProvider>
  );
  return { onOpen };
}

describe('ListingEphemeralChildren', () => {
  beforeEach(() => {
    sessionQueryMocks['chatrooms:listByUser'] = [];
    sessionQueryMocks['chatrooms:listFavoriteIds'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    mockUseQueries.mockReturnValue({});
  });

  it('renders one row per child of the parent in a named group', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_a'),
      listedChild('chr_child_b'),
    ];
    renderChildren();

    const group = screen.getByTestId('listing-ephemeral-children');
    expect(group).toHaveAttribute('data-parent-chatroom-id', PARENT_ID);
    expect(group).toHaveAttribute('role', 'group');
    expect(screen.getAllByTestId('ephemeral-child-row')).toHaveLength(2);
  });

  it('renders no group element while the owned read is loading or when the parent has no children', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = undefined;
    const { unmount } = render(
      <ChatroomListingProvider>
        <ListingEphemeralChildren parentChatroomId={PARENT_ID} onOpen={vi.fn()} />
      </ChatroomListingProvider>
    );

    expect(screen.queryByTestId('listing-ephemeral-children')).not.toBeInTheDocument();
    unmount();

    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_other_parent', {
        parentChatroomId: 'chr_other_parent_1234567890' as ListedEphemeralChild['parentChatroomId'],
      }),
    ];
    renderChildren();
    expect(screen.queryByTestId('listing-ephemeral-children')).not.toBeInTheDocument();
  });

  it('reuses the panel density and the child phase copy', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_failed', { phase: 'failed', errorCategory: 'docker-unavailable' }),
    ];
    renderChildren();

    const row = screen.getByTestId('ephemeral-child-row');
    const rowBox = row.firstElementChild as HTMLElement;
    expect(row).toHaveAttribute('data-density', 'panel');
    expect(rowBox.className).toContain('min-h-14');
    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent('Failed');
    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent('Docker unavailable');
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeInTheDocument();

    const actions = screen.getByRole('button', { name: 'Chatroom actions' });
    expect(actions.className).toContain('h-11');
    expect(actions.className).toContain('w-11');
  });

  it('opens the child through the injected callback', async () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
    const { onOpen } = renderChildren();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'chr_child_a copy' }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('chr_child_a');
  });

  it('keeps an archived child visible without agent controls even when its status is known', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_archived', { archived: true }),
    ];
    mockUseQueries.mockReturnValue({
      chr_child_archived: {
        activityStatus: 'working',
        state: 'active',
        canStop: true,
        remoteAgentStatus: 'running',
      },
    });
    renderChildren();

    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent('Archived');
    expect(
      screen.queryByRole('button', { name: /start agents|stop agents/i })
    ).not.toBeInTheDocument();
  });
});
