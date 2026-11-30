import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import {
  classifyDocumentLoadError,
  documentFailureCopy,
  documentFilenameStem,
  documentKindLabel,
  documentRowLabel,
  documentSurfaceLabel,
  resolveDocumentView,
  type DocumentVersionEntry,
  type DocumentViewEntry,
} from './documentPresentation';

describe('documentKindLabel', () => {
  it('labels a kind by its generated display name', () => {
    expect(documentKindLabel('prd')).toBe('PRD');
    expect(documentKindLabel('ux-design')).toBe('UX DESIGN');
    expect(documentKindLabel('note')).toBe('NOTE');
    expect(documentKindLabel(undefined)).toBe('DOCUMENT');
  });
});

describe('documentFilenameStem', () => {
  it('drops the directory and the last extension', () => {
    expect(documentFilenameStem('design.md')).toBe('design');
    expect(documentFilenameStem('path/to/review-notes.md')).toBe('review-notes');
    expect(documentFilenameStem('README')).toBe('README');
    expect(documentFilenameStem('   ')).toBeNull();
    expect(documentFilenameStem(undefined)).toBeNull();
  });
});

describe('documentSurfaceLabel', () => {
  it('prefers the description, then the filename stem, then the kind label', () => {
    expect(
      documentSurfaceLabel({ kind: 'prd', filename: 'a.md', description: 'Release notes' })
    ).toBe('Release notes');
    expect(documentSurfaceLabel({ kind: 'design', filename: 'path/to/release-notes.md' })).toBe(
      'release-notes'
    );
    expect(documentSurfaceLabel({ kind: 'ux-design' })).toBe('UX DESIGN');
    expect(
      documentSurfaceLabel({ kind: 'note', filename: 'path/to/handoff.md', description: '   ' })
    ).toBe('handoff');
  });
});

describe('documentRowLabel', () => {
  it('prefers the frozen row label and falls back to Untitled document', () => {
    expect(documentRowLabel({ documentLabel: '  Release notes  ' })).toBe('Release notes');
    expect(documentRowLabel({ documentLabel: undefined })).toBe('Untitled document');
    expect(documentRowLabel({ documentLabel: '   ' })).toBe('Untitled document');
  });
});

describe('classifyDocumentLoadError', () => {
  it('classifies a missing document as not-found', () => {
    expect(
      classifyDocumentLoadError(new ConvexError({ code: 'DOCUMENT_NOT_FOUND', message: 'x' }))
    ).toBe('not-found');
  });

  it('classifies a denied read as not-found', () => {
    expect(classifyDocumentLoadError(new ConvexError({ code: 'ACCESS_DENIED' }))).toBe('not-found');
    expect(classifyDocumentLoadError(new ConvexError({ code: 'AUTH_FAILED' }))).toBe('not-found');
  });

  it('classifies anything else as an error', () => {
    expect(classifyDocumentLoadError(new Error('boom'))).toBe('error');
    expect(classifyDocumentLoadError(undefined)).toBe('error');
    expect(classifyDocumentLoadError(new ConvexError({ code: 'SOMETHING_ELSE' }))).toBe('error');
  });
});

describe('documentFailureCopy', () => {
  it('returns the documented failure copy', () => {
    expect(documentFailureCopy('not-found')).toEqual({
      title: 'Document unavailable',
      message: 'This document is not available in this room.',
    });
    expect(documentFailureCopy('error')).toEqual({
      title: 'Document could not be loaded',
      message: 'This document could not be loaded. Try again.',
    });
  });
});

const DOC: DocumentViewEntry = {
  id: 'a3',
  kind: 'prd',
  ownerRole: 'product-manager',
  version: 3,
  createdAt: 3,
  content: '# Release notes v3',
  groupId: 'group-1',
  latestVersion: 3,
  stale: false,
};

const CHAIN: DocumentVersionEntry[] = [
  {
    _id: 'a3',
    version: 3,
    createdAt: 3,
    mimeType: 'text/markdown',
    content: '# Release notes v3',
    isLatest: true,
  },
  {
    _id: 'a2',
    version: 2,
    createdAt: 2,
    mimeType: 'text/markdown',
    content: '# Release notes v2',
    isLatest: false,
  },
  {
    _id: 'a1',
    version: 1,
    createdAt: 1,
    mimeType: 'text/markdown',
    content: '# Release notes v1',
    isLatest: false,
  },
];

describe('resolveDocumentView', () => {
  it('shows the latest content and marks no pin when nothing is pinned', () => {
    expect(resolveDocumentView(DOC, CHAIN, null)).toEqual({
      displayVersion: 3,
      artifactId: 'a3',
      content: '# Release notes v3',
      mimeType: 'text/markdown',
      isPinnedOlder: false,
    });
  });

  it('pins an older version from the chain', () => {
    expect(resolveDocumentView(DOC, CHAIN, 1)).toEqual({
      displayVersion: 1,
      artifactId: 'a1',
      content: '# Release notes v1',
      mimeType: 'text/markdown',
      isPinnedOlder: true,
    });
  });

  it('falls back to the latest when the pinned version is not in the chain', () => {
    expect(resolveDocumentView(DOC, CHAIN, 9)).toEqual({
      displayVersion: 3,
      artifactId: 'a3',
      content: '# Release notes v3',
      mimeType: 'text/markdown',
      isPinnedOlder: false,
    });
  });

  it('treats a pin on the latest as not pinned', () => {
    expect(resolveDocumentView(DOC, CHAIN, 3).isPinnedOlder).toBe(false);
  });
});
