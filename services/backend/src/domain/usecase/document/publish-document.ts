/**
 * Use Case: Publish Document
 *
 * Stores version 1 of a chatroom document: a `chatroom_artifacts` row carrying the
 * typed `kind` and the author's role, plus its `type: 'document'` timeline row.
 * Both rows are written in one mutation, so a published document is always
 * announced exactly once.
 *
 * Constraints:
 * - The caller MUST pass an already team-structured chatroom (see
 *   `withActiveTeamStructure`), so role validation stays a pure read.
 * - Refusals run in a fixed order before any write, so a refused publish stores
 *   nothing: role → kind → author → content → PRD template → active task.
 * - `authorRole` is always the caller's `senderRole` (lower-cased); it is never an argument.
 * - The content is stored `trimEnd()`ed, exactly like plans and groundings.
 * - `description` is the version's display label, not caller-only metadata: it is resolved
 *   once here (supplied description → first unfenced H1 → filename stem → 'Untitled document')
 *   and the same string is written to the artifact and to the timeline row's `documentLabel`.
 */

import { documentMessageFields, resolveDocumentLabel } from './document-event';
import {
  assertContentNotEmpty,
  assertDocumentTemplate,
  assertDocumentWriterActive,
  assertPublishRole,
} from './document-guards';
import { syncDocumentHeader } from './document-header';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { ResolvedChatroom } from '../../../../convex/lib/chatroomTeam';
import { normalizeRole, type DocumentKind } from '../../entities/document';
import { insertChatroomMessage } from '../message/message-read-model';

export interface PublishDocumentInput {
  /** Already team-structured by the caller (`withActiveTeamStructure`). */
  chatroom: ResolvedChatroom;
  sessionId: string;
  senderRole: string;
  kind: DocumentKind;
  filename?: string | undefined;
  description?: string | undefined;
  content: string;
}

export interface PublishDocumentResult {
  documentId: Id<'chatroom_artifacts'>;
  groupId: string;
  kind: DocumentKind;
  version: 1;
}

export async function publishDocument(
  ctx: MutationCtx,
  input: PublishDocumentInput
): Promise<PublishDocumentResult> {
  const chatroomId = input.chatroom._id;
  assertPublishRole(input.chatroom, input.kind, input.senderRole);
  assertContentNotEmpty(input.content, input.kind);
  assertDocumentTemplate(input.kind, input.content);
  await assertDocumentWriterActive(ctx, chatroomId, input.senderRole);

  const storedContent = input.content.trimEnd();
  const filename = input.filename ?? `${input.kind}.md`;
  const label = resolveDocumentLabel({
    ...(input.description !== undefined ? { description: input.description } : {}),
    content: storedContent,
    filename,
  });
  const groupId = crypto.randomUUID();
  const row = {
    chatroomId,
    artifactGroupId: groupId,
    kind: input.kind,
    authorRole: normalizeRole(input.senderRole),
    filename,
    description: label, // the version's display label, always present
    mimeType: 'text/markdown',
    content: storedContent,
    version: 1,
    isLatest: true,
    createdBy: input.sessionId,
    createdAt: Date.now(),
  };
  const documentId = await ctx.db.insert('chatroom_artifacts', row);
  await syncDocumentHeader(ctx, { ...row, _id: documentId });

  await insertChatroomMessage(
    ctx,
    documentMessageFields({
      chatroomId,
      senderRole: input.senderRole,
      kind: input.kind,
      label,
      documentId,
      groupId,
      version: 1,
    })
  );

  return { documentId, groupId, kind: input.kind, version: 1 };
}
