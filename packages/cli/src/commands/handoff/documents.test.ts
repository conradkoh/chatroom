import { Cause, Effect } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  parseDocumentReference,
  resolveDocumentReferences,
  type DocumentReferenceError,
} from './documents.js';
import type { BackendServiceShape } from '../../infrastructure/services/index.js';

interface ReadableDocument {
  id: string;
  kind: string;
  groupId?: string | undefined;
}

interface ArtifactVersionRow {
  _id: string;
  version: number;
}

/** A port-level fake: `query` answers `documents.get` and `artifacts.getVersions`. */
function fakeBackend(config: {
  views: Record<string, ReadableDocument | Error>;
  groups?: Record<string, ArtifactVersionRow[]>;
}): BackendServiceShape {
  return {
    query: ((_endpoint: unknown, args: Record<string, unknown>) => {
      if ('artifactGroupId' in args) {
        return Effect.succeed(config.groups?.[String(args.artifactGroupId)] ?? []);
      }
      const view = config.views[String(args.documentId)];
      if (view instanceof Error) return Effect.fail(view);
      if (view === undefined) return Effect.fail(new Error('Document not found'));
      return Effect.succeed(view);
    }) as BackendServiceShape['query'],
    mutation: (() =>
      Effect.fail(new Error('mutation not used'))) as BackendServiceShape['mutation'],
    action: (() => Effect.fail(new Error('action not used'))) as BackendServiceShape['action'],
  };
}

async function resolve(
  config: Parameters<typeof fakeBackend>[0],
  references: string[]
): Promise<string[] | DocumentReferenceError> {
  const exit = await Effect.runPromiseExit(
    resolveDocumentReferences({
      backend: fakeBackend(config),
      sessionId: 'session',
      chatroomId: 'room',
      references,
    })
  );
  if (exit._tag === 'Success') return exit.value;
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === 'Some') return error.value as DocumentReferenceError;
  throw new Error(`unexpected cause: ${Cause.pretty(exit.cause)}`);
}

describe('parseDocumentReference', () => {
  it.each([
    ['doc_1', { kind: 'latest', documentId: 'doc_1' }],
    ['doc_1@2', { kind: 'pinned', documentId: 'doc_1', version: 2 }],
    [' doc_1@2 ', { kind: 'pinned', documentId: 'doc_1', version: 2 }],
  ])('parses %s', (raw, expected) => {
    expect(parseDocumentReference(raw)).toEqual(expected);
  });

  it.each([
    ['doc_1@1@2', 'a reference is <documentId> or <documentId>@<version>'],
    ['@', 'the document id is empty'],
    ['doc_1@x', '"x" is not a version number'],
    ['doc_1@0', '"0" is not a version number'],
    ['', 'the reference is empty'],
    ['   ', 'the reference is empty'],
  ])('rejects %s', (raw, reason) => {
    expect(parseDocumentReference(raw)).toMatchObject({ kind: 'invalid', reason });
  });
});

describe('resolveDocumentReferences', () => {
  it('resolves a bare id to the view id (the group latest)', async () => {
    const result = await resolve(
      { views: { doc_1: { id: 'latest_1', kind: 'design', groupId: 'g1' } } },
      ['doc_1']
    );
    expect(result).toEqual(['latest_1']);
  });

  it('resolves a pinned id to that exact version row even when a newer one exists', async () => {
    const result = await resolve(
      {
        views: { v1: { id: 'v3', kind: 'design', groupId: 'g1' } },
        groups: {
          g1: [
            { _id: 'v3', version: 3 },
            { _id: 'v1', version: 1 },
          ],
        },
      },
      ['v1@1']
    );
    expect(result).toEqual(['v1']);
  });

  it('fails with not-found when the pinned id is absent from the group', async () => {
    const result = await resolve(
      {
        views: { v9: { id: 'v3', kind: 'design', groupId: 'g1' } },
        groups: { g1: [{ _id: 'v3', version: 3 }] },
      },
      ['v9@1']
    );
    expect(result).toMatchObject({ _tag: 'DocumentReferenceNotFound', documentId: 'v9' });
  });

  it('refuses a version that does not match the id, naming the pinned pair', async () => {
    const result = await resolve(
      {
        views: { v2: { id: 'v3', kind: 'design', groupId: 'g1' } },
        groups: { g1: [{ _id: 'v2', version: 2 }] },
      },
      ['v2@1']
    );
    expect(result).toMatchObject({ _tag: 'DocumentReferenceInvalid', reference: 'v2@1' });
    const error = result as Extract<DocumentReferenceError, { _tag: 'DocumentReferenceInvalid' }>;
    expect(error.reason).toContain('v2@1');
    expect(error.reason).toContain('version 2');
  });

  it('refuses a plan view by kind', async () => {
    const result = await resolve({ views: { p1: { id: 'p1', kind: 'plan' } } }, ['p1']);
    expect(result).toMatchObject({
      _tag: 'DocumentReferenceInvalid',
      reference: 'p1',
      reason: expect.stringContaining('plan and grounding'),
    });
  });

  it('dedupes by resolved id, keeping the first occurrence', async () => {
    const result = await resolve(
      {
        views: { v1: { id: 'v1', kind: 'design', groupId: 'g1' } },
        groups: { g1: [{ _id: 'v1', version: 1 }] },
      },
      ['v1', 'v1@1']
    );
    expect(result).toEqual(['v1']);
  });

  it('fails with not-found carrying the backend message when documents.get rejects', async () => {
    const result = await resolve({ views: { other: new Error('Access denied: another room') } }, [
      'other',
    ]);
    expect(result).toMatchObject({
      _tag: 'DocumentReferenceNotFound',
      documentId: 'other',
      message: 'Access denied: another room',
    });
  });
});
