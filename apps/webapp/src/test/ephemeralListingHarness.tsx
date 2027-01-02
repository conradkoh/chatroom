// fallow-ignore-file unused-file
/**
 * Shared Convex boundary harness for the ephemeral chatroom listing regression tests.
 *
 * The tests replace only the Convex client, the external dependency. Every
 * listing component, hook and context runs as it does in the app. A small store
 * re-renders query subscribers when a mutation finishes, like a Convex
 * subscription push.
 */
import type { ListedEphemeralChild } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-child';
import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import {
  deriveChatroomState,
  isChatroomStopAvailable,
} from '@workspace/shared/domain/chatroom-activity-status';
import React, { useSyncExternalStore } from 'react';
import { vi } from 'vitest';

import type { ChatroomRemoteAgentStatus, ChatroomStatus } from '@/domain/entities/chatroom-status';

export const PARENT_ID = 'chr_parent';
export const CHILD_ID = 'chr_child';
/** An idle second room, so every fixture renders a recency section below Active. */
const OTHER_ID = 'chr_other';

// ── Subscription store ───────────────────────────────────────────────────────

const listeners = new Set<() => void>();
let version = 0;

const store = {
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
};

// ── Fixtures ─────────────────────────────────────────────────────────────────

export function makeStatus(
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

function mainRow(
  id: string,
  name: string,
  overrides: {
    teamName?: string;
    branch?: string;
    rememberedBranch?: string;
    defaultBranch?: string;
    sensitive?: boolean;
  } = {}
) {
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
    sensitive: false,
    ...overrides,
  };
}

/** The field values a test may override on a child row; the child view owns each type. */
type ChildRowOverrides = Partial<
  Pick<
    ListedEphemeralChild,
    | 'branch'
    | 'rememberedBranch'
    | 'defaultBranch'
    | 'sensitive'
    | 'effectiveSensitive'
    | 'phase'
    | 'missingParent'
    | 'parentChatroomId'
  >
>;

export function childRow(
  chatroomId: string,
  parentChatroomId: string,
  name: string,
  overrides: ChildRowOverrides = {}
) {
  return {
    chatroomId,
    parentChatroomId,
    type: 'ephemeral' as const,
    name,
    phase: 'ready' as const,
    completed: false,
    /** @deprecated Use `completed`. */
    archived: false,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 1,
    ...overrides,
  };
}

type MainRow = ReturnType<typeof mainRow>;
type ChildRow = ReturnType<typeof childRow>;

interface ListingState {
  mainChatrooms: MainRow[];
  ownedChildren: ChildRow[];
  childrenByParent: Map<string, ChildRow[]>;
  statuses: Map<string, ChatroomStatus>;
  favoriteIds: string[];
  unreadStatus: { chatroomId: string; hasUnread: boolean; hasUnreadHandoff: boolean }[];
  /** While true, every sensitive-mark write rejects like a Convex failure. */
  failSensitive: boolean;
}

export const listingState: ListingState = {
  mainChatrooms: [],
  ownedChildren: [],
  childrenByParent: new Map(),
  statuses: new Map(),
  favoriteIds: [],
  unreadStatus: [],
  failSensitive: false,
};

export function resetListingState() {
  listingState.mainChatrooms = [];
  listingState.ownedChildren = [];
  listingState.childrenByParent.clear();
  listingState.statuses.clear();
  listingState.favoriteIds = [];
  listingState.unreadStatus = [];
  listingState.failSensitive = false;
}

/** Two main rooms: the offline parent and an idle room that fills the Last Day section. */
export function seedOfflineParentAndIdleRoom() {
  listingState.mainChatrooms = [mainRow(PARENT_ID, 'Parent room'), mainRow(OTHER_ID, 'Other room')];
  listingState.statuses.set(PARENT_ID, makeStatus(PARENT_ID, 'idle', 'none'));
  listingState.statuses.set(OTHER_ID, makeStatus(OTHER_ID, 'idle', 'none'));
}

/**
 * One offline main chatroom with one online (`working`) ready ephemeral child.
 * The main chatroom is offline, so only the child gives the group activity.
 */
export function seedOfflineParentWithOnlineChild(
  overrides: {
    activityStatus?: ChatroomActivityStatus;
    remoteAgentStatus?: ChatroomRemoteAgentStatus;
    completed?: boolean;
  } = {}
) {
  const completed = overrides.completed ?? false;
  const child = {
    ...childRow(CHILD_ID, PARENT_ID, 'Child room'),
    completed,
    archived: completed,
  };
  seedOfflineParentAndIdleRoom();
  listingState.ownedChildren = [child];
  listingState.childrenByParent.set(PARENT_ID, [child]);
  listingState.statuses.set(
    CHILD_ID,
    makeStatus(
      CHILD_ID,
      overrides.activityStatus ?? 'working',
      overrides.remoteAgentStatus ?? 'running'
    )
  );
}

/** Mark the child completed and push the update to every query subscriber. */
function completeChild(chatroomId: string) {
  const complete = (child: ChildRow) =>
    child.chatroomId === chatroomId ? { ...child, completed: true, archived: true } : child;
  listingState.ownedChildren = listingState.ownedChildren.map(complete);
  for (const [parentId, children] of listingState.childrenByParent) {
    listingState.childrenByParent.set(parentId, children.map(complete));
  }
  store.emit();
}

function mapChild(chatroomId: string, update: (child: ChildRow) => ChildRow) {
  const apply = (child: ChildRow) => (child.chatroomId === chatroomId ? update(child) : child);
  listingState.ownedChildren = listingState.ownedChildren.map(apply);
  for (const [parentId, children] of listingState.childrenByParent) {
    listingState.childrenByParent.set(parentId, children.map(apply));
  }
}

function updateMainSensitivity(chatroomId: string, sensitive: boolean) {
  listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
    room._id === chatroomId ? { ...room, sensitive } : room
  );
  const update = (child: ChildRow) =>
    child.parentChatroomId === chatroomId
      ? { ...child, effectiveSensitive: child.sensitive || sensitive }
      : child;
  listingState.ownedChildren = listingState.ownedChildren.map(update);
  for (const [parentId, children] of listingState.childrenByParent) {
    listingState.childrenByParent.set(parentId, children.map(update));
  }
  store.emit();
}

function updateChildSensitivity(chatroomId: string, sensitive: boolean) {
  const child = listingState.ownedChildren.find((row) => row.chatroomId === chatroomId);
  if (!child) return;
  const parentSensitive =
    listingState.mainChatrooms.find((room) => room._id === child.parentChatroomId)?.sensitive ===
    true;
  mapChild(chatroomId, (row) => ({
    ...row,
    sensitive,
    effectiveSensitive: sensitive || parentSensitive,
  }));
  store.emit();
}

/**
 * Mirrors the server rules for `chatrooms.setSensitive`: a main mark sets
 * effectiveSensitive on its children; a child mark sets its own value while
 * keeping the parent inheritance.
 */
function setSensitive(chatroomId: string, sensitive: boolean) {
  if (listingState.failSensitive) {
    return Promise.reject(new Error('sensitive write failed'));
  }
  const isMainRoom = listingState.mainChatrooms.some((room) => room._id === chatroomId);
  if (isMainRoom) updateMainSensitivity(chatroomId, sensitive);
  else updateChildSensitivity(chatroomId, sensitive);
  return Promise.resolve({ sensitive });
}

// ── Convex boundary mocks ────────────────────────────────────────────────────

function useListingQueries(queries: Record<string, { args?: { chatroomId?: string } }>) {
  useSyncExternalStore(store.subscribe, store.version, store.version);
  return Object.fromEntries(
    Object.entries(queries).map(([key, { args }]) => [
      key,
      listingState.statuses.get(args?.chatroomId ?? key),
    ])
  );
}

// fallow-ignore-next-line complexity
function useListingSessionQuery(
  queryRef: { name?: string },
  args?: { chatroomId?: string; parentChatroomId?: string }
) {
  useSyncExternalStore(store.subscribe, store.version, store.version);
  switch (queryRef?.name) {
    case 'chatrooms:listByUser':
      return listingState.mainChatrooms;
    case 'chatrooms:listFavoriteIds':
      return listingState.favoriteIds;
    case 'chatrooms:listUnreadStatus':
      return listingState.unreadStatus;
    case 'chatrooms:listOwnedEphemeralChildren':
      return listingState.ownedChildren;
    case 'chatrooms:listEphemeralChildren':
      return listingState.childrenByParent.get(args?.parentChatroomId ?? '');
    case 'agents:getChatroomStatus':
      return listingState.statuses.get(args?.chatroomId ?? '');
    default:
      return undefined;
  }
}

const LISTING_MUTATIONS: Record<string, (args: never) => Promise<unknown>> = {
  'chatrooms:complete': (args: { chatroomId: string }) => {
    completeChild(args.chatroomId);
    return Promise.resolve({ success: true, disabledPromptCount: 0 });
  },
  'chatrooms:setSensitive': (args: { chatroomId: string; sensitive: boolean }) =>
    setSensitive(args.chatroomId, args.sensitive),
};

function noopMutation(): Promise<undefined> {
  return Promise.resolve(undefined);
}

function useListingSessionMutation(mutationRef: { name?: string }) {
  return LISTING_MUTATIONS[mutationRef?.name ?? ''] ?? noopMutation;
}

export const convexReactMock = {
  useQueries: useListingQueries,
  useConvex: () => ({ query: () => Promise.resolve(undefined) }),
};

export const sessionHooksMock = {
  useSessionId: () => ['session-1', () => {}],
  useSessionQuery: useListingSessionQuery,
  useSessionMutation: useListingSessionMutation,
};

export const apiMock = {
  agentModelPresets: {
    listEphemeralCreatePresetOptions: {
      name: 'agentModelPresets:listEphemeralCreatePresetOptions',
    },
  },
  chatrooms: {
    listByUser: { name: 'chatrooms:listByUser' },
    listFavoriteIds: { name: 'chatrooms:listFavoriteIds' },
    listUnreadStatus: { name: 'chatrooms:listUnreadStatus' },
    listOwnedEphemeralChildren: { name: 'chatrooms:listOwnedEphemeralChildren' },
    listEphemeralChildren: { name: 'chatrooms:listEphemeralChildren' },
    toggleFavorite: { name: 'chatrooms:toggleFavorite' },
    markAsRead: { name: 'chatrooms:markAsRead' },
    markAsUnread: { name: 'chatrooms:markAsUnread' },
    setSensitive: { name: 'chatrooms:setSensitive' },
    complete: { name: 'chatrooms:complete' },
    getLifecycleImpacts: { name: 'chatrooms:getLifecycleImpacts' },
    retryEphemeralChatroom: { name: 'chatrooms:retryEphemeralChatroom' },
    deleteEphemeralChatroom: { name: 'chatrooms:deleteEphemeralChatroom' },
    retryEphemeralCompletionCleanup: { name: 'chatrooms:retryEphemeralCompletionCleanup' },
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
  workspaceFiles: {
    generateWorkspaceFileUploadUrl: { name: 'workspaceFiles:generateWorkspaceFileUploadUrl' },
    requestFileWrite: { name: 'workspaceFiles:requestFileWrite' },
    discardUnattachedWorkspaceUpload: { name: 'workspaceFiles:discardUnattachedWorkspaceUpload' },
  },
  machines: {
    sendCommand: { name: 'machines:sendCommand' },
    getMachineCapabilities: { name: 'machines:getMachineCapabilities' },
  },
  machineConfigFavorites: {
    getMachineConfigFavorites: { name: 'machineConfigFavorites:getMachineConfigFavorites' },
  },
};

export const nextNavigationMock = {
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/app',
  useSearchParams: () => ({ get: () => null }),
};

export function LinkMock({
  href,
  children,
  ...rest
}: { href: string; children: React.ReactNode } & Record<string, unknown>) {
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  );
}

/** The listing no longer gates ephemeral children on the viewport; the mock stays for other surfaces. */
export const useIsDesktopMock = { useIsDesktop: () => false };

export const newChatroomWizardMock = {
  NewChatroomWizard: () => <div data-testid="new-chatroom-wizard" />,
};
