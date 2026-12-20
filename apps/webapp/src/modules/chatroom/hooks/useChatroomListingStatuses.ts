'use client';

import { useMemo } from 'react';

import { useChatroomStatusMap } from './useChatroomStatus';
import { useChatroomListing } from '../context/ChatroomListingContext';
import { isChatroomActiveState } from '../utils/partitionChatroomListing';

/**
 * The chatroom listing from context, joined with each chatroom's live status.
 * `statuses` is keyed by chatroom id. `activeEphemeralParentIds` holds the main
 * chatroom ids with a non-archived ephemeral child in state `active` or
 * `attention`, so both listing surfaces place the same parents in Active.
 */
export function useChatroomListingStatuses() {
  const { chatrooms, isLoading, ephemeralChildrenByParentId } = useChatroomListing();

  // Subscribe the main rooms and every non-archived child in one status map.
  const statusChatroomIds = useMemo(() => {
    const ids = chatrooms?.map((chatroom) => chatroom._id) ?? [];
    for (const children of ephemeralChildrenByParentId.values()) {
      for (const child of children) {
        if (!child.archived) ids.push(child.chatroomId);
      }
    }
    return ids;
  }, [chatrooms, ephemeralChildrenByParentId]);

  const { statuses } = useChatroomStatusMap(statusChatroomIds);

  const activeEphemeralParentIds = useMemo(() => {
    const parentIds = new Set<string>();
    for (const [parentChatroomId, children] of ephemeralChildrenByParentId) {
      const hasActiveChild = children.some(
        (child) => !child.archived && isChatroomActiveState(statuses.get(child.chatroomId)?.state)
      );
      if (hasActiveChild) parentIds.add(parentChatroomId);
    }
    return parentIds;
  }, [ephemeralChildrenByParentId, statuses]);

  return {
    chatrooms,
    isLoading,
    statuses,
    ephemeralChildrenByParentId,
    activeEphemeralParentIds,
  };
}
