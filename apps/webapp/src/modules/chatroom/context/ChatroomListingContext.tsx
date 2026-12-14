'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { ChatroomType } from '@workspace/backend/src/domain/entities/chatroom';
import type { ListedEphemeralChild } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-child';
import type { ChatroomStatus } from '@workspace/shared/domain/chatroom-status';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { ErrorBoundary } from '../components/ErrorBoundary';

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
}

/** @deprecated Use ChatroomListingItem. */
export type ChatroomWithStatus = ChatroomListingItem;

/** The main-room listing. The owned-child read never adds to these fields. */
interface MainListingValue {
  /** Main chatrooms only. */
  chatrooms: ChatroomWithStatus[] | undefined;
  isLoading: boolean;
}

interface ChatroomListingContextValue extends MainListingValue {
  /** Every ephemeral child the caller owns, newest first. */
  ephemeralChildren: ListedEphemeralChild[] | undefined;
  /** The same rows grouped by parent id. */
  ephemeralChildrenByParentId: ReadonlyMap<string, ListedEphemeralChild[]>;
  isEphemeralChildrenLoading: boolean;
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
 * main room.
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

  // Merge listing subscriptions. Chatroom status is intentionally separate so one status change
  // does not rebuild every listing item.
  const chatrooms = useMemo<ChatroomWithStatus[] | undefined>(() => {
    if (baseChatrooms === undefined || favoriteIds === undefined || unreadStatus === undefined) {
      return undefined;
    }

    const favoriteSet = new Set(favoriteIds);
    const unreadMap = new Map(unreadStatus.map((u) => [u.chatroomId, u.hasUnread]));
    const unreadHandoffMap = new Map(
      unreadStatus.map((u) => [u.chatroomId, u.hasUnreadHandoff ?? false])
    );
    return baseChatrooms.map((chatroom) => {
      return {
        ...chatroom,
        isFavorite: favoriteSet.has(chatroom._id),
        hasUnread: unreadMap.get(chatroom._id) ?? false,
        hasUnreadHandoff: unreadHandoffMap.get(chatroom._id) ?? false,
      };
    });
  }, [baseChatrooms, favoriteIds, unreadStatus]);

  return useMemo(
    () => ({
      chatrooms,
      isLoading: chatrooms === undefined,
    }),
    [chatrooms]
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

  const contextValue = useMemo<ChatroomListingContextValue>(
    () => ({
      ...value,
      ephemeralChildren,
      ephemeralChildrenByParentId,
      isEphemeralChildrenLoading: ephemeralChildren === undefined,
    }),
    [value, ephemeralChildren, ephemeralChildrenByParentId]
  );

  return (
    <ChatroomListingContext.Provider value={contextValue}>
      {children}
    </ChatroomListingContext.Provider>
  );
}

/** The degraded drawing when the owned-child read throws: main rooms only. */
function MainOnlyProvider({ value, children }: { value: MainListingValue; children: ReactNode }) {
  const contextValue = useMemo<ChatroomListingContextValue>(
    () => ({
      ...value,
      ephemeralChildren: undefined,
      ephemeralChildrenByParentId: EMPTY_CHILDREN,
      isEphemeralChildrenLoading: true,
    }),
    [value]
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
 */
export function useChatroomListing() {
  const context = useContext(ChatroomListingContext);
  if (!context) {
    throw new Error('useChatroomListing must be used within ChatroomListingProvider');
  }
  return context;
}
