/**
 * Documents
 *
 * The authenticated surface for chatroom documents: a typed `kind` on
 * `chatroom_artifacts` with an author matrix, in-place versioning, and one read
 * façade that also resolves `plan` and `grounding` message ids.
 *
 * Access: `publish`/`revise` are agent-authored writes (`'agent'` policy, so a
 * breakout room requires its room-scoped token); `get`/`list` are `'shared'`
 * reads. A breakout session therefore reads only its own room's documents, and an
 * id from another room resolves to `DOCUMENT_NOT_FOUND` because every lookup is
 * filtered by the addressed `chatroomId`.
 *
 * Read budget: `list` scans the room's `by_chatroom` rows and filters `isLatest` in
 * memory, so its cost grows with the room's whole version history rather than with
 * the page it returns. That is deliberate — a room holds tens of documents — and the
 * response is capped at `LIST_LIMIT_MAX`, so no `['chatroomId', 'isLatest']` index is
 * added.
 */

import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { withActiveTeamStructure } from './lib/chatroomTeam';
import { documentKindValidator } from '../src/domain/entities/document';
import { publishDocument } from '../src/domain/usecase/document/publish-document';
import { readDocument } from '../src/domain/usecase/document/read-document';
import { reviseDocument } from '../src/domain/usecase/document/revise-document';

/** Default page size for `list`, and the hard cap that keeps the response bounded. */
const LIST_LIMIT_DEFAULT = 50;
const LIST_LIMIT_MAX = 100;

export const publish = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    senderRole: v.string(),
    kind: documentKindValidator,
    filename: v.optional(v.string()),
    description: v.optional(v.string()),
    content: v.string(),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'agent');
    return await publishDocument(ctx, {
      chatroom: await withActiveTeamStructure(ctx, chatroom),
      sessionId: args.sessionId,
      senderRole: args.senderRole,
      kind: args.kind,
      ...(args.filename !== undefined ? { filename: args.filename } : {}),
      ...(args.description !== undefined ? { description: args.description } : {}),
      content: args.content,
    });
  },
});

export const revise = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    documentId: v.id('chatroom_artifacts'),
    senderRole: v.string(),
    content: v.string(),
  },
  handler: async (ctx, args) => {
    const { chatroom } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'agent');
    return await reviseDocument(ctx, {
      chatroom: await withActiveTeamStructure(ctx, chatroom),
      sessionId: args.sessionId,
      documentId: args.documentId,
      senderRole: args.senderRole,
      content: args.content,
    });
  },
});

export const get = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    documentId: v.string(),
    expectVersion: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');
    const view = await readDocument(ctx, {
      chatroomId: args.chatroomId,
      documentId: args.documentId,
    });
    if (view === null) {
      throw new ConvexError({
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document not found: ${args.documentId}`,
      });
    }
    return {
      ...view,
      latestVersion: view.version,
      stale: args.expectVersion !== undefined && args.expectVersion !== view.version,
    };
  },
});

export const list = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    kind: v.optional(documentKindValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId, 'shared');
    const limit = Math.min(Math.max(args.limit ?? LIST_LIMIT_DEFAULT, 1), LIST_LIMIT_MAX);
    const rows = await ctx.db
      .query('chatroom_artifacts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect();

    return rows
      .filter((row) => row.isLatest)
      .filter((row) => args.kind === undefined || (row.kind ?? 'note') === args.kind)
      .sort(
        (left, right) =>
          right.createdAt - left.createdAt || right._creationTime - left._creationTime
      )
      .slice(0, limit)
      .map((row) => ({
        id: row._id,
        groupId: row.artifactGroupId,
        kind: row.kind ?? 'note',
        ownerRole: row.authorRole ?? 'unknown',
        filename: row.filename,
        ...(row.description !== undefined ? { description: row.description } : {}),
        version: row.version,
        createdAt: row.createdAt,
      }));
  },
});
