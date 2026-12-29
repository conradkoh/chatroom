import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomCard } from './ChatroomCard';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';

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
    <ChatroomCard
      chatroom={chatroom}
      onSelect={onSelect}
      activeTab={chatroom.status === 'completed' ? 'complete' : 'current'}
      onNewEphemeralChatroom={onNewEphemeralChatroom}
    />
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

  it('shows Archive Chat in the actions menu for an active chatroom and no export item', async () => {
    mockStatuses.set('chr-1', { state: 'active' });
    renderCard(makeChatroom());
    await openMenu();

    expect(screen.getByText('Archive Chat')).toBeInTheDocument();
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

    await user.click(screen.getByText('Archive Chat'));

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
