import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import {
  deriveChatroomState,
  isChatroomStopAvailable,
} from '@workspace/shared/domain/chatroom-activity-status';
import type * as ConvexReact from 'convex/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSidebar } from './ChatroomSidebar';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';

import type { ChatroomRemoteAgentStatus, ChatroomStatus } from '@/domain/entities/chatroom-status';

// ── Convex boundary ──────────────────────────────────────────────────────────
// The test replaces only the Convex client, the external dependency. Every
// listing component, hook and context runs as it does in the app. A small store
// re-renders query subscribers when the archive mutation finishes, like a
// Convex subscription push.

const { store } = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    store: {
      version: () => version,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      emit: () => {
        version += 1;
        for (const listener of listeners) listener();
      },
    },
  };
});

const state = vi.hoisted(() => ({
  mainChatrooms: [] as unknown[],
  ownedChildren: [] as unknown[],
  childrenByParent: new Map<string, unknown[]>(),
  statuses: new Map<string, unknown>(),
  favoriteIds: [] as string[],
  unreadStatus: [] as { chatroomId: string; hasUnread: boolean; hasUnreadHandoff: boolean }[],
}));

vi.mock('convex/react', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react');
  return {
    ...(await importOriginal<typeof ConvexReact>()),
    useQueries: (queries: Record<string, { args?: { chatroomId?: string } }>) => {
      useSyncExternalStore(store.subscribe, store.version, store.version);
      return Object.fromEntries(
        Object.entries(queries).map(([key, { args }]) => [
          key,
          state.statuses.get(args?.chatroomId ?? key),
        ])
      );
    },
    useConvex: () => ({ query: () => Promise.resolve(undefined) }),
  };
});

vi.mock('convex-helpers/react/sessions', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useSessionId: () => ['session-1', () => {}],
    useSessionQuery: (
      queryRef: { name?: string },
      args?: { chatroomId?: string; parentChatroomId?: string }
    ) => {
      useSyncExternalStore(store.subscribe, store.version, store.version);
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
    useSessionMutation: (mutationRef: { name?: string }) => {
      if (mutationRef?.name === 'chatrooms:archive') {
        return (args: { chatroomId: string }) => {
          archiveChild(args.chatroomId);
          return Promise.resolve({ success: true, disabledPromptCount: 0 });
        };
      }
      return () => Promise.resolve(undefined);
    },
  };
});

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

/** Mark the child archived and push the update to every query subscriber. */
function archiveChild(chatroomId: string) {
  const archive = (child: unknown) => {
    const row = child as { chatroomId?: string };
    return child && row.chatroomId === chatroomId ? { ...row, archived: true } : child;
  };
  state.ownedChildren = state.ownedChildren.map(archive);
  for (const [parentId, children] of state.childrenByParent) {
    state.childrenByParent.set(parentId, children.map(archive));
  }
  store.emit();
}

/**
 * One offline main chatroom with one online (`working`) ready ephemeral child.
 * The archived child removes the parent's Active membership, so the parent row
 * moves from the Active section to a recency section.
 */
function seedOfflineParentWithOnlineChild() {
  const child = childRow(CHILD_ID, PARENT_ID, 'Child room');
  state.mainChatrooms = [mainRow(PARENT_ID, 'Parent room'), mainRow(OTHER_ID, 'Other room')];
  state.statuses.set(PARENT_ID, makeStatus(PARENT_ID, 'idle', 'none'));
  state.statuses.set(OTHER_ID, makeStatus(OTHER_ID, 'idle', 'none'));
  state.ownedChildren = [child];
  state.childrenByParent.set(PARENT_ID, [child]);
  state.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'working', 'running'));
}

function parentRowTrigger(): HTMLElement {
  const trigger = screen.getByText('Parent room').closest('[role="button"]');
  if (!trigger) throw new Error('Parent row trigger is not rendered');
  return trigger as HTMLElement;
}

beforeEach(() => {
  state.mainChatrooms = [];
  state.ownedChildren = [];
  state.childrenByParent.clear();
  state.statuses.clear();
  state.favoriteIds = [];
  state.unreadStatus = [];
});

describe('ephemeral child archive restores focus to the parent sidebar row', () => {
  it('keeps focus on the parent row when the archive moves it to a recency section', async () => {
    seedOfflineParentWithOnlineChild();

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    // The parent starts in the Active section because its ready child is online.
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Last Day')).toBeInTheDocument();
    expect(parentRowTrigger()).toBeInTheDocument();

    const childRow = screen.getByTestId('ephemeral-child-row');
    fireEvent.contextMenu(within(childRow).getByText('Child room'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive Chat' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

    await waitFor(() => {
      expect(screen.queryByText('Active')).toBeNull();
    });
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    await waitFor(() => {
      expect(parentRowTrigger()).toHaveFocus();
    });
  });
});
