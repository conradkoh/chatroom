import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TabType } from './chatroomSelectorModel';
import { ChatroomTable } from './ChatroomTable';
import type {
  ChatroomWithStatus,
  ListedEphemeralChild,
} from '../../context/ChatroomListingContext';
import { PrivacyModeProvider } from '../../context/PrivacyModeContext';
import { MASKED_BRANCH } from '../ephemeral/ephemeralRowState';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

const {
  childrenByParentId,
  eligibilityRef,
  mockRetryCleanup,
  mockComplete,
  mockMutation,
  mockUpdateStatus,
  mockToggleFavorite,
} = vi.hoisted(() => ({
  childrenByParentId: new Map<string, ListedEphemeralChild[]>(),
  eligibilityRef: { current: undefined as EphemeralEligibility | undefined },
  mockRetryCleanup: vi.fn(async () => undefined),
  mockComplete: vi.fn(async () => ({ success: true, disabledPromptCount: 0 })),
  mockMutation: vi.fn(async () => undefined),
  mockUpdateStatus: vi.fn(async () => undefined),
  mockToggleFavorite: vi.fn(async () => undefined),
}));

vi.mock('../../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({ ephemeralChildrenByParentId: childrenByParentId }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionQuery: (_ref: unknown, args: unknown) =>
    args === 'skip' ? undefined : eligibilityRef.current,
  useSessionMutation: (ref: { name?: string }) => {
    if (ref?.name === 'complete') return mockComplete;
    if (ref?.name === 'chatrooms:updateStatus') return mockUpdateStatus;
    if (ref?.name === 'retryEphemeralCompletionCleanup') return mockRetryCleanup;
    if (ref?.name === 'toggleFavorite') return mockToggleFavorite;
    return mockMutation;
  },
}));

vi.mock('../../hooks/useChatroomStatus', () => ({
  useChatroomStatus: () => ({ status: undefined }),
  useChatroomStatusMap: () => ({ statuses: new Map(), isLoading: false }),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      complete: { name: 'complete' },
      deleteEphemeralChatroom: { name: 'deleteEphemeralChatroom' },
      getEphemeralEligibility: { name: 'chatrooms:getEphemeralEligibility' },
      getLifecycleImpacts: { name: 'getLifecycleImpacts' },
      markAsRead: { name: 'markAsRead' },
      markAsUnread: { name: 'markAsUnread' },
      retryEphemeralCompletionCleanup: { name: 'retryEphemeralCompletionCleanup' },
      retryEphemeralChatroom: { name: 'retryEphemeralChatroom' },
      toggleFavorite: { name: 'toggleFavorite' },
      updateStatus: { name: 'chatrooms:updateStatus' },
    },
    agents: {
      applyTopAgentFavorites: { name: 'applyTopAgentFavorites' },
      getAgentFavoritePlan: { name: 'getAgentFavoritePlan' },
      getChatroomStatus: { name: 'getChatroomStatus' },
      requestChatroomAgentOperation: { name: 'requestChatroomAgentOperation' },
    },
    commands: { stopAllCommandRunsForChatroom: { name: 'stopAllCommandRunsForChatroom' } },
  },
}));

function makeChatroom(overrides: Partial<ChatroomWithStatus> = {}): ChatroomWithStatus {
  return {
    _id: 'chr-1',
    _creationTime: 1,
    status: 'active',
    name: 'Alpha',
    teamId: 'team-1',
    teamName: 'Team',
    teamRoles: ['builder'],
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
    ...overrides,
  };
}

function makeStatus(chatroomId: string, state: 'active' | 'completed'): ChatroomStatus {
  return {
    chatroomId,
    activityStatus: state,
    state,
    remoteAgentStatus: 'none',
    canStop: false,
  };
}

function listedChild(
  chatroomId: string,
  parentChatroomId: string,
  overrides: Partial<ListedEphemeralChild> = {}
): ListedEphemeralChild {
  const completed = overrides.completed ?? false;
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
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

interface TableRenderOptions {
  emptyMessage?: string;
  focusListingFallback?: () => void;
  focusAfterFavoriteToggle?: () => void;
}

function renderTable(
  chatroom: ChatroomWithStatus,
  activeTab: TabType = 'current',
  options: TableRenderOptions = {}
): {
  onSelect: ReturnType<typeof vi.fn>;
  onNewEphemeralChatroom: ReturnType<typeof vi.fn>;
  rerenderTable: (next: ChatroomWithStatus, tab?: TabType) => void;
} {
  const onSelect = vi.fn();
  const onNewEphemeralChatroom = vi.fn();
  const tree = (c: ChatroomWithStatus, tab: TabType) => {
    const state = c.status === 'completed' ? 'completed' : 'active';
    return (
      <PrivacyModeProvider>
        <ChatroomTable
          chatrooms={[c]}
          statuses={new Map([[c._id, makeStatus(c._id, state)]])}
          onSelect={onSelect}
          activeTab={tab}
          onNewEphemeralChatroom={onNewEphemeralChatroom}
          emptyMessage={options.emptyMessage ?? 'No chatrooms'}
          focusListingFallback={options.focusListingFallback}
          focusAfterFavoriteToggle={options.focusAfterFavoriteToggle}
        />
      </PrivacyModeProvider>
    );
  };
  const { rerender } = render(tree(chatroom, activeTab));
  return {
    onSelect,
    onNewEphemeralChatroom,
    rerenderTable: (next: ChatroomWithStatus, tab: TabType = 'complete') =>
      rerender(tree(next, tab)),
  };
}

const ELIGIBLE: EphemeralEligibility = {
  eligible: true,
  parentChatroomId: 'chr-1' as EphemeralEligibility['parentChatroomId'],
  targetHostId: 'host-1',
  sourceMachineId: 'machine-1',
  sourceWorkingDir: '/repo',
};

async function openMenu() {
  const user = userEvent.setup();
  const trigger = screen.getByRole('button', { name: 'Chatroom actions' });
  await user.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
  return user;
}

beforeEach(() => {
  childrenByParentId.clear();
  eligibilityRef.current = undefined;
  mockRetryCleanup.mockReset();
  mockRetryCleanup.mockResolvedValue(undefined);
  mockComplete.mockReset();
  mockComplete.mockResolvedValue({ success: true, disabledPromptCount: 0 });
  mockUpdateStatus.mockReset();
  mockUpdateStatus.mockResolvedValue(undefined);
  mockToggleFavorite.mockReset();
  mockToggleFavorite.mockResolvedValue(undefined);
});

describe('ChatroomTable actions', () => {
  it('shows Mark as Complete in the row menu for an active chatroom and no export item', async () => {
    renderTable(makeChatroom());
    await openMenu();

    expect(screen.getByText('Mark as Complete')).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-action-export')).not.toBeInTheDocument();
  });

  it('shows only Mark as Current for a completed row', async () => {
    renderTable(makeChatroom({ status: 'completed', name: 'Done room' }), 'complete');

    const row = screen.getByTestId('chatroom-table-row');
    expect(within(row).getByRole('button', { name: 'Chatroom actions' })).toBeInTheDocument();
    await openMenu();

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Current',
    ]);
    expect(screen.queryByText('Mark as Complete')).toBeNull();
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('shows only Mark as Current for a completed row even when eligibility reads eligible', async () => {
    eligibilityRef.current = ELIGIBLE;
    renderTable(makeChatroom({ status: 'completed', name: 'Done room' }), 'complete');

    expect(screen.getByRole('button', { name: 'Chatroom actions' })).toBeInTheDocument();
    await openMenu();

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Current',
    ]);
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
  });

  it('shows the alert as the row sibling and keeps the row after a failed Mark as Current', async () => {
    mockUpdateStatus.mockRejectedValue(new Error('secret internals'));
    const { onSelect } = renderTable(
      makeChatroom({ status: 'completed', name: 'Done room' }),
      'complete'
    );
    const user = await openMenu();

    await user.click(screen.getByTestId('listing-mark-as-current'));

    const alert = await screen.findByTestId('mark-as-current-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Could not mark this chatroom as current. Try again.');
    expect(alert).not.toHaveTextContent('secret');
    expect(alert).toHaveClass('mx-2', 'my-1');
    const row = screen.getByTestId('chatroom-table-row');
    expect(row.nextElementSibling).toBe(alert);
    expect(row).toBeInTheDocument();
    expect(mockUpdateStatus).toHaveBeenCalledWith({ chatroomId: 'chr-1', status: 'active' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('removes the row after a successful Mark as Current', async () => {
    const { onSelect, rerenderTable } = renderTable(
      makeChatroom({ status: 'completed', name: 'Done room' }),
      'complete'
    );
    const user = await openMenu();

    await user.click(screen.getByTestId('listing-mark-as-current'));

    expect(mockUpdateStatus).toHaveBeenCalledWith({ chatroomId: 'chr-1', status: 'active' });
    expect(onSelect).not.toHaveBeenCalled();
    rerenderTable(makeChatroom({ status: 'active', name: 'Done room' }), 'complete');
    expect(screen.queryByTestId('chatroom-table-row')).toBeNull();
  });

  it('offers New Ephemeral Chatroom in the row menu without selecting the row', async () => {
    eligibilityRef.current = ELIGIBLE;
    const { onSelect, onNewEphemeralChatroom } = renderTable(makeChatroom());
    const user = await openMenu();
    const trigger = screen.getByRole('button', { name: 'Chatroom actions' });
    const row = screen.getByTestId('chatroom-table-row');

    expect(row).toHaveAttribute('data-chatroom-id', 'chr-1');
    await user.click(screen.getByTestId('listing-new-ephemeral-chatroom'));

    expect(onNewEphemeralChatroom).toHaveBeenCalledWith('chr-1', trigger);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('the row menu does not select the row', async () => {
    const { onSelect } = renderTable(makeChatroom());
    const user = await openMenu();

    await user.click(screen.getByText('Mark as Complete'));

    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('ChatroomTable branch', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders the branch under the name, hidden from assistive technology', () => {
    renderTable(makeChatroom({ branch: 'feat/invoices' }));
    const row = screen.getByTestId('chatroom-table-row');

    const branch = within(row).getByTestId('chatroom-table-row-branch');
    expect(branch).toHaveTextContent('feat/invoices');
    expect(branch).toHaveClass('min-w-0', 'flex-1', 'truncate');

    const line = branch.parentElement!;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    const stack = line.parentElement!;
    expect(stack).toHaveClass('flex', 'min-w-0', 'flex-1', 'flex-col');
    expect(stack.firstElementChild).toHaveTextContent('Alpha');
    expect(stack.lastElementChild).toBe(line);
    expect(stack.parentElement).toHaveClass('flex', 'items-center', 'min-w-0');
  });

  it('renders no branch line and no icon for an absent or blank branch', () => {
    renderTable(makeChatroom());
    const row = screen.getByTestId('chatroom-table-row');
    expect(within(row).queryByTestId('chatroom-table-row-branch')).toBeNull();
    expect(row.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('renders no branch line for a blank branch', () => {
    renderTable(makeChatroom({ branch: '   ' }));
    const row = screen.getByTestId('chatroom-table-row');
    expect(within(row).queryByTestId('chatroom-table-row-branch')).toBeNull();
    expect(row.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('masks a sensitive room and keeps the raw branch out of the row HTML', () => {
    renderTable(makeChatroom({ branch: 'feat/invoices', sensitive: true }));
    const row = screen.getByTestId('chatroom-table-row');

    expect(within(row).getByTestId('chatroom-table-row-branch')).toHaveTextContent(MASKED_BRANCH);
    expect(row.innerHTML).not.toContain('feat/invoices');
    expect(row.querySelector('svg.lucide-git-branch')).not.toBeNull();
  });

  it('shows the real branch of a sensitive room when privacy mode is off', () => {
    localStorage.setItem('chatroom:privacy-mode', 'false');
    renderTable(makeChatroom({ branch: 'feat/invoices', sensitive: true }));
    const row = screen.getByTestId('chatroom-table-row');

    expect(within(row).getByTestId('chatroom-table-row-branch')).toHaveTextContent('feat/invoices');
  });

  it('renders detached HEAD for a raw HEAD branch', () => {
    renderTable(makeChatroom({ branch: 'HEAD' }));
    const row = screen.getByTestId('chatroom-table-row');

    expect(within(row).getByTestId('chatroom-table-row-branch')).toHaveTextContent('detached HEAD');
  });

  it('shows the resting label with its previous clause in the table row', () => {
    renderTable(
      makeChatroom({ branch: 'main', rememberedBranch: 'feat/invoices', defaultBranch: 'main' })
    );
    expect(screen.getByTestId('chatroom-table-row-branch')).toHaveTextContent(
      'main (previously: feat/invoices)'
    );
  });

  it('keeps a 90-character branch in one truncate span', () => {
    const long = `feat/${'a'.repeat(85)}`;
    renderTable(makeChatroom({ branch: long }));
    const row = screen.getByTestId('chatroom-table-row');

    const branch = within(row).getByTestId('chatroom-table-row-branch');
    expect(branch).toHaveTextContent(long);
    expect(branch).toHaveClass('truncate');
  });

  it('keeps the row buttons and the status cell responsive classes', () => {
    renderTable(makeChatroom({ branch: 'feat/invoices' }));
    const row = screen.getByTestId('chatroom-table-row');

    expect(within(row).getAllByRole('button')).toHaveLength(2);
    const statusCell = within(row).getByLabelText('Agents are waiting for tasks').parentElement!;
    expect(statusCell).toHaveClass('min-w-0', 'sm:min-w-[120px]');
    expect(screen.getByText('Name').parentElement).toHaveClass('grid-cols-[32px_1fr_auto_40px]');
  });
});

describe('ChatroomTable row accessibility', () => {
  it('exposes only the favorite and actions buttons inside the row', () => {
    renderTable(makeChatroom());
    const row = screen.getByTestId('chatroom-table-row');

    // The favorite toggle and the Chatroom actions trigger. The wrappers that
    // stop cell clicks from selecting the row are not controls.
    expect(within(row).getAllByRole('button')).toHaveLength(2);
  });
});

describe('ChatroomTable tap feedback', () => {
  it('marks the tapped row as opening before the chatroom screen arrives', () => {
    const { onSelect } = renderTable(makeChatroom());
    const row = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;

    expect(row).toHaveAttribute('aria-busy', 'false');

    fireEvent.click(screen.getByText('Alpha'));

    expect(onSelect).toHaveBeenCalledWith('chr-1');
    expect(row).toHaveAttribute('aria-busy', 'true');
    expect(row).toHaveAttribute('data-opening', 'true');
    expect(within(row).getByRole('status')).toBeInTheDocument();
  });

  it('marks the row as opening when the row is activated from the keyboard', () => {
    const { onSelect } = renderTable(makeChatroom());
    const row = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;

    fireEvent.keyDown(row, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledWith('chr-1');
    expect(row).toHaveAttribute('aria-busy', 'true');
  });
});

describe('ChatroomTable empty state and favorite focus', () => {
  it('renders the emptyMessage prop when no row matches the tab', () => {
    renderTable(makeChatroom({ status: 'completed', name: 'Done room' }), 'current', {
      emptyMessage: 'All current chatrooms are in Favorites',
    });

    expect(screen.getByText('All current chatrooms are in Favorites')).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-table-row')).toBeNull();
    expect(screen.queryByText('No chatrooms found in this tab')).toBeNull();
  });

  it('calls focusAfterFavoriteToggle once after a successful star click', async () => {
    const focusAfterFavoriteToggle = vi.fn();
    renderTable(makeChatroom(), 'current', { focusAfterFavoriteToggle });

    fireEvent.click(screen.getByTitle('Add to favorites'));

    await waitFor(() => expect(focusAfterFavoriteToggle).toHaveBeenCalledTimes(1));
    expect(mockToggleFavorite).toHaveBeenCalledWith({ chatroomId: 'chr-1' });
  });

  it('does not call focusAfterFavoriteToggle when the favorite toggle rejects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockToggleFavorite.mockRejectedValue(new Error('nope'));
    const focusAfterFavoriteToggle = vi.fn();
    renderTable(makeChatroom(), 'current', { focusAfterFavoriteToggle });

    fireEvent.click(screen.getByTitle('Add to favorites'));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(focusAfterFavoriteToggle).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

describe('ChatroomTable ephemeral children', () => {
  it('renders the child group under its row inside the bordered container', () => {
    childrenByParentId.set('chr-1', [listedChild('chr_child_a', 'chr-1')]);
    const { onSelect } = renderTable(makeChatroom());

    const group = screen.getByTestId('listing-ephemeral-children');
    const row = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;
    const container = row.parentElement as HTMLElement;

    expect(group).toHaveAttribute('data-parent-chatroom-id', 'chr-1');
    expect(row.nextElementSibling).toBe(group);
    expect(container.className).toContain('border-2');
    expect(screen.getAllByTestId('ephemeral-child-row')).toHaveLength(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('indents the table child group under its row with the sidebar left guide and a bottom divider', () => {
    childrenByParentId.set('chr-1', [listedChild('chr_child_a', 'chr-1')]);
    renderTable(makeChatroom());

    const group = screen.getByTestId('listing-ephemeral-children');
    expect(group).toHaveAttribute('data-surface', 'table');
    expect(group).toHaveClass(
      'border-b',
      'border-chatroom-border',
      'last:border-b-0',
      'ml-4',
      'border-l',
      'lg:ml-[37px]'
    );
    expect(group).not.toHaveClass('lg:hidden');
    expect(group).not.toHaveClass('pl-2');
    expect(group).not.toHaveClass('border-t');
    const row = screen.getByTestId('ephemeral-child-row');
    expect(row).toHaveAttribute('data-density', 'listing');
  });

  it('keeps the table header and column template unchanged with a child group', () => {
    childrenByParentId.set('chr-1', [listedChild('chr_child_a', 'chr-1')]);
    renderTable(makeChatroom());

    const header = screen.getByText('Name').parentElement as HTMLElement;
    expect(header.className).toContain('grid-cols-[32px_1fr_auto_40px]');
  });

  it('renders failed completed cleanup as a band under its parent row with no completed row', () => {
    childrenByParentId.set('chr-1', [
      listedChild('chr_child_failed', 'chr-1', {
        completed: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      }),
    ]);
    renderTable(makeChatroom());

    const group = screen.getByTestId('listing-ephemeral-children');
    expect(group).toHaveAttribute('data-surface', 'table');
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    expect(screen.getByRole('group', { name: 'Failed workspace cleanup' })).toBeInTheDocument();
    expect(screen.getByTestId('ephemeral-cleanup-name')).toHaveTextContent('chr_child_failed copy');
  });

  it('hides completed pending cleanup children and renders no group for completed-only rows', () => {
    childrenByParentId.set('chr-1', [
      listedChild('chr_child_pending', 'chr-1', {
        completed: true,
        cleanupState: 'pending',
      }),
    ]);
    renderTable(makeChatroom());

    expect(screen.queryByTestId('listing-ephemeral-children')).toBeNull();
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
  });

  it('moves focus to the parent table row after an accepted cleanup retry', async () => {
    childrenByParentId.set('chr-1', [
      listedChild('chr_child_failed', 'chr-1', {
        completed: true,
        cleanupState: 'failed',
        deleteError: 'host-offline',
      }),
    ]);
    renderTable(makeChatroom());

    fireEvent.click(
      screen.getByRole('button', { name: 'Retry workspace cleanup for chr_child_failed copy' })
    );

    await waitFor(() => {
      expect(screen.getByText('Alpha').closest('[role="button"]')).toHaveFocus();
    });
    expect(mockRetryCleanup).toHaveBeenCalledWith({ chatroomId: 'chr_child_failed' });
  });

  it('returns focus to the parent table row when the completion dialog closes in a table re-render', async () => {
    childrenByParentId.set('chr-1', [listedChild('chr_child_a', 'chr-1')]);
    const chatroom = makeChatroom();
    let bumpTable = () => {};

    function FocusHarness() {
      const [, setVersion] = useState(0);
      bumpTable = () => setVersion((current) => current + 1);
      return (
        <ChatroomTable
          chatrooms={[chatroom]}
          statuses={new Map([[chatroom._id, makeStatus(chatroom._id, 'active')]])}
          onSelect={vi.fn()}
          activeTab="current"
          onNewEphemeralChatroom={vi.fn()}
          emptyMessage="No current chatrooms"
        />
      );
    }

    render(<FocusHarness />);
    const parentRow = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;
    const group = screen.getByTestId('listing-ephemeral-children');

    fireEvent.click(within(group).getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeInTheDocument();

    // One commit removes the completed child row (unmounting its open dialog)
    // while the table re-renders with fresh props.
    act(() => {
      childrenByParentId.clear();
      bumpTable();
    });

    await waitFor(() => expect(parentRow).toHaveFocus());
    expect(screen.queryByText('Mark this ephemeral chatroom as complete?')).toBeNull();
    expect(parentRow).toBeInTheDocument();
  });
});
