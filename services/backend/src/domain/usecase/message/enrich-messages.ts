// Moved unchanged from convex/messages.ts; its complexity is pre-existing.
// fallow-ignore-file complexity
/**
 * Message enrichment — resolves stored attachment references into the flat
 * arrays carried on the canonical {@link Message} wire shape, and projects a
 * stored row onto that shape.
 *
 * Stored rows keep `attachedTaskIds`, `attachedBacklogItemIds`, … The wire
 * carries resolved `attachedTasks`, `attachedBacklogItems`, … instead. Agent
 * history surfaces opt into document-body resolution (`documents`), which reads
 * the pinned artifact version's bounded excerpt for the batch it is handed.
 */

import { planDocumentExcerpts, selectDocumentBodyCandidates } from './document-history';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { documentFilenameStem } from '../../entities/document';
import type { AttachedFileView } from '../../entities/file-attachment';
import type { Message } from '../../entities/message';
import type {
  DeliveryDocumentBody,
  DeliveryDocumentReference,
} from '../../entities/message-attachments';
import { latestArtifactOfGroup } from '../document/read-document';

/** The resolved attachment slice of the wire shape. */
export type ResolvedAttachments = Pick<
  Message,
  | 'attachedTasks'
  | 'attachedBacklogItems'
  | 'attachedMessages'
  | 'attachedDocuments'
  | 'attachedFiles'
  | 'attachedSnippets'
  | 'attachedCodesketches'
>;

/**
 * Stored attachment references. Structural so it accepts both
 * `chatroom_messages` rows and `chatroom_messageQueue` rows.
 */
type AttachmentRefs = {
  chatroomId: Id<'chatroom_rooms'>;
  attachedTaskIds?: Id<'chatroom_tasks'>[] | undefined;
  attachedBacklogItemIds?: Id<'chatroom_backlog'>[] | undefined;
  attachedMessageIds?: Id<'chatroom_messages'>[] | undefined;
  attachedArtifactIds?: Id<'chatroom_artifacts'>[] | undefined;
  attachedFileIds?: Id<'chatroom_fileAttachments'>[] | undefined;
  attachedSnippets?:
    { reference: string; fileSource: string; selectedContent: string }[] | undefined;
  attachedCodesketches?: { name: string; files: { path: string; content: string }[] }[] | undefined;
  startInNewSession?: boolean | undefined;
};

/** Keep task and message references in the addressed room, and backlog references in its resolved backlog room. */
export async function filterOwnedAttachmentIds<
  T extends 'chatroom_tasks' | 'chatroom_backlog' | 'chatroom_messages',
>(
  ctx: QueryCtx,
  table: T,
  chatroomId: Id<'chatroom_rooms'>,
  ids: Id<T>[] | undefined,
  backlogChatroomId?: Id<'chatroom_rooms'> | null
): Promise<Id<T>[] | undefined> {
  if (!ids) return undefined;
  const ownerChatroomId = table === 'chatroom_backlog' ? backlogChatroomId : chatroomId;
  if (table === 'chatroom_backlog' && ownerChatroomId == null) return [];
  const rows = await Promise.all(ids.map((id) => ctx.db.get(table, id)));
  return ids.filter((_, index) => rows[index]?.chatroomId === ownerChatroomId);
}

/** The stored label of a document version; a pre-feature artifact falls back as decision 13 records. */
function referenceLabel(row: Doc<'chatroom_artifacts'>): string {
  return row.description?.trim() || documentFilenameStem(row.filename) || (row.kind ?? 'note');
}

/**
 * Resolves `attachedArtifactIds` — the document versions a handoff references —
 * into one entry per stored id, in stored order. Reads no body.
 *
 * Constraints:
 * - Room-checked: a row belonging to another room is stated as `foreign` and
 *   exposes no filename, label, description or body; a missing row is `missing`.
 *   Nothing throws, so the envelope never breaks on damaged data.
 * - `currentVersion` is the group's latest, stated only when it differs, so a
 *   pinned reference to a superseded version says so without substituting it.
 */
async function resolveDocumentReferences(
  ctx: QueryCtx,
  msg: AttachmentRefs,
  cache: Map<string, number | null>
): Promise<DeliveryDocumentReference[] | undefined> {
  const ids = msg.attachedArtifactIds;
  if (!ids || ids.length === 0) return undefined;
  const references: DeliveryDocumentReference[] = [];
  for (const id of ids) {
    const row = await ctx.db.get('chatroom_artifacts', id);
    if (row === null) {
      references.push({ status: 'missing', _id: id });
      continue;
    }
    if (row.chatroomId !== msg.chatroomId) {
      references.push({ status: 'foreign', _id: id });
      continue;
    }
    const currentVersion = await currentVersionOf(ctx, row, cache);
    references.push({
      status: 'available',
      _id: row._id,
      kind: row.kind ?? 'note',
      label: referenceLabel(row),
      authorRole: row.authorRole ?? 'unknown',
      version: row.version,
      currentVersion: currentVersion === row.version ? null : currentVersion,
    });
  }
  return references;
}

/**
 * Resolves attachment IDs on a message into full attachment details.
 * Shared by listQueued to avoid duplication.
 */
export async function enrichMessageAttachments(
  ctx: QueryCtx,
  msg: AttachmentRefs,
  backlogChatroomId?: Id<'chatroom_rooms'> | null
): Promise<ResolvedAttachments> {
  // Resolve attached tasks
  let attachedTasks: { _id: string; content: string; backlogStatus: string }[] | undefined;
  if (msg.attachedTaskIds && msg.attachedTaskIds.length > 0) {
    const tasks = await Promise.all(
      msg.attachedTaskIds.map((taskId) => ctx.db.get('chatroom_tasks', taskId))
    );
    attachedTasks = tasks
      .filter((t): t is NonNullable<typeof t> => t !== null && t.chatroomId === msg.chatroomId)
      .map((t) => ({ _id: t._id, content: t.content, backlogStatus: t.status }));
  }

  // Resolve attached backlog items
  let attachedBacklogItems: { id: string; content: string; status: string }[] | undefined;
  if (msg.attachedBacklogItemIds && msg.attachedBacklogItemIds.length > 0) {
    const items = backlogChatroomId
      ? await Promise.all(
          msg.attachedBacklogItemIds.map((itemId) => ctx.db.get('chatroom_backlog', itemId))
        )
      : [];
    attachedBacklogItems = items
      .filter(
        (i): i is NonNullable<typeof i> =>
          backlogChatroomId != null &&
          i !== null &&
          i.chatroomId === backlogChatroomId &&
          i.status !== 'deleted'
      )
      .map((i) => ({ id: i._id, content: i.content, status: i.status }));
  }

  // Resolve attached messages
  let attachedMessages:
    { _id: string; content: string; senderRole: string; _creationTime: number }[] | undefined;
  if (msg.attachedMessageIds && msg.attachedMessageIds.length > 0) {
    const msgs = await Promise.all(
      msg.attachedMessageIds.map((msgId) => ctx.db.get('chatroom_messages', msgId))
    );
    attachedMessages = msgs
      .filter((m): m is NonNullable<typeof m> => m !== null && m.chatroomId === msg.chatroomId)
      .map((m) => ({
        _id: m._id,
        content: m.content,
        senderRole: m.senderRole,
        _creationTime: m._creationTime,
      }));
  }

  // Resolve attached document references (a handoff's `--attach-document` ids).
  const attachedDocuments = await resolveDocumentReferences(
    ctx,
    msg,
    new Map<string, number | null>()
  );

  // Resolve attached files (uploaded files bound to a user handoff). Reads are
  // metadata-only: never expose storage ids or URLs on the message.
  let attachedFiles: AttachedFileView[] | undefined;
  const attachedFileIds = msg.attachedFileIds;
  if (attachedFileIds && attachedFileIds.length > 0) {
    attachedFiles = [];
    for (const fileId of attachedFileIds) {
      const file = await ctx.db.get('chatroom_fileAttachments', fileId);
      attachedFiles.push(
        file && file.status === 'attached'
          ? {
              _id: file._id,
              status: 'available',
              filename: file.filename,
              mimeType: file.mimeType,
              sizeBytes: file.sizeBytes,
            }
          : { _id: fileId, status: 'removed' }
      );
    }
  }

  return {
    ...(attachedTasks && attachedTasks.length > 0 && { attachedTasks }),
    ...(attachedBacklogItems && attachedBacklogItems.length > 0 && { attachedBacklogItems }),
    ...(attachedDocuments && attachedDocuments.length > 0 && { attachedDocuments }),
    ...(attachedFiles && attachedFiles.length > 0 && { attachedFiles }),
    ...(attachedMessages && attachedMessages.length > 0 && { attachedMessages }),
    ...(msg.attachedSnippets?.length && { attachedSnippets: msg.attachedSnippets }),
    ...(msg.attachedCodesketches?.length && { attachedCodesketches: msg.attachedCodesketches }),
  };
}

/**
 * Picks exactly the Message fields. Replaces the whole-document spread, so
 * internal/deprecated columns never reach the wire.
 */
function toMessage(doc: Doc<'chatroom_messages'>, attachments: ResolvedAttachments): Message {
  return {
    _id: doc._id,
    _creationTime: doc._creationTime,
    type: doc.type,
    senderRole: doc.senderRole,
    targetRole: doc.targetRole,
    content: doc.content,
    taskId: doc.taskId,
    startInNewSession: doc.startInNewSession,
    taskOriginMessageId: doc.taskOriginMessageId,
    acknowledgedAt: doc.acknowledgedAt,
    completedAt: doc.completedAt,
    sourcePlatform: doc.sourcePlatform,
    scheduledPromptId: doc.scheduledPromptId,
    senderAgent: doc.senderAgent,
    supersedesPlanId: doc.supersedesPlanId,
    contextCreatedBy: doc.contextCreatedBy,
    documentId: doc.documentId,
    documentGroupId: doc.documentGroupId,
    documentVersion: doc.documentVersion,
    documentKind: doc.documentKind,
    documentLabel: doc.documentLabel,
    ...attachments,
  };
}

/** What a caller opts into. Bodies are the webapp's excluded case: they are big and reactive. */
export interface EnrichMessagesOptions {
  /** Resolve the pinned document body for `type: 'document'` rows (agent history surfaces only). */
  documents?: boolean | undefined;
  /** Backlog owner already authorized by the calling endpoint; null means the parent was deleted. */
  backlogChatroomId?: Id<'chatroom_rooms'> | null | undefined;
}

type DocumentRow = Doc<'chatroom_messages'>;

/** A `type: 'document'` row whose pinned artifact id and version are present. */
type ReadableDocumentRow = DocumentRow & {
  documentId: Id<'chatroom_artifacts'>;
  documentVersion: number;
};

/** The group's latest version, cached per set so two rows of one group cost one lookup. */
async function latestVersionOfGroup(
  ctx: QueryCtx,
  artifactGroupId: string,
  cache: Map<string, number | null>
): Promise<number | null> {
  if (cache.has(artifactGroupId)) return cache.get(artifactGroupId) ?? null;
  const latest = await latestArtifactOfGroup(ctx, artifactGroupId);
  const version = latest?.version ?? null;
  cache.set(artifactGroupId, version);
  return version;
}

/** The current version stated beside the pinned one; the pinned row's own version when latest. */
async function currentVersionOf(
  ctx: QueryCtx,
  artifact: Doc<'chatroom_artifacts'>,
  cache: Map<string, number | null>
): Promise<number> {
  if (artifact.isLatest) return artifact.version;
  return (await latestVersionOfGroup(ctx, artifact.artifactGroupId, cache)) ?? artifact.version;
}

/**
 * The document-body verdict for every `type: 'document'` row in one rendered set.
 * Reads at most `DOCUMENT_RENDER_MAX_BODIES` artifacts (newest first), room-checks
 * each one, and allocates the per-set character budget across them.
 */
async function resolveDocumentBodies(
  ctx: QueryCtx,
  docs: readonly DocumentRow[]
): Promise<Map<string, DeliveryDocumentBody>> {
  const verdicts = new Map<string, DeliveryDocumentBody>();
  const rows = docs.filter(
    (doc): doc is ReadableDocumentRow =>
      doc.type === 'document' && doc.documentId !== undefined && doc.documentVersion !== undefined
  );
  if (rows.length === 0) return verdicts;

  const candidates = selectDocumentBodyCandidates(rows);
  const cache = new Map<string, number | null>();
  const read = await Promise.all(
    candidates.map(async (row) => {
      const artifact = await ctx.db.get('chatroom_artifacts', row.documentId);
      // Missing, or another room's row: stated as unavailable, never thrown, never leaked.
      if (artifact === null || artifact.chatroomId !== row.chatroomId)
        return { row, readable: null };
      return {
        row,
        readable: { artifact, currentVersion: await currentVersionOf(ctx, artifact, cache) },
      };
    })
  );

  const excerpts = planDocumentExcerpts(
    read.flatMap((entry) =>
      entry.readable === null ? [] : [{ key: entry.row._id, body: entry.readable.artifact.content }]
    )
  );

  const readById = new Map(read.map((entry) => [entry.row._id, entry]));
  for (const row of rows) {
    const entry = readById.get(row._id);
    // Outside the per-set body cap: never read, stated as not rendered (never unavailable).
    if (entry === undefined) {
      verdicts.set(row._id, { status: 'not-rendered', version: row.documentVersion });
      continue;
    }
    if (entry.readable === null) {
      verdicts.set(row._id, { status: 'unavailable', version: row.documentVersion });
      continue;
    }
    const excerpt = excerpts.get(row._id);
    if (excerpt === undefined || excerpt === 'omitted') {
      verdicts.set(row._id, { status: 'not-rendered', version: entry.readable.artifact.version });
      continue;
    }
    verdicts.set(row._id, {
      status: 'rendered',
      version: entry.readable.artifact.version,
      currentVersion: entry.readable.currentVersion,
      text: excerpt.text,
      truncated: excerpt.truncated,
    });
  }
  return verdicts;
}

/** Projects stored rows onto the canonical wire shape. */
export async function enrichMessages(
  ctx: QueryCtx,
  docs: Doc<'chatroom_messages'>[],
  options: EnrichMessagesOptions = {}
): Promise<Message[]> {
  const documentBodies = options.documents ? await resolveDocumentBodies(ctx, docs) : undefined;
  return Promise.all(
    docs.map(async (doc) => {
      const message = toMessage(
        doc,
        await enrichMessageAttachments(ctx, doc, options.backlogChatroomId)
      );
      const documentBody = documentBodies?.get(doc._id);
      return documentBody === undefined ? message : { ...message, documentBody };
    })
  );
}
