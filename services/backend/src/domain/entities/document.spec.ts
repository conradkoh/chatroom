/**
 * document entity — unit tests
 *
 * The author matrix is a security boundary: these cases are the executable
 * definition of "who may publish what", and the backend guards plus the CLI
 * pre-check both read the same table.
 */

import { describe, expect, it } from 'vitest';

import {
  DOCUMENT_AUTHORS,
  DOCUMENT_KINDS,
  DOCUMENT_READ_KINDS,
  defaultDocumentKindForRole,
  describeDocumentAuthors,
  documentFilenameStem,
  formatDocumentCitation,
  isDocumentAuthor,
  isDocumentKind,
  type DocumentKind,
} from './document';

describe('document kinds', () => {
  it('pairs every kind with an author entry and nothing else', () => {
    expect(Object.keys(DOCUMENT_AUTHORS)).toEqual([...DOCUMENT_KINDS]);
  });

  it('reads by kind plus the two message-backed kinds, without duplicates', () => {
    expect(DOCUMENT_READ_KINDS).toEqual([...DOCUMENT_KINDS, 'plan', 'grounding']);
    expect(new Set(DOCUMENT_READ_KINDS).size).toBe(DOCUMENT_READ_KINDS.length);
  });

  it('rejects the message kinds as publish kinds', () => {
    expect(isDocumentKind('prd')).toBe(true);
    expect(isDocumentKind('plan')).toBe(false);
    expect(isDocumentKind('grounding')).toBe(false);
    expect(isDocumentKind('')).toBe(false);
  });
});

describe('DOCUMENT_AUTHORS', () => {
  const allowed: readonly (readonly [DocumentKind, string])[] = [
    ['prd', 'product-manager'],
    ['design', 'architect'],
    ['design', 'prompt-engineer'],
    ['ux-design', 'uiux-engineer'],
    ['research', 'researcher'],
    ['research', 'triage'],
    ['review', 'reviewer'],
    ['note', 'coordinator'],
    ['note', 'specifier'],
    ['note', 'builder'],
    ['note', 'planner'],
    ['coding-standards-audit', 'reviewer'],
  ];
  it.each(allowed)('lets %s be published by %s', (kind, role) => {
    expect(isDocumentAuthor(kind, role)).toBe(true);
  });

  const refused: readonly (readonly [DocumentKind, string])[] = [
    ['prd', 'architect'],
    ['prd', 'coordinator'],
    ['prd', 'user'],
    ['design', 'product-manager'],
    ['design', 'uiux-engineer'],
    ['ux-design', 'architect'],
    ['research', 'reviewer'],
    ['review', 'researcher'],
    ['review', 'verifier'],
    ['note', 'user'],
    ['note', ''],
    ...(
      [
        'architect',
        'prompt-engineer',
        'planner',
        'prime',
        'specifier',
        'builder',
        'refine',
        'solo',
        'coordinator',
        'verifier',
        'user',
        '',
      ] as const
    ).map((role) => ['coding-standards-audit', role] as const),
  ];
  it.each(refused)('refuses %s for %s', (kind, role) => {
    expect(isDocumentAuthor(kind, role)).toBe(false);
  });

  it('ignores role casing and surrounding whitespace', () => {
    expect(isDocumentAuthor('prd', ' Product-Manager ')).toBe(true);
  });

  it('lets only the reviewer publish coding standards audits', () => {
    expect(isDocumentAuthor('coding-standards-audit', 'reviewer')).toBe(true);
    expect(isDocumentAuthor('coding-standards-audit', 'verifier')).toBe(false);
    expect(isDocumentAuthor('coding-standards-audit', 'prime')).toBe(false);
    expect(isDocumentAuthor('coding-standards-audit', 'refine')).toBe(false);
    expect(defaultDocumentKindForRole('prime')).toBe('note');
    expect(defaultDocumentKindForRole('refine')).toBe('note');
  });

  it('describes the allowed roles for an error message', () => {
    expect(describeDocumentAuthors('prd')).toBe('product-manager');
    expect(describeDocumentAuthors('ux-design')).toBe('uiux-engineer');
    expect(describeDocumentAuthors('note')).toBe('any agent role');
    expect(DOCUMENT_AUTHORS.note).toEqual(['*']);
  });
});

describe('defaultDocumentKindForRole', () => {
  const expected: readonly (readonly [string, DocumentKind])[] = [
    ['product-manager', 'prd'],
    ['architect', 'design'],
    ['prompt-engineer', 'design'],
    ['uiux-engineer', 'ux-design'],
    ['researcher', 'research'],
    ['triage', 'research'],
    ['reviewer', 'review'],
    ['verifier', 'note'],
    ['coordinator', 'note'],
    ['planner', 'note'],
    ['solo', 'note'],
    ['specifier', 'note'],
    ['builder', 'note'],
    ['game-asset-designer', 'note'],
    ['prime', 'note'],
    ['refine', 'note'],
  ];
  it.each(expected)('maps %s to %s', (role, kind) => {
    expect(defaultDocumentKindForRole(role)).toBe(kind);
  });
});

describe('formatDocumentCitation', () => {
  it('renders <id>@<version> exactly as the CLI prints it', () => {
    expect(formatDocumentCitation('abc123', 3)).toBe('abc123@3');
    expect(formatDocumentCitation('abc123', 1)).toBe('abc123@1');
  });
});

describe('documentFilenameStem', () => {
  it('drops the directory and the last extension', () => {
    expect(documentFilenameStem('design.md')).toBe('design');
    expect(documentFilenameStem('path/to/review-notes.md')).toBe('review-notes');
    expect(documentFilenameStem('README')).toBe('README');
    expect(documentFilenameStem('my   notes.md')).toBe('my notes');
  });

  it('returns null when no usable stem is left', () => {
    expect(documentFilenameStem(undefined)).toBeNull();
    expect(documentFilenameStem('')).toBeNull();
    expect(documentFilenameStem('   ')).toBeNull();
    expect(documentFilenameStem('.md')).toBeNull();
  });
});
