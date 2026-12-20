import { isChatroomActiveState } from '@workspace/shared/domain/chatroom-activity-status';

import type { ListedEphemeralChild } from '../context/ChatroomListingContext';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

/**
 * The main chatroom ids that join the Active section because of an ephemeral
 * child: at least one non-archived child has state `active` or `attention`.
 * The chatroom sidebar and the `/app` listing both read this one set, so the
 * two surfaces cannot disagree.
 */
export function deriveActiveEphemeralParentIds(
  ephemeralChildrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]>,
  statuses: ReadonlyMap<string, ChatroomStatus>
): ReadonlySet<string> {
  const parentIds = new Set<string>();
  for (const [parentChatroomId, children] of ephemeralChildrenByParentId) {
    const hasActiveChild = children.some(
      (child) => !child.archived && isChatroomActiveState(statuses.get(child.chatroomId)?.state)
    );
    if (hasActiveChild) parentIds.add(parentChatroomId);
  }
  return parentIds;
}
