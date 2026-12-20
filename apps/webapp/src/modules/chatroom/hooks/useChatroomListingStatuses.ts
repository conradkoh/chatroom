'use client';

import { useMemo } from 'react';

import { useChatroomStatusMap } from './useChatroomStatus';
import {
  useChatroomListing,
  type ChatroomWithStatus,
  type ListedEphemeralChild,
} from '../context/ChatroomListingContext';
import { deriveActiveEphemeralParentIds } from '../utils/deriveActiveEphemeralParentIds';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

export interface UseChatroomListingStatusesResult {
  /** Main chatrooms only. */
  chatrooms: ChatroomWithStatus[] | undefined;
  isLoading: boolean;
  /** Statuses for the main chatrooms and for every non-archived ephemeral child. */
  statuses: ReadonlyMap<string, ChatroomStatus>;
  /** Owned ephemeral children grouped by parent id. */
  ephemeralChildrenByParentId: ReadonlyMap<string, ListedEphemeralChild[]>;
  /**
   * Main chatroom ids with a non-archived ephemeral child in state `active` or
   * `attention`. Both listing surfaces pass it to `partitionChatroomListing`.
   */
  activeEphemeralParentIds: ReadonlySet<string>;
}

/**
 * The chatroom listing from context, joined with each chatroom's live status.
 * Callers that need both the list and its statuses use this instead of wiring
 * the two subscriptions themselves.
 */
export function useChatroomListingStatuses(): UseChatroomListingStatusesResult {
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

  const activeEphemeralParentIds = useMemo(
    () => deriveActiveEphemeralParentIds(ephemeralChildrenByParentId, statuses),
    [ephemeralChildrenByParentId, statuses]
  );

  return {
    chatrooms,
    isLoading,
    statuses,
    ephemeralChildrenByParentId,
    activeEphemeralParentIds,
  };
}
