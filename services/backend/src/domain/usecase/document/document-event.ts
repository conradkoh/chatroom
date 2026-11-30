/**
 * Document event — the one factory for a `type: 'document'` timeline row.
 *
 * A row announces an artifact version; it never carries the document body. The
 * label is derived from the content at write time and frozen on the row, so a
 * revise derives a new label while earlier rows keep theirs.
 *
 * Constraints:
 * - Pure: no Convex runtime import, no `ctx`.
 * - `documentMessageFields` returns the whole insert payload with all five
 *   document columns set; it is the only writer of `type: 'document'` rows.
 * - Fence tracking follows the rule `grounding/validate-grounding.ts` documents
 *   (a fence closes on the same character at least as long as its opener);
 *   that tracker is private to its file, so the rule is honoured here, not shared.
 */

import type { WithoutSystemFields } from 'convex/server';

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import { formatDocumentCitation, normalizeRole, type DocumentKind } from '../../entities/document';

/** Longest label the collapsed row shows before truncation. */
// fallow-ignore-next-line unused-export
export const DOCUMENT_LABEL_MAX_CHARS = 80;
/** A truncated label breaks at a space at or after this offset, else hard-cuts. */
const MIN_TRUNCATION_BREAK_CHARS = 40;
const UNTITLED_DOCUMENT_LABEL = 'Untitled document';
const FRONTMATTER_DELIMITER = '---';
const H1_PATTERN = /^#\s+(.*)$/;
const FENCE_OPENER_PATTERN = /^(`{3,}|~{3,})/;
const CLOSING_HASHES_PATTERN = /\s+#+\s*$/;

/** The five facts a document event states about the version it announces. */
export interface DocumentEventFacts {
  documentId: Id<'chatroom_artifacts'>;
  groupId: string;
  version: number;
  kind: DocumentKind;
  label: string;
}

export interface DocumentMessageFieldsInput {
  chatroomId: Id<'chatroom_rooms'>;
  /** Raw caller role; normalised inside so the row matches `chatroom_artifacts.authorRole`. */
  senderRole: string;
  kind: DocumentKind;
  /** The stored document markdown, used only to derive the label. */
  content: string;
  /** The effective filename stored on the artifact (already defaulted by the caller). */
  filename: string;
  documentId: Id<'chatroom_artifacts'>;
  groupId: string;
  version: number;
}

interface OpenFence {
  char: string;
  length: number;
}

/** Lines with a leading YAML frontmatter block removed (an unclosed block is kept). */
function withoutFrontmatter(lines: string[]): string[] {
  const first = lines.findIndex((line) => line.trim().length > 0);
  const firstLine = lines[first];
  if (firstLine === undefined || firstLine.trim() !== FRONTMATTER_DELIMITER) return lines;
  const close = lines.findIndex(
    (line, index) => index > first && line.trim() === FRONTMATTER_DELIMITER
  );
  return close === -1 ? lines : lines.slice(close + 1);
}

function isFenceCloser(trimmed: string, fence: OpenFence): boolean {
  return new RegExp(`^${fence.char}{${fence.length},}$`).test(trimmed);
}

/** Strip images, links, code spans and emphasis, then collapse whitespace. */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Raw text of every unfenced `# ` heading in document order (trailing `#`s removed, markdown intact). */
// fallow-ignore-next-line complexity
function unfencedH1Texts(lines: string[]): string[] {
  const texts: string[] = [];
  let fence: OpenFence | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (fence === null) {
      const opener = FENCE_OPENER_PATTERN.exec(trimmed);
      if (opener) {
        const run = opener[1] ?? '';
        fence = { char: run.charAt(0), length: run.length };
        continue;
      }
      const heading = H1_PATTERN.exec(trimmed);
      if (heading) texts.push((heading[1] ?? '').replace(CLOSING_HASHES_PATTERN, ''));
    } else if (isFenceCloser(trimmed, fence)) {
      fence = null;
    }
  }
  return texts;
}

/** The first unfenced `# ` heading whose text survives inline-markdown stripping; `''` when none does. */
function firstHeadingLabel(lines: string[]): string {
  for (const raw of unfencedH1Texts(lines)) {
    const text = stripInlineMarkdown(raw);
    if (text.length > 0) return text;
  }
  return '';
}

function truncateLabel(text: string): string {
  if (text.length <= DOCUMENT_LABEL_MAX_CHARS) return text;
  const budget = text.slice(0, DOCUMENT_LABEL_MAX_CHARS);
  const breakAt = budget.lastIndexOf(' ');
  const cut = breakAt >= MIN_TRUNCATION_BREAK_CHARS ? budget.slice(0, breakAt) : budget;
  return `${cut.trimEnd()}…`;
}

/** The filename's basename without its last extension. */
function filenameStem(filename: string): string {
  const base = filename.slice(filename.lastIndexOf('/') + 1).trim();
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).replace(/\s+/g, ' ').trim();
}

// fallow-ignore-next-line unused-export
export function deriveDocumentLabel(content: string, filename: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const fromHeading = truncateLabel(firstHeadingLabel(withoutFrontmatter(lines)));
  if (fromHeading.length > 0) return fromHeading;
  const fromFilename = truncateLabel(filenameStem(filename));
  return fromFilename.length > 0 ? fromFilename : UNTITLED_DOCUMENT_LABEL;
}

// fallow-ignore-next-line unused-export
export function buildDocumentMessageContent(facts: DocumentEventFacts): string {
  return [
    `**${facts.label}** (${facts.kind}, version ${facts.version})`,
    '',
    `Cite as: ${formatDocumentCitation(facts.documentId, facts.version)}`,
  ].join('\n');
}

export function documentMessageFields(
  input: DocumentMessageFieldsInput
): WithoutSystemFields<Doc<'chatroom_messages'>> {
  const facts: DocumentEventFacts = {
    documentId: input.documentId,
    groupId: input.groupId,
    version: input.version,
    kind: input.kind,
    label: deriveDocumentLabel(input.content, input.filename),
  };
  return {
    chatroomId: input.chatroomId,
    senderRole: normalizeRole(input.senderRole),
    type: 'document',
    content: buildDocumentMessageContent(facts),
    documentId: facts.documentId,
    documentGroupId: facts.groupId,
    documentVersion: facts.version,
    documentKind: facts.kind,
    documentLabel: facts.label,
  };
}
