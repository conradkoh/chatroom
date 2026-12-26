import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { resolveActiveTeam } from '../team/active-team-structure';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** The roles a user message wakes, in one workspace, started as the room owner. */
export interface MessageWakeTarget {
  ownerId: Id<'users'>;
  workspace: Doc<'chatroom_workspaces'>;
  /** Canonical team role names in team order; never `user`. May be empty. */
  roles: string[];
}

/**
 * Single owner of the message-wake set. The message wake appends it to the
 * machine action stream, and the wake favourites plan previews it. Do not
 * recompute it elsewhere.
 *
 * Every configured team role is returned. The daemon decides which slots to
 * start or skip from its applied configuration and local slots, so Convex
 * never reads the daemon-fed status projection to pick wakeable roles.
 */
export async function resolveMessageWakeTarget(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<MessageWakeTarget | null> {
  const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
  if (!chatroom?.ownerId) return null;
  const resolved = await resolveActiveTeam(ctx, chatroomId);
  if (!resolved) return null;
  const workspace = await getPrimaryWorkspaceForChatroom(ctx, chatroomId, {
    fallbackToNewest: false,
  });
  if (!workspace) return null;
  const roles = resolved.structure.roles
    .map(({ role }) => role)
    // Match the plan filter and getActiveTeamMemberRoles.
    .filter((role) => role.trim().toLowerCase() !== 'user');
  return {
    ownerId: chatroom.ownerId,
    workspace,
    roles,
  };
}
