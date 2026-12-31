/**
 * Shared delivery attachment XML renderer.
 * @see ./ATTACHMENTS_GUIDE.md — end-to-end guide for implementing message attachments
 */
import { escapeXmlAttribute, escapeXmlText, xmlTextElement } from './xml.js';
import { formatDocumentCitation } from '../../src/domain/entities/document.js';
import type {
  DeliveryAttachedMessage,
  DeliveryAttachmentsInput,
  DeliveryAttachmentRenderContext,
  DeliveryBacklogItem,
  DeliveryCodeSketch,
  DeliveryDocumentReference,
  DeliverySnippet,
  DeliveryTaskItem,
  MessageAttachmentKind,
} from '../../src/domain/entities/message-attachments.js';
import { cliCommand } from '../cli/command-surface';
import { documentListCommand, documentReadCommand } from '../cli/document/command';

/** Per-kind renderer signature */
export type AttachmentRenderer<K extends MessageAttachmentKind> = (
  items: K extends 'backlog'
    ? DeliveryBacklogItem[]
    : K extends 'snippet'
      ? DeliverySnippet[]
      : K extends 'task'
        ? DeliveryTaskItem[]
        : K extends 'message'
          ? DeliveryAttachedMessage[]
          : K extends 'document'
            ? DeliveryDocumentReference[]
            : K extends 'codesketch'
              ? DeliveryCodeSketch[]
              : never,
  ctx: DeliveryAttachmentRenderContext
) => string[];

function renderSnippetAttachment(snippet: DeliverySnippet): string[] {
  return [
    `  <attachment type="snippet" reference="${escapeXmlAttribute(snippet.reference)}">`,
    `  <snippet file-source="${escapeXmlAttribute(snippet.fileSource)}">`,
    `    <user-selected-content>`,
    escapeXmlText(snippet.selectedContent),
    `    </user-selected-content>`,
    `  </snippet>`,
    `  </attachment>`,
  ];
}

/** Agent-facing follow-up action attached to a rendered item. */
export interface DeliveryInteraction {
  type: 'command';
  text: string;
}

function renderInteractions(interactions: DeliveryInteraction[], indent: string): string[] {
  return [
    `${indent}<interactions>`,
    ...interactions.map(
      (i) =>
        `${indent}  <interaction type="${escapeXmlAttribute(i.type)}">${escapeXmlText(i.text)}</interaction>`
    ),
    `${indent}</interactions>`,
  ];
}

function renderBacklogAttachments(
  items: DeliveryBacklogItem[],
  ctx: DeliveryAttachmentRenderContext
): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const id = escapeXmlAttribute(item._id);
    const chatroomId = escapeXmlAttribute(ctx.chatroomId);
    const role = escapeXmlAttribute(ctx.role);
    lines.push(`  <attachment type="backlog" backlog-item-id="${id}">`);
    lines.push(...xmlTextElement('content', item.content, '    '));
    lines.push(
      ...renderInteractions(
        [
          {
            type: 'command',
            text: `How to progress after the task is done: when the item is implemented, verified end-to-end, and the PR is raised for user review, run: ${cliCommand(ctx.cli, 'backlog', `mark-for-review --chatroom-id="${chatroomId}" --role="${role}" --backlog-item-id=${id}`)} — this moves the item to pending review. Do not use complete.`,
          },
          {
            type: 'command',
            text: `How to find any other backlog action: activate the backlog skill for the full command reference and lifecycle rules: ${cliCommand(ctx.cli, 'skill', `activate backlog --chatroom-id="${chatroomId}" --role="${role}"`)}`,
          },
        ],
        '    '
      )
    );
    lines.push(`  </attachment>`);
  }
  return lines;
}

function renderSnippetAttachments(snippets: DeliverySnippet[]): string[] {
  const lines: string[] = [];
  for (const snippet of snippets) {
    lines.push(...renderSnippetAttachment(snippet));
  }
  return lines;
}

function renderTaskAttachments(
  items: DeliveryTaskItem[],
  _ctx: DeliveryAttachmentRenderContext
): string[] {
  const lines: string[] = [];
  for (const item of items) {
    lines.push(`  <attachment type="task" task-id="${escapeXmlAttribute(item._id)}">`);
    lines.push(...xmlTextElement('content', item.content, '    '));
    lines.push(`  </attachment>`);
  }
  return lines;
}

function renderMessageAttachments(
  items: DeliveryAttachedMessage[],
  ctx: DeliveryAttachmentRenderContext
): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const sessionAttribute =
      typeof item.sessionId === 'string'
        ? ` session-id="${escapeXmlAttribute(item.sessionId)}"`
        : '';
    lines.push(
      `  <attachment type="message" message-id="${escapeXmlAttribute(item._id)}"${sessionAttribute}>`
    );
    lines.push(...xmlTextElement('sender-role', item.senderRole, '    '));
    lines.push(...xmlTextElement('content', item.content, '    '));
    lines.push(...renderMessageSessionContext(item, ctx));
    lines.push(`  </attachment>`);
  }
  return lines;
}

function renderMessageSessionContext(
  item: DeliveryAttachedMessage,
  ctx: DeliveryAttachmentRenderContext
): string[] {
  if (typeof item.sessionId !== 'string') {
    return xmlTextElement(
      'session-context',
      item.sessionId === null
        ? 'This message predates the first New Session marker.'
        : 'Conversation session context is unavailable.',
      '    '
    );
  }
  const command = cliCommand(
    ctx.cli,
    'messages',
    `download-complete --chatroom-id="${ctx.chatroomId}" --role="${ctx.role}" --session-id="${item.sessionId}"`
  );
  return renderInteractions(
    [
      {
        type: 'command',
        text: `How to download every timeline message in this conversation session: ${command}`,
      },
    ],
    '    '
  );
}

/**
 * A reference whose artifact is missing or in another room. Its own sentence: the
 * history row's unavailable note belongs to the document row's block, and the two
 * entries must not be mistaken for one another.
 */
const DOCUMENT_REFERENCE_UNAVAILABLE_NOTE = 'This document cannot be read in this room.';

/** The exact command that prints the whole document. `expectVersion: null` omits the pin flag. */
function documentReadCommandFor(ctx: DeliveryAttachmentRenderContext, documentId: string): string {
  return documentReadCommand({
    cli: ctx.cli,
    chatroomId: ctx.chatroomId,
    role: ctx.role,
    documentId,
    expectVersion: null,
  });
}

function documentListCommandFor(ctx: DeliveryAttachmentRenderContext): string {
  return documentListCommand({ cli: ctx.cli, chatroomId: ctx.chatroomId, role: ctx.role });
}

/** Identity plus the read command — never a body; the document's own row carries the excerpt. */
function renderAvailableDocument(
  document: Extract<DeliveryDocumentReference, { status: 'available' }>,
  ctx: DeliveryAttachmentRenderContext
): string[] {
  const lines = [
    `  <attachment type="document" document-id="${escapeXmlAttribute(document._id)}">`,
  ];
  lines.push(
    ...xmlTextElement('citation', formatDocumentCitation(document._id, document.version), '    ')
  );
  lines.push(...xmlTextElement('kind', document.kind, '    '));
  lines.push(...xmlTextElement('label', document.label, '    '));
  lines.push(...xmlTextElement('author', document.authorRole, '    '));
  lines.push(`    <version>${document.version}</version>`);
  if (document.currentVersion !== null) {
    lines.push(`    <current-version>${document.currentVersion}</current-version>`);
  }
  lines.push(...xmlTextElement('read-command', documentReadCommandFor(ctx, document._id), '    '));
  lines.push('  </attachment>');
  return lines;
}

/** Unavailable: the bare id as the citation (the version cannot be known), no kind/label/author. */
function renderUnavailableDocument(
  document: Extract<DeliveryDocumentReference, { status: 'missing' | 'foreign' }>,
  ctx: DeliveryAttachmentRenderContext
): string[] {
  return [
    `  <attachment type="document" document-id="${escapeXmlAttribute(document._id)}" status="unavailable">`,
    ...xmlTextElement('citation', document._id, '    '),
    `    <note>${escapeXmlText(DOCUMENT_REFERENCE_UNAVAILABLE_NOTE)}</note>`,
    ...xmlTextElement('list-command', documentListCommandFor(ctx), '    '),
    '  </attachment>',
  ];
}

function renderDocumentAttachments(
  documents: DeliveryDocumentReference[],
  ctx: DeliveryAttachmentRenderContext
): string[] {
  return documents.flatMap((document) =>
    document.status === 'available'
      ? renderAvailableDocument(document, ctx)
      : renderUnavailableDocument(document, ctx)
  );
}


function renderCodeSketchAttachments(sketches: DeliveryCodeSketch[]): string[] {
  const lines: string[] = [];
  for (const sketch of sketches) {
    lines.push(
      `  <attachment type="codesketch" name="${escapeXmlAttribute(sketch.name)}" files="${sketch.files.length}">`
    );
    for (const file of sketch.files) {
      lines.push(`    <file path="${escapeXmlAttribute(file.path)}">`);
      lines.push(...xmlTextElement('content', file.content, '      '));
      lines.push('    </file>');
    }
    lines.push('  </attachment>');
  }
  return lines;
}

/** Exhaustive renderer map — compiler errors if a kind is missing. */
// fallow-ignore-next-line unused-export
export const DELIVERY_ATTACHMENT_RENDERERS: {
  [K in MessageAttachmentKind]: AttachmentRenderer<K>;
} = {
  backlog: renderBacklogAttachments,
  snippet: renderSnippetAttachments,
  message: renderMessageAttachments,
  task: renderTaskAttachments,
  document: renderDocumentAttachments,
  codesketch: renderCodeSketchAttachments,
};

/** Returns lines including leading blank line + <attachments> wrapper, or [] when empty. */
// fallow-ignore-next-line complexity
export function renderDeliveryAttachmentsBlock(
  input: DeliveryAttachmentsInput,
  ctx: DeliveryAttachmentRenderContext
): string[] {
  const linesByKind = [
    input.attachedBacklogItems?.length
      ? DELIVERY_ATTACHMENT_RENDERERS.backlog(input.attachedBacklogItems, ctx)
      : [],
    input.attachedTasks?.length ? DELIVERY_ATTACHMENT_RENDERERS.task(input.attachedTasks, ctx) : [],
    input.attachedMessages?.length
      ? DELIVERY_ATTACHMENT_RENDERERS.message(input.attachedMessages, ctx)
      : [],
    input.attachedSnippets?.length
      ? DELIVERY_ATTACHMENT_RENDERERS.snippet(input.attachedSnippets, ctx)
      : [],
    // Appended last so every existing rendering stays byte-identical.
    input.attachedDocuments?.length
      ? DELIVERY_ATTACHMENT_RENDERERS.document(input.attachedDocuments, ctx)
      : [],
    input.attachedCodesketches?.length
      ? DELIVERY_ATTACHMENT_RENDERERS.codesketch(input.attachedCodesketches, ctx)
      : [],
  ];
  if (linesByKind.every((lines) => lines.length === 0)) return [];
  return ['', '<attachments>', ...linesByKind.flat(), '</attachments>'];
}

/** Convenience: join lines into a single string (empty string when no attachments). */
// fallow-ignore-next-line unused-export
export function renderDeliveryAttachments(
  input: DeliveryAttachmentsInput,
  ctx: DeliveryAttachmentRenderContext
): string {
  return renderDeliveryAttachmentsBlock(input, ctx).join('\n');
}
