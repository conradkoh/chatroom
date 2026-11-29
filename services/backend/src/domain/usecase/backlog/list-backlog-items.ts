/**
 * list-backlog-items usecase
 *
 * Lists backlog items for a chatroom with optional status filtering and limit.
 */
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { withMarkdownContent } from '../../entities/markdown-content';
import { loadBreakoutClaimRoomNames, readBreakoutClaim } from '../breakout/backlog-claim';

export type BacklogStatusFilter = 'backlog' | 'pending_user_review' | 'closed' | 'active';
export type BacklogSortOrder = 'date:desc' | 'priority:desc';
export type BacklogFilter = 'unscored';

export interface ListBacklogItemsArgs {
  chatroomId: Id<'chatroom_rooms'>;
  statusFilter?: BacklogStatusFilter | undefined;
  sort?: BacklogSortOrder | undefined; // default: 'date:desc'
  filter?: BacklogFilter | undefined; // optional filter for items without priority
  limit?: number | undefined;
}

/**
 * Each row carries `breakoutClaim` only when it is claimed and the claiming room still exists.
 * The row type is spelled inline (not a named export) so Convex's declaration emit can name it
 * from `convex/backlog.ts`.
 */
export async function listBacklogItems(
  ctx: QueryCtx,
  args: ListBacklogItemsArgs
): Promise<
  (Doc<'chatroom_backlog'> & {
    breakoutClaim?: { chatroomId: Id<'chatroom_rooms'>; roomName: string };
  })[]
> {
  let items;

  // Use by_chatroom_status index for direct status-filtered queries
  // This avoids reading ALL items and filtering in JS
  if (args.statusFilter === 'backlog') {
    items = await ctx.db
      .query('chatroom_backlog')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'backlog')
      )
      .collect();
  } else if (args.statusFilter === 'pending_user_review') {
    items = await ctx.db
      .query('chatroom_backlog')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'pending_user_review')
      )
      .collect();
  } else if (args.statusFilter === 'closed') {
    items = await ctx.db
      .query('chatroom_backlog')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'closed')
      )
      .collect();
  } else {
    // 'active' or no filter → combine backlog + pending_user_review
    const [backlogItems, reviewItems] = await Promise.all([
      ctx.db
        .query('chatroom_backlog')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'backlog')
        )
        .collect(),
      ctx.db
        .query('chatroom_backlog')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending_user_review')
        )
        .collect(),
    ]);
    items = [...backlogItems, ...reviewItems];
  }

  // Apply optional filter
  if (args.filter === 'unscored') {
    items = items.filter((i) => i.priority == null);
  }

  // Default sort: newest first (createdAt desc)
  items.sort((a, b) => b.createdAt - a.createdAt);

  // Priority sort if requested: priority desc, then date desc
  if (args.sort === 'priority:desc') {
    items.sort((a, b) => {
      const aPriority = a.priority ?? -Infinity;
      const bPriority = b.priority ?? -Infinity;
      if (aPriority !== bPriority) return bPriority - aPriority;
      return b.createdAt - a.createdAt;
    });
  }

  const limit = Math.min(args.limit ?? 100, 100);
  const page = items.slice(0, limit);
  const roomNames = await loadBreakoutClaimRoomNames(ctx, page);

  return page.map((item) => {
    const base = withMarkdownContent(item);
    const claim = readBreakoutClaim(item);
    const roomName = claim ? roomNames.get(claim.chatroomId) : undefined;
    return claim && roomName
      ? { ...base, breakoutClaim: { chatroomId: claim.chatroomId, roomName } }
      : base;
  });
}
