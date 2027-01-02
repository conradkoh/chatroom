'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { ChatroomType } from '@workspace/backend/src/domain/entities/chatroom';
import type { ListedEphemeralChild } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-child';
import type { ChatroomStatus } from '@workspace/shared/domain/chatroom-status';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { ErrorBoundary } from '../components/ErrorBoundary';
import { getChatroomDisplayName } from '../viewModels/chatroomViewModel';

export type { ListedEphemeralChild };

// ─── Types ───────────────────────────────────────────────────────────────────

/** Base chatroom data shared by listing surfaces. Status is subscribed per chatroom. */
export interface ChatroomListingItem {
  _id: string;
  _creationTime: number;
  status: ChatroomStatus;
  /**
   * `main` or `ephemeral`. The listing queries return main chatrooms only, so
   * every item today is `main`; an absent value also means `main`.
   */
  type?: ChatroomType;
  name?: string;
  teamId?: string;
  teamName?: string;
  teamRoles?: string[];
  teamEntryPoint?: string;
  lastActivityAt?: number;
  isFavorite: boolean;
  hasUnread: boolean;
  hasUnreadHandoff: boolean;
  /** True when the owner marked this main room sensitive. Absent stored values normalize to false. */
  sensitive: boolean;
  /**
   * Live head branch of this main room's primary workspace. Absent when unknown.
   * Raw `'HEAD'` means detached. Children keep their own `branch`.
   */
  branch?: string;
  /** Remembered last non-resting branch of the primary workspace. Absent until recorded. */
  rememberedBranch?: string;
  /** Resolved repository default branch of the primary workspace. Absent when unknown. */
  defaultBranch?: string;
}

/** @deprecated Use ChatroomListingItem. */
export type ChatroomWithStatus = ChatroomListingItem;

/** Narrow shared shape for notification consumers of main rooms and owned children. */
export interface HandoffNotificationTarget {
  _id: string;
  /** `main` or `ephemeral`; lets the title builder pick the one name rule. */
  type: 'main' | 'ephemeral';
  name?: string;
  teamName?: string;
  hasUnreadHandoff: boolean;
  /** Server time of the last done event. Absent when none. */
  handoffEventAt?: number;
  /** Ephemeral child targets only. Parent row display name; absent when the parent row is missing. */
  parentName?: string;
  /** Ephemeral child targets only. Raw branch of the child's primary workspace; absent when unknown. */
  branch?: string;
  /** Ephemeral child targets only. Remembered last non-resting branch; absent until recorded. */
  rememberedBranch?: string;
  /** Ephemeral child targets only. Repository default branch; absent when unknown. */
  defaultBranch?: string;
  /** Ephemeral child targets only. True when the parent row is missing. */
  missingParent?: boolean;
  /**
   * Ephemeral child targets only. True when the child is effectively sensitive:
   * the child's own mark or its parent main chatroom's mark. The notification
   * title masks it only while privacy mode is on.
   */
  sensitive?: boolean;
}

/** The main-room listing. The owned-child read never adds to these fields. */
interface MainListingValue {
  /** Main chatrooms only. */
  chatrooms: ChatroomWithStatus[] | undefined;
  isLoading: boolean;
  /** Internal join input from listUnreadStatus. */
  unreadHandoffByChatroomId: ReadonlyMap<string, boolean> | undefined;
  /** Internal join input from listUnreadStatus: chatroom id to last done event time. */
  handoffEventAtByChatroomId: ReadonlyMap<string, number> | undefined;
}

interface ChatroomListingContextValue {
  /** Main chatrooms only. */
  chatrooms: ChatroomWithStatus[] | undefined;
  isLoading: boolean;
  /** Every ephemeral child the caller owns, newest first. */
  ephemeralChildren: ListedEphemeralChild[] | undefined;
  /** The same rows grouped by parent id. */
  ephemeralChildrenByParentId: ReadonlyMap<string, ListedEphemeralChild[]>;
  isEphemeralChildrenLoading: boolean;
  /** Combined main + owned-child target list. Undefined while sources load. */
  handoffNotificationTargets: HandoffNotificationTarget[] | undefined;
}

// ─── Context ──────────────────────────────────────────────────────────────────

const ChatroomListingContext = createContext<ChatroomListingContextValue | null>(null);

const EMPTY_CHILDREN: ReadonlyMap<string, ListedEphemeralChild[]> = new Map();

/** One entry per parent id, in the order the rows arrive (newest first). */
function groupByParent(
  children: readonly ListedEphemeralChild[]
): Map<string, ListedEphemeralChild[]> {
  const byParent = new Map<string, ListedEphemeralChild[]>();
  for (const child of children) {
    const group = byParent.get(child.parentChatroomId);
    if (group) group.push(child);
    else byParent.set(child.parentChatroomId, [child]);
  }
  return byParent;
}

function toMainTarget(
  room: ChatroomWithStatus,
  handoffEventAt: number | undefined
): HandoffNotificationTarget {
  return {
    _id: room._id,
    type: 'main',
    hasUnreadHandoff: room.hasUnreadHandoff,
    ...(handoffEventAt === undefined ? {} : { handoffEventAt }),
    ...(room.name === undefined ? {} : { name: room.name }),
    ...(room.teamName === undefined ? {} : { teamName: room.teamName }),
  };
}

function toChildTarget(
  child: ListedEphemeralChild,
  unreadHandoffByChatroomId: ReadonlyMap<string, boolean>,
  handoffEventAtByChatroomId: ReadonlyMap<string, number>,
  parentNameByChatroomId: ReadonlyMap<string, string | undefined>
): HandoffNotificationTarget {
  const parentName = parentNameByChatroomId.get(child.parentChatroomId);
  const handoffEventAt = handoffEventAtByChatroomId.get(child.chatroomId);
  return {
    _id: child.chatroomId,
    type: 'ephemeral',
    hasUnreadHandoff: unreadHandoffByChatroomId.get(child.chatroomId) ?? false,
    ...(handoffEventAt === undefined ? {} : { handoffEventAt }),
    ...(child.name === undefined ? {} : { name: child.name }),
    ...(child.branch === undefined ? {} : { branch: child.branch }),
    ...(child.rememberedBranch === undefined ? {} : { rememberedBranch: child.rememberedBranch }),
    ...(child.defaultBranch === undefined ? {} : { defaultBranch: child.defaultBranch }),
    ...(child.effectiveSensitive ? { sensitive: true } : {}),
    ...(child.missingParent
      ? { missingParent: true }
      : parentName === undefined
        ? {}
        : { parentName }),
  };
}

// ─── Provider ─────────────────────────────────────────────────────────────────

/**
 * Provider that fetches chatroom listing data using four focused subscriptions:
 *
 * 1. `listByUser`                    — base chatroom rows (sorted, lightweight)
 * 2. `listFavoriteIds`               — favorited chatroom IDs
 * 3. `listUnreadStatus`              — per-chatroom unread indicator
 * 4. `listOwnedEphemeralChildren`    — every owned ephemeral child, grouped by parent
 *
 * Status updates are delivered by the chatroom-scoped useChatroomStatus hook.
 * Children stay separate from `chatrooms`, so no consumer treats a child as a
 * main room. `handoffNotificationTargets` is the single combined projection for
 * notification consumers.
 */
export function ChatroomListingProvider({ children }: { children: ReactNode }) {
  const value = useMainListingValue();
  const pathname = usePathname();

  // A failed owned-child read must not blank the main listing. The fallback
  // keeps the main rooms and leaves every child surface in its loading drawing;
  // the next navigation retries.
  return (
    <ErrorBoundary
      resetKey={pathname}
      fallback={<MainOnlyProvider value={value}>{children}</MainOnlyProvider>}
    >
      <ListingWithChildren value={value}>{children}</ListingWithChildren>
    </ErrorBoundary>
  );
}

function useMainListingValue(): MainListingValue {
  // 1. Base chatroom data — lightweight, invalidated only by chatroom changes
  const baseChatrooms = useSessionQuery(api.chatrooms.listByUser);

  // 2. Favorites — re-fires only when favorites change
  const favoriteIds = useSessionQuery(api.chatrooms.listFavoriteIds);

  // 3. Unread status — re-fires when messages or read cursors change
  const unreadStatus = useSessionQuery(api.chatrooms.listUnreadStatus);

  // Compute the unread handoff map once and reuse it for main rows and child targets.
  const unreadHandoffByChatroomId = useMemo<Map<string, boolean> | undefined>(() => {
    if (unreadStatus === undefined) return undefined;
    return new Map(unreadStatus.map((u) => [u.chatroomId, u.hasUnreadHandoff ?? false]));
  }, [unreadStatus]);

  // Last done event time per chatroom, for the notification targets.
  const handoffEventAtByChatroomId = useMemo<Map<string, number> | undefined>(() => {
    if (unreadStatus === undefined) return undefined;
    const byId = new Map<string, number>();
    for (const row of unreadStatus) {
      if (row.handoffEventAt !== undefined) byId.set(row.chatroomId, row.handoffEventAt);
    }
    return byId;
  }, [unreadStatus]);

  // Merge listing subscriptions. Chatroom status is intentionally separate so one status change
  // does not rebuild every listing item.
  const chatrooms = useMemo<ChatroomWithStatus[] | undefined>(() => {
    if (
      baseChatrooms === undefined ||
      favoriteIds === undefined ||
      unreadStatus === undefined ||
      unreadHandoffByChatroomId === undefined
    ) {
      return undefined;
    }

    const favoriteSet = new Set(favoriteIds);
    const unreadMap = new Map(unreadStatus.map((u) => [u.chatroomId, u.hasUnread]));
    return baseChatrooms.map((chatroom) => {
      return {
        ...chatroom,
        isFavorite: favoriteSet.has(chatroom._id),
        hasUnread: unreadMap.get(chatroom._id) ?? false,
        hasUnreadHandoff: unreadHandoffByChatroomId.get(chatroom._id) ?? false,
        sensitive: chatroom.sensitive === true,
      };
    });
  }, [baseChatrooms, favoriteIds, unreadStatus, unreadHandoffByChatroomId]);

  return useMemo(
    () => ({
      chatrooms,
      isLoading: chatrooms === undefined,
      unreadHandoffByChatroomId,
      handoffEventAtByChatroomId,
    }),
    [chatrooms, unreadHandoffByChatroomId, handoffEventAtByChatroomId]
  );
}

/** The main listing plus the owned ephemeral children grouped by parent. */
function ListingWithChildren({
  value,
  children,
}: {
  value: MainListingValue;
  children: ReactNode;
}) {
  // 4. Ephemeral children — one read for both the /app listing and Cmd K
  const ephemeralChildren = useSessionQuery(api.chatrooms.listOwnedEphemeralChildren);

  const ephemeralChildrenByParentId = useMemo(
    () => groupByParent(ephemeralChildren ?? []),
    [ephemeralChildren]
  );

  // The parent part reads the parent row display name, matching the parent row beside it.
  const parentNameByChatroomId = useMemo(() => {
    const byId = new Map<string, string | undefined>();
    for (const room of value.chatrooms ?? []) byId.set(room._id, getChatroomDisplayName(room));
    return byId;
  }, [value.chatrooms]);

  const handoffNotificationTargets = useMemo<HandoffNotificationTarget[] | undefined>(() => {
    if (
      value.chatrooms === undefined ||
      value.unreadHandoffByChatroomId === undefined ||
      value.handoffEventAtByChatroomId === undefined ||
      ephemeralChildren === undefined
    ) {
      return undefined;
    }
    const unreadHandoff = value.unreadHandoffByChatroomId;
    const handoffEventAtByChatroomId = value.handoffEventAtByChatroomId;
    return [
      ...value.chatrooms.map((room) =>
        toMainTarget(room, handoffEventAtByChatroomId.get(room._id))
      ),
      ...ephemeralChildren.map((child) =>
        toChildTarget(child, unreadHandoff, handoffEventAtByChatroomId, parentNameByChatroomId)
      ),
    ];
  }, [
    value.chatrooms,
    value.unreadHandoffByChatroomId,
    value.handoffEventAtByChatroomId,
    ephemeralChildren,
    parentNameByChatroomId,
  ]);

  const contextValue = useMemo<ChatroomListingContextValue>(
    () => ({
      chatrooms: value.chatrooms,
      isLoading: value.isLoading,
      ephemeralChildren,
      ephemeralChildrenByParentId,
      isEphemeralChildrenLoading: ephemeralChildren === undefined,
      handoffNotificationTargets,
    }),
    [
      value.chatrooms,
      value.isLoading,
      ephemeralChildren,
      ephemeralChildrenByParentId,
      handoffNotificationTargets,
    ]
  );

  return (
    <ChatroomListingContext.Provider value={contextValue}>
      {children}
    </ChatroomListingContext.Provider>
  );
}

/** The degraded drawing when the owned-child read throws: main rooms only. */
function MainOnlyProvider({ value, children }: { value: MainListingValue; children: ReactNode }) {
  const handoffNotificationTargets = useMemo(
    () =>
      value.chatrooms?.map((room) =>
        toMainTarget(room, value.handoffEventAtByChatroomId?.get(room._id))
      ),
    [value.chatrooms, value.handoffEventAtByChatroomId]
  );

  const contextValue = useMemo<ChatroomListingContextValue>(
    () => ({
      chatrooms: value.chatrooms,
      isLoading: value.isLoading,
      ephemeralChildren: undefined,
      ephemeralChildrenByParentId: EMPTY_CHILDREN,
      isEphemeralChildrenLoading: true,
      handoffNotificationTargets,
    }),
    [value.chatrooms, value.isLoading, handoffNotificationTargets]
  );

  return (
    <ChatroomListingContext.Provider value={contextValue}>
      {children}
    </ChatroomListingContext.Provider>
  );
}

// ─── Hook ──────────────────────────────────────────────────────────────────────

/**
 * Hook to access chatroom listing data.
 * Must be used within a ChatroomListingProvider.
 *
 * Returns:
 * - chatrooms: Array of main chatrooms with base, favorite, unread, and handoff data
 * - ephemeralChildren: Every ephemeral child the caller owns, newest first
 * - ephemeralChildrenByParentId: The same rows grouped by parent id
 * - isLoading: True while any main-listing subscription is still loading
 * - isEphemeralChildrenLoading: True while the owned-child read has no result
 * - handoffNotificationTargets: Combined main + owned-child target list, or undefined while sources load
 */
export function useChatroomListing() {
  const context = useContext(ChatroomListingContext);
  if (!context) {
    throw new Error('useChatroomListing must be used within ChatroomListingProvider');
  }
  return context;
}
