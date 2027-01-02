import {
  CODESKETCH_MAX_MESSAGE_CHARS,
  CODESKETCH_MAX_PER_MESSAGE,
  codeSketchFiles,
  validateCodeSketchEntries,
  type CodeSketchSnapshot,
} from '@workspace/shared/domain/codesketch';
import { ConvexError } from 'convex/values';

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { codeSketchErrorCodeFor, codeSketchErrorMessageFor } from '../../entities/codesketch';

type CodeSketchDraftRow = Doc<'chatroom_codesketchDrafts'>;

function usableDraftIds(
  draftIds: Id<'chatroom_codesketchDrafts'>[] | undefined
): Id<'chatroom_codesketchDrafts'>[] | undefined {
  return draftIds?.length ? draftIds : undefined;
}

function assertDraftCountWithinLimit(draftIds: readonly Id<'chatroom_codesketchDrafts'>[]): void {
  if (draftIds.length > CODESKETCH_MAX_PER_MESSAGE) {
    throw new ConvexError({
      code: 'TOO_MANY_ATTACHMENTS',
      message: 'Cannot attach more than 10 codesketches per message.',
    });
  }
}

function assertNoDuplicateDraftIds(draftIds: readonly Id<'chatroom_codesketchDrafts'>[]): void {
  if (new Set(draftIds).size !== draftIds.length) {
    throw new ConvexError({
      code: 'VALIDATION_ERROR',
      message: 'Duplicate codesketch draft id.',
      fields: ['attachedCodeSketchDraftIds'],
    });
  }
}

async function loadOwnedDraftRow(
  ctx: MutationCtx,
  draftId: Id<'chatroom_codesketchDrafts'>,
  userId: Id<'users'>
): Promise<CodeSketchDraftRow> {
  const row = await ctx.db.get('chatroom_codesketchDrafts', draftId);
  if (!row) {
    throw new ConvexError({
      code: 'CODESKETCH_NOT_FOUND',
      message: 'An attached codesketch no longer exists. Remove it and try again.',
    });
  }
  if (row.ownerUserId !== userId) {
    throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Access denied.' });
  }
  return row;
}

function snapshotFromDraftRow(row: CodeSketchDraftRow): {
  snapshot: CodeSketchSnapshot;
  contentChars: number;
} {
  const files = codeSketchFiles(row.entries);
  if (files.length === 0) {
    throw new ConvexError({
      code: 'CODESKETCH_INVALID',
      message: 'A codesketch must contain at least one file.',
    });
  }
  const validation = validateCodeSketchEntries(row.entries);
  if (!validation.ok) {
    throw new ConvexError({
      code: codeSketchErrorCodeFor(validation.reason),
      message: codeSketchErrorMessageFor(validation.reason),
    });
  }
  return { snapshot: { name: row.name, files }, contentChars: row.contentChars };
}

function assertCombinedSizeWithinLimit(totalChars: number): void {
  if (totalChars > CODESKETCH_MAX_MESSAGE_CHARS) {
    throw new ConvexError({
      code: 'CODESKETCH_TOO_LARGE',
      message: 'The attached codesketches exceed the combined size of 262144 characters.',
    });
  }
}

export async function resolveAttachedCodeSketches(
  ctx: MutationCtx,
  args: { draftIds: Id<'chatroom_codesketchDrafts'>[] | undefined; userId: Id<'users'> }
): Promise<CodeSketchSnapshot[] | undefined> {
  const draftIds = usableDraftIds(args.draftIds);
  if (!draftIds) return undefined;
  assertDraftCountWithinLimit(draftIds);
  assertNoDuplicateDraftIds(draftIds);
  const snapshots: CodeSketchSnapshot[] = [];
  let totalChars = 0;
  for (const draftId of draftIds) {
    const row = await loadOwnedDraftRow(ctx, draftId, args.userId);
    const resolved = snapshotFromDraftRow(row);
    totalChars += resolved.contentChars;
    snapshots.push(resolved.snapshot);
  }
  assertCombinedSizeWithinLimit(totalChars);
  return snapshots;
}
