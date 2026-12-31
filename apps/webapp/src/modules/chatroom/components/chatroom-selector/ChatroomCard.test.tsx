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
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => vi.fn(),
  useSessionQuery: (_ref: unknown, args: unknown) =>
    args === 'skip' ? undefined : mocks.eligibility,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      toggleFavorite: { name: 'toggleFavorite' },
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

function renderCard(chatroom: ChatroomWithStatus) {
  const onSelect = vi.fn();
  const onNewEphemeralChatroom = vi.fn();
  render(
    <PrivacyModeProvider>
      <ChatroomCard
        chatroom={chatroom}
        onSelect={onSelect}
        activeTab={chatroom.status === 'completed' ? 'complete' : 'current'}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
      />
    </PrivacyModeProvider>
  );
  return { onSelect, onNewEphemeralChatroom };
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
  });

  it('shows Mark as Complete in the actions menu for an active chatroom and no export item', async () => {
    mockStatuses.set('chr-1', { state: 'active' });
    renderCard(makeChatroom());
    await openMenu();

    expect(screen.getByText('Mark as Complete')).toBeInTheDocument();
    expect(screen.queryByTestId('chatroom-action-export')).not.toBeInTheDocument();
  });

  it('renders no actions trigger for a completed chatroom', () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    renderCard(makeChatroom({ status: 'completed', name: 'Done room' }));

    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).not.toBeInTheDocument();
  });

  it('opening Archive does not select the card', async () => {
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

  it('renders no actions trigger for a completed card even when eligibility reads eligible', () => {
    mockStatuses.set('chr-1', { state: 'completed' });
    mocks.eligibility = ELIGIBLE;
    renderCard(makeChatroom({ status: 'completed', name: 'Done room' }));

    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).not.toBeInTheDocument();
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
