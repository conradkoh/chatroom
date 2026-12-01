/**
 * Attachment kinds that have delivery renderers (task-read + primary delivery).
 * @see ./ATTACHMENTS_GUIDE.md — end-to-end attachment guide (canonical)
 */
// fallow-ignore-next-line unused-export
export const MESSAGE_ATTACHMENT_KINDS = [
  'backlog',
  'snippet',
  'message',
  'task',
  'document',
] as const;
export type MessageAttachmentKind = (typeof MESSAGE_ATTACHMENT_KINDS)[number];

/** Schema fields on chatroom_messages / messageQueue that store attachments. */
export type MessageAttachmentField =
  | 'attachedBacklogItemIds'
  | 'attachedMessageIds'
  | 'attachedSnippets'
  | 'attachedArtifactIds'
  | 'attachedFileIds'
  | 'attachedTaskIds';

/** Resolved attachment payloads passed to renderers. */
export interface DeliveryBacklogItem {
  _id: string;
  content: string;
  status: string;
}

export interface DeliverySnippet {
  reference: string;
  fileSource: string;
  selectedContent: string;
}

export interface DeliveryAttachedMessage {
  _id: string;
  content: string;
  senderRole: string;
}

export interface DeliveryTaskItem {
  _id: string;
  content: string;
  status: string;
}

/**
 * The pinned-version substance of a `type: 'document'` row, resolved at render
 * time from the artifact version the row points at (`enrichMessages`' `documents`
 * option). `not-rendered` means the row fell outside the history document budget;
 * `unavailable` means the artifact row is missing or belongs to another room.
 */
export type DeliveryDocumentBody =
  | {
      status: 'rendered';
      /** The pinned artifact version the excerpt was read from. */
      version: number;
      /** The group's latest version; equals `version` when the pinned row is latest. */
      currentVersion: number;
      text: string;
      truncated: boolean;
    }
  | { status: 'unavailable'; version: number }
  | { status: 'not-rendered'; version: number };

/**
 * The bounded, read-time preview of a `type: 'document'` row's pinned artifact
 * version (`enrichMessages`' `documentPreviews` option). A read projection, never a
 * stored column and never a second attachment kind: it carries the pinned version,
 * at most `DOCUMENT_PREVIEW_MAX_CHARS` code units of preview source, and a
 * truncation flag, so a timeline row can show distinguishing text without a
 * per-row read and without a group-latest lookup.
 */
export interface DeliveryDocumentPreview {
  /** The version of the pinned artifact read from the outer row's `documentId`. */
  version: number;
  /** Preview source text (may contain Markdown); never HTML and never a whole body. */
  text: string;
  /** Whether the stored document continued past this excerpt. The text never carries a marker. */
  truncated: boolean;
}

/**
 * A document reference a handoff carries, resolved at read time from the artifact
 * version the reference pins (`enrichMessages`). `missing` = no such artifact row;
 * `foreign` = the row belongs to another room, so nothing about it is exposed.
 */
export type DeliveryDocumentReference =
  | {
      status: 'available';
      /** The pinned artifact version row. */
      _id: string;
      kind: string;
      label: string;
      authorRole: string;
      version: number;
      /** The group's latest version, when it differs from `version`; else `null`. */
      currentVersion: number | null;
    }
  | { status: 'missing' | 'foreign'; _id: string };

export interface DeliveryAttachmentsInput {
  attachedBacklogItems?: DeliveryBacklogItem[] | undefined;
  attachedSnippets?: DeliverySnippet[] | undefined;
  attachedMessages?: DeliveryAttachedMessage[] | undefined;
  attachedTasks?: DeliveryTaskItem[] | undefined;
  attachedDocuments?: DeliveryDocumentReference[] | undefined;
}

/**
 * Kinds rendered in primary task delivery (`<attachments>` XML alongside task content).
 * Add new kinds here AND in PRIMARY_DELIVERY_INPUT_KEY_BY_KIND — compiler enforces exhaustiveness.
 */
// fallow-ignore-next-line unused-export
export const PRIMARY_DELIVERY_ATTACHMENT_KINDS = ['backlog', 'snippet', 'task', 'message'] as const;
export type PrimaryDeliveryAttachmentKind = (typeof PRIMARY_DELIVERY_ATTACHMENT_KINDS)[number];

/** Maps each primary-delivery kind → DeliveryAttachmentsInput field. Must stay exhaustive. */
// fallow-ignore-next-line unused-export
export const PRIMARY_DELIVERY_INPUT_KEY_BY_KIND = {
  backlog: 'attachedBacklogItems',
  snippet: 'attachedSnippets',
  task: 'attachedTasks',
  message: 'attachedMessages',
} as const satisfies Record<PrimaryDeliveryAttachmentKind, keyof DeliveryAttachmentsInput>;

export type PrimaryDeliveryAttachments = Pick<
  DeliveryAttachmentsInput,
  (typeof PRIMARY_DELIVERY_INPUT_KEY_BY_KIND)[PrimaryDeliveryAttachmentKind]
>;

/** Maps schema fields → delivery kind. Add new fields here before enabling delivery. */
// fallow-ignore-next-line unused-export
export const DELIVERY_ATTACHMENT_FIELD_MAP = {
  attachedBacklogItemIds: 'backlog',
  attachedMessageIds: 'message',
  attachedSnippets: 'snippet',
  attachedArtifactIds: 'document',
  // reserved — user-facing files only (agent → user handoffs); no agent delivery renderer
  attachedFileIds: 'file',
  attachedTaskIds: 'task',
} as const satisfies Record<MessageAttachmentField, MessageAttachmentKind | 'file'>;

export interface DeliveryAttachmentRenderContext {
  chatroomId: string;
  role: string;
  /**
   * Invocation for the backlog command examples. These are placeholder-style
   * prose, so the caller passes the invocation without the env prefix.
   */
  cli: string;
  /** 'cli' | 'native' reserved for future format differences; unused in Phase 1 */
  mode?: 'cli' | 'native' | 'task-read' | undefined;
}
