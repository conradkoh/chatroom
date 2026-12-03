/**
 * Use Case: Revise Document
 *
 * Writes version `n + 1` of an existing document in one mutation: the current row
 * is patched to `isLatest: false`, the next version is inserted, and a
 * `type: 'document'` timeline row announces it. Convex serialises the conflict,
 * so a concurrent revise retries and then fails `STALE_DOCUMENT_VERSION` instead
 * of leaving two latest rows.
 *
 * Constraints:
 * - Group id, kind, author role, filename and mimeType are inherited from the row being
 *   revised; description is re-derived per version (a revision carries no description):
 *   only content, label, version and provenance are new.
 * - A row that is not the latest version is refused before any write, naming the latest id.
 * - A row in another chatroom is `DOCUMENT_NOT_FOUND` even though the id exists.
 * - Only the role that published the document may revise it: a sender that differs
 *   from the row's recorded `authorRole` is refused with `INVALID_DOCUMENT_AUTHOR`.
 * - The author matrix still applies: only a role that may publish `kind` may revise it,
 *   and a legacy row (no `kind`) is revised as `note`.
 * - A legacy row records no author, so it keeps the author matrix as its only check:
 *   a revision never claims an author the row did not record.
 */

import type { WithoutSystemFields } from 'convex/server';
import { ConvexError } from 'convex/values';

import { documentMessageFields, resolveDocumentLabel } from './document-event';
import {
  assertContentNotEmpty,
  assertDocumentTemplate,
  assertDocumentWriterActive,
  assertPublishRole,
} from './document-guards';
import { syncDocumentHeader } from './document-header';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { ResolvedChatroom } from '../../../../convex/lib/chatroomTeam';
import { normalizeRole, type DocumentKind } from '../../entities/document';
import { insertChatroomMessage } from '../message/message-read-model';

export interface ReviseDocumentInput {
  /** Already team-structured by the caller. */
  chatroom: ResolvedChatroom;
  sessionId: string;
  documentId: Id<'chatroom_artifacts'>;
  senderRole: string;
  content: string;
}

export interface ReviseDocumentResult {
  documentId: Id<'chatroom_artifacts'>;
  groupId: string;
  version: number;
}

function throwDocumentNotFound(documentId: string): never {
  throw new ConvexError({
    code: 'DOCUMENT_NOT_FOUND',
    message: `Document not found: ${documentId}`,
  });
}

/** The group's current latest row, used only to name it in a stale-version error. */
async function latestIdInGroup(
  ctx: MutationCtx,
  groupId: string
): Promise<Id<'chatroom_artifacts'> | null> {
  const latest = await ctx.db
    .query('chatroom_artifacts')
    .withIndex('by_group_latest', (q) => q.eq('artifactGroupId', groupId).eq('isLatest', true))
    .first();
  return latest?._id ?? null;
}

/** The refusal for a superseded id, naming the group's latest version when one exists. */
async function staleVersionError(
  ctx: MutationCtx,
  row: Doc<'chatroom_artifacts'>,
  documentId: string
): Promise<ConvexError<{ code: 'STALE_DOCUMENT_VERSION'; message: string }>> {
  const latestId = await latestIdInGroup(ctx, row.artifactGroupId);
  const latest = latestId === null ? '' : ` (latest: ${latestId})`;
  return new ConvexError({
    code: 'STALE_DOCUMENT_VERSION',
    message: `Document ${documentId} is not the latest version of its group${latest}. Read the latest version and revise that.`,
  });
}

async function requireReviseTarget(
  ctx: MutationCtx,
  input: ReviseDocumentInput
): Promise<Doc<'chatroom_artifacts'>> {
  const row = await ctx.db.get('chatroom_artifacts', input.documentId);
  if (row === null || row.chatroomId !== input.chatroom._id) {
    throwDocumentNotFound(input.documentId);
  }
  if (row.isLatest) return row;
  throw await staleVersionError(ctx, row, input.documentId);
}

type ArtifactRow = Doc<'chatroom_artifacts'>;

/**
 * Reject a revise by a role other than the row's recorded author.
 *
 * The recorded author is the role that published version 1, so it is the only role
 * that may revise the group. A legacy row recorded no author and keeps the kind
 * matrix as its only check.
 */
function assertRevisionAuthor(row: ArtifactRow, senderRole: string): void {
  if (row.authorRole === undefined || row.authorRole === normalizeRole(senderRole)) return;
  throw new ConvexError({
    code: 'INVALID_DOCUMENT_AUTHOR',
    message: `Role "${senderRole}" may not revise this document: it was published by "${row.authorRole}", and only its author revises it.`,
  });
}

/** The document's kind and author, inherited unchanged; absent on legacy rows. */
function inheritedKindAndAuthor(row: ArtifactRow): Pick<ArtifactRow, 'kind' | 'authorRole'> {
  return {
    ...(row.kind !== undefined ? { kind: row.kind } : {}),
    ...(row.authorRole !== undefined ? { authorRole: row.authorRole } : {}),
  };
}

/** The document's descriptive fields that are inherited unchanged (description is not: it tracks the version). */
function inheritedMetadata(row: ArtifactRow): Pick<ArtifactRow, 'filename' | 'mimeType'> {
  return {
    filename: row.filename,
    ...(row.mimeType !== undefined ? { mimeType: row.mimeType } : {}),
  };
}

/** The row a revision inserts: everything inherited from `row`, plus the new content, label and provenance. */
function nextVersionRow(
  row: Doc<'chatroom_artifacts'>,
  input: ReviseDocumentInput,
  content: string,
  label: string
): WithoutSystemFields<Doc<'chatroom_artifacts'>> {
  return {
    chatroomId: row.chatroomId,
    artifactGroupId: row.artifactGroupId,
    ...inheritedKindAndAuthor(row),
    ...inheritedMetadata(row),
    description: label,
    content,
    version: row.version + 1,
    isLatest: true,
    previousVersionId: row._id,
    createdBy: input.sessionId,
    createdAt: Date.now(),
  };
}

export async function reviseDocument(
  ctx: MutationCtx,
  input: ReviseDocumentInput
): Promise<ReviseDocumentResult> {
  const row = await requireReviseTarget(ctx, input);
  const kind: DocumentKind = row.kind ?? 'note';

  assertPublishRole(input.chatroom, kind, input.senderRole);
  assertRevisionAuthor(row, input.senderRole);
  assertContentNotEmpty(input.content, kind);
  assertDocumentTemplate(kind, input.content);
  await assertDocumentWriterActive(ctx, input.chatroom._id, input.senderRole);

  const storedContent = input.content.trimEnd();
  const label = resolveDocumentLabel({ content: storedContent, filename: row.filename });
  await ctx.db.patch('chatroom_artifacts', row._id, { isLatest: false });
  await syncDocumentHeader(ctx, { ...row, isLatest: false });
  const next = nextVersionRow(row, input, storedContent, label);
  const documentId = await ctx.db.insert('chatroom_artifacts', next);
  await syncDocumentHeader(ctx, { ...next, _id: documentId });
  await insertChatroomMessage(
    ctx,
    documentMessageFields({
      chatroomId: row.chatroomId,
      senderRole: input.senderRole,
      kind,
      label,
      documentId,
      groupId: row.artifactGroupId,
      version: row.version + 1,
    })
  );

  return { documentId, groupId: row.artifactGroupId, version: row.version + 1 };
}
