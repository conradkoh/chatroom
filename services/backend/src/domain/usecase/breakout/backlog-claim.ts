/**
 * Breakout deploy claims on parent backlog items.
 *
 * This module is the only reader and writer of `chatroom_backlog.breakoutClaimChatroomId` and
 * `.breakoutClaimedAt`. The pair is a claim only when both fields are present. The item row is the
 * claim's aggregate root: at most one live claim exists by construction (one field pair), and
 * Convex's serializable mutations make the read-then-patch in `claimBacklogItem` exclusive.
 *
 * `status` is never touched here: a claim is orthogonal to the item's own lifecycle.
 */
import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

export interface BacklogBreakoutClaim {
  chatroomId: Id<'chatroom_rooms'>;
  claimedAt: number;
}

/** The claim on an item document; null unless both fields are present (a partial pair is no claim). */
export function readBreakoutClaim(item: Doc<'chatroom_backlog'>): BacklogBreakoutClaim | null {
  const chatroomId = item.breakoutClaimChatroomId;
  const claimedAt = item.breakoutClaimedAt;
  if (chatroomId === undefined || claimedAt === undefined) return null;
  return { chatroomId, claimedAt };
}

/**
 * Display names for the distinct claiming rooms of one returned page. At most one
 * `chatroom_rooms` read per distinct room; a missing room row is simply absent from the map.
 */
export async function loadBreakoutClaimRoomNames(
  ctx: QueryCtx,
  items: readonly Doc<'chatroom_backlog'>[]
): Promise<ReadonlyMap<Id<'chatroom_rooms'>, string>> {
  const names = new Map<Id<'chatroom_rooms'>, string>();
  for (const roomId of distinctClaimRoomIds(items)) {
    const room = await ctx.db.get('chatroom_rooms', roomId);
    if (room?.name) names.set(roomId, room.name);
  }
  return names;
}

function distinctClaimRoomIds(
  items: readonly Doc<'chatroom_backlog'>[]
): Set<Id<'chatroom_rooms'>> {
  const roomIds = new Set<Id<'chatroom_rooms'>>();
  for (const item of items) {
    const claim = readBreakoutClaim(item);
    if (claim) roomIds.add(claim.chatroomId);
  }
  return roomIds;
}

function alreadyClaimed(chatroomId: Id<'chatroom_rooms'>): ConvexError<BackendError> {
  return new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BACKLOG_ITEM_ALREADY_CLAIMED,
    message: 'This backlog item is already deployed in a breakout room.',
    fields: [chatroomId],
  });
}

/**
 * The deploy precondition, checked before any room write.
 * Refusal order: not found -> wrong parent -> not `backlog` -> already claimed.
 */
// fallow-ignore-next-line complexity
export async function assertDeployableBacklogItem(
  ctx: MutationCtx,
  input: { backlogItemId: Id<'chatroom_backlog'>; parentChatroomId: Id<'chatroom_rooms'> }
): Promise<Doc<'chatroom_backlog'>> {
  const item = await ctx.db.get('chatroom_backlog', input.backlogItemId);
  if (!item) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.BACKLOG_ITEM_NOT_FOUND,
      message: 'Backlog item not found.',
      fields: [input.backlogItemId],
    });
  }
  if (item.chatroomId !== input.parentChatroomId) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.BACKLOG_ITEM_WRONG_CHATROOM,
      message: 'This backlog item belongs to another chatroom.',
      fields: [item.chatroomId],
    });
  }
  if (item.status !== 'backlog') {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.INVALID_ITEM_STATUS,
      message: `Only an item in the backlog can be deployed (current status: ${item.status}).`,
      fields: [item.status],
    });
  }
  const claim = readBreakoutClaim(item);
  if (claim) throw alreadyClaimed(claim.chatroomId);
  return item;
}

/**
 * Writes the claim pair. Re-reads the row and refuses an existing claim, so a future second
 * caller cannot silently steal a claim from a live room.
 */
export async function claimBacklogItem(
  ctx: MutationCtx,
  input: { item: Doc<'chatroom_backlog'>; chatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<void> {
  const current = await ctx.db.get('chatroom_backlog', input.item._id);
  if (!current) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.BACKLOG_ITEM_NOT_FOUND,
      message: 'Backlog item not found.',
      fields: [input.item._id],
    });
  }
  const existing = readBreakoutClaim(current);
  if (existing) throw alreadyClaimed(existing.chatroomId);
  await ctx.db.patch('chatroom_backlog', current._id, {
    breakoutClaimChatroomId: input.chatroomId,
    breakoutClaimedAt: input.now,
  });
}

/**
 * Clears every claim held by one room, via the sparse `by_breakout_claim` index. Only the
 * terminal exit calls this (see `retireBreakoutRoom`). Idempotent; returns how many rows changed.
 */
export async function releaseBreakoutClaims(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<number> {
  const items = await ctx.db
    .query('chatroom_backlog')
    .withIndex('by_breakout_claim', (q) => q.eq('breakoutClaimChatroomId', chatroomId))
    .collect();
  for (const item of items) {
    await ctx.db.patch('chatroom_backlog', item._id, {
      breakoutClaimChatroomId: undefined,
      breakoutClaimedAt: undefined,
    });
  }
  return items.length;
}
