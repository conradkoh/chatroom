/**
 * Use Case: Revise Document
 *
 * Writes version `n + 1` of an existing document in one mutation: the current row
 * is patched to `isLatest: false` and the next version is inserted. Convex
 * serialises the conflict, so a concurrent revise retries and then fails
 * `STALE_DOCUMENT_VERSION` instead of leaving two latest rows.
 *
 * Constraints:
 * - Group id, kind, author role, filename, description and mimeType are inherited
 *   from the row being revised; only content, version and provenance are new.
 * - A row that is not the latest version is refused before any write, naming the latest id.
 * - A row in another chatroom is `DOCUMENT_NOT_FOUND` even though the id exists.
 * - The author matrix applies to the revision too: only a role that may publish
 *   `kind` may revise it.
 * - A legacy row (no `kind`) is revised as `note`, and keeps no `kind`/`authorRole`
 *   of its own: a revision never claims an author the row did not record.
 */

import type { WithoutSystemFields } from 'convex/server';
import { ConvexError } from 'convex/values';

import {
  assertContentNotEmpty,
  assertDocumentTemplate,
  assertDocumentWriterActive,
  assertPublishRole,
} from './document-guards';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { ResolvedChatroom } from '../../../../convex/lib/chatroomTeam';
import type { DocumentKind } from '../../entities/document';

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

/** The document's kind and author, inherited unchanged; absent on legacy rows. */
function inheritedKindAndAuthor(row: ArtifactRow): Pick<ArtifactRow, 'kind' | 'authorRole'> {
  return {
    ...(row.kind !== undefined ? { kind: row.kind } : {}),
    ...(row.authorRole !== undefined ? { authorRole: row.authorRole } : {}),
  };
}

/** The document's descriptive fields, inherited unchanged. */
function inheritedMetadata(
  row: ArtifactRow
): Pick<ArtifactRow, 'filename' | 'description' | 'mimeType'> {
  return {
    filename: row.filename,
    ...(row.description !== undefined ? { description: row.description } : {}),
    ...(row.mimeType !== undefined ? { mimeType: row.mimeType } : {}),
  };
}

/** The row a revision inserts: everything inherited from `row`, plus the new content and provenance. */
function nextVersionRow(
  row: Doc<'chatroom_artifacts'>,
  input: ReviseDocumentInput
): WithoutSystemFields<Doc<'chatroom_artifacts'>> {
  return {
    chatroomId: row.chatroomId,
    artifactGroupId: row.artifactGroupId,
    ...inheritedKindAndAuthor(row),
    ...inheritedMetadata(row),
    content: input.content.trimEnd(),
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
  assertContentNotEmpty(input.content, kind);
  assertDocumentTemplate(kind, input.content);
  await assertDocumentWriterActive(ctx, input.chatroom._id, input.senderRole);

  await ctx.db.patch('chatroom_artifacts', row._id, { isLatest: false });
  const documentId = await ctx.db.insert('chatroom_artifacts', nextVersionRow(row, input));

  return { documentId, groupId: row.artifactGroupId, version: row.version + 1 };
}
