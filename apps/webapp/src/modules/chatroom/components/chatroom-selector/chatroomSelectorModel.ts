import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { isChatroomCompleted } from '../../viewModels/chatroomViewModel';
import { getMainChatroomSearchBranch } from '../ephemeral/ephemeralRowState';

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
 * Matches against chatroom name, team name, ID, and non-sensitive branch (case-insensitive).
 */
export function filterChatrooms(
  chatrooms: ChatroomWithStatus[],
  query: string
): ChatroomWithStatus[] {
  const lower = query.toLowerCase().trim();
  if (!lower) return chatrooms;

  return chatrooms.filter((c) =>
    [c.name, c.teamName, c._id, getMainChatroomSearchBranch(c)].some((field) =>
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
