import { isChatroomActiveState } from '@workspace/shared/domain/chatroom-activity-status';

import type { ChatroomWithStatus } from '../context/ChatroomListingContext';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

/**
 * Returns the display name for a chatroom, with consistent fallback logic.
 * Priority: chatroom name → team name → generic 'Chatroom'
 */
export function getChatroomDisplayName(
  chatroom: Pick<ChatroomWithStatus, 'name' | 'teamName'>
): string {
  return chatroom.name || chatroom.teamName || 'Chatroom';
}

/**
 * Completed when either the listing or the live status says so. Every chatroom list, the sidebar
 * and the completion check use this rule.
 */
export function isChatroomCompleted(
  chatroom: Pick<ChatroomWithStatus, 'status'>,
  state: ChatroomStatus['state'] | undefined
): boolean {
  return chatroom.status === 'completed' || state === 'completed';
}

/**
 * Active when the chatroom's own projected state is `active` or `attention`, or when it owns a
 * non-completed ephemeral child in one of those states (`activeEphemeralParentIds`). The sidebar,
 * the `/app` listing and the Cmd+K switcher use this one rule.
 */
export function isChatroomActiveForListing(
  chatroom: Pick<ChatroomWithStatus, '_id'>,
  statuses: ReadonlyMap<string, ChatroomStatus>,
  activeEphemeralParentIds: ReadonlySet<string>
): boolean {
  return (
    isChatroomActiveState(statuses.get(chatroom._id)?.state) ||
    activeEphemeralParentIds.has(chatroom._id)
  );
}
