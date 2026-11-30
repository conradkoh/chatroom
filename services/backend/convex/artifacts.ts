import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Id } from './_generated/dataModel';
import { query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { resolveLatestArtifact } from '../src/domain/usecase/document/read-document';

/**
 * Artifacts are the stored rows behind chatroom documents: a `chatroom_artifacts` row per
 * version, with every version of a document sharing one `artifactGroupId`.
 *
 * Versioning happens in `documents.revise` (one mutation: patch the previous latest row, insert
 * the next version). The reads here resolve the latest row through `resolveLatestArtifact`, the
 * same resolver `documents.get` uses.
 *
 * Every function resolves the owning room — from its `chatroomId` argument, or from the row it
 * reads — and calls `requireChatroomAccess(..., 'shared')` before returning. That is what keeps a
 * breakout session inside its own breakout room; an ordinary session on a room it owns behaves
 * exactly as before.
 */

/**
 * Get a single artifact by ID (returns latest version)
 */
export const get = query({
  args: {
    ...SessionIdArg,
    artifactId: v.id('chatroom_artifacts'),
  },
  handler: async (ctx, args) => {
    const artifact = await ctx.db.get('chatroom_artifacts', args.artifactId);
    if (!artifact) {
      return null;
    }
    await requireChatroomAccess(ctx, args.sessionId, artifact.chatroomId, 'shared');
    return await resolveLatestArtifact(ctx, args.artifactId);
  },
});

/**
 * Get multiple artifacts by IDs
 */
export const getMany = query({
  args: {
    ...SessionIdArg,
    artifactIds: v.array(v.id('chatroom_artifacts')),
  },
  handler: async (ctx, args) => {
    // Authorise each distinct room once. Missing ids are skipped, as the mapping below does.
    const authorizedRooms = new Set<Id<'chatroom_rooms'>>();
    for (const id of args.artifactIds) {
      const row = await ctx.db.get('chatroom_artifacts', id);
      if (!row || authorizedRooms.has(row.chatroomId)) continue;
      await requireChatroomAccess(ctx, args.sessionId, row.chatroomId, 'shared');
      authorizedRooms.add(row.chatroomId);
    }

    const artifacts = await Promise.all(
      args.artifactIds.map(async (id) => await resolveLatestArtifact(ctx, id))
    );

    return artifacts.filter(
      (artifact): artifact is NonNullable<typeof artifact> => artifact !== null
    );
  },
});

/**
 * List all artifacts in a chatroom
 */
export const listByChatroom = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');

    const artifacts = await ctx.db
      .query('chatroom_artifacts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect();

    // Filter to only return latest versions
    return artifacts.filter((artifact) => artifact.isLatest);
  },
});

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

    // Every version of a group belongs to one room; authorise each distinct room once, so a
    // breakout session cannot read another room's history. An empty group leaks nothing.
    const authorizedRooms = new Set<Id<'chatroom_rooms'>>();
    for (const version of versions) {
      if (authorizedRooms.has(version.chatroomId)) continue;
      await requireChatroomAccess(ctx, args.sessionId, version.chatroomId, 'shared');
      authorizedRooms.add(version.chatroomId);
    }

    return versions.sort((a, b) => b.version - a.version);
  },
});

/**
 * Validate that artifact IDs exist and are accessible
 */
export const validateArtifactIds = query({
  args: {
    ...SessionIdArg,
    artifactIds: v.array(v.id('chatroom_artifacts')),
  },
  handler: async (ctx, args) => {
    // Read every row, then authorise each owning room, so existence is reported only for rooms the
    // caller may read. A breakout session never learns whether another room's id exists.
    const rows = await Promise.all(
      args.artifactIds.map((id) => ctx.db.get('chatroom_artifacts', id))
    );

    const owningRooms = new Set<Id<'chatroom_rooms'>>();
    for (const row of rows) {
      if (row) owningRooms.add(row.chatroomId);
    }
    for (const roomId of owningRooms) {
      await requireChatroomAccess(ctx, args.sessionId, roomId, 'shared');
    }

    return rows.every((row) => row !== null);
  },
});
