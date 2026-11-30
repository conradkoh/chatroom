/**
 * Document guards — the refusals every document write shares.
 *
 * `publishDocument` and `reviseDocument` run the same kind, author, content, PRD
 * template and active-task checks in the same order. Keeping them here means the
 * two writers cannot drift and there is exactly one author check in the backend.
 *
 * Constraints:
 * - Every guard throws a structured `ConvexError` with a registered code.
 * - No guard writes; a refused write therefore stores nothing.
 * - `assertDocumentKind` is the mirrored counterpart of the `document` CLI
 *   pre-check: it is not reachable through `documents.publish`'s validator today,
 *   but it keeps the use case safe for a direct caller (the CLI in package 2).
 */

import { ConvexError } from 'convex/values';

import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { ResolvedChatroom } from '../../../../convex/lib/chatroomTeam';
import {
  describeDocumentAuthors,
  DOCUMENT_KINDS,
  isDocumentAuthor,
  isDocumentKind,
  type DocumentKind,
} from '../../entities/document';
import { parsePrd } from '../../prd/parse-prd';
import { assertSenderHasActiveTask, assertValidSenderRole } from '../message/message-sender-guards';

/** Reject a kind that cannot be published (`plan`/`grounding` are message types). */
function assertDocumentKind(kind: string): asserts kind is DocumentKind {
  if (isDocumentKind(kind)) return;
  throw new ConvexError({
    code: 'INVALID_DOCUMENT_KIND',
    message: `"${kind}" is not a publishable document kind. Publishable kinds: ${DOCUMENT_KINDS.join(', ')}.`,
  });
}

/** Reject a sender the matrix does not allow for this kind. */
function assertDocumentAuthor(kind: DocumentKind, senderRole: string): void {
  if (isDocumentAuthor(kind, senderRole)) return;
  throw new ConvexError({
    code: 'INVALID_DOCUMENT_AUTHOR',
    message: `Role "${senderRole}" may not publish a "${kind}" document. Allowed roles: ${describeDocumentAuthors(kind)}.`,
  });
}

/** Reject blank content. Length is checked by `parsePrd` (`PRD_TOO_LONG`). */
export function assertContentNotEmpty(content: string, kind: DocumentKind): void {
  if (content.trim().length > 0) return;
  throw new ConvexError({
    code: 'EMPTY_CONTENT',
    message: `Document content cannot be empty (kind "${kind}")`,
  });
}

/** Run the machine-checked PRD template for `prd` documents; other kinds are free-form. */
export function assertDocumentTemplate(kind: DocumentKind, content: string): void {
  if (kind !== 'prd') return;
  const parsed = parsePrd(content);
  if (parsed.ok) return;
  throw new ConvexError({
    code: 'INVALID_PRD',
    message: 'PRD does not match the PRD template',
    errors: parsed.errors.map((error) => ({ ...error })),
  });
}

/** Reject a sender with no active task; the shared guard names the document write path. */
export function assertDocumentWriterActive(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  senderRole: string
): Promise<void> {
  return assertSenderHasActiveTask(ctx, chatroomId, senderRole, 'document publish/revise');
}

/** The composed first-write guard chain: role → kind → author. */
export function assertPublishRole(
  chatroom: ResolvedChatroom,
  kind: DocumentKind,
  senderRole: string
): void {
  assertValidSenderRole(chatroom, senderRole);
  assertDocumentKind(kind);
  assertDocumentAuthor(kind, senderRole);
}
