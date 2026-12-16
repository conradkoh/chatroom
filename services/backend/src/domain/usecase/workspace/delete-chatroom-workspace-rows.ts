import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

/**
 * Remove a chatroom's primary workspace selection and every workspace row.
 *
 * Ephemeral setup uses this when a retry discards an earlier attempt and when a
 * new copy rebinds a mismatched primary workspace. Delete uses it to remove the
 * child's workspace facts with the room or setup.
 */
export async function deleteChatroomWorkspaceRows(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (primary !== null) await ctx.db.delete('chatroom_primaryWorkspaces', primary._id);

  const workspaces = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  for (const workspace of workspaces) {
    await ctx.db.delete('chatroom_workspaces', workspace._id);
  }
}
