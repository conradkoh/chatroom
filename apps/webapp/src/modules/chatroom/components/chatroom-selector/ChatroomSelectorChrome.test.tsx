import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ChatroomSelectorHeader, FavoritesSection } from './ChatroomSelectorChrome';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { ChatroomSelector } from '../ChatroomSelector';

import type { UseConnectedMachinesResult } from '@/hooks/useConnectedMachines';
import type { UserMachine } from '@/modules/chatroom/types/machine';

vi.mock('next/navigation', () => ({
  usePathname: () => '/app',
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('../../hooks/useChatroomListingStatuses', () => ({
  useChatroomListingStatuses: () => ({
    chatrooms: [],
    statuses: new Map(),
    isLoading: false,
    activeEphemeralParentIds: new Set(),
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn(async () => undefined),
  useSessionQuery: () => undefined,
  useSessionId: () => ['session-1', () => {}],
}));

vi.mock('../../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({ ephemeralChildrenByParentId: new Map() }),
}));

vi.mock('../../features/new-chatroom/NewChatroomWizard', () => ({
  NewChatroomWizard: () => null,
}));

vi.mock('@/hooks/useConnectedMachines', () => ({
  useConnectedMachines: (): UseConnectedMachinesResult => {
    const deskMachine: UserMachine = {
      machineId: 'machine-1',
      hostname: 'desk',
      os: 'darwin',
      registeredAt: 1,
    };
    return {
      machines: [deskMachine],
      connectedMachines: [deskMachine],
      connectedMachineIds: new Set<string>(['machine-1']),
      isLoading: false,
    };
  },
}));

describe('ChatroomSelectorHeader', () => {
  it('shows only the + New action, with no import entry point', () => {
    render(<ChatroomSelectorHeader onCreate={vi.fn()} />);

    expect(screen.getByRole('button', { name: '+ New' })).toBeInTheDocument();
    expect(screen.queryByTestId('import-open-header')).toBeNull();
    expect(screen.queryByRole('button', { name: /import/i })).toBeNull();
  });
});

describe('ChatroomSelector empty state', () => {
  it('offers Create New Chatroom only, with no import entry point', () => {
    render(<ChatroomSelector onSelect={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Create New Chatroom' })).toBeInTheDocument();
    expect(screen.queryByTestId('import-open-empty')).toBeNull();
    expect(screen.queryByText('Import from file')).toBeNull();
  });
});

function makeFavorite(status: 'active' | 'completed'): ChatroomWithStatus {
  return {
    _id: 'chr-fav',
    _creationTime: 1,
    status,
    name: 'Favorite room',
    teamName: 'Team',
    isFavorite: true,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
  };
}

describe('FavoritesSection', () => {
  function renderFavorites(
    favorites: ChatroomWithStatus[],
    activeTab: 'current' | 'complete' = 'current'
  ) {
    return render(
      <FavoritesSection
        favorites={favorites}
        activeTab={activeTab}
        onSelect={vi.fn()}
        onNewEphemeralChatroom={vi.fn()}
      />
    );
  }

  it('renders no Favorites heading when the list is empty', () => {
    const { container } = renderFavorites([]);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('heading', { name: 'Favorites' })).toBeNull();
    expect(screen.queryByTestId('favorites-section')).toBeNull();
  });

  it('renders the Favorites heading and its card on the Complete tab', () => {
    renderFavorites([makeFavorite('completed')], 'complete');

    expect(screen.getByTestId('favorites-section')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Favorites' })).toBeInTheDocument();
    expect(screen.getAllByTestId('chatroom-card-cell')).toHaveLength(1);
  });

  it('renders a completed favorite on the Current tab through showInAnyTab', () => {
    renderFavorites([makeFavorite('completed')], 'current');

    const favorites = screen.getByTestId('favorites-section');
    expect(within(favorites).getAllByTestId('chatroom-card-cell')).toHaveLength(1);
    expect(within(favorites).getByRole('heading', { name: 'Favorites' })).toBeInTheDocument();
  });
});
