import { render, screen } from '@testing-library/react';
import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import {
  deriveChatroomState,
  isChatroomStopAvailable,
} from '@workspace/shared/domain/chatroom-activity-status';
import type * as ConvexReact from 'convex/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSelector } from './ChatroomSelector';
import { ChatroomSidebar } from './ChatroomSidebar';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';

import type { ChatroomRemoteAgentStatus, ChatroomStatus } from '@/domain/entities/chatroom-status';

// ── Convex boundary ──────────────────────────────────────────────────────────
// The test replaces only the Convex client, the external dependency. Every
// listing component, hook and context runs as it does in the app.

const state = vi.hoisted(() => ({
  mainChatrooms: [] as unknown[],
  ownedChildren: [] as unknown[],
  childrenByParent: new Map<string, unknown[]>(),
  statuses: new Map<string, unknown>(),
  favoriteIds: [] as string[],
  unreadStatus: [] as { chatroomId: string; hasUnread: boolean; hasUnreadHandoff: boolean }[],
}));

vi.mock('convex/react', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexReact>()),
  useQueries: (queries: Record<string, { args?: { chatroomId?: string } }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { args }]) => [
        key,
        state.statuses.get(args?.chatroomId ?? key),
      ])
    ),
  useConvex: () => ({ query: () => Promise.resolve(undefined) }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1', () => {}],
  useSessionQuery: (
    queryRef: { name?: string },
    args?: { chatroomId?: string; parentChatroomId?: string }
  ) => {
    switch (queryRef?.name) {
      case 'chatrooms:listByUser':
        return state.mainChatrooms;
      case 'chatrooms:listFavoriteIds':
        return state.favoriteIds;
      case 'chatrooms:listUnreadStatus':
        return state.unreadStatus;
      case 'chatrooms:listOwnedEphemeralChildren':
        return state.ownedChildren;
      case 'chatrooms:listEphemeralChildren':
        return state.childrenByParent.get(args?.parentChatroomId ?? '');
      case 'agents:getChatroomStatus':
        return state.statuses.get(args?.chatroomId ?? '');
      default:
        return undefined;
    }
  },
  useSessionMutation: () => () => Promise.resolve(undefined),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listByUser: { name: 'chatrooms:listByUser' },
      listFavoriteIds: { name: 'chatrooms:listFavoriteIds' },
      listUnreadStatus: { name: 'chatrooms:listUnreadStatus' },
      listOwnedEphemeralChildren: { name: 'chatrooms:listOwnedEphemeralChildren' },
      listEphemeralChildren: { name: 'chatrooms:listEphemeralChildren' },
      toggleFavorite: { name: 'chatrooms:toggleFavorite' },
      markAsRead: { name: 'chatrooms:markAsRead' },
      markAsUnread: { name: 'chatrooms:markAsUnread' },
      archive: { name: 'chatrooms:archive' },
      getLifecycleImpacts: { name: 'chatrooms:getLifecycleImpacts' },
      retryEphemeralChatroom: { name: 'chatrooms:retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'chatrooms:deleteEphemeralChatroom' },
      retryEphemeralArchiveCleanup: { name: 'chatrooms:retryEphemeralArchiveCleanup' },
      createEphemeralChatroom: { name: 'chatrooms:createEphemeralChatroom' },
      getEphemeralEligibility: { name: 'chatrooms:getEphemeralEligibility' },
    },
    commands: {
      stopAllCommandRunsForChatroom: { name: 'commands:stopAllCommandRunsForChatroom' },
    },
    agents: {
      getChatroomStatus: { name: 'agents:getChatroomStatus' },
      applyTopAgentFavorites: { name: 'agents:applyTopAgentFavorites' },
      requestChatroomAgentOperation: { name: 'agents:requestChatroomAgentOperation' },
      getAgentFavoritePlan: { name: 'agents:getAgentFavoritePlan' },
    },
    workspaces: { listWorkspacesForChatroom: { name: 'workspaces:listWorkspacesForChatroom' } },
    machines: {
      sendCommand: { name: 'machines:sendCommand' },
      getMachineCapabilities: { name: 'machines:getMachineCapabilities' },
    },
    machineConfigFavorites: {
      getMachineConfigFavorites: { name: 'machineConfigFavorites:getMachineConfigFavorites' },
    },
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/app',
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The listing nests ephemeral children below 1024px.
vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => false }));

vi.mock('../features/new-chatroom/NewChatroomWizard', () => ({
  NewChatroomWizard: () => <div data-testid="new-chatroom-wizard" />,
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const PARENT_ID = 'chr_parent';
const CHILD_ID = 'chr_child';
const ARCHIVED_CHILD_ID = 'chr_child_archived';
/** An idle second room, so every fixture renders a recency section below Active. */
const OTHER_ID = 'chr_other';

function makeStatus(
  chatroomId: string,
  activityStatus: ChatroomActivityStatus,
  remoteAgentStatus: ChatroomRemoteAgentStatus
): ChatroomStatus {
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus,
    canStop: remoteAgentStatus === 'running' || isChatroomStopAvailable(activityStatus),
  };
}

function mainRow(id: string, name: string) {
  return {
    _id: id,
    _creationTime: 1_000,
    status: 'active' as const,
    type: 'main' as const,
    name,
    teamId: 'team-1',
    teamName: 'Team',
    teamRoles: [],
    lastActivityAt: Date.now(),
  };
}

function childRow(chatroomId: string, parentChatroomId: string, name: string) {
  return {
    chatroomId,
    parentChatroomId,
    type: 'ephemeral' as const,
    name,
    phase: 'ready' as const,
    archived: false,
    hasUnread: false,
    missingParent: false,
    createdAt: 1,
  };
}

/** Two main rooms: the offline parent and an idle room that fills the Last Day section. */
function seedOfflineParentAndIdleRoom() {
  state.mainChatrooms = [mainRow(PARENT_ID, 'Parent room'), mainRow(OTHER_ID, 'Other room')];
  state.statuses.set(PARENT_ID, makeStatus(PARENT_ID, 'idle', 'none'));
  state.statuses.set(OTHER_ID, makeStatus(OTHER_ID, 'idle', 'none'));
}

/** True when `first` comes before `second` in document order. */
function precedes(first: Node, second: Node): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/**
 * One offline main chatroom with one online (`working`) ready ephemeral child.
 * The main chatroom is offline, so only the child gives the group activity.
 */
function seedOfflineParentWithOnlineChild(
  overrides: {
    activityStatus?: ChatroomActivityStatus;
    remoteAgentStatus?: ChatroomRemoteAgentStatus;
    archived?: boolean;
  } = {}
) {
  const child = {
    ...childRow(CHILD_ID, PARENT_ID, 'Child room'),
    archived: overrides.archived ?? false,
  };
  seedOfflineParentAndIdleRoom();
  state.ownedChildren = [child];
  state.childrenByParent.set(PARENT_ID, [child]);
  state.statuses.set(
    CHILD_ID,
    makeStatus(
      CHILD_ID,
      overrides.activityStatus ?? 'working',
      overrides.remoteAgentStatus ?? 'running'
    )
  );
}

/**
 * An offline parent with an archived online child and a live offline child. The
 * group renders its live child row, but the archived child must not place the
 * parent in Active.
 */
function seedOfflineParentWithArchivedOnlineAndLiveChild() {
  const archivedChild = {
    ...childRow(ARCHIVED_CHILD_ID, PARENT_ID, 'Archived child'),
    archived: true,
  };
  const liveChild = childRow(CHILD_ID, PARENT_ID, 'Child room');
  seedOfflineParentAndIdleRoom();
  state.ownedChildren = [liveChild, archivedChild];
  state.childrenByParent.set(PARENT_ID, [liveChild, archivedChild]);
  state.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'idle', 'none'));
  state.statuses.set(ARCHIVED_CHILD_ID, makeStatus(ARCHIVED_CHILD_ID, 'working', 'running'));
}

beforeEach(() => {
  state.mainChatrooms = [];
  state.ownedChildren = [];
  state.childrenByParent.clear();
  state.statuses.clear();
  state.favoriteIds = [];
  state.unreadStatus = [];
});

describe('ephemeral child activity places the group in the Active section', () => {
  it('shows the child group in the Active section of the chatroom listing sidebar', () => {
    seedOfflineParentWithOnlineChild();

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByText('Active');
    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(screen.getByText('Child room')).toBeInTheDocument();
    // The group sits after the Active header and before the recency section.
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByText('Last Day'))).toBe(true);
  });

  it('shows the child group in the Active section of the /app chatroom listing', () => {
    seedOfflineParentWithOnlineChild();

    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByRole('heading', { name: 'Active' });
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(screen.getByText('Child room')).toBeInTheDocument();
    // The group sits after the Active heading and before the recency heading.
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByRole('heading', { name: 'Last Day' }))).toBe(true);
  });
});

describe('ephemeral child state decides the Active section for the whole group', () => {
  it('places the group in Active when only an attention child is online (sidebar)', () => {
    seedOfflineParentWithOnlineChild({ activityStatus: 'stuck', remoteAgentStatus: 'running' });

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByText('Active');
    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(precedes(activeHeader, group)).toBe(true);
  });

  it('places the group in Active when only an attention child is online (/app)', () => {
    seedOfflineParentWithOnlineChild({ activityStatus: 'stuck', remoteAgentStatus: 'running' });

    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByRole('heading', { name: 'Active' });
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(precedes(activeHeader, group)).toBe(true);
  });

  it('keeps an archived online child out of Active in the sidebar', () => {
    seedOfflineParentWithOnlineChild({ archived: true });

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    expect(screen.getByText('Parent room')).toBeInTheDocument();
    expect(screen.queryByText('Active')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Ephemeral chatrooms' })).toBeNull();
    expect(screen.getByText('Last Day')).toBeInTheDocument();
  });

  it('keeps an archived online child out of Active in the /app listing', () => {
    seedOfflineParentWithOnlineChild({ archived: true });

    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    expect(screen.getByText('Parent room')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active' })).toBeNull();
    expect(screen.queryByTestId('listing-ephemeral-children')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Last Day' })).toBeInTheDocument();
  });
});

/**
 * Control: the same assertions pass on the current code when the parent itself
 * is online. This proves the assertions are satisfiable and the test harness
 * reaches the Active section on both surfaces.
 */
describe('control: an online parent already places the group in the Active section', () => {
  beforeEach(() => {
    seedOfflineParentWithOnlineChild();
    state.statuses.set(PARENT_ID, makeStatus(PARENT_ID, 'working', 'running'));
  });

  it('sidebar', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByText('Active');
    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByText('Last Day'))).toBe(true);
  });

  it('/app listing', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByRole('heading', { name: 'Active' });
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByRole('heading', { name: 'Last Day' }))).toBe(true);
  });
});

describe('an archived online child does not place the parent in Active', () => {
  beforeEach(() => {
    seedOfflineParentWithArchivedOnlineAndLiveChild();
  });

  it('keeps the group in the recency section of the sidebar', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(screen.getByText('Child room')).toBeInTheDocument();
    expect(screen.queryByText('Active')).toBeNull();
    expect(precedes(screen.getByText('Last Day'), group)).toBe(true);
  });

  it('keeps the group in the recency section of the /app listing', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const group = screen.getByTestId('listing-ephemeral-children');
    expect(screen.getByText('Child room')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active' })).toBeNull();
    expect(precedes(screen.getByRole('heading', { name: 'Last Day' }), group)).toBe(true);
  });
});
