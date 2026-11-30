/**
 * Document reads — `chatroom document read` and `chatroom document read-many`.
 *
 * One call to `documents.get` resolves a document version, a plan message id or a
 * grounding message id, so the renderer prints whatever kind comes back. The
 * `--expect-version` warning is advisory: the latest content is always printed and
 * a stale read never exits non-zero.
 */

import { DOCUMENT_READ_KINDS } from '@workspace/backend/src/domain/entities/document.js';
import type { DocumentView as BackendDocumentView } from '@workspace/backend/src/domain/usecase/document/read-document.js';
import { Effect } from 'effect';

import {
  describeDocumentFailure,
  parseIntegerFlag,
  printDocumentInputError,
  type DocumentFailureDetail,
  type DocumentInputError,
} from './document-inputs.js';
import { api, type Id } from '../../api.js';
import type { ConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';
import {
  BackendService,
  isSessionFailure,
  printSessionFailure,
  requireSessionForChatroomEffect,
  runConvexCommand,
  type CommandSessionFailure,
  type SessionService,
} from '../convex-command.js';

export interface ReadDocumentOptions {
  documentId: string;
  /** String from commander; parsed with `parseIntegerFlag`. */
  expectVersion?: string | undefined;
  /** Accepted for prompt compatibility; the backend identifies the reader from the session. */
  role?: string | undefined;
}

export interface ReadManyDocumentsOptions {
  documentIds: readonly string[];
  role?: string | undefined;
}

/** The `documents.get` payload: the backend's document view plus the staleness fields. */
type DocumentView = BackendDocumentView & {
  latestVersion: number;
  stale: boolean;
};

export type DocumentReadError =
  | CommandSessionFailure
  | DocumentInputError
  | { readonly _tag: 'NoDocumentIds' }
  | {
      readonly _tag: 'DocumentReadFailed';
      readonly documentId: string;
      readonly failure: DocumentFailureDetail;
    };

const RULE = '─'.repeat(50);
const DOCUMENT_SEPARATOR = `\n${'='.repeat(60)}\n`;

/** The lines that tie a version to its group, its plan supersede chain, or nothing. */
function printLinks(view: DocumentView): void {
  if (view.groupId !== undefined) console.log(`Group: ${view.groupId}`);
  if (view.supersedes) console.log(`Supersedes: ${view.supersedes}`);
  if (view.supersededBy) console.log(`⚠ Superseded by ${view.supersededBy}`);
}

/** Header, then the advisory staleness line, then the body between rules. */
function printDocument(view: DocumentView): void {
  console.log(`Document ID: ${view.id}`);
  console.log(`Kind: ${view.kind}`);
  console.log(`Owner: ${view.ownerRole}`);
  console.log(`Version: ${view.version}`);
  console.log(`Created: ${new Date(view.createdAt).toISOString()}`);
  printLinks(view);
  if (view.stale) {
    console.log(`⚠ Revised since the package: version ${view.latestVersion}`);
  }
  console.log(RULE);
  console.log(view.content);
  console.log(RULE);
}

function toReadFailure(documentId: string) {
  return (cause: Error): DocumentReadError => ({
    _tag: 'DocumentReadFailed',
    documentId,
    failure: describeDocumentFailure(cause),
  });
}

/** One `documents.get` round trip; the renderer decides what to print. */
function fetchDocument(
  chatroomId: string,
  documentId: string,
  expectVersion?: number
): Effect.Effect<DocumentView, DocumentReadError, BackendService | SessionService> {
  return Effect.gen(function* () {
    const sessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const backend = yield* BackendService;
    return yield* backend
      .query<DocumentView>(api.documents.get, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        documentId,
        ...(expectVersion !== undefined ? { expectVersion } : {}),
      })
      .pipe(Effect.mapError(toReadFailure(documentId)));
  });
}

const readDocumentEffect = (
  chatroomId: string,
  options: ReadDocumentOptions
): Effect.Effect<void, DocumentReadError, BackendService | SessionService> =>
  Effect.gen(function* () {
    const expectVersion =
      options.expectVersion === undefined
        ? undefined
        : yield* parseIntegerFlag('expect-version', options.expectVersion);
    const view = yield* fetchDocument(chatroomId, options.documentId, expectVersion);
    yield* Effect.sync(() => printDocument(view));
  });

const readManyDocumentsEffect = (
  chatroomId: string,
  options: ReadManyDocumentsOptions
): Effect.Effect<void, DocumentReadError, BackendService | SessionService> =>
  Effect.gen(function* () {
    if (options.documentIds.length === 0) {
      return yield* Effect.fail<DocumentReadError>({ _tag: 'NoDocumentIds' });
    }
    for (const [index, documentId] of options.documentIds.entries()) {
      if (index > 0) yield* Effect.sync(() => console.log(DOCUMENT_SEPARATOR));
      const view = yield* fetchDocument(chatroomId, documentId);
      yield* Effect.sync(() => printDocument(view));
    }
  });

function printNotFound(documentId: string): void {
  console.error(`❌ Document not found: ${documentId}`);
  console.error('   Check the id the author cited (a document, plan or grounding id).');
  console.error(`   Accepted kinds: ${DOCUMENT_READ_KINDS.join(', ')}`);
}

function printReadFailure(err: Extract<DocumentReadError, { _tag: 'DocumentReadFailed' }>): void {
  if (err.failure.code === 'DOCUMENT_NOT_FOUND') return printNotFound(err.documentId);
  console.error('❌ Could not read document');
  console.error(err.failure.message);
}

function printReadError(err: DocumentReadError): void {
  if (isSessionFailure(err)) return printSessionFailure(err);
  if (err._tag === 'NoDocumentIds') {
    console.error('❌ No document ids provided; pass --document-id <id> at least once.');
    return;
  }
  if (err._tag === 'DocumentReadFailed') return printReadFailure(err);
  printDocumentInputError(err);
}

function handleReadError(err: DocumentReadError): Effect.Effect<void> {
  return Effect.sync(() => {
    printReadError(err);
    process.exit(1);
  });
}

/** `chatroom document read` entry point. */
export async function readOneDocument(
  chatroomId: string,
  options: ReadDocumentOptions,
  deps?: ConvexCommandDeps
): Promise<void> {
  await runConvexCommand(deps, readDocumentEffect(chatroomId, options), handleReadError);
}

/** `chatroom document read-many` entry point: one request per id, printed in order. */
export async function readManyDocuments(
  chatroomId: string,
  options: ReadManyDocumentsOptions,
  deps?: ConvexCommandDeps
): Promise<void> {
  await runConvexCommand(deps, readManyDocumentsEffect(chatroomId, options), handleReadError);
}
