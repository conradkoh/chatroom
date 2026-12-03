/**
 * Document header projection.
 *
 * `chatroom_documentHeaders` holds one slim row per `chatroom_artifacts` row whose
 * `isLatest` is true — no `content`, no `mimeType`, no `createdBy` — so `documents.list`
 * reads at most `limit` rows instead of every version of every document in the room.
 * This module is the ONLY writer of that table.
 *
 * Invariant H1: a header with `artifactId = A` exists iff artifact `A` exists with
 * `isLatest === true`. The header mirrors the `isLatest` row set exactly, so a legacy
 * group with two latest rows still lists exactly as it did.
 *
 * Invariant H2: a header's fields equal its artifact's projected fields —
 * `kind = artifact.kind ?? 'note'`, and `authorRole`, `filename`, `description`, `version`,
 * `createdAt`, `artifactGroupId` and `chatroomId` copied. A legacy row therefore lists as
 * `note` / `unknown`, exactly as before.
 *
 * Ordering equivalence: the header is written in the same mutation as its artifact, so the
 * `_creationTime` that ends every Convex index orders headers the way the old in-memory
 * `_creationTime desc` tie-break ordered artifacts. Backfilled headers are inserted in
 * artifact `_creationTime` order, because the migration pages the source table by creation
 * time.
 *
 * Lifecycle: written when an artifact row is inserted (publish, revise, import, backfill)
 * and deleted when a revision supersedes a row. Artifact fields other than `isLatest` are
 * immutable in production, so a patch is repair work only.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { omitUndefined } from '../../../../convex/lib/omitUndefined';
import type { DocumentKind } from '../../entities/document';

/** The artifact fields the header mirrors; a whole `Doc<'chatroom_artifacts'>` satisfies it. */
type DocumentHeaderSource = Pick<
  Doc<'chatroom_artifacts'>,
  | '_id'
  | 'chatroomId'
  | 'artifactGroupId'
  | 'kind'
  | 'authorRole'
  | 'filename'
  | 'description'
  | 'version'
  | 'isLatest'
  | 'createdAt'
>;

/** Builds the slim projection row; shared by the insert and patch paths. */
function toDocumentHeader(artifact: DocumentHeaderSource) {
  return omitUndefined({
    artifactId: artifact._id,
    chatroomId: artifact.chatroomId,
    artifactGroupId: artifact.artifactGroupId,
    kind: artifact.kind ?? 'note',
    authorRole: artifact.authorRole,
    filename: artifact.filename,
    description: artifact.description,
    version: artifact.version,
    createdAt: artifact.createdAt,
  });
}

/** Header fields mirrored from the artifact; `artifactId` is the identity and is not diffed. */
const HEADER_FIELDS = [
  'chatroomId',
  'artifactGroupId',
  'kind',
  'authorRole',
  'filename',
  'description',
  'version',
  'createdAt',
] as const;

function readHeader(ctx: MutationCtx, artifactId: DocumentHeaderSource['_id']) {
  return ctx.db
    .query('chatroom_documentHeaders')
    .withIndex('by_artifactId', (q) => q.eq('artifactId', artifactId))
    .first();
}

function headerDiffers(
  existing: Doc<'chatroom_documentHeaders'>,
  header: ReturnType<typeof toDocumentHeader>
): boolean {
  return HEADER_FIELDS.some((field) => existing[field] !== header[field]);
}

async function deleteHeaderRow(
  ctx: MutationCtx,
  existing: Doc<'chatroom_documentHeaders'> | null
): Promise<void> {
  if (existing) await ctx.db.delete('chatroom_documentHeaders', existing._id);
}

async function upsertHeaderRow(
  ctx: MutationCtx,
  existing: Doc<'chatroom_documentHeaders'> | null,
  artifact: DocumentHeaderSource
): Promise<void> {
  const header = toDocumentHeader(artifact);

  if (!existing) {
    await ctx.db.insert('chatroom_documentHeaders', header);
    return;
  }

  if (headerDiffers(existing, header)) {
    // Set authorRole and description explicitly (possibly undefined) so a value the source
    // no longer carries is removed; patch leaves unspecified fields unchanged.
    await ctx.db.patch('chatroom_documentHeaders', existing._id, {
      ...header,
      authorRole: artifact.authorRole,
      description: artifact.description,
    });
  }
}

/**
 * Keeps the header equal to `artifact`: present iff `isLatest`, fields as projected.
 * Idempotent — an unchanged row writes nothing. Call it in the same mutation as every
 * write that inserts an artifact or changes its `isLatest`.
 */
export async function syncDocumentHeader(
  ctx: MutationCtx,
  artifact: DocumentHeaderSource
): Promise<void> {
  const existing = await readHeader(ctx, artifact._id);

  if (!artifact.isLatest) {
    await deleteHeaderRow(ctx, existing);
    return;
  }

  await upsertHeaderRow(ctx, existing, artifact);
}

/**
 * Newest-first latest headers for a room, optionally one kind. Reads at most `limit` rows:
 * the list never touches `chatroom_artifacts`, so an artifact without a header is absent
 * (absence is authoritative; the backfill repairs it).
 */
export function listDocumentHeaders(
  ctx: QueryCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; kind?: DocumentKind | undefined; limit: number }
): Promise<Doc<'chatroom_documentHeaders'>[]> {
  const { chatroomId, kind, limit } = input;
  if (kind === undefined) {
    return ctx.db
      .query('chatroom_documentHeaders')
      .withIndex('by_chatroom_createdAt', (q) => q.eq('chatroomId', chatroomId))
      .order('desc')
      .take(limit);
  }
  return ctx.db
    .query('chatroom_documentHeaders')
    .withIndex('by_chatroom_kind_createdAt', (q) => q.eq('chatroomId', chatroomId).eq('kind', kind))
    .order('desc')
    .take(limit);
}
