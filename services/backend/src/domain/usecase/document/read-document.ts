/**
 * Read Document
 *
 * The one resolver for cited substance: a document version id (any version of a
 * group), a `type: 'plan'` message id, or a `type: 'grounding'` message id — all
 * projected into one `DocumentView`.
 *
 * Constraints:
 * - Read-only. The caller authorises the room before calling, and every lookup is
 *   filtered by `chatroomId`, so another room's id resolves to null.
 * - `resolveLatestArtifact` is the latest-row lookup shared with
 *   `artifacts.get`/`artifacts.getMany`, and `latestArtifactOfGroup` is its shared
 *   body (also used by the history document renderer): the "one isLatest row per
 *   group" invariant is resolved in exactly one place.
 * - Plans are immutable messages: `version` is 1 and the advisory supersede links
 *   come from the shared `findSupersedingPlan` scan.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import type { DocumentReadKind } from '../../entities/document';
import { findSupersedingPlan } from '../message/find-superseding-plan';

export interface DocumentView {
  id: string;
  kind: DocumentReadKind;
  /** The role that authored it; `unknown` for rows published before authorRole existed. */
  ownerRole: string;
  /** Stored version for documents; 1 for plans and groundings (immutable). */
  version: number;
  createdAt: number;
  content: string;
  filename?: string | undefined;
  description?: string | undefined;
  /** Artifacts only: the version group this document belongs to. */
  groupId?: string | undefined;
  /** Plans only. */
  supersedes?: string | null | undefined;
  /** Plans only: advisory link to a later plan by the same role. */
  supersededBy?: string | null | undefined;
}

/**
 * The `isLatest` row of an artifact group, or `null` when the group has none
 * (inconsistent data). The one place the "one isLatest row per group" invariant is
 * resolved; `resolveLatestArtifact` and the history renderer both call it.
 */
export async function latestArtifactOfGroup(
  ctx: QueryCtx,
  artifactGroupId: string
): Promise<Doc<'chatroom_artifacts'> | null> {
  return ctx.db
    .query('chatroom_artifacts')
    .withIndex('by_group_latest', (q) =>
      q.eq('artifactGroupId', artifactGroupId).eq('isLatest', true)
    )
    .first();
}

/**
 * The latest row of an artifact's group. Falls back to the requested row when a
 * group has no latest row (inconsistent data), which is today's behaviour.
 */
export async function resolveLatestArtifact(
  ctx: QueryCtx,
  artifactId: Id<'chatroom_artifacts'>
): Promise<Doc<'chatroom_artifacts'> | null> {
  const row = await ctx.db.get('chatroom_artifacts', artifactId);
  if (row === null || row.isLatest) return row;
  const latest = await latestArtifactOfGroup(ctx, row.artifactGroupId);
  return latest ?? row;
}

function artifactView(row: Doc<'chatroom_artifacts'>): DocumentView {
  return {
    id: row._id,
    kind: row.kind ?? 'note',
    ownerRole: row.authorRole ?? 'unknown',
    version: row.version,
    createdAt: row.createdAt,
    content: row.content,
    filename: row.filename,
    ...(row.description !== undefined ? { description: row.description } : {}),
    groupId: row.artifactGroupId,
  };
}

async function readArtifactDocument(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  artifactId: Id<'chatroom_artifacts'>
): Promise<DocumentView | null> {
  const row = await resolveLatestArtifact(ctx, artifactId);
  return row !== null && row.chatroomId === chatroomId ? artifactView(row) : null;
}

function planView(
  row: Doc<'chatroom_messages'>,
  successor: Doc<'chatroom_messages'> | null
): DocumentView {
  return {
    id: row._id,
    kind: 'plan',
    ownerRole: row.senderRole,
    version: 1,
    createdAt: row._creationTime,
    content: row.content,
    supersedes: row.supersedesPlanId ?? null,
    supersededBy: successor?._id ?? null,
  };
}

function groundingView(row: Doc<'chatroom_messages'>): DocumentView {
  return {
    id: row._id,
    kind: 'grounding',
    ownerRole: row.senderRole,
    version: 1,
    createdAt: row._creationTime,
    content: row.content,
  };
}

/**
 * Project a message row as a plan or a grounding. The `type` discriminant is read
 * directly rather than through `isPlanInChatroom` / `isGroundingInChatroom`: their
 * type predicates narrow a failed check to `never`, which would make the second
 * check unreachable to the compiler.
 */
async function projectMessage(
  ctx: QueryCtx,
  row: Doc<'chatroom_messages'>
): Promise<DocumentView | null> {
  if (row.type === 'plan') return planView(row, await findSupersedingPlan(ctx, row));
  if (row.type === 'grounding') return groundingView(row);
  return null;
}

async function readMessageDocument(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  messageId: Id<'chatroom_messages'>
): Promise<DocumentView | null> {
  const row = await ctx.db.get('chatroom_messages', messageId);
  if (row === null || row.chatroomId !== chatroomId) return null;
  return await projectMessage(ctx, row);
}

/** Resolve a document id, a plan id or a grounding id in `chatroomId`; null when nothing matches. */
export async function readDocument(
  ctx: QueryCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; documentId: string }
): Promise<DocumentView | null> {
  const artifactId = ctx.db.normalizeId('chatroom_artifacts', input.documentId);
  if (artifactId !== null) return await readArtifactDocument(ctx, input.chatroomId, artifactId);
  const messageId = ctx.db.normalizeId('chatroom_messages', input.documentId);
  if (messageId === null) return null;
  return await readMessageDocument(ctx, input.chatroomId, messageId);
}
