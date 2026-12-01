// Moved unchanged from convex/messages.ts; its complexity is pre-existing.
// fallow-ignore-file complexity
/**
 * Message enrichment — resolves stored attachment references into the flat
 * arrays carried on the canonical {@link Message} wire shape, and projects a
 * stored row onto that shape.
 *
 * Stored rows keep `attachedTaskIds`, `attachedBacklogItemIds`, … The wire
 * carries resolved `attachedTasks`, `attachedBacklogItems`, … instead.
 * Document reads are opt-in, separate and never additive:
 * - `documents` resolves the pinned artifact version's bounded excerpt for agent
 *   history surfaces (2 000 characters, six documents, 12 000 per returned set).
 * - `documentPreviews` resolves the smaller webapp-feed preview (240 characters, six
 *   previews, 1 440 per returned set) from pinned-artifact primary-key gets only.
 * A caller that sets both gets the history body only.
 */

import {
  DOCUMENT_EXCERPT_MARKER,
  DOCUMENT_PREVIEW_MAX_BODIES,
  DOCUMENT_PREVIEW_MAX_CHARS,
  DOCUMENT_PREVIEW_MAX_CHARS_PER_SET,
  documentPreviewSource,
  planDocumentExcerpts,
  selectDocumentBodyCandidates,
  type DocumentExcerpt,
} from './document-history';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { documentFilenameStem } from '../../entities/document';
import type { AttachedFileView } from '../../entities/file-attachment';
import type { Message } from '../../entities/message';
import type {
  DeliveryDocumentBody,
  DeliveryDocumentPreview,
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
  startInNewSession?: boolean | undefined;
};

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
  msg: AttachmentRefs
): Promise<ResolvedAttachments> {
  // Resolve attached tasks
  let attachedTasks: { _id: string; content: string; backlogStatus: string }[] | undefined;
  if (msg.attachedTaskIds && msg.attachedTaskIds.length > 0) {
    const tasks = await Promise.all(
      msg.attachedTaskIds.map((taskId) => ctx.db.get('chatroom_tasks', taskId))
    );
    attachedTasks = tasks
      .filter((t): t is NonNullable<typeof t> => t !== null)
      .map((t) => ({ _id: t._id, content: t.content, backlogStatus: t.status }));
  }

  // Resolve attached backlog items
  let attachedBacklogItems: { id: string; content: string; status: string }[] | undefined;
  if (msg.attachedBacklogItemIds && msg.attachedBacklogItemIds.length > 0) {
    const items = await Promise.all(
      msg.attachedBacklogItemIds.map((itemId) => ctx.db.get('chatroom_backlog', itemId))
    );
    attachedBacklogItems = items
      .filter((i): i is NonNullable<typeof i> => i !== null && i.status !== 'deleted')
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
      .filter((m): m is NonNullable<typeof m> => m !== null)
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

/**
 * What a caller opts into. The two document reads are separate modes: history bodies
 * (`documents`) are large and reactive, so only agent history surfaces ask for them;
 * the webapp feed asks for the bounded `documentPreviews` projection instead. A
 * request that sets both resolves bodies only, once.
 */
export interface EnrichMessagesOptions {
  /** Resolve the pinned document body for `type: 'document'` rows (agent history surfaces only). */
  documents?: boolean | undefined;
  /** Resolve the bounded preview for `type: 'document'` rows (webapp feed only; ignored when `documents` is set). */
  documentPreviews?: boolean | undefined;
}

type DocumentRow = Doc<'chatroom_messages'>;

/** A `type: 'document'` row whose pinned artifact id and version are both present. */
type ReadableDocumentRow = DocumentRow & {
  documentId: Id<'chatroom_artifacts'>;
  documentVersion: number;
};

/** A row the document reads can resolve; a pre-feature row without id or version cannot. */
function isReadableDocumentRow(doc: DocumentRow): doc is ReadableDocumentRow {
  return (
    doc.type === 'document' && doc.documentId !== undefined && doc.documentVersion !== undefined
  );
}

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
  const rows = docs.filter(isReadableDocumentRow);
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

/**
 * The preview projection for one returned set (a fetch batch or a tail response).
 *
 * Constraints:
 * - At most `DOCUMENT_PREVIEW_MAX_BODIES` newest eligible rows are read, and each
 *   selected row consumes its slot even when its artifact is missing, foreign,
 *   version-mismatched or blank. No replacement candidate is scanned.
 * - Exactly one pinned-artifact primary-key get per candidate and nothing else: no
 *   `readDocument`, `currentVersionOf`, `latestArtifactOfGroup` or group-latest range
 *   query runs here. A corrupt reference degrades to no preview, never to the group's
 *   latest version.
 * - Missing, foreign, version-mismatched, blank and title-only references are simply
 *   absent from the returned map: the row keeps its stored label, content and version
 *   and needs no status entry.
 */
async function resolveDocumentPreviews(
  ctx: QueryCtx,
  docs: readonly DocumentRow[]
): Promise<Map<string, DeliveryDocumentPreview>> {
  const previews = new Map<string, DeliveryDocumentPreview>();
  const rows = docs.filter(isReadableDocumentRow);
  if (rows.length === 0) return previews;

  const candidates = selectDocumentBodyCandidates(rows, DOCUMENT_PREVIEW_MAX_BODIES);
  const read = await Promise.all(
    candidates.map(async (row) => {
      const artifact = await ctx.db.get('chatroom_artifacts', row.documentId);
      // Missing, another room's row, or an inconsistent announced version: no preview
      // rather than unrelated text, never thrown, never leaked.
      if (artifact === null) return null;
      if (artifact.chatroomId !== row.chatroomId) return null;
      if (artifact.version !== row.documentVersion) return null;
      return { row, source: documentPreviewSource(artifact.content) };
    })
  );

  const excerpts = planDocumentExcerpts(
    read.flatMap((entry) => (entry === null ? [] : [{ key: entry.row._id, body: entry.source }])),
    DOCUMENT_PREVIEW_MAX_CHARS_PER_SET,
    DOCUMENT_PREVIEW_MAX_CHARS
  );

  for (const entry of read) {
    if (entry === null) continue;
    const excerpt = excerpts.get(entry.row._id);
    if (excerpt === undefined || excerpt === 'omitted') continue;
    previews.set(entry.row._id, {
      version: entry.row.documentVersion,
      text: previewText(excerpt),
      truncated: excerpt.truncated,
    });
  }
  return previews;
}

/** The preview text: no history marker, and no unpaired half of a surrogate pair. */
function previewText(excerpt: DocumentExcerpt): string {
  const text =
    excerpt.truncated && excerpt.text.endsWith(DOCUMENT_EXCERPT_MARKER)
      ? excerpt.text.slice(0, -DOCUMENT_EXCERPT_MARKER.length)
      : excerpt.text;
  return withoutTrailingHighSurrogate(text);
}

/** A cut can split a surrogate pair; dropping the lone high half keeps the string valid UTF-16. */
function withoutTrailingHighSurrogate(text: string): string {
  const last = text.charCodeAt(text.length - 1);
  if (Number.isNaN(last)) return text;
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text;
}

/** Projects stored rows onto the canonical wire shape. */
export async function enrichMessages(
  ctx: QueryCtx,
  docs: Doc<'chatroom_messages'>[],
  options: EnrichMessagesOptions = {}
): Promise<Message[]> {
  // `documents` wins: a caller that sets both opt-ins pays one resolution and
  // receives one field, never both and never two sets of reads.
  const histories = options.documents === true;
  const documentBodies = histories ? await resolveDocumentBodies(ctx, docs) : undefined;
  const documentPreviews =
    !histories && options.documentPreviews === true
      ? await resolveDocumentPreviews(ctx, docs)
      : undefined;
  return Promise.all(
    docs.map(async (doc) => {
      const message = toMessage(doc, await enrichMessageAttachments(ctx, doc));
      const documentBody = documentBodies?.get(doc._id);
      const documentPreview = documentPreviews?.get(doc._id);
      if (documentBody === undefined && documentPreview === undefined) return message;
      return {
        ...message,
        ...(documentBody === undefined ? {} : { documentBody }),
        ...(documentPreview === undefined ? {} : { documentPreview }),
      };
    })
  );
}
