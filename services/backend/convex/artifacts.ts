import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Id } from './_generated/dataModel';
import { query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';

/**
 * Artifacts are the stored rows behind chatroom documents: a `chatroom_artifacts` row per
 * version, with every version of a document sharing one `artifactGroupId`.
 *
 * Versioning happens in `documents.revise` (one mutation: patch the previous latest row, insert
 * the next version). The remaining read here resolves the owning room and calls
 * `requireChatroomAccess` before returning, so a caller reads only rooms it owns.
 */

/**
 * Get all versions of an artifact
 */
export const getVersions = query({
  args: {
    ...SessionIdArg,
    artifactGroupId: v.string(),
  },
  handler: async (ctx, args) => {
    const versions = await ctx.db
      .query('chatroom_artifacts')
      .withIndex('by_group_latest', (q) => q.eq('artifactGroupId', args.artifactGroupId))
      .collect();

    // Every version of a group belongs to one room; authorise each distinct room once. An empty
    // group leaks nothing.
    const authorizedRooms = new Set<Id<'chatroom_rooms'>>();
    for (const version of versions) {
      if (authorizedRooms.has(version.chatroomId)) continue;
      await requireChatroomAccess(ctx, args.sessionId, version.chatroomId);
      authorizedRooms.add(version.chatroomId);
    }

    return versions.sort((a, b) => b.version - a.version);
  },
});
