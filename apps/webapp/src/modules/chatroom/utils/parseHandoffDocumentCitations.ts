import { DOCUMENT_KINDS } from '@workspace/backend/src/domain/entities/document';

import { unwrapMarkdownPresentationFence } from './normalizeChatroomMarkdownContent';

export interface HandoffDocumentCitation {
  /** The artifact id exactly as written in the citation. */
  documentId: string;
  /** The cited version. */
  version: number;
  /** A known `DOCUMENT_KINDS` token when the line carries one; otherwise undefined. */
  kind?: string;
  /** The trailing description, used as the chip label; undefined when the line has none. */
  description?: string;
}

const CITATION_HEADING = /^##\s+(document ids|documents)\s*$/i;
const SECTION_END_HEADING = /^#{1,3}\s+\S/;
const SECTION_END_XML_TAG = /^<\/?[a-z][a-z0-9-]*\b/i;
const CITATION_TOKEN = /([A-Za-z0-9]{20,})@(\d+)/;
const SEGMENT_SEPARATOR = /\s+[\u2014\u2013-]\s+/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

const KIND_LOOKUP = new Map<string, string>(
  DOCUMENT_KINDS.map((kind) => [kind.toLowerCase(), kind])
);

const isCitationHeading = (line: string): boolean => CITATION_HEADING.test(line);

/** An XML tag closes a handoff section; so does any heading of level one to three. */
const isSectionEnd = (line: string): boolean =>
  SECTION_END_HEADING.test(line) || SECTION_END_XML_TAG.test(line);

/** Trim the code-span and emphasis wrappers a citation line puts around a segment. */
function trimSegment(segment: string): string {
  return segment.replace(/^[\s`*_]+/, '').replace(/[\s`*_]+$/, '');
}

/** Drop every fenced block, so an example citation list never becomes a chip. */
function withoutFencedBlocks(lines: string[]): string[] {
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) kept.push(line);
  }
  return kept;
}

/** The lines of the first `## Document ids` or `## Documents` section, heading excluded. */
function citationSectionLines(lines: string[]): string[] {
  const start = lines.findIndex(isCitationHeading);
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(isSectionEnd);
  return end === -1 ? rest : rest.slice(0, end);
}

/** Keep the first occurrence of each id and version pair, in first-seen order. */
function dedupeCitations(citations: HandoffDocumentCitation[]): HandoffDocumentCitation[] {
  const seen = new Set<string>();
  return citations.filter((citation) => {
    const key = `${citation.documentId}@${citation.version}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Split the text after the citation token into a kind and a description segment. */
function parseSegments(remainder: string): Pick<HandoffDocumentCitation, 'kind' | 'description'> {
  const segments = remainder.split(SEGMENT_SEPARATOR).map(trimSegment).filter(Boolean);
  const kindSegment = segments.find((segment) => KIND_LOOKUP.has(segment.toLowerCase()));
  const kind = kindSegment === undefined ? undefined : KIND_LOOKUP.get(kindSegment.toLowerCase());
  const description = segments.filter((segment) => segment !== kindSegment).at(-1);
  return { kind, description };
}

function parseCitationLine(line: string): HandoffDocumentCitation | null {
  const match = CITATION_TOKEN.exec(line);
  if (match === null) return null;
  const remainder = line.slice(match.index + match[0].length);
  return {
    documentId: match[1],
    version: Number(match[2]),
    ...parseSegments(remainder),
  };
}

/**
 * Why this exists: the citation list is the only machine-readable document reference in a
 * handoff, and both the entry-agent (`## Document ids`) and coordinator (`## Documents`)
 * templates use it. Returns [] when neither heading exists, so a prose citation never
 * produces a chip.
 *
 * Pure and synchronous: the chips row renders without a query, so this reads the message
 * text only. It never touches the network or React.
 */
export function parseHandoffDocumentCitations(content: string): HandoffDocumentCitation[] {
  const lines = unwrapMarkdownPresentationFence(content).split(/\r?\n/);
  const citations = citationSectionLines(withoutFencedBlocks(lines))
    .map(parseCitationLine)
    .filter((citation): citation is HandoffDocumentCitation => citation !== null);
  return dedupeCitations(citations);
}
