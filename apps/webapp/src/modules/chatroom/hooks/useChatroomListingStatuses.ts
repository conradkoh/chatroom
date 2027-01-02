'use client';

import { useMemo, useRef } from 'react';

import { useChatroomStatusMap } from './useChatroomStatus';
import {
  useChatroomListing,
  type ChatroomWithStatus,
  type ListedEphemeralChild,
} from '../context/ChatroomListingContext';
import {
  deriveActiveEphemeralParentIds,
  sameChatroomIdSet,
} from '../utils/deriveActiveEphemeralParentIds';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

export interface UseChatroomListingStatusesResult {
  /** Main chatrooms only. */
  chatrooms: ChatroomWithStatus[] | undefined;
  isLoading: boolean;
  /** Statuses for the main chatrooms only. A child status change leaves this map untouched. */
  statuses: ReadonlyMap<string, ChatroomStatus>;
  /** Owned ephemeral children grouped by parent id. */
  ephemeralChildrenByParentId: ReadonlyMap<string, ListedEphemeralChild[]>;
  /**
   * Main chatroom ids with a non-completed ephemeral child in state `active` or
   * `attention`. The reference stays stable while the membership is unchanged.
   */
  activeEphemeralParentIds: ReadonlySet<string>;
}

const EMPTY_PARENT_IDS: ReadonlySet<string> = new Set();

/**
 * The chatroom listing from context, joined with each chatroom's live status.
 * Callers that need both the list and its statuses use this instead of wiring
 * the two subscriptions themselves.
 */
export function useChatroomListingStatuses(): UseChatroomListingStatusesResult {
  const { chatrooms, isLoading, ephemeralChildrenByParentId } = useChatroomListing();

  // Subscribe the main rooms only. Child statuses feed the Active-membership
  // derivation below, so they stay out of the listing's status map.
  const mainChatroomIds = useMemo(
    () => chatrooms?.map((chatroom) => chatroom._id) ?? [],
    [chatrooms]
  );
  const { statuses } = useChatroomStatusMap(mainChatroomIds);

  const activeChildIds = useMemo(() => {
    const ids: string[] = [];
    for (const children of ephemeralChildrenByParentId.values()) {
      for (const child of children) {
        if (!child.completed) ids.push(child.chatroomId);
      }
    }
    return ids;
  }, [ephemeralChildrenByParentId]);
  const { statuses: childStatuses } = useChatroomStatusMap(activeChildIds);

  const previousActiveParentIdsRef = useRef<ReadonlySet<string>>(EMPTY_PARENT_IDS);
  const activeEphemeralParentIds = useMemo(() => {
    const next = deriveActiveEphemeralParentIds(ephemeralChildrenByParentId, childStatuses);
    const previous = previousActiveParentIdsRef.current;
    // Keep the previous Set reference while the membership is unchanged, so an
    // unrelated child status update cannot rebuild the main listing partition.
    // Like the conversation timeline's stable row map, this ref write during
    // render is idempotent per input.
    if (sameChatroomIdSet(previous, next)) return previous;
    previousActiveParentIdsRef.current = next;
    return next;
  }, [ephemeralChildrenByParentId, childStatuses]);

  return {
    chatrooms,
    isLoading,
    statuses,
    ephemeralChildrenByParentId,
    activeEphemeralParentIds,
  };
}
