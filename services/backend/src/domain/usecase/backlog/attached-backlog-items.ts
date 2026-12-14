/**
 * The one "may this item attach to this backlog chatroom?" rule.
 *
 * The strict message writer and the ephemeral-run dispatch both ask this
 * question. Keeping one classifier stops the two paths from drifting.
 */

import { ConvexError } from 'convex/values';

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

type DbCtx = QueryCtx | MutationCtx;

/** The stored classification of one attachment candidate. */
export type BacklogItemAttachment =
  | { status: 'ok'; item: Doc<'chatroom_backlog'> }
  | { status: 'missing' }
  | { status: 'foreign' }
  | { status: 'closed' };

/** Classify one item against the backlog chatroom that owns it. */
export async function classifyBacklogItemAttachment(
  ctx: DbCtx,
  backlogChatroomId: Id<'chatroom_rooms'>,
  itemId: Id<'chatroom_backlog'>
): Promise<BacklogItemAttachment> {
  const item = await ctx.db.get('chatroom_backlog', itemId);
  if (item === null) return { status: 'missing' };
  if (item.chatroomId !== backlogChatroomId) return { status: 'foreign' };
  if (item.status === 'closed' || item.status === 'deleted') return { status: 'closed' };
  return { status: 'ok', item };
}

/** Throwing form for the message writer. Messages and codes are unchanged. */
export async function validateAttachedBacklogItems(
  ctx: MutationCtx,
  backlogChatroomId: Id<'chatroom_rooms'>,
  attachedBacklogItemIds: Id<'chatroom_backlog'>[] | undefined
): Promise<void> {
  for (const itemId of attachedBacklogItemIds ?? []) {
    const result = await classifyBacklogItemAttachment(ctx, backlogChatroomId, itemId);
    if (result.status === 'missing') {
      throw new ConvexError({
        code: 'ITEM_NOT_FOUND',
        message:
          'One or more attached backlog items no longer exist. Please refresh and try again.',
      });
    }
    if (result.status === 'foreign') {
      throw new ConvexError({
        code: 'INVALID_ITEM',
        message: 'Invalid backlog item reference: item belongs to different chatroom.',
      });
    }
    if (result.status === 'closed') {
      throw new ConvexError({
        code: 'INVALID_ITEM_STATUS',
        message: 'Cannot attach closed or deleted backlog items.',
      });
    }
  }
}
