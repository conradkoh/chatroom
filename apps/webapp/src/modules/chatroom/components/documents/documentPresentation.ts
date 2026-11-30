import { ConvexError } from 'convex/values';

export interface DocumentVersionEntry {
  _id: string;
  version: number;
  createdAt: number;
  mimeType: string;
  content: string;
  isLatest: boolean;
}

/** `documents.get`'s response: the group's latest version plus the stale facts. */
export interface DocumentViewEntry {
  id: string;
  kind: string;
  ownerRole: string;
  version: number;
  createdAt: number;
  content: string;
  filename?: string;
  description?: string;
  groupId?: string;
  latestVersion: number;
  stale: boolean;
}

/** `ux-design` → `UX DESIGN`. Never a literal map, so a new kind needs no webapp edit (R9). */
export function documentKindLabel(kind?: string): string {
  return (kind?.trim() || 'document').replace(/[-_]+/g, ' ').toUpperCase();
}

/** Timeline rows use the label the writer froze on the row. */
export function documentRowLabel(message: { documentLabel?: string }): string {
  return message.documentLabel?.trim() || 'Untitled document';
}

/** `documents.list`'s response row — exactly the fields the backend query returns. */
export interface DocumentListEntry {
  id: string;
  groupId: string;
  kind: string;
  ownerRole: string;
  filename?: string;
  description?: string;
  version: number;
  createdAt: number;
}

/** The filename's basename without its last extension; `null` when no usable stem is left. */
// Exported for the surface-label unit tests; production uses it through documentSurfaceLabel.
// fallow-ignore-next-line unused-export
export function documentFilenameStem(filename?: string): string | null {
  const base = filename?.split('/').pop()?.trim() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim();
  return stem || null;
}

/**
 * `documents.list` carries no publish-time H1 label, so the surface derives one:
 * description → filename stem → generated kind label. Never a body read.
 */
export function documentSurfaceLabel(
  entry: Pick<DocumentListEntry, 'kind' | 'filename' | 'description'>
): string {
  return (
    entry.description?.trim() ||
    documentFilenameStem(entry.filename) ||
    documentKindLabel(entry.kind)
  );
}

export type DocumentLoadFailure = 'not-found' | 'error';

/** The polite live-region announcement for the citation copy control. */
export function citationAnnouncement(copied: boolean, failed: boolean): string {
  return copied ? 'Citation copied' : failed ? 'Copy failed' : '';
}

/** Security: a missing row and a denied read both read as not-found, never as content. */
// fallow-ignore-next-line complexity
export function classifyDocumentLoadError(error: unknown): DocumentLoadFailure {
  if (error instanceof ConvexError) {
    const data = error.data as { code?: unknown } | null | undefined;
    const code = typeof data === 'object' && data !== null ? data.code : undefined;
    if (code === 'DOCUMENT_NOT_FOUND' || code === 'ACCESS_DENIED' || code === 'AUTH_FAILED') {
      return 'not-found';
    }
  }
  return 'error';
}

export function documentFailureCopy(failure: DocumentLoadFailure): {
  title: string;
  message: string;
} {
  return failure === 'not-found'
    ? {
        title: 'Document unavailable',
        message: 'This document is not available in this room.',
      }
    : {
        title: 'Document could not be loaded',
        message: 'This document could not be loaded. Try again.',
      };
}

export interface ResolvedDocumentView {
  displayVersion: number;
  artifactId: string;
  content: string;
  mimeType: string;
  isPinnedOlder: boolean;
}

/** Latest is authoritative from documents.get; older selections come from the chain. */
// fallow-ignore-next-line complexity
export function resolveDocumentView(
  doc: DocumentViewEntry,
  versions: DocumentVersionEntry[] | undefined,
  pinnedVersion: number | null
): ResolvedDocumentView {
  const target = pinnedVersion === null ? doc.version : pinnedVersion;
  if (target === doc.version) {
    const latest = versions?.find((version) => version.version === doc.version);
    return {
      displayVersion: doc.version,
      artifactId: doc.id,
      content: doc.content,
      mimeType: latest?.mimeType ?? 'text/markdown',
      isPinnedOlder: false,
    };
  }
  const selected = versions?.find((version) => version.version === target);
  if (!selected) {
    return {
      displayVersion: doc.version,
      artifactId: doc.id,
      content: doc.content,
      mimeType: 'text/markdown',
      isPinnedOlder: false,
    };
  }
  return {
    displayVersion: selected.version,
    artifactId: selected._id,
    content: selected.content,
    mimeType: selected.mimeType,
    isPinnedOlder: true,
  };
}
