/**
 * codesketch draft endpoints — owner-only progressive drafts.
 * writeDraft is a full-tree write; last write wins for two open tabs.
 */
import {
  CODESKETCH_DEFAULT_NAME,
  CODESKETCH_MAX_DRAFTS_PER_OWNER,
  codeSketchContentChars,
  codeSketchCopyName,
  codeSketchFiles,
  validateCodeSketchEntries,
  validateCodeSketchName,
  type CodeSketchEntry,
} from '@workspace/shared/domain/codesketch';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { mutation, query } from './_generated/server';
import { requireWebCaller } from './auth/webSession';
import {
  codeSketchEntryValidator,
  codeSketchErrorCodeFor,
  codeSketchErrorMessageFor,
} from '../src/domain/entities/codesketch';

function throwValidation(reason: Parameters<typeof codeSketchErrorCodeFor>[0]): never {
  throw new ConvexError({
    code: codeSketchErrorCodeFor(reason),
    message: codeSketchErrorMessageFor(reason),
  });
}

function createDraftName(rawName: string | undefined): string {
  return (rawName ?? CODESKETCH_DEFAULT_NAME).trim() || CODESKETCH_DEFAULT_NAME;
}

function validatedDraftFields(name: string, entries: readonly CodeSketchEntry[]) {
  const nameValidation = validateCodeSketchName(name);
  if (!nameValidation.ok) throwValidation(nameValidation.reason);
  const entriesValidation = validateCodeSketchEntries(entries);
  if (!entriesValidation.ok) throwValidation(entriesValidation.reason);
  const files = codeSketchFiles(entries);
  return { fileCount: files.length, contentChars: codeSketchContentChars(files) };
}

async function assertDraftCapacity(ctx: MutationCtx, userId: Id<'users'>) {
  const rows = await ctx.db
    .query('chatroom_codesketchDrafts')
    .withIndex('by_owner_updatedAt', (q) => q.eq('ownerUserId', userId))
    .order('desc')
    .take(CODESKETCH_MAX_DRAFTS_PER_OWNER);
  if (rows.length >= CODESKETCH_MAX_DRAFTS_PER_OWNER) {
    throw new ConvexError({
      code: 'CODESKETCH_DRAFT_LIMIT_REACHED',
      message: 'You can keep at most 50 codesketch drafts. Delete one draft and try again.',
    });
  }
}

async function loadOwnedDraft(
  ctx: QueryCtx | MutationCtx,
  draftId: Id<'chatroom_codesketchDrafts'>,
  userId: Id<'users'>
) {
  const row = await ctx.db.get('chatroom_codesketchDrafts', draftId);
  if (!row) {
    throw new ConvexError({
      code: 'CODESKETCH_NOT_FOUND',
      message: 'This codesketch draft no longer exists.',
    });
  }
  if (row.ownerUserId !== userId) {
    throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Access denied.' });
  }
  return row;
}

export const listDrafts = query({
  args: { ...SessionIdArg },
  handler: async (ctx, args) => {
    const { userId } = await requireWebCaller(ctx, args.sessionId);
    const ownerUserId = userId;
    const rows = await ctx.db
      .query('chatroom_codesketchDrafts')
      .withIndex('by_owner_updatedAt', (q) => q.eq('ownerUserId', ownerUserId))
      .order('desc')
      .take(CODESKETCH_MAX_DRAFTS_PER_OWNER);
    return rows.map((r) => ({
      _id: r._id,
      name: r.name,
      fileCount: r.fileCount,
      contentChars: r.contentChars,
      updatedAt: r.updatedAt,
    }));
  },
});

export const getDraft = query({
  args: { ...SessionIdArg, draftId: v.id('chatroom_codesketchDrafts') },
  handler: async (ctx, args) => {
    const { userId } = await requireWebCaller(ctx, args.sessionId);
    const row = await loadOwnedDraft(ctx, args.draftId, userId);
    return {
      _id: row._id,
      name: row.name,
      entries: row.entries,
      fileCount: row.fileCount,
      contentChars: row.contentChars,
      updatedAt: row.updatedAt,
    };
  },
});

export const createDraft = mutation({
  args: {
    ...SessionIdArg,
    name: v.optional(v.string()),
    entries: v.optional(v.array(codeSketchEntryValidator)),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireWebCaller(ctx, args.sessionId);
    await assertDraftCapacity(ctx, userId);
    const name = createDraftName(args.name);
    const entries = args.entries ?? [];
    const validated = validatedDraftFields(name, entries);
    const now = Date.now();
    const draftId = await ctx.db.insert('chatroom_codesketchDrafts', {
      ownerUserId: userId,
      name,
      entries,
      fileCount: validated.fileCount,
      contentChars: validated.contentChars,
      createdAt: now,
      updatedAt: now,
    });
    return { draftId };
  },
});

export const writeDraft = mutation({
  args: {
    ...SessionIdArg,
    draftId: v.id('chatroom_codesketchDrafts'),
    name: v.string(),
    entries: v.array(codeSketchEntryValidator),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireWebCaller(ctx, args.sessionId);
    await loadOwnedDraft(ctx, args.draftId, userId);
    const name = args.name.trim();
    const validated = validatedDraftFields(name, args.entries);
    const updatedAt = Date.now();
    await ctx.db.patch('chatroom_codesketchDrafts', args.draftId, {
      name,
      entries: args.entries,
      fileCount: validated.fileCount,
      contentChars: validated.contentChars,
      updatedAt,
    });
    return { updatedAt, fileCount: validated.fileCount, contentChars: validated.contentChars };
  },
});

export const deleteDraft = mutation({
  args: { ...SessionIdArg, draftId: v.id('chatroom_codesketchDrafts') },
  handler: async (ctx, args) => {
    const { userId } = await requireWebCaller(ctx, args.sessionId);
    const row = await ctx.db.get('chatroom_codesketchDrafts', args.draftId);
    if (!row) return { deleted: false };
    if (row.ownerUserId !== userId) {
      throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Access denied.' });
    }
    await ctx.db.delete('chatroom_codesketchDrafts', args.draftId);
    return { deleted: true };
  },
});

export const copyDraft = mutation({
  args: { ...SessionIdArg, draftId: v.id('chatroom_codesketchDrafts') },
  handler: async (ctx, args) => {
    const { userId } = await requireWebCaller(ctx, args.sessionId);
    const source = await loadOwnedDraft(ctx, args.draftId, userId);
    await assertDraftCapacity(ctx, userId);
    const now = Date.now();
    const draftId = await ctx.db.insert('chatroom_codesketchDrafts', {
      ownerUserId: userId,
      name: codeSketchCopyName(source.name),
      entries: source.entries,
      fileCount: source.fileCount,
      contentChars: source.contentChars,
      createdAt: now,
      updatedAt: now,
    });
    return { draftId };
  },
});
