import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isActiveWorkspace } from '../../entities/workspace';

type DbCtx = MutationCtx | QueryCtx;

/** All non-removed workspaces for a chatroom, in one room-scoped read. */
export async function listActiveWorkspaces(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_workspaces'>[]> {
  const workspaces = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  return workspaces.filter((workspace) => isActiveWorkspace(workspace.removedAt));
}
