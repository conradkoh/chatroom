import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Doc, Id } from './_generated/dataModel';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { requireBacklogScope } from './auth/chatroomAccess';
import { closeBacklogItem as closeBacklogItemUseCase } from '../src/domain/usecase/backlog/close-backlog-item';
import { completeAllPendingReviewBacklogItems as completeAllPendingReviewBacklogItemsUseCase } from '../src/domain/usecase/backlog/complete-all-pending-review-backlog-items';
import { completeBacklogItem as completeBacklogItemUseCase } from '../src/domain/usecase/backlog/complete-backlog-item';
import { createBacklogItem as createBacklogItemUseCase } from '../src/domain/usecase/backlog/create-backlog-item';
import { deleteBacklogItem as deleteBacklogItemUseCase } from '../src/domain/usecase/backlog/delete-backlog-item';
import { getBacklogItemsByIds as getBacklogItemsByIdsUseCase } from '../src/domain/usecase/backlog/get-backlog-items-by-ids';
import { listBacklogItems as listBacklogItemsUseCase } from '../src/domain/usecase/backlog/list-backlog-items';
import { markBacklogItemForReview as markBacklogItemForReviewUseCase } from '../src/domain/usecase/backlog/mark-backlog-item-for-review';
import { patchBacklogItem as patchBacklogItemUseCase } from '../src/domain/usecase/backlog/patch-backlog-item';
import { reopenBacklogItem as reopenBacklogItemUseCase } from '../src/domain/usecase/backlog/reopen-backlog-item';
import { sendBacklogItemBackForRework as sendBacklogItemBackForReworkUseCase } from '../src/domain/usecase/backlog/send-backlog-item-back-for-rework';
import { updateBacklogItem as updateBacklogItemUseCase } from '../src/domain/usecase/backlog/update-backlog-item';
import { touchBreakoutAttention } from '../src/domain/usecase/breakout/breakout-attention';

/**
 * Ensures the session can act in the addressed room and the item lives in its backlog.
 * A breakout room shares its parent's backlog, so the item must belong to the parent.
 */
async function requireBacklogItem(
  ctx: MutationCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  item: Doc<'chatroom_backlog'>
): Promise<Awaited<ReturnType<typeof requireBacklogScope>>> {
  const scope = await requireBacklogScope(ctx, sessionId, chatroomId);
  if (item.chatroomId !== scope.backlogChatroomId) {
    throw new ConvexError({
      code: 'BACKLOG_ITEM_WRONG_CHATROOM',
      message: 'Backlog item does not belong to this chatroom',
    });
  }
  return scope;
}

/** Lists backlog items for a chatroom. statusFilter defaults to 'backlog' (excludes pending_user_review). */
export const listBacklogItems = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    statusFilter: v.optional(
      v.union(
        v.literal('backlog'),
        v.literal('pending_user_review'),
        v.literal('closed'),
        v.literal('active') // backlog + pending_user_review
      )
    ),
    sort: v.optional(v.union(v.literal('date:desc'), v.literal('priority:desc'))),
    filter: v.optional(v.literal('unscored')),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { backlogChatroomId } = await requireBacklogScope(ctx, args.sessionId, args.chatroomId);
    return await listBacklogItemsUseCase(ctx, {
      chatroomId: backlogChatroomId,
      statusFilter: args.statusFilter,
      sort: args.sort,
      filter: args.filter,
      limit: args.limit,
    });
  },
});

/** Creates a new backlog item. */
export const createBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    content: v.string(),
    createdBy: v.string(),
    priority: v.optional(v.number()),
    complexity: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    value: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
  },
  handler: async (ctx, args) => {
    const { backlogChatroomId } = await requireBacklogScope(ctx, args.sessionId, args.chatroomId);
    const { itemId } = await createBacklogItemUseCase(ctx, {
      chatroomId: backlogChatroomId,
      createdBy: args.createdBy,
      content: args.content,
      priority: args.priority,
      complexity: args.complexity,
      value: args.value,
    });
    return itemId;
  },
});

/** Closes a backlog item (without marking it as completed). */
export const closeBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    const reason = args.reason.trim();
    if (reason.length === 0) {
      throw new ConvexError({ code: 'REASON_EMPTY', message: 'Reason cannot be empty' });
    }
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await closeBacklogItemUseCase(ctx, item, { reason });
    return { success: true };
  },
});

/** Soft-deletes a backlog item from any status. Deleted items cannot be reopened. */
export const deleteBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await deleteBacklogItemUseCase(ctx, item);
    return { success: true };
  },
});

/** Marks a backlog item as completed (user confirms agent's work is done). Must be in pending_user_review. */
export const completeBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await completeBacklogItemUseCase(ctx, args.itemId);
    return { success: true };
  },
});

/** Completes all backlog items that are in pending_user_review status for a chatroom. */
export const completeAllPendingReviewBacklogItems = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const { backlogChatroomId } = await requireBacklogScope(ctx, args.sessionId, args.chatroomId);
    const completed = await completeAllPendingReviewBacklogItemsUseCase(ctx, backlogChatroomId);
    return { completed };
  },
});

/** Reopens a closed backlog item back to backlog status. */
export const reopenBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await reopenBacklogItemUseCase(ctx, args.itemId);
    return { success: true };
  },
});

/** Agent-facing: signals a backlog item is done and needs user review. Must be in backlog status. */
export const markBacklogItemForReview = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    const { actingChatroomId, chatroom } = await requireBacklogItem(
      ctx,
      args.sessionId,
      args.chatroomId,
      item
    );
    await markBacklogItemForReviewUseCase(ctx, args.itemId);
    // Moving an item to pending_user_review from inside a breakout room is a review trigger.
    if (chatroom.breakoutParentId !== undefined) {
      await touchBreakoutAttention(ctx, {
        chatroomId: actingChatroomId,
        trigger: 'backlog_review',
        now: Date.now(),
      });
    }
    return { success: true };
  },
});

/** User sends a pending_user_review item back to backlog for more work. */
export const sendBacklogItemBackForRework = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await sendBacklogItemBackForReworkUseCase(ctx, args.itemId);
    return { success: true };
  },
});

/** Updates the content of a backlog item. Only allowed when status is backlog. */
export const updateBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
    content: v.string(),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await updateBacklogItemUseCase(ctx, { itemId: args.itemId, content: args.content });
    return { success: true };
  },
});

/** Fetches items from the addressed room's backlog; every item must belong to that backlog. */
async function getBacklogItemsForChatroom(
  ctx: QueryCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  itemIds: Id<'chatroom_backlog'>[]
): Promise<Doc<'chatroom_backlog'>[]> {
  const { backlogChatroomId } = await requireBacklogScope(ctx, sessionId, chatroomId);
  const items = await getBacklogItemsByIdsUseCase(ctx, itemIds);
  if (items.some((item) => item.chatroomId !== backlogChatroomId)) {
    throw new ConvexError({
      code: 'BACKLOG_ITEM_WRONG_CHATROOM',
      message: 'Backlog item does not belong to this chatroom',
    });
  }
  return items;
}

/** Fetches multiple backlog items by their IDs. Returns only items the session has access to. */
export const getBacklogItemsByIds = query({
  args: {
    ...SessionIdArg,
    itemIds: v.array(v.id('chatroom_backlog')),
    chatroomId: v.optional(v.id('chatroom_rooms')),
  },
  handler: async (ctx, args) => {
    if (args.itemIds.length === 0) return [];
    if (args.chatroomId !== undefined) {
      return getBacklogItemsForChatroom(ctx, args.sessionId, args.chatroomId, args.itemIds);
    }
    const items = await getBacklogItemsByIdsUseCase(ctx, args.itemIds);
    const firstItem = items[0];
    if (firstItem) {
      await requireBacklogScope(ctx, args.sessionId, firstItem.chatroomId);
    }
    return items;
  },
});

/** Updates priority, complexity, or value of a backlog item. */
export const patchBacklogItem = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    itemId: v.id('chatroom_backlog'),
    priority: v.optional(v.number()),
    complexity: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    value: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get('chatroom_backlog', args.itemId);
    if (!item)
      throw new ConvexError({ code: 'BACKLOG_ITEM_NOT_FOUND', message: 'Backlog item not found' });
    await requireBacklogItem(ctx, args.sessionId, args.chatroomId, item);
    await patchBacklogItemUseCase(ctx, {
      itemId: args.itemId,
      priority: args.priority,
      complexity: args.complexity,
      value: args.value,
    });
    return { success: true };
  },
});
