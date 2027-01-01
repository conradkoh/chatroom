import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { isChatroomCompleted } from '../../viewModels/chatroomViewModel';
import { getMainChatroomBranch } from '../ephemeral/ephemeralRowState';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

export type TabType = 'current' | 'complete';
export type ViewMode = 'grid' | 'table';

/**
 * Opens the New Ephemeral Chatroom dialog for one listed chatroom.
 * `trigger` is the "Chatroom actions" button to focus again when the dialog closes.
 */
export type NewEphemeralChatroomHandler = (
  chatroomId: Id<'chatroom_rooms'>,
  trigger: HTMLButtonElement | null
) => void;

/**
 * Filters chatrooms by a search query.
 * Matches against chatroom name, team name, ID, and the branch label the room
 * shows while privacy mode is in the given state (case-insensitive).
 */
export function filterChatrooms(
  chatrooms: ChatroomWithStatus[],
  query: string,
  privacyModeActive: boolean
): ChatroomWithStatus[] {
  const lower = query.toLowerCase().trim();
  if (!lower) return chatrooms;

  return chatrooms.filter((c) =>
    [c.name, c.teamName, c._id, getMainChatroomBranch(c, privacyModeActive)].some((field) =>
      (field ?? '').toLowerCase().includes(lower)
    )
  );
}

/** The Current tab shows chatrooms that are not completed. The Complete tab shows the rest. */
export function isChatroomShownInTab(
  chatroom: Pick<ChatroomWithStatus, 'status'>,
  state: ChatroomStatus['state'] | undefined,
  activeTab: TabType
): boolean {
  const completed = isChatroomCompleted(chatroom, state);
  return activeTab === 'current' ? !completed : completed;
}

export interface FavoriteSplit {
  favorites: ChatroomWithStatus[];
  nonFavorites: ChatroomWithStatus[];
}

/**
 * Splits a filtered listing into the pinned favourites and the rows for the tab lists.
 * The tab lists, the table view and the empty-tab message read `nonFavorites`,
 * so a favourite renders only in the Favorites section of /app.
 */
export function splitFavorites(chatrooms: ChatroomWithStatus[]): FavoriteSplit {
  const favorites: ChatroomWithStatus[] = [];
  const nonFavorites: ChatroomWithStatus[] = [];
  for (const chatroom of chatrooms) {
    if (chatroom.isFavorite) favorites.push(chatroom);
    else nonFavorites.push(chatroom);
  }
  return { favorites, nonFavorites };
}

/**
 * True when the Favorites section holds the rooms the active tab list is missing.
 * Callers pass the favorites that the search query already filtered.
 * A search query counts any favourite, because Favorites is tab-independent.
 * Without a search query, the favourite must belong to the active tab.
 */
export function favoritesExplainEmptyTab(
  favorites: ChatroomWithStatus[],
  statuses: ReadonlyMap<string, ChatroomStatus>,
  activeTab: TabType,
  searchQuery: string
): boolean {
  if (favorites.length === 0) return false;
  if (searchQuery.trim() !== '') return true;
  return favorites.some((c) => isChatroomShownInTab(c, statuses.get(c._id)?.state, activeTab));
}
