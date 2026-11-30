'use client';

/**
 * Breakout rooms read hooks. Thin wrappers over the Convex breakout queries: the parent's
 * active list, the always-mounted attention count, the create/restart availability gate,
 * the current room's context, and the paginated retired history.
 *
 * Mounting rules (see the UI design): the attention count and the availability gate are the
 * always-mounted breakout subscriptions — the activity-bar item reads availability for its Docker
 * warning — so availability is read by both the activity item and the breakout view. The list
 * mounts only in the breakout view; the retired page is skipped until its section is open.
 */
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { UsePaginatedQueryResult } from 'convex/react';
import { useSessionPaginatedQuery, useSessionQuery } from 'convex-helpers/react/sessions';

import type { AgentHarness } from '../../../types/machine';
import type {
  BreakoutAvailability,
  BreakoutRoomContext,
  BreakoutRoomRow,
  BreakoutRoomSummary,
} from '../lib/breakoutCopy';

/** Page size for the retired section (`Load more` loads the same amount). */
export const BREAKOUT_RETIRED_PAGE_SIZE = 20;

export function useBreakoutRooms(
  parentChatroomId: Id<'chatroom_rooms'>
): readonly BreakoutRoomRow[] | undefined {
  return useSessionQuery(api.breakoutRooms.listBreakoutRooms, { parentChatroomId });
}

export function useBreakoutAttentionCount(
  parentChatroomId: Id<'chatroom_rooms'>
): number | undefined {
  const result = useSessionQuery(api.breakoutRooms.getBreakoutAttentionCount, {
    parentChatroomId,
  });
  return result?.count;
}

export function useBreakoutAvailability(
  parentChatroomId: Id<'chatroom_rooms'>
): BreakoutAvailability | undefined {
  return useSessionQuery(api.breakoutRooms.getBreakoutAvailability, { parentChatroomId });
}

/** `undefined` while loading, `null` for a main room, otherwise the room context. */
export function useBreakoutRoomContext(
  chatroomId: Id<'chatroom_rooms'>
): BreakoutRoomContext | null | undefined {
  return useSessionQuery(api.breakoutRooms.getBreakoutRoomContext, { chatroomId });
}

/**
 * The agent panel's harness contract for a chatroom: `undefined` while the room context loads,
 * `null` for a main room, else the room image's `supportedHarnesses`.
 */
export function breakoutRoomHarnesses(
  context: BreakoutRoomContext | null | undefined
): readonly AgentHarness[] | null | undefined {
  if (context === undefined) return undefined;
  if (context === null) return null;
  return context.supportedHarnesses;
}

export function useBreakoutRetiredRooms(
  parentChatroomId: Id<'chatroom_rooms'>,
  enabled: boolean
): UsePaginatedQueryResult<BreakoutRoomSummary> | undefined {
  return useSessionPaginatedQuery(
    api.breakoutRooms.listRetiredBreakoutRooms,
    enabled ? { parentChatroomId } : 'skip',
    { initialNumItems: BREAKOUT_RETIRED_PAGE_SIZE }
  );
}
