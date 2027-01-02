import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListingEphemeralChildren, type ListingEphemeralSurface } from './ListingEphemeralChildren';
import {
  ChatroomListingProvider,
  type ListedEphemeralChild,
} from '../../context/ChatroomListingContext';
import { PrivacyModeProvider } from '../../context/PrivacyModeContext';
import { MASKED_BRANCH } from '../ephemeral/ephemeralRowState';

import { PrivacyModeToggleProbe } from '@/test/privacyModeHarness';

const { sessionQueryMocks, mockUseQueries, mockRetryCleanup } = vi.hoisted(() => ({
  sessionQueryMocks: {} as Record<string, unknown>,
  mockUseQueries: vi.fn(),
  mockRetryCleanup: vi.fn(async () => undefined),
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
      setSensitive: { name: 'chatrooms:setSensitive' },
      retryEphemeralCompletionCleanup: { name: 'chatrooms:retryEphemeralCompletionCleanup' },
      getLifecycleImpacts: { name: 'chatrooms:getLifecycleImpacts' },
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
  useSessionMutation: () => mockRetryCleanup,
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
  const completed = overrides.completed ?? false;
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: PARENT_ID as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

function renderChildren(
  onOpen = vi.fn(),
  parentChatroomId = PARENT_ID,
  surface: ListingEphemeralSurface = 'card'
) {
  render(
    <ChatroomListingProvider>
      <ListingEphemeralChildren
        parentChatroomId={parentChatroomId}
        parentDisplayName="Parent room"
        onOpen={onOpen}
        surface={surface}
      />
    </ChatroomListingProvider>
  );
  return { onOpen };
}

function renderChildrenWithPrivacy(
  onOpen = vi.fn(),
  parentChatroomId = PARENT_ID,
  surface: ListingEphemeralSurface = 'card'
) {
  render(
    <PrivacyModeProvider>
      <ChatroomListingProvider>
        <PrivacyModeToggleProbe />
        <ListingEphemeralChildren
          parentChatroomId={parentChatroomId}
          parentDisplayName="Parent room"
          onOpen={onOpen}
          surface={surface}
        />
      </ChatroomListingProvider>
    </PrivacyModeProvider>
  );
  return { onOpen };
}

function renderChildrenWithFallback(surface: ListingEphemeralSurface) {
  function Harness() {
    const ref = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button type="button" ref={ref}>
          Parent {surface}
        </button>
        <ChatroomListingProvider>
          <ListingEphemeralChildren
            parentChatroomId={PARENT_ID}
            parentDisplayName="Parent room"
            onOpen={vi.fn()}
            surface={surface}
            finalFocus={ref}
          />
        </ChatroomListingProvider>
      </>
    );
  }
  render(<Harness />);
}

describe('ListingEphemeralChildren', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionQueryMocks['chatrooms:listByUser'] = [];
    sessionQueryMocks['chatrooms:listFavoriteIds'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    mockUseQueries.mockReturnValue({});
    mockRetryCleanup.mockReset();
    mockRetryCleanup.mockResolvedValue(undefined);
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
        <ListingEphemeralChildren
          parentChatroomId={PARENT_ID}
          parentDisplayName="Parent room"
          onOpen={vi.fn()}
          surface="card"
        />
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

  it('uses the listing density and child phase copy', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_failed', { phase: 'failed', errorCategory: 'workspace-copy-failed' }),
    ];
    renderChildren();

    const row = screen.getByTestId('ephemeral-child-row');
    const rowBox = row.firstElementChild as HTMLElement;
    expect(row).toHaveAttribute('data-density', 'listing');
    expect(rowBox).toHaveClass('min-h-11', 'px-3', 'py-2');
    expect(rowBox).not.toHaveClass('min-h-14');
    expect(rowBox).not.toHaveClass('py-1.5');
    expect(rowBox).not.toHaveClass('pl-3');
    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent('Failed');
    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent(
      'Workspace copy failed'
    );
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeInTheDocument();

    const actions = screen.getByRole('button', { name: 'Chatroom actions' });
    expect(actions).toHaveClass('h-7', 'w-7');
    expect(actions).not.toHaveClass('h-11');
  });

  it.each(['card', 'table'] as const)(
    'gives the %s ephemeral row the resting background tint',
    (surface) => {
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
        listedChild('chr_child_a', { phase: 'ready' }),
      ];
      renderChildren(vi.fn(), PARENT_ID, surface);

      const rowBox = screen.getByTestId('ephemeral-child-row').firstElementChild;
      expect(rowBox).toHaveClass('bg-chatroom-bg-ephemeral');
      expect(rowBox).not.toHaveClass('bg-chatroom-bg-hover');
    }
  );

  it.each([
    {
      surface: 'card' as const,
      classes: ['border-t', 'border-chatroom-border', 'ml-4', 'border-l'],
      absent: ['border-b', 'pl-2', 'lg:hidden', 'lg:ml-[37px]'],
    },
    {
      surface: 'table' as const,
      classes: [
        'border-b',
        'border-chatroom-border',
        'last:border-b-0',
        'ml-4',
        'border-l',
        'lg:ml-[37px]',
      ],
      absent: ['border-t', 'pl-2', 'lg:hidden'],
    },
  ])(
    'indents the $surface group under its parent with the sidebar left guide',
    ({ surface, classes, absent }) => {
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
      renderChildren(vi.fn(), PARENT_ID, surface);

      const group = screen.getByTestId('listing-ephemeral-children');
      expect(group).toHaveAttribute('data-surface', surface);
      expect(group).toHaveClass(...classes);
      for (const className of absent) expect(group).not.toHaveClass(className);
      expect(group.firstElementChild).toHaveClass(
        'flex',
        'flex-col',
        'divide-y',
        'divide-chatroom-border'
      );
    }
  );

  it.each(['card', 'table'] as const)(
    'masks an effectively sensitive child only while privacy mode is on in the %s surface',
    (surface) => {
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
        listedChild('chr_child_a', {
          branch: 'feat/invoices',
          sensitive: false,
          effectiveSensitive: true,
        }),
      ];
      renderChildrenWithPrivacy(vi.fn(), PARENT_ID, surface);

      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH);
      expect(document.body.innerHTML).not.toContain('feat/invoices');

      fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
      expect(screen.getByTestId('privacy-mode-toggle-probe')).toHaveAttribute(
        'aria-pressed',
        'false'
      );
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
      expect(document.body.innerHTML).toContain('feat/invoices');

      fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
      expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent(MASKED_BRANCH);
      expect(document.body.innerHTML).not.toContain('feat/invoices');

      fireEvent.click(screen.getByRole('button', { name: 'Chatroom actions' }));
      expect(screen.getByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Clear Sensitive Mark' })).toBeNull();
    }
  );

  it('shows the composed child name in the listing row', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_a', {
        name: 'fix-login',
        branch: 'main',
        rememberedBranch: 'fix-login',
      }),
    ];
    renderChildren();

    expect(screen.getByTestId('ephemeral-child-row')).toHaveTextContent('Parent room · fix-login');
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('main');
  });

  it('shows the real branch of a sensitive child when no privacy provider wraps the listing', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_a', {
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: true,
      }),
    ];
    renderChildren();

    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
  });

  it('shows the real branch of a non-sensitive child with privacy mode on and off', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_a', {
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: false,
      }),
    ];
    renderChildrenWithPrivacy();

    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(screen.getByTestId('ephemeral-child-branch')).toHaveTextContent('feat/invoices');
  });

  it('opens the child through the injected callback', async () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild('chr_child_a')];
    const { onOpen } = renderChildren();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'chr_child_a copy' }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('chr_child_a');
  });

  it.each([
    ['card', 'preparing', 'Preparing'],
    ['card', 'starting', 'Starting'],
    ['card', 'failed', 'Failed'],
    ['table', 'preparing', 'Preparing'],
    ['table', 'starting', 'Starting'],
    ['table', 'failed', 'Failed'],
  ] as const)(
    'opens a %s %s listing row through the injected callback',
    async (surface, phase, word) => {
      const id = `chr_child_${phase}`;
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
        listedChild(id, {
          name: `${phase} copy`,
          phase,
          ...(phase === 'failed' ? { errorCategory: 'workspace-copy-failed' as const } : {}),
        }),
      ];
      const { onOpen } = renderChildren(vi.fn(), PARENT_ID, surface);
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: `${phase} copy, ${word}` }));

      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith(id);
    }
  );

  it.each(['deleting', 'delete-failed'] as const)(
    'keeps a %s listing row non-openable',
    (phase) => {
      const id = `chr_child_${phase}`;
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
        listedChild(id, {
          name: `${phase} copy`,
          phase,
          ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
        }),
      ];
      const { onOpen } = renderChildren();

      const row = screen.getByTestId('ephemeral-child-row');
      expect(row.querySelector('[role="button"]')).toBeNull();
      expect(row.querySelector('[aria-haspopup]')).toBeNull();
      expect(row.querySelector('[tabindex]')).toBeNull();
      fireEvent.click(row);
      expect(onOpen).not.toHaveBeenCalled();
    }
  );

  it('hides completed children without agent controls even when their status is known', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_completed', { completed: true }),
      listedChild('chr_child_pending', { completed: true, cleanupState: 'pending' }),
    ];
    mockUseQueries.mockReturnValue({
      chr_child_completed: {
        activityStatus: 'working',
        state: 'active',
        canStop: true,
        remoteAgentStatus: 'running',
      },
    });
    renderChildren();

    expect(screen.queryByTestId('listing-ephemeral-children')).toBeNull();
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    expect(screen.queryByText('Completed')).toBeNull();
  });

  it('renders a failed completed child as recovery in the indented group, not as a listing row', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_child_failed', {
        completed: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      }),
    ];
    renderChildren(vi.fn(), PARENT_ID, 'card');

    const group = screen.getByTestId('listing-ephemeral-children');
    expect(group).toHaveClass('border-t', 'border-chatroom-border', 'ml-4', 'border-l');
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    expect(screen.getByRole('group', { name: 'Failed workspace cleanup' })).toBeInTheDocument();
    const retry = screen.getByRole('button', {
      name: 'Retry workspace cleanup for chr_child_failed copy',
    });
    expect(retry).toHaveClass('min-h-11');
  });

  it('renders no group when every child is completed with pending or finished cleanup', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_pending', { completed: true, cleanupState: 'pending' }),
      listedChild('chr_finished', { completed: true }),
    ];
    renderChildren();

    expect(screen.queryByTestId('listing-ephemeral-children')).toBeNull();
    expect(screen.queryByTestId('ephemeral-cleanup-recovery')).toBeNull();
  });

  it('keeps active rows and failed cleanup recovery in one divided group', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('chr_active'),
      listedChild('chr_failed', {
        completed: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      }),
    ];
    renderChildren();

    expect(screen.getAllByTestId('ephemeral-child-row')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'chr_active copy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'chr_failed copy' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Failed workspace cleanup' })).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveTextContent('chr_failed copy');
  });

  it.each(['card', 'table'] as const)(
    'passes the parent %s fallback to the recovery action',
    async (surface) => {
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
        listedChild('chr_child_failed', {
          completed: true,
          cleanupState: 'failed',
          deleteError: 'host-offline',
        }),
      ];
      renderChildrenWithFallback(surface);

      fireEvent.click(
        screen.getByRole('button', { name: 'Retry workspace cleanup for chr_child_failed copy' })
      );

      await waitFor(() =>
        expect(screen.getByRole('button', { name: `Parent ${surface}` })).toHaveFocus()
      );
      expect(mockRetryCleanup).toHaveBeenCalledWith({ chatroomId: 'chr_child_failed' });
    }
  );
});
