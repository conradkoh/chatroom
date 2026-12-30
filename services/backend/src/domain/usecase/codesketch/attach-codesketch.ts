import {
  CODESKETCH_MAX_MESSAGE_CHARS,
  CODESKETCH_MAX_PER_MESSAGE,
  codeSketchFiles,
  validateCodeSketchEntries,
  type CodeSketchSnapshot,
} from '@workspace/shared/domain/codesketch';
import { ConvexError } from 'convex/values';

import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { codeSketchErrorCodeFor, codeSketchErrorMessageFor } from '../../entities/codesketch';

export async function resolveAttachedCodeSketches(
  ctx: MutationCtx,
  args: { draftIds: Id<'chatroom_codesketchDrafts'>[] | undefined; userId: Id<'users'> }
): Promise<CodeSketchSnapshot[] | undefined> {
  const draftIds = args.draftIds;
  if (!draftIds || draftIds.length === 0) return undefined;
  if (draftIds.length > CODESKETCH_MAX_PER_MESSAGE) {
    throw new ConvexError({
      code: 'TOO_MANY_ATTACHMENTS',
      message: 'Cannot attach more than 10 Codesketches per message.',
    });
  }
  if (new Set(draftIds).size !== draftIds.length) {
    throw new ConvexError({
      code: 'VALIDATION_ERROR',
      message: 'Duplicate Codesketch draft id.',
      fields: ['attachedCodeSketchDraftIds'],
    });
  }
  const snapshots: CodeSketchSnapshot[] = [];
  let totalChars = 0;
  for (const draftId of draftIds) {
    const row = await ctx.db.get('chatroom_codesketchDrafts', draftId);
    if (!row) {
      throw new ConvexError({
        code: 'CODESKETCH_NOT_FOUND',
        message: 'An attached Codesketch no longer exists. Remove it and try again.',
      });
    }
    if (row.ownerUserId !== args.userId) {
      throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Access denied.' });
    }
    const files = codeSketchFiles(row.entries);
    if (files.length === 0) {
      throw new ConvexError({
        code: 'CODESKETCH_INVALID',
        message: 'A Codesketch must contain at least one file.',
      });
    }
    const validation = validateCodeSketchEntries(row.entries);
    if (!validation.ok) {
      throw new ConvexError({
        code: codeSketchErrorCodeFor(validation.reason),
        message: codeSketchErrorMessageFor(validation.reason),
      });
    }
    totalChars += row.contentChars;
    snapshots.push({ name: row.name, files });
  }
  if (totalChars > CODESKETCH_MAX_MESSAGE_CHARS) {
    throw new ConvexError({
      code: 'CODESKETCH_TOO_LARGE',
      message: 'The attached Codesketches exceed the combined size of 262144 characters.',
    });
  }
  return snapshots;
}
