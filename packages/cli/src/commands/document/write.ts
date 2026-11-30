/**
 * Document writes — `chatroom document publish` and `chatroom document revise`.
 *
 * Both refuse before the backend call when the write is impossible: an unknown
 * kind or a role outside the kind's author matrix never reaches Convex, so the
 * registered `INVALID_DOCUMENT_KIND` / `INVALID_DOCUMENT_AUTHOR` codes have a
 * reachable client-side throw site. The backend re-checks authoritatively.
 *
 * `revise` inherits the kind from the stored document, so it cannot pre-check the
 * matrix; the backend's `INVALID_DOCUMENT_AUTHOR` is printed instead.
 */

import {
  defaultDocumentKindForRole,
  describeDocumentAuthors,
  DOCUMENT_REVISION_VERB,
  formatDocumentCitation,
  isDocumentAuthor,
  type DocumentKind,
} from '@workspace/backend/src/domain/entities/document.js';
import type { PrdParseError } from '@workspace/backend/src/domain/prd/parse-prd.js';
import { Effect } from 'effect';

import {
  describeDocumentFailure,
  printDocumentInputError,
  readDocumentContent,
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

export interface PublishDocumentOptions {
  role: string;
  /** `--kind`; defaults to the kind the role owns. */
  kind?: string | undefined;
  fromFile: string;
  filename?: string | undefined;
  description?: string | undefined;
  /** CLI prefix printed in hints (default `chatroom`). */
  cliInvocation?: string | undefined;
}

export interface ReviseDocumentOptions {
  role: string;
  documentId: string;
  fromFile: string;
  cliInvocation?: string | undefined;
}

interface DocumentWriteResult {
  documentId: string;
  groupId: string;
  version: number;
}

export type DocumentWriteError =
  | CommandSessionFailure
  | DocumentInputError
  | { readonly _tag: 'InvalidDocumentAuthor'; readonly kind: DocumentKind; readonly role: string }
  | {
      readonly _tag: 'DocumentWriteFailed';
      readonly action: WriteAction;
      readonly failure: DocumentFailureDetail;
    };

type WriteAction = 'publish' | 'revise';

function toWriteFailure(action: WriteAction) {
  return (cause: Error): DocumentWriteError => ({
    _tag: 'DocumentWriteFailed',
    action,
    failure: describeDocumentFailure(cause),
  });
}

/**
 * Resolve `--kind` (default: the kind the role owns) and check the author matrix.
 * The publishable set is the matrix's key set, so the CLI and the backend guard
 * cannot disagree about which kinds exist.
 */
function resolveDocumentKind(
  kind: string | undefined,
  role: string
): Effect.Effect<DocumentKind, DocumentWriteError> {
  return Effect.gen(function* () {
    const resolved = yield* resolvePublishableKind(kind ?? defaultDocumentKindForRole(role));
    if (!isDocumentAuthor(resolved, role)) {
      return yield* Effect.fail<DocumentWriteError>({
        _tag: 'InvalidDocumentAuthor',
        kind: resolved,
        role,
      });
    }
    return resolved;
  });
}

const publishDocumentEffect = (
  chatroomId: string,
  options: PublishDocumentOptions
): Effect.Effect<void, DocumentWriteError, BackendService | SessionService> =>
  Effect.gen(function* () {
    const kind = yield* resolveDocumentKind(options.kind, options.role);
    const content = yield* readDocumentContent(options.fromFile);
    const sessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const backend = yield* BackendService;

    const result = yield* backend
      .mutation<DocumentWriteResult>(api.documents.publish, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        senderRole: options.role,
        kind,
        ...(options.filename !== undefined ? { filename: options.filename } : {}),
        ...(options.description !== undefined ? { description: options.description } : {}),
        content,
      })
      .pipe(Effect.mapError(toWriteFailure('publish')));

    const invocation = options.cliInvocation ?? 'chatroom';
    yield* Effect.sync(() => {
      console.log('✅ Document published');
      console.log(`   Document ID: ${result.documentId}`);
      console.log(`   Group ID: ${result.groupId}`);
      console.log(`   Kind: ${kind}`);
      console.log(`   Version: ${result.version}`);
      console.log(`   Cite as: ${formatDocumentCitation(result.documentId, result.version)}`);
      console.log(
        `   Revise with \`${invocation} document ${DOCUMENT_REVISION_VERB} --document-id ${result.documentId} --from-file <path|->\`.`
      );
    });
  });

const reviseDocumentEffect = (
  chatroomId: string,
  options: ReviseDocumentOptions
): Effect.Effect<void, DocumentWriteError, BackendService | SessionService> =>
  Effect.gen(function* () {
    const content = yield* readDocumentContent(options.fromFile);
    const sessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const backend = yield* BackendService;

    const result = yield* backend
      .mutation<DocumentWriteResult>(api.documents.revise, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        documentId: options.documentId as Id<'chatroom_artifacts'>,
        senderRole: options.role,
        content,
      })
      .pipe(Effect.mapError(toWriteFailure('revise')));

    yield* Effect.sync(() => {
      console.log('✅ Document revised');
      console.log(`   Document ID: ${result.documentId}`);
      console.log(`   Group ID: ${result.groupId}`);
      console.log(`   Version: ${result.version}`);
      console.log(`   Cite as: ${formatDocumentCitation(result.documentId, result.version)}`);
    });
  });

function printInvalidAuthor(err: { kind: DocumentKind; role: string }): void {
  console.error('\n❌ INVALID_DOCUMENT_AUTHOR');
  console.error(`   Role "${err.role}" may not publish a "${err.kind}" document.`);
  console.error(`   Allowed roles: ${describeDocumentAuthors(err.kind)}`);
}

/** "published" or "revised", for the failure headline. */
function pastTense(action: WriteAction): string {
  return action === 'publish' ? 'published' : 'revised';
}

function printInvalidPrd(
  action: WriteAction,
  errors: readonly PrdParseError[],
  invocation: string
): void {
  console.error(`\n❌ Document not ${pastTense(action)}`);
  console.error('   The PRD does not match the template:');
  for (const error of errors) {
    console.error(`   line ${error.line}: ${error.code} — ${error.message}`);
  }
  console.error(
    `\n💡 Run \`${invocation} document view-template --kind prd\` to see the expected structure.`
  );
}

function printWriteHint(action: WriteAction, code: string | undefined): void {
  if (code === 'NO_ACTIVE_TASK') {
    console.error(`\n💡 \`document ${action}\` only works while you are working on a task.`);
  }
  if (code === 'STALE_DOCUMENT_VERSION') {
    console.error(
      `\n💡 Read the latest version, then ${DOCUMENT_REVISION_VERB} the id that read reports.`
    );
  }
}

function printWriteFailure(
  err: Extract<DocumentWriteError, { _tag: 'DocumentWriteFailed' }>,
  invocation: string
): void {
  if (err.failure.code === 'INVALID_PRD') {
    return printInvalidPrd(err.action, err.failure.errors, invocation);
  }
  console.error(`\n❌ Document not ${pastTense(err.action)}`);
  console.error(`\n${err.failure.message}`);
  printWriteHint(err.action, err.failure.code);
}

function printWriteError(err: DocumentWriteError, invocation: string): void {
  if (isSessionFailure(err)) return printSessionFailure(err);
  if (err._tag === 'InvalidDocumentAuthor') return printInvalidAuthor(err);
  if (err._tag === 'DocumentWriteFailed') return printWriteFailure(err, invocation);
  printDocumentInputError(err);
}

function handleWriteError(err: DocumentWriteError, invocation: string): Effect.Effect<void> {
  return Effect.sync(() => {
    printWriteError(err, invocation);
    process.exit(1);
  });
}

/** `chatroom document publish` entry point. */
export async function publishDocument(
  chatroomId: string,
  options: PublishDocumentOptions,
  deps?: ConvexCommandDeps
): Promise<void> {
  const invocation = options.cliInvocation ?? 'chatroom';
  await runConvexCommand(deps, publishDocumentEffect(chatroomId, options), (err) =>
    handleWriteError(err, invocation)
  );
}

/** `chatroom document revise` entry point. */
export async function reviseDocument(
  chatroomId: string,
  options: ReviseDocumentOptions,
  deps?: ConvexCommandDeps
): Promise<void> {
  const invocation = options.cliInvocation ?? 'chatroom';
  await runConvexCommand(deps, reviseDocumentEffect(chatroomId, options), (err) =>
    handleWriteError(err, invocation)
  );
}
