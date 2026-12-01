/**
 * `chatroom handoff --attach-document` — parsing and resolution of the document
 * references a handoff carries.
 *
 * A reference is `<documentId>` or `<documentId>@<version>`. A bare id resolves to
 * the group's latest version at send time, so what is stored is always one artifact
 * version row (decision 16 of memory/architecture/document-artifacts.md); `@version`
 * pins a row and is refused when the id and the version disagree.
 *
 * Constraints:
 * - Parsing is pure and runs before any backend call; resolution runs before file
 *   uploads, so a bad reference downloads and writes nothing.
 * - `documents.get` is room-filtered, so a foreign id resolves to not-found and a
 *   plan/grounding id is refused by kind — plan and grounding ids are message rows
 *   and cannot be stored in `attachedArtifactIds`.
 */

import { isDocumentKind } from '@workspace/backend/src/domain/entities/document.js';
import { Effect } from 'effect';

import { api, type Id } from '../../api.js';
import type { BackendServiceShape } from '../../infrastructure/services/index.js';

export type ParsedDocumentReference =
  | { kind: 'latest'; documentId: string }
  | { kind: 'pinned'; documentId: string; version: number }
  | { kind: 'invalid'; reference: string; reason: string };

export type DocumentReferenceError =
  | {
      readonly _tag: 'DocumentReferenceInvalid';
      readonly reference: string;
      readonly reason: string;
    }
  | {
      readonly _tag: 'DocumentReferenceNotFound';
      readonly documentId: string;
      readonly message: string;
    };

/** A version is a positive decimal integer: `0`, `1.0`, `x` and `-1` are not versions. */
const VERSION_PATTERN = /^[1-9][0-9]*$/;

const ONLY_DOCUMENTS_REASON =
  'only document version ids can be attached; cite plan and grounding ids in the message body';

/** `id`, `id@version`, or the reason the value cannot be either. Never throws. */
// fallow-ignore-next-line complexity unused-export
export function parseDocumentReference(raw: string): ParsedDocumentReference {
  const reference = raw.trim();
  if (reference.length === 0) {
    return { kind: 'invalid', reference, reason: 'the reference is empty' };
  }
  const parts = reference.split('@');
  if (parts.length > 2) {
    return {
      kind: 'invalid',
      reference,
      reason: 'a reference is <documentId> or <documentId>@<version>',
    };
  }
  const [documentId = '', version] = parts;
  if (documentId.length === 0) {
    return { kind: 'invalid', reference, reason: 'the document id is empty' };
  }
  if (version === undefined) return { kind: 'latest', documentId };
  if (!VERSION_PATTERN.test(version)) {
    return {
      kind: 'invalid',
      reference,
      reason: `"${version}" is not a version number`,
    };
  }
  return { kind: 'pinned', documentId, version: Number(version) };
}

/** The slice of `DocumentView` a reference needs. */
interface ReadableDocument {
  id: string;
  kind: string;
  groupId?: string | undefined;
}

/** One version row of an artifact group, as `artifacts.getVersions` returns them. */
interface ArtifactVersionRow {
  _id: string;
  version: number;
}

interface ResolveArgs {
  backend: BackendServiceShape;
  sessionId: string;
  chatroomId: string;
  references: readonly string[];
}

function invalid(reference: string, reason: string): DocumentReferenceError {
  return { _tag: 'DocumentReferenceInvalid', reference, reason };
}

function notFound(documentId: string, message: string): DocumentReferenceError {
  return { _tag: 'DocumentReferenceNotFound', documentId, message };
}

/** The room-filtered document view; a backend rejection becomes not-found with its message. */
function readDocumentView(
  args: ResolveArgs,
  documentId: string
): Effect.Effect<ReadableDocument, DocumentReferenceError> {
  return args.backend
    .query<ReadableDocument>(api.documents.get, {
      sessionId: args.sessionId,
      chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
      documentId,
    })
    .pipe(Effect.mapError((cause) => notFound(documentId, cause.message)));
}

/** Every version row of the document's group, newest first. */
function readGroupVersions(
  args: ResolveArgs,
  groupId: string,
  documentId: string
): Effect.Effect<ArtifactVersionRow[], DocumentReferenceError> {
  return args.backend
    .query<ArtifactVersionRow[]>(api.artifacts.getVersions, {
      sessionId: args.sessionId,
      artifactGroupId: groupId,
    })
    .pipe(Effect.mapError((cause) => notFound(documentId, cause.message)));
}

/** One reference resolved to the artifact version id that will be stored. */
function resolveOne(args: ResolveArgs, raw: string): Effect.Effect<string, DocumentReferenceError> {
  const parsed = parseDocumentReference(raw);
  if (parsed.kind === 'invalid') return Effect.fail(invalid(parsed.reference, parsed.reason));

  // fallow-ignore-next-line complexity
  return Effect.gen(function* () {
    const view = yield* readDocumentView(args, parsed.documentId);
    if (!isDocumentKind(view.kind)) {
      return yield* Effect.fail(
        invalid(parsed.kind === 'pinned' ? raw : parsed.documentId, ONLY_DOCUMENTS_REASON)
      );
    }
    if (parsed.kind === 'latest') return view.id;
    if (view.groupId === undefined) {
      return yield* Effect.fail(
        notFound(parsed.documentId, `Document not found: ${parsed.documentId}`)
      );
    }
    const versions = yield* readGroupVersions(args, view.groupId, parsed.documentId);
    const row = versions.find((candidate) => candidate._id === parsed.documentId);
    if (row === undefined) {
      return yield* Effect.fail(
        notFound(parsed.documentId, `Document not found: ${parsed.documentId}`)
      );
    }
    if (row.version !== parsed.version) {
      return yield* Effect.fail(
        invalid(
          raw.trim(),
          `the citation ${raw.trim()} does not name one version: ${parsed.documentId} is version ${row.version}`
        )
      );
    }
    return row._id;
  });
}

/**
 * Resolves every reference to the artifact version id it names, in input order,
 * deduped by resolved id (first occurrence kept). Fails on the first bad reference.
 */
export function resolveDocumentReferences(
  args: ResolveArgs
): Effect.Effect<string[], DocumentReferenceError> {
  return Effect.gen(function* () {
    const resolved: string[] = [];
    for (const reference of args.references) {
      const id = yield* resolveOne(args, reference);
      if (!resolved.includes(id)) resolved.push(id);
    }
    return resolved;
  });
}
