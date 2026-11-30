/**
 * `chatroom document list` — the coordinator's compile surface.
 *
 * Latest versions only, newest first, optionally filtered by kind. The backend
 * clamps `--limit` to 1..100 (default 50); the CLI only rejects a non-integer and
 * an unpublishable `--kind`, both before the backend call.
 */

import type { DocumentKind } from '@workspace/backend/src/domain/entities/document.js';
import { Effect } from 'effect';

import {
  describeDocumentFailure,
  parseIntegerFlag,
  printDocumentInputError,
  resolvePublishableKind,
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

export interface ListDocumentsOptions {
  role?: string | undefined;
  kind?: string | undefined;
  /** String from commander; parsed with `parseIntegerFlag`. */
  limit?: string | undefined;
}

/** One row of the `documents.list` payload. */
interface DocumentListRow {
  id: string;
  groupId: string;
  kind: DocumentKind;
  ownerRole: string;
  filename: string;
  description?: string | undefined;
  version: number;
  createdAt: number;
}

export type DocumentListError =
  | CommandSessionFailure
  | DocumentInputError
  | { readonly _tag: 'DocumentListFailed'; readonly failure: DocumentFailureDetail };

/** The validated `--kind` and `--limit`, each present only when the flag was given. */
interface ListFilters {
  readonly kind?: DocumentKind | undefined;
  readonly limit?: number | undefined;
}

function resolveFilters(
  options: ListDocumentsOptions
): Effect.Effect<ListFilters, DocumentInputError> {
  return Effect.gen(function* () {
    const kind =
      options.kind === undefined ? undefined : yield* resolvePublishableKind(options.kind);
    const limit =
      options.limit === undefined ? undefined : yield* parseIntegerFlag('limit', options.limit);
    return { kind, limit };
  });
}

const listDocumentsEffect = (
  chatroomId: string,
  options: ListDocumentsOptions
): Effect.Effect<void, DocumentListError, BackendService | SessionService> =>
  Effect.gen(function* () {
    const filters = yield* resolveFilters(options);
    const sessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const backend = yield* BackendService;

    const rows = yield* backend
      .query<DocumentListRow[]>(api.documents.list, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        ...(filters.kind !== undefined ? { kind: filters.kind } : {}),
        ...(filters.limit !== undefined ? { limit: filters.limit } : {}),
      })
      .pipe(
        Effect.mapError((cause: Error): DocumentListError => ({
          _tag: 'DocumentListFailed',
          failure: describeDocumentFailure(cause),
        }))
      );

    yield* Effect.sync(() => printRows(rows));
  });

function printRows(rows: readonly DocumentListRow[]): void {
  if (rows.length === 0) {
    console.log('No documents found.');
    return;
  }
  console.log(`Documents (${rows.length}):`);
  for (const row of rows) {
    console.log(
      `  ${row.id}  v${row.version}  ${row.kind}  ${row.ownerRole}  ${new Date(row.createdAt).toISOString()}  ${row.filename}`
    );
  }
}

function printListError(err: DocumentListError): void {
  if (isSessionFailure(err)) return printSessionFailure(err);
  if (err._tag === 'DocumentListFailed') {
    console.error('❌ Could not list documents');
    console.error(err.failure.message);
    return;
  }
  printDocumentInputError(err);
}

function handleListError(err: DocumentListError): Effect.Effect<void> {
  return Effect.sync(() => {
    printListError(err);
    process.exit(1);
  });
}

/** `chatroom document list` entry point. */
export async function listDocuments(
  chatroomId: string,
  options: ListDocumentsOptions,
  deps?: ConvexCommandDeps
): Promise<void> {
  await runConvexCommand(deps, listDocumentsEffect(chatroomId, options), handleListError);
}
