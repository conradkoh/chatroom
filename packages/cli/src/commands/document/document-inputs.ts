/**
 * Document command inputs — shared by publish/revise/read/list/view-template.
 *
 * `--from-file -` reads stdin (heredoc-compatible); any other value is a `*.md`
 * path. The numeric flags are parsed here so every command rejects a bad value
 * with one message. A kind is publishable iff `DOCUMENT_AUTHORS` has it as a key,
 * so the CLI cannot accept a kind the backend write path refuses.
 *
 * Every document command prints its input and backend failures through this
 * module, so the wording for a given failure is written once.
 */

import {
  DOCUMENT_AUTHORS,
  DOCUMENT_KINDS,
  type DocumentKind,
} from '@workspace/backend/src/domain/entities/document.js';
import type { PrdParseError } from '@workspace/backend/src/domain/prd/parse-prd.js';
import { Effect } from 'effect';

import { readFileContent } from '../../utils/file-content.js';
import { readStdin } from '../../utils/stdin.js';
import { getConvexErrorData, getErrorMessage, type ConvexErrorData } from '../convex-command.js';

/** The `--from-file` value that means "read stdin". */
const STDIN_FILE = '-';

/** A refusal the CLI decides locally, before any backend call. */
export type DocumentInputError =
  | { readonly _tag: 'InvalidDocumentKind'; readonly kind: string }
  | { readonly _tag: 'InvalidFileExtension'; readonly file: string }
  | { readonly _tag: 'FileReadFailed'; readonly file: string; readonly cause: string }
  | { readonly _tag: 'EmptyFile' }
  | { readonly _tag: 'InvalidNumericFlag'; readonly flag: string; readonly value: string };

type SourceInputError = Extract<
  DocumentInputError,
  { _tag: 'InvalidFileExtension' | 'FileReadFailed' | 'EmptyFile' }
>;

/**
 * A backend refusal, read once at the Effect boundary so printers never branch on
 * optional payload fields. `message` falls back to the raw error text.
 */
export interface DocumentFailureDetail {
  readonly code: string | undefined;
  readonly message: string;
  readonly errors: readonly PrdParseError[];
}

interface DocumentErrorData extends ConvexErrorData {
  errors?: readonly PrdParseError[] | undefined;
}

/** Read a backend refusal into a `DocumentFailureDetail`. */
export function describeDocumentFailure(cause: Error): DocumentFailureDetail {
  const data: DocumentErrorData = getConvexErrorData<DocumentErrorData>(cause) ?? {};
  return {
    code: data.code,
    message: data.message ?? getErrorMessage(cause),
    errors: data.errors ?? [],
  };
}

/**
 * The publishable set is the author matrix's key set. Keys come from the matrix
 * itself (not an object lookup) so a prototype name such as `constructor` is never
 * mistaken for a kind.
 */
const PUBLISHABLE_KINDS: readonly string[] = Object.keys(DOCUMENT_AUTHORS);

/** The publishable kind for `value` (trimmed, lower-cased), or null when the matrix has no entry. */
export function publishableKind(value: string): DocumentKind | null {
  const candidate = value.trim().toLowerCase();
  return PUBLISHABLE_KINDS.includes(candidate) ? (candidate as DocumentKind) : null;
}

/** Resolve `--kind` to a publishable kind, or fail locally with INVALID_DOCUMENT_KIND. */
export function resolvePublishableKind(
  value: string
): Effect.Effect<DocumentKind, DocumentInputError> {
  const resolved = publishableKind(value);
  return resolved === null
    ? Effect.fail<DocumentInputError>({ _tag: 'InvalidDocumentKind', kind: value.trim() })
    : Effect.succeed(resolved);
}

function toReadFailure(file: string) {
  return (e: unknown): DocumentInputError => ({
    _tag: 'FileReadFailed',
    file,
    cause: e instanceof Error ? e.message : String(e),
  });
}

function assertMarkdownSource(fromFile: string): Effect.Effect<void, DocumentInputError> {
  return fromFile === STDIN_FILE || fromFile.endsWith('.md')
    ? Effect.void
    : Effect.fail<DocumentInputError>({ _tag: 'InvalidFileExtension', file: fromFile });
}

function readSource(fromFile: string): Effect.Effect<string, DocumentInputError> {
  return Effect.tryPromise({
    try: async () =>
      fromFile === STDIN_FILE ? await readStdin() : readFileContent(fromFile, 'from-file'),
    catch: toReadFailure(fromFile),
  });
}

function assertNonBlank(content: string): Effect.Effect<string, DocumentInputError> {
  return content.trim().length === 0
    ? Effect.fail<DocumentInputError>({ _tag: 'EmptyFile' })
    : Effect.succeed(content);
}

/** Read `--from-file`, keeping the existing `*.md` rule and rejecting blank content. */
export function readDocumentContent(fromFile: string): Effect.Effect<string, DocumentInputError> {
  return Effect.gen(function* () {
    yield* assertMarkdownSource(fromFile);
    const content = yield* readSource(fromFile);
    return yield* assertNonBlank(content);
  });
}

/** Parse an integer flag; `--limit`/`--expect-version` are strings from commander. */
export function parseIntegerFlag(
  flag: string,
  value: string
): Effect.Effect<number, DocumentInputError> {
  const trimmed = value.trim();
  return /^-?\d+$/.test(trimmed)
    ? Effect.succeed(Number(trimmed))
    : Effect.fail<DocumentInputError>({ _tag: 'InvalidNumericFlag', flag, value });
}

/** Print the INVALID_DOCUMENT_KIND block. */
function printInvalidDocumentKind(kind: string): void {
  console.error('\n❌ INVALID_DOCUMENT_KIND');
  console.error(`   "${kind}" is not a publishable document kind.`);
  console.error(`   Publishable kinds: ${DOCUMENT_KINDS.join(', ')}`);
}

function printSourceError(err: SourceInputError): void {
  if (err._tag === 'InvalidFileExtension') {
    console.error(`\n❌ --from-file must be a markdown file (*.md): ${err.file}`);
    console.error(`   Publish from a file, or pipe the body with \`--from-file -\`.`);
    return;
  }
  if (err._tag === 'FileReadFailed') {
    console.error(`\n❌ Failed to read --from-file: ${err.file}`);
    console.error(`   ${err.cause}`);
    return;
  }
  console.error('\n❌ The document body is empty');
  console.error('   Write the markdown to the file (or stdin) before publishing.');
}

/** Print an input failure. The caller exits 1. */
export function printDocumentInputError(err: DocumentInputError): void {
  if (err._tag === 'InvalidDocumentKind') return printInvalidDocumentKind(err.kind);
  if (err._tag === 'InvalidNumericFlag') {
    console.error(`\n❌ --${err.flag} must be an integer (got "${err.value}")`);
    return;
  }
  printSourceError(err);
}
