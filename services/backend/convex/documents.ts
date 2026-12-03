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
 * Read budget: `list` reads `chatroom_documentHeaders` — one slim row per latest artifact
 * version, written by `syncDocumentHeader` in the same mutation as the artifact and
 * backfilled by `backfillDocumentHeaders` — newest first with `.take(limit)`. It never reads
 * `content` or superseded versions, so its cost is bounded by the page it returns
 * (≤ LIST_LIMIT_MAX header rows). This replaces the earlier in-memory `isLatest` scan of
 * `by_chatroom`, whose "a room holds tens of documents" assumption production Database I/O
 * disproved; `chatroom_artifacts` still gains no index.
 */

import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { withActiveTeamStructure } from './lib/chatroomTeam';
import { documentKindValidator } from '../src/domain/entities/document';
import { listDocumentHeaders } from '../src/domain/usecase/document/document-header';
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
    const headers = await listDocumentHeaders(ctx, {
      chatroomId: args.chatroomId,
      kind: args.kind,
      limit,
    });

    return headers.map((header) => ({
      id: header.artifactId,
      groupId: header.artifactGroupId,
      kind: header.kind,
      ownerRole: header.authorRole ?? 'unknown',
      filename: header.filename,
      ...(header.description !== undefined ? { description: header.description } : {}),
      version: header.version,
      createdAt: header.createdAt,
    }));
  },
});
