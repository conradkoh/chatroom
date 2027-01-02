import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomCard } from './ChatroomCard';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { PrivacyModeProvider } from '../../context/PrivacyModeContext';
import { MASKED_BRANCH } from '../ephemeral/ephemeralRowState';

const mocks = vi.hoisted(() => ({
  eligibility: undefined as EphemeralEligibility | undefined,
  updateStatus: vi.fn(async () => undefined),
  toggleFavorite: vi.fn(async () => undefined),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: (ref: { name?: string }) => {
    if (ref?.name === 'chatrooms:updateStatus') return mocks.updateStatus;
    if (ref?.name === 'toggleFavorite') return mocks.toggleFavorite;
    return vi.fn(async () => undefined);
  },
  useSessionQuery: (_ref: unknown, args: unknown) =>
    args === 'skip' ? undefined : mocks.eligibility,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      toggleFavorite: { name: 'toggleFavorite' },
      updateStatus: { name: 'chatrooms:updateStatus' },
      getEphemeralEligibility: { name: 'chatrooms:getEphemeralEligibility' },
    },
  },
}));

const mockStatuses = new Map<string, { state: 'active' | 'completed' }>();

vi.mock('../../hooks/useChatroomStatus', () => ({
  useChatroomStatus: (chatroomId: string) => ({ status: mockStatuses.get(chatroomId) }),
}));

vi.mock('../../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({ ephemeralChildrenByParentId: new Map() }),
}));

vi.mock('../LifecycleConfirmDialog', () => ({
  LifecycleConfirmDialog: () => null,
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

interface CardRenderOptions {
  activeTab?: 'complete' | 'current';
  showInAnyTab?: boolean;
  focusListingFallback?: () => void;
  focusAfterFavoriteToggle?: () => void;
}

function renderCard(chatroom: ChatroomWithStatus, options: CardRenderOptions = {}) {
  const onSelect = vi.fn();
  const onNewEphemeralChatroom = vi.fn();
  const tree = (
    c: ChatroomWithStatus,
    activeTab: 'complete' | 'current',
    props: Omit<CardRenderOptions, 'activeTab'> = options
  ) => (
    <PrivacyModeProvider>
      <ChatroomCard
        chatroom={c}
        onSelect={onSelect}
        activeTab={activeTab}
        showInAnyTab={props.showInAnyTab}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        focusListingFallback={props.focusListingFallback}
        focusAfterFavoriteToggle={props.focusAfterFavoriteToggle}
      />
    </PrivacyModeProvider>
  );
  const { rerender } = render(
    tree(chatroom, options.activeTab ?? (chatroom.status === 'completed' ? 'complete' : 'current'))
  );
  return {
    onSelect,
    onNewEphemeralChatroom,
    rerenderCard: (
      next: ChatroomWithStatus,
      activeTab: 'complete' | 'current' = next.status === 'completed' ? 'complete' : 'current',
      props: Omit<CardRenderOptions, 'activeTab'> = options
    ) => rerender(tree(next, activeTab, props)),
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

describe('ChatroomCard actions', () => {
  beforeEach(() => {
    mockStatuses.clear();
    mocks.eligibility = undefined;
    mocks.updateStatus.mockReset();
    mocks.updateStatus.mockResolvedValue(undefined);
  });

  it('shows Mark as Complete in the actions menu for an active chatroom and no export item', async () => {
    mockStatuses.set('chr-1', { state: 'active' });
    renderCard(makeChatroom());
    await openMenu();

    expect(screen.getByText('Mark as Complete')).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-action-export')).not.toBeInTheDocument();
  });

  it('shows only Mark as Current for a completed chatroom', async () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    renderCard(makeChatroom({ status: 'completed', name: 'Done room' }));

    expect(screen.getByRole('button', { name: 'Chatroom actions' })).toBeInTheDocument();
    await openMenu();

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Current',
    ]);
    expect(screen.queryByText('Mark as Complete')).toBeNull();
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('shows an inline alert below the card and keeps the card after a failed Mark as Current', async () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    mocks.updateStatus.mockRejectedValue(new Error('secret internals'));
    const { onSelect } = renderCard(makeChatroom({ status: 'completed', name: 'Done room' }));
    const user = await openMenu();

    await user.click(screen.getByTestId('listing-mark-as-current'));

    const alert = await screen.findByTestId('mark-as-current-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Could not mark this chatroom as current. Try again.');
    expect(alert).not.toHaveTextContent('secret');
    expect(alert).toHaveClass('mt-2');
    const surface = screen.getByTestId('chatroom-card-surface');
    expect(surface.nextElementSibling).toBe(alert);
    expect(screen.getByTestId('chatroom-card-cell')).toBeInTheDocument();
    expect(mocks.updateStatus).toHaveBeenCalledWith({ chatroomId: 'chr-1', status: 'active' });
    expect(onSelect).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('mark-as-current-error')).toBeNull();
  });

  it('removes the card cell after a successful Mark as Current', async () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    const { onSelect, rerenderCard } = renderCard(
      makeChatroom({ status: 'completed', name: 'Done room' })
    );
    const user = await openMenu();

    await user.click(screen.getByTestId('listing-mark-as-current'));

    expect(mocks.updateStatus).toHaveBeenCalledWith({ chatroomId: 'chr-1', status: 'active' });
    expect(onSelect).not.toHaveBeenCalled();
    mockStatuses.set('chr-1', { state: 'active' });
    rerenderCard(makeChatroom({ status: 'active', name: 'Done room' }), 'complete');
    expect(screen.queryByTestId('chatroom-card-cell')).toBeNull();
  });

  it('opening Complete does not select the card', async () => {
    mockStatuses.set('chr-1', { state: 'active' });
    const { onSelect } = renderCard(makeChatroom());
    const user = await openMenu();

    await user.click(screen.getByText('Mark as Complete'));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers New Ephemeral Chatroom for an eligible card and does not select it', async () => {
    mockStatuses.set('chr-1', { state: 'active' });
    mocks.eligibility = ELIGIBLE;
    const { onSelect, onNewEphemeralChatroom } = renderCard(makeChatroom());
    const user = await openMenu();
    const trigger = screen.getByRole('button', { name: 'Chatroom actions' });

    await user.click(screen.getByTestId('listing-new-ephemeral-chatroom'));

    expect(onNewEphemeralChatroom).toHaveBeenCalledWith('chr-1', trigger);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows only Mark as Current for a completed card even when eligibility reads eligible', async () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    mocks.eligibility = ELIGIBLE;
    renderCard(makeChatroom({ status: 'completed', name: 'Done room' }));

    expect(screen.getByRole('button', { name: 'Chatroom actions' })).toBeInTheDocument();
    await openMenu();

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Current',
    ]);
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
  });
});

describe('ChatroomCard branch', () => {
  beforeEach(() => {
    localStorage.clear();
    mockStatuses.clear();
    mockStatuses.set('chr-1', { state: 'active' });
    mocks.eligibility = undefined;
  });

  it('renders the branch line as the last child of the name column and hides it from assistive technology', () => {
    renderCard(makeChatroom({ branch: 'feat/invoices' }));

    const branch = screen.getByTestId('chatroom-card-branch');
    expect(branch).toHaveTextContent('feat/invoices');
    expect(branch).toHaveClass('min-w-0', 'flex-1', 'truncate');

    const line = branch.parentElement!;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    const nameColumn = line.parentElement!;
    expect(nameColumn).toHaveClass('flex', 'min-w-0', 'flex-1', 'flex-col');
    expect(nameColumn.firstElementChild).toHaveTextContent('Alpha');
    expect(nameColumn.lastElementChild).toBe(line);
  });

  it('renders no branch line and no icon for an absent or blank branch', () => {
    renderCard(makeChatroom());
    expect(screen.queryByTestId('chatroom-card-branch')).toBeNull();
    expect(document.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('renders no branch line for a blank branch', () => {
    renderCard(makeChatroom({ branch: '   ' }));
    expect(screen.queryByTestId('chatroom-card-branch')).toBeNull();
    expect(document.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('masks a sensitive room and keeps the raw branch out of the DOM', () => {
    renderCard(makeChatroom({ branch: 'feat/invoices', sensitive: true }));

    expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(MASKED_BRANCH);
    expect(screen.getByTestId('chatroom-card-surface').innerHTML).not.toContain('feat/invoices');
    expect(document.querySelector('svg.lucide-git-branch')).not.toBeNull();
  });

  it('shows the real branch of a sensitive room when privacy mode is off', () => {
    localStorage.setItem('chatroom:privacy-mode', 'false');
    renderCard(makeChatroom({ branch: 'feat/invoices', sensitive: true }));

    expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent('feat/invoices');
  });

  it('renders detached HEAD for a raw HEAD branch', () => {
    renderCard(makeChatroom({ branch: 'HEAD' }));

    expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent('detached HEAD');
  });

  it('shows the resting label with its previous clause on one truncate span', () => {
    renderCard(
      makeChatroom({ branch: 'main', rememberedBranch: 'feat/invoices', defaultBranch: 'main' })
    );
    const label = screen.getByTestId('chatroom-card-branch');
    expect(label).toHaveTextContent('main (previously: feat/invoices)');
    expect(label).toHaveClass('min-w-0', 'flex-1', 'truncate');
  });

  it('keeps a 90-character branch in one truncate span', () => {
    const long = `feat/${'a'.repeat(85)}`;
    renderCard(makeChatroom({ branch: long }));

    const branch = screen.getByTestId('chatroom-card-branch');
    expect(branch).toHaveTextContent(long);
    expect(branch).toHaveClass('truncate');
  });

  it('keeps the card accessible name free of the branch and selects on branch click', () => {
    const { onSelect } = renderCard(makeChatroom({ branch: 'feat/invoices' }));

    expect(screen.queryByRole('button', { name: /invoices/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Alpha/ })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('chatroom-card-branch'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('ChatroomCard tap feedback', () => {
  beforeEach(() => {
    mockStatuses.clear();
  });

  it('marks the tapped card as opening before the chatroom screen arrives', () => {
    mockStatuses.set('chr-1', { state: 'active' });
    const { onSelect } = renderCard(makeChatroom());
    const card = screen.getByText('Alpha').closest('[role="button"]') as HTMLElement;

    expect(card).toHaveAttribute('aria-busy', 'false');

    fireEvent.click(card);

    expect(onSelect).toHaveBeenCalledWith('chr-1');
    expect(card).toHaveAttribute('aria-busy', 'true');
    expect(card).toHaveAttribute('data-opening', 'true');
    expect(within(card).getByRole('status')).toBeInTheDocument();
  });
});

describe('ChatroomCard favorites', () => {
  beforeEach(() => {
    mockStatuses.clear();
    mockStatuses.set('chr-1', { state: 'active' });
    mocks.toggleFavorite.mockReset();
    mocks.toggleFavorite.mockResolvedValue(undefined);
  });

  it('shows a completed card on the Current tab when showInAnyTab is set', async () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    renderCard(makeChatroom({ status: 'completed', name: 'Done room' }), {
      activeTab: 'current',
      showInAnyTab: true,
    });

    expect(screen.getByTestId('chatroom-card-cell')).toBeInTheDocument();
    await openMenu();

    expect(screen.getByText('Mark as Current')).toBeInTheDocument();
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
  });

  it('moves focus through focusAfterFavoriteToggle after a successful star click', async () => {
    const focusAfterFavoriteToggle = vi.fn();
    renderCard(makeChatroom(), { focusAfterFavoriteToggle });

    fireEvent.click(screen.getByTitle('Add to favorites'));

    await waitFor(() => expect(focusAfterFavoriteToggle).toHaveBeenCalledTimes(1));
    expect(mocks.toggleFavorite).toHaveBeenCalledWith({ chatroomId: 'chr-1' });
  });

  it('does not call focusAfterFavoriteToggle when the favorite toggle rejects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.toggleFavorite.mockRejectedValue(new Error('nope'));
    const focusAfterFavoriteToggle = vi.fn();
    renderCard(makeChatroom(), { focusAfterFavoriteToggle });

    fireEvent.click(screen.getByTitle('Add to favorites'));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(focusAfterFavoriteToggle).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
