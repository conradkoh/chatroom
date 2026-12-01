/**
 * Document bodies and previews — the one rule that bounds a document read, the two
 * profile formats that print the history body, and the preview-source preparation
 * the webapp feed uses.
 *
 * A `type: 'document'` row stores a label and a citation, never a body
 * (decision 12 of memory/architecture/document-artifacts.md). The agent-facing
 * history surfaces therefore show a bounded excerpt of the *pinned* version, read
 * at render time, plus the exact command that prints the whole document. One rule
 * serves both profiles so `chatroom messages download` and `chatroom context`
 * can never disagree. The webapp feed asks for the same pinned version under a
 * smaller budget (`DOCUMENT_PREVIEW_*`) and gets preview source instead of the body.
 *
 * Constraints:
 * - Pure: no `ctx`, no database, no I/O. Batching and reads live in `enrichMessages`.
 * - The budget is per rendered set — one history page, one context window, one
 *   paginated fetch batch or one tail response — which is why
 *   `planDocumentExcerpts` takes the whole newest-first set at once and why both
 *   caps are arguments.
 * - The history body is passed through verbatim: the only edit is `trimEnd()` at the
 *   cut plus `DOCUMENT_EXCERPT_MARKER`. No reflow, no summarising, no CRLF
 *   normalisation. Preview source is the one other preparation
 *   (`documentPreviewSource`): it drops a closed initial frontmatter block and one
 *   leading H1 so a long title cannot spend the preview allowance. Stored content
 *   is never rewritten.
 */

import {
  escapeXmlAttribute,
  escapeXmlText,
  xmlTextElement,
} from '../../../../prompts/attachments/xml';
import { documentListCommand, documentReadCommand } from '../../../../prompts/cli/document/command';
import { formatDocumentCitation } from '../../entities/document';
import type { Message } from '../../entities/message';
import type { DeliveryDocumentBody } from '../../entities/message-attachments';

/** Per document: the most body characters one excerpt may show. */
// fallow-ignore-next-line unused-export
export const DOCUMENT_EXCERPT_MAX_CHARS = 2000;
/** Per rendered set: the most document bodies that are read at all. */
// fallow-ignore-next-line unused-export
export const DOCUMENT_RENDER_MAX_BODIES = 6;
/** Per rendered set: the most body characters rendered in total. */
// fallow-ignore-next-line unused-export
export const DOCUMENT_RENDER_MAX_CHARS = 12000;
/** Appended after a cut body so a reader can tell the document continues. */
export const DOCUMENT_EXCERPT_MARKER = '\n\n[… truncated …]';
/** Per preview: the most preview-source characters one preview may carry. */
export const DOCUMENT_PREVIEW_MAX_CHARS = 240;
/** Per returned set: the most document previews that are read at all. */
export const DOCUMENT_PREVIEW_MAX_BODIES = 6;
/** Per returned set: the most preview-source characters in total. */
export const DOCUMENT_PREVIEW_MAX_CHARS_PER_SET = 1440;

/** The room facts both formatters need; `attachmentContext` in `serialize-message.ts` matches it. */
export interface DocumentRenderContext {
  chatroomId: string;
  role: string;
  cli: string;
}

export type DocumentBodyBlock =
  | { status: 'rendered'; text: string; truncated: boolean }
  | { status: 'unavailable' }
  | { status: 'not-rendered' };

/** Everything a profile prints about one document row. */
export interface DocumentBlockModel {
  documentId: string;
  citation: string;
  kind: string;
  label: string;
  author: string;
  version: number;
  /** The group's latest version when it differs from `version`, else `null`. */
  currentVersion: number | null;
  body: DocumentBodyBlock;
}

export interface DocumentExcerpt {
  text: string;
  truncated: boolean;
}

/** The last paragraph or heading boundary in `window` that clears the half-window floor, else `-1`. */
function boundaryIndex(window: string, maxChars: number): number {
  const paragraph = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\r\n\r\n'));
  const heading = window.lastIndexOf('\n#');
  const boundary = Math.max(paragraph, heading);
  return boundary >= Math.floor(maxChars / 2) ? boundary : -1;
}

/** At most `maxChars` characters of `body`, cut at a boundary and marked when cut. */
// fallow-ignore-next-line unused-export
export function excerptDocumentBody(
  body: string,
  maxChars: number = DOCUMENT_EXCERPT_MAX_CHARS
): DocumentExcerpt {
  if (body.length <= maxChars) return { text: body, truncated: false };
  const window = body.slice(0, maxChars);
  const boundary = boundaryIndex(window, maxChars);
  const cut = boundary >= 0 ? window.slice(0, boundary) : window;
  return { text: `${cut.trimEnd()}${DOCUMENT_EXCERPT_MARKER}`, truncated: true };
}

/** The newest `maxBodies` rows, newest first. Ties break on `_id` so the order is total. */
export function selectDocumentBodyCandidates<T extends { _id: string; _creationTime: number }>(
  rows: readonly T[],
  maxBodies: number = DOCUMENT_RENDER_MAX_BODIES
): T[] {
  return [...rows]
    .sort(
      (a, b) => b._creationTime - a._creationTime || (a._id < b._id ? 1 : a._id > b._id ? -1 : 0)
    )
    .slice(0, maxBodies);
}

/** One source line: `text` has no trailing newline or carriage return. */
interface PreviewLine {
  /** The line content, with a trailing `\r` removed; `start`/`end` are raw offsets. */
  text: string;
  /** First character of the line. */
  start: number;
  /** Index of the character after the line's newline (or `content.length`). */
  end: number;
}

const PREVIEW_FRONTMATTER_DELIMITER = '---';
/** ATX H1 exactly as `deriveDocumentLabel` recognises one: `# ` or `#\t`. */
const PREVIEW_H1_PATTERN = /^#[ \t]/;

/** The line starting at `from`, or `null` past the end. Offsets only — no whole-document arrays. */
// fallow-ignore-next-line complexity
function previewLineAt(content: string, from: number): PreviewLine | null {
  if (from >= content.length) return null;
  const newline = content.indexOf('\n', from);
  const end = newline === -1 ? content.length : newline + 1;
  const raw = content.slice(from, newline === -1 ? content.length : newline);
  return { text: raw.endsWith('\r') ? raw.slice(0, -1) : raw, start: from, end };
}

/** `content` after a *closed* leading YAML frontmatter block; unchanged when it is unclosed. */
// fallow-ignore-next-line complexity
function afterClosedFrontmatter(content: string): string {
  let line = previewLineAt(content, 0);
  while (line !== null && line.text.trim().length === 0) line = previewLineAt(content, line.end);
  if (line === null || line.text.trim() !== PREVIEW_FRONTMATTER_DELIMITER) return content;
  let scan = previewLineAt(content, line.end);
  while (scan !== null) {
    if (scan.text.trim() === PREVIEW_FRONTMATTER_DELIMITER) return content.slice(scan.end);
    scan = previewLineAt(content, scan.end);
  }
  return content;
}

/** `content` from its first non-blank line. */
function afterBlankLines(content: string): string {
  let line = previewLineAt(content, 0);
  while (line !== null && line.text.trim().length === 0) line = previewLineAt(content, line.end);
  return line === null ? '' : content.slice(line.start);
}

/** `content` after one leading unfenced `# ` heading and the blank lines that follow it. */
function afterLeadingHeading(content: string): string {
  const line = previewLineAt(content, 0);
  if (line === null || !PREVIEW_H1_PATTERN.test(line.text.trimStart())) return content;
  return afterBlankLines(content.slice(line.end));
}

/**
 * The preview source of a stored document: the stored content minus a closed initial
 * frontmatter block, its blank prefix lines and one immediately leading unfenced `# `
 * heading (with the blank lines after it). `## ` and later headings are kept, an
 * unclosed frontmatter block is kept, a leading fence is not a heading, and CRLF is
 * preserved. Stored content is never rewritten — this only prepares what one preview
 * reads, so a long document title cannot spend the whole preview allowance.
 */
export function documentPreviewSource(content: string): string {
  return afterLeadingHeading(afterBlankLines(afterClosedFrontmatter(content)));
}

/**
 * Allocates the per-set character budget newest-first. Body characters are counted
 * (the marker is envelope decoration, not body), so the history defaults
 * 2000 × 6 === 12000 exactly and the count cap and the character cap meet at the
 * boundary. `maxCharsPerBody` is the per-item cap: history keeps its 2 000 default,
 * a preview passes `DOCUMENT_PREVIEW_MAX_CHARS`.
 */
export function planDocumentExcerpts(
  newestFirst: readonly { key: string; body: string }[],
  maxCharsPerSet: number = DOCUMENT_RENDER_MAX_CHARS,
  maxCharsPerBody: number = DOCUMENT_EXCERPT_MAX_CHARS
): Map<string, DocumentExcerpt | 'omitted'> {
  const planned = new Map<string, DocumentExcerpt | 'omitted'>();
  let used = 0;
  for (const candidate of newestFirst) {
    const excerpt = planOneExcerpt(candidate.body, maxCharsPerSet - used, maxCharsPerBody);
    planned.set(candidate.key, excerpt);
    if (excerpt !== 'omitted') used += excerptBodyChars(excerpt);
  }
  return planned;
}

/** One candidate's share of the budget; `omitted` when the set is spent or the body is blank. */
function planOneExcerpt(
  body: string,
  remaining: number,
  maxCharsPerBody: number
): DocumentExcerpt | 'omitted' {
  if (remaining <= 0) return 'omitted';
  if (body.trim().length === 0) return 'omitted';
  return excerptDocumentBody(body, Math.min(maxCharsPerBody, remaining));
}

/** Body characters count; the truncation marker is envelope decoration, not body. */
function excerptBodyChars(excerpt: DocumentExcerpt): number {
  return excerpt.text.length - (excerpt.truncated ? DOCUMENT_EXCERPT_MARKER.length : 0);
}

/**
 * The block model for a document row, or `null` when the row has nothing to show:
 * any other row type, a row without `documentId`, or a row whose `documentBody` the
 * caller did not ask for (`includeDocumentBodies` off) renders exactly as today.
 */
export function documentBlockModel(message: Message): DocumentBlockModel | null {
  if (!hasPinnedDocumentBody(message)) return null;
  const { documentId, documentBody, senderRole } = message;
  return {
    documentId,
    citation: formatDocumentCitation(documentId, documentBody.version),
    kind: message.documentKind ?? 'note',
    label: documentLabelOf(message),
    author: senderRole,
    version: documentBody.version,
    currentVersion: statedCurrentVersion(documentBody),
    body: bodyBlock(documentBody),
  };
}

/** A document row the caller asked bodies for; every other row has nothing to render. */
function hasPinnedDocumentBody(
  message: Message
): message is Message & { documentId: string; documentBody: DeliveryDocumentBody } {
  if (message.type !== 'document') return false;
  return message.documentId !== undefined && message.documentBody !== undefined;
}

/** The stored label, trimmed; the same fallback the writer uses for a missing label. */
function documentLabelOf(message: Message): string {
  return message.documentLabel?.trim() || 'Untitled document';
}

/** The group latest, stated only when the pinned row is rendered and behind it. */
function statedCurrentVersion(body: DeliveryDocumentBody): number | null {
  if (body.status !== 'rendered' || body.currentVersion === body.version) return null;
  return body.currentVersion;
}

/** The wire verdict projected onto the block's shape (drops the version, which sits beside it). */
function bodyBlock(body: DeliveryDocumentBody): DocumentBodyBlock {
  if (body.status === 'rendered') {
    return { status: 'rendered', text: body.text, truncated: body.truncated };
  }
  if (body.status === 'unavailable') return { status: 'unavailable' };
  return { status: 'not-rendered' };
}

function readCommand(model: DocumentBlockModel, ctx: DocumentRenderContext): string {
  return documentReadCommand({
    cli: ctx.cli,
    chatroomId: ctx.chatroomId,
    role: ctx.role,
    documentId: model.documentId,
    expectVersion: null,
  });
}

function listCommand(ctx: DocumentRenderContext): string {
  return documentListCommand({ cli: ctx.cli, chatroomId: ctx.chatroomId, role: ctx.role });
}

function versionLine(model: DocumentBlockModel): string {
  return model.currentVersion === null
    ? String(model.version)
    : `${model.version} (current version: ${model.currentVersion})`;
}

/**
 * The `linear` block, appended after the row's stored content. The body is emitted
 * raw — the reader is a terminal reading markdown.
 */
export function renderLinearDocumentBlock(
  model: DocumentBlockModel,
  ctx: DocumentRenderContext
): string {
  const lines = [
    `[document ${model.citation}]`,
    `Kind: ${model.kind}`,
    `Label: ${model.label}`,
    `Author: ${model.author}`,
    `Version: ${versionLine(model)}`,
  ];
  if (model.body.status === 'unavailable') {
    lines.push(`List: ${listCommand(ctx)}`);
    lines.push('Body: unavailable');
  } else {
    lines.push(`Read: ${readCommand(model, ctx)}`);
    if (model.body.status === 'rendered') {
      lines.push('Body:', '', model.body.text);
    } else {
      lines.push('Body: not rendered: history document budget');
    }
  }
  lines.push('[/document]');
  return lines.join('\n');
}

const UNAVAILABLE_NOTE = 'Document unavailable in this room.';
const NOT_RENDERED_NOTE =
  'Body not rendered: the history document budget was exhausted on newer documents.';

/** The `context-xml` block, inserted inside `<message>` after `</message-content>`. */
export function renderXmlDocumentBlock(
  model: DocumentBlockModel,
  ctx: DocumentRenderContext,
  indent: string
): string[] {
  const inner = `${indent}${indent}`;
  const lines = [
    `${indent}<document document-id="${escapeXmlAttribute(model.documentId)}" status="${model.body.status}">`,
    `${inner}<citation>${escapeXmlText(model.citation)}</citation>`,
    ...xmlTextElement('kind', model.kind, inner),
    ...xmlTextElement('label', model.label, inner),
    ...xmlTextElement('author', model.author, inner),
    `${inner}<version>${model.version}</version>`,
  ];
  if (model.currentVersion !== null) {
    lines.push(`${inner}<current-version>${model.currentVersion}</current-version>`);
  }
  if (model.body.status === 'rendered') {
    lines.push(`${inner}<body truncated="${model.body.truncated}">`);
    lines.push(escapeXmlText(model.body.text));
    lines.push(`${inner}</body>`);
    lines.push(...xmlTextElement('read-command', readCommand(model, ctx), inner));
  } else if (model.body.status === 'unavailable') {
    lines.push(`${inner}<note>${escapeXmlText(UNAVAILABLE_NOTE)}</note>`);
    lines.push(...xmlTextElement('list-command', listCommand(ctx), inner));
  } else {
    lines.push(`${inner}<note>${escapeXmlText(NOT_RENDERED_NOTE)}</note>`);
    lines.push(...xmlTextElement('read-command', readCommand(model, ctx), inner));
  }
  lines.push(`${indent}</document>`);
  return lines;
}
