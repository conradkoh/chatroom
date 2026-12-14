/**
 * `messages download` — write one whole conversation session to files plus a manifest.
 *
 * The command resolves one session through `conversation.listSessions`, then pages
 * through `conversation.listSessionMessages` for that session. It never re-queries
 * by message id, so the old duplicate-anchor defect cannot recur.
 *
 * Document rows opt into their pinned body excerpt; the backend applies the
 * history document budget per fetched batch, not across the whole download.
 */

import * as nodePath from 'node:path';

import { isNewSessionMarker } from '@workspace/backend/src/domain/entities/conversation-page';
import {
  MAX_SESSION_MESSAGES,
  type SessionRef,
  type SessionSummary,
  type SessionWindow,
} from '@workspace/backend/src/domain/entities/conversation-session';
import {
  isTimelineMessageType,
  type Message,
} from '@workspace/backend/src/domain/entities/message';
import { serializeMessage } from '@workspace/backend/src/domain/usecase/message/serialize-message';
import { Effect, Layer } from 'effect';

import type { MessagesError } from './errors.js';
import { messagesCommandLayer, messagesErrorLine } from './errors.js';
import {
  messageFilename,
  MessagesFsService,
  MessagesFsServiceLive,
  type MessagesFsServiceShape,
} from './messages-fs-service.js';
import {
  parseSessionSelection,
  resolveSessionMessageCount,
  resolveSessionRange,
  type SessionSelection,
  type SessionSelectionError,
} from './session-selection.js';
import { api, type Id } from '../../api.js';
import {
  BackendService,
  requireSessionForChatroomEffect,
  type BackendServiceShape,
  type CommandServicesDeps,
} from '../../infrastructure/services/index.js';

/** Convex pagination's `page` is a fetch batch, not a domain page. */
const FETCH_BATCH_SIZE = 50;
const DEFAULT_MAX_MESSAGES = 500;

export interface DownloadMessagesOptions {
  role: string;
  sessionId?: string | undefined;
  /**
   * Raw commander value. `packages/cli/src/index.ts` rejects non-positive-integer
   * input first (exit 1); `clampMaxMessages` keeps the same rule for programmatic
   * callers.
   */
  maxMessages?: string | undefined;
  outputDir?: string | undefined;
}

export type DownloadMessagesError =
  | MessagesError
  | SessionSelectionError
  | { readonly _tag: 'OutputDirError'; readonly cause: Error }
  | { readonly _tag: 'WriteFailed'; readonly path: string; readonly cause: Error };

export function resolveDownloadOutputDir(cwd: string = process.cwd()): string {
  const downloadId = new Date().toISOString().replace(/[:.]/g, '-');
  return nodePath.resolve(cwd, '.chatroom', 'downloads', 'sessions', downloadId);
}

/**
 * Default and ceiling for `--max-messages`. `packages/cli/src/index.ts` rejects
 * non-positive-integer input first (exit 1, "must be a positive integer"); this
 * keeps the same rule for programmatic callers so an invalid value never disables the cap.
 */
function clampMaxMessages(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_MAX_MESSAGES;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_MAX_MESSAGES;
  return Math.min(parsed, MAX_SESSION_MESSAGES);
}

interface Collected {
  message: Message;
  /** True for the message that carries the New Session marker. */
  startsNewSession: boolean;
}

interface SessionMessagesBatch {
  page: Message[];
  isDone: boolean;
  continueCursor: string;
}

function querySessionBatch(
  backend: BackendServiceShape,
  args: { authSessionId: string; chatroomId: string; session: SessionSummary },
  cursor: string | null
): Effect.Effect<SessionMessagesBatch, Error> {
  return backend.query<SessionMessagesBatch>(api.conversation.listSessionMessages, {
    sessionId: args.authSessionId,
    chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
    sessionMarkerId: args.session.sessionId,
    endExclusive: args.session.endExclusive,
    paginationOpts: { numItems: FETCH_BATCH_SIZE, cursor },
    includeDocumentBodies: true,
  });
}

interface FetchResult {
  collected: Collected[];
  truncated: boolean;
}

/**
 * Fetches one session ascending in `FETCH_BATCH_SIZE` batches.
 *
 * The open-session guard stops the read at a later marker even when the server
 * has not reached the chatroom end. A session with a closed `endExclusive` is
 * bounded by the backend range, so the guard is not needed there.
 */
// fallow-ignore-next-line complexity
function fetchSessionMessages(
  backend: BackendServiceShape,
  args: {
    authSessionId: string;
    chatroomId: string;
    session: SessionRef;
    maxMessages: number;
  }
): Effect.Effect<FetchResult, Error> {
  const openSession = args.session.endExclusive === null;
  // fallow-ignore-next-line complexity
  return Effect.gen(function* () {
    const collected: Collected[] = [];
    let exhausted = false;
    let cursor: string | null = null;

    while (collected.length < args.maxMessages && !exhausted) {
      const batch: SessionMessagesBatch = yield* querySessionBatch(backend, args, cursor);

      let capped = false;
      for (const message of batch.page) {
        // A newer marker ends the open session even if the range is not exhausted.
        if (openSession && isNewSessionMarker(message) && message._id !== args.session.sessionId) {
          exhausted = true;
          break;
        }
        if (collected.length >= args.maxMessages) {
          capped = true;
          break;
        }
        collected.push({
          message,
          // The marker belongs to the message, not to its position.
          startsNewSession: isNewSessionMarker(message),
        });
      }

      if (!capped && (batch.isDone || batch.page.length === 0)) exhausted = true;
      cursor = batch.continueCursor;
    }

    return { collected, truncated: !exhausted };
  });
}

interface ManifestEntry {
  id: string;
  file: string;
  createdAt: string;
  senderRole: string;
  targetRole: string | null;
  senderAgent: Message['senderAgent'];
  startsNewSession: boolean;
}

function prepareOutputDir(
  fs: MessagesFsServiceShape,
  outputDir: string
): Effect.Effect<void, DownloadMessagesError> {
  return Effect.gen(function* () {
    yield* fs.rm(outputDir, { recursive: true, force: true }).pipe(Effect.catch(() => Effect.void));
    yield* fs
      .mkdir(outputDir, { recursive: true })
      .pipe(Effect.mapError((cause): DownloadMessagesError => ({ _tag: 'OutputDirError', cause })));
  });
}

function writeMessageFiles(args: {
  fs: MessagesFsServiceShape;
  outputDir: string;
  collected: Collected[];
  chatroomId: string;
  role: string;
}): Effect.Effect<ManifestEntry[], DownloadMessagesError> {
  return Effect.gen(function* () {
    const entries: ManifestEntry[] = [];
    for (const collected of args.collected) {
      entries.push(yield* writeMessageFile({ ...args, ...collected }));
    }
    return entries;
  });
}

function writeMessageFile(
  args: {
    fs: MessagesFsServiceShape;
    outputDir: string;
    chatroomId: string;
    role: string;
  } & Collected
): Effect.Effect<ManifestEntry, DownloadMessagesError> {
  return Effect.gen(function* () {
    const { message, startsNewSession } = args;
    const file = messageFilename(message);
    const content = serializeMessage(message, {
      profile: 'linear',
      chatroomId: args.chatroomId,
      role: args.role,
      startsNewSession,
    });
    const filePath = nodePath.join(args.outputDir, file);
    yield* args.fs.writeFile(filePath, content).pipe(
      Effect.mapError((cause): DownloadMessagesError => ({
        _tag: 'WriteFailed',
        path: filePath,
        cause,
      }))
    );
    return {
      id: message._id,
      file,
      createdAt: new Date(message._creationTime).toISOString(),
      senderRole: message.senderRole,
      targetRole: message.targetRole ?? null,
      senderAgent: message.senderAgent,
      startsNewSession,
    };
  });
}

// fallow-ignore-next-line complexity
function buildManifest(args: {
  chatroomId: string;
  selection: SessionSelection;
  window: SessionWindow;
  session: SessionRef;
  collected: Collected[];
  truncated: boolean;
  messages: ManifestEntry[];
}) {
  return {
    ...buildManifestMetadata({
      ...args,
      count: args.collected.length,
      oldestDownloadedAt: args.collected[0]?.message._creationTime,
      newestDownloadedAt: args.collected.at(-1)?.message._creationTime,
    }),
    messages: args.messages,
  };
}

function manifestTimestamp(time: number | undefined): string | null {
  return time === undefined ? null : new Date(time).toISOString();
}

function buildManifestMetadata(args: {
  chatroomId: string;
  selection: SessionSelection;
  window: SessionWindow;
  session: SessionRef;
  count: number;
  truncated: boolean;
  oldestDownloadedAt: number | undefined;
  newestDownloadedAt: number | undefined;
}) {
  return {
    chatroomId: args.chatroomId,
    downloadedAt: new Date().toISOString(),
    format: 'linear',
    selection: {
      sessionId: args.selection.sessionId ?? null,
    },
    session: {
      sessionId: args.session.sessionId,
      startedAt: new Date(args.session.startedAt).toISOString(),
      endExclusive:
        args.session.endExclusive === null
          ? null
          : new Date(args.session.endExclusive).toISOString(),
      messageCount: args.session.messageCount,
    },
    prevSessionId: args.window.prevSessionId,
    nextSessionId: args.window.nextSessionId,
    count: args.count,
    complete: !args.truncated,
    truncated: args.truncated,
    oldestDownloadedAt: manifestTimestamp(args.oldestDownloadedAt),
    newestDownloadedAt: manifestTimestamp(args.newestDownloadedAt),
  };
}

function writeManifest(
  fs: MessagesFsServiceShape,
  outputDir: string,
  manifest: ReturnType<typeof buildManifest>
): Effect.Effect<void, DownloadMessagesError> {
  const manifestPath = nodePath.join(outputDir, 'manifest.json');
  return fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2)).pipe(
    Effect.mapError((cause): DownloadMessagesError => ({
      _tag: 'WriteFailed',
      path: manifestPath,
      cause,
    }))
  );
}

function printDownloadSummary(args: {
  chatroomId: string;
  role: string;
  absoluteOutputDir: string;
  session: SessionRef;
  count: number;
  truncated: boolean;
  maxMessages: number;
  prevSessionId: string | null;
  nextSessionId: string | null;
}): Effect.Effect<void> {
  // fallow-ignore-next-line complexity
  return Effect.sync(() => {
    console.log(
      `\n✅ Downloaded ${args.count} messages from conversation session ${args.session.sessionId} to:`
    );
    console.log(`   ${args.absoluteOutputDir}`);
    console.log(
      `   complete=${!args.truncated} truncated=${args.truncated} messageCount=${args.session.messageCount}`
    );
    console.log(`\n💡 Read recent history:`);
    console.log(`   ls "${args.absoluteOutputDir}/"`);
    console.log(`   cat "${args.absoluteOutputDir}/manifest.json"`);
    console.log(`   rg "pattern" "${args.absoluteOutputDir}/"`);
    if (args.truncated) {
      if (args.maxMessages >= MAX_SESSION_MESSAGES) {
        console.log(
          `\n💡 Truncated: the ${MAX_SESSION_MESSAGES}-message limit was reached. This session has more messages than one download can carry.`
        );
      } else {
        const nextMax = Math.min(args.count * 2, MAX_SESSION_MESSAGES);
        console.log(
          `\n💡 Truncated at --max-messages=${args.maxMessages} of ${args.session.messageCount} messages. Fetch more with:`
        );
        console.log(
          `   chatroom messages download --chatroom-id=${args.chatroomId} --role=${args.role} --session-id=${args.session.sessionId} --max-messages=${nextMax}`
        );
      }
    }
    if (args.prevSessionId) {
      console.log(`💡 Earlier session: --session-id=${args.prevSessionId}`);
    }
    if (args.nextSessionId) {
      console.log(`💡 Later session: --session-id=${args.nextSessionId}`);
    }
  });
}

// fallow-ignore-next-line unused-export
export const downloadMessagesEffect = (chatroomId: string, options: DownloadMessagesOptions) =>
  Effect.gen(function* () {
    const backend = yield* BackendService;
    const fs = yield* MessagesFsService;

    const authSessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const selection = yield* parseSessionSelection(
      { sessionId: options.sessionId },
      { before: 0, after: 0 }
    );
    const maxMessages = clampMaxMessages(options.maxMessages);
    const window = yield* resolveSessionRange(backend, {
      authSessionId,
      chatroomId,
      ...selection,
    });

    const summary = window.sessions.at(0);
    if (!summary) {
      yield* Effect.sync(() => {
        console.log('📭 No conversation sessions: this chatroom has no messages yet.');
      });
      return;
    }

    // The list reads no counts; this one query reads only the selected range.
    const count = yield* resolveSessionMessageCount(backend, {
      authSessionId,
      chatroomId,
      sessionId: summary.sessionId,
    });
    const session: SessionRef = { ...summary, messageCount: count.messageCount };

    // Fetch everything before touching the filesystem so a query failure
    // leaves the output directory untouched.
    const { collected, truncated } = yield* fetchSessionMessages(backend, {
      authSessionId,
      chatroomId,
      session,
      maxMessages,
    });

    const outputDir = options.outputDir ?? resolveDownloadOutputDir();
    const absoluteOutputDir = nodePath.resolve(outputDir);

    yield* prepareOutputDir(fs, outputDir);
    const messages = yield* writeMessageFiles({
      fs,
      outputDir,
      collected,
      chatroomId,
      role: options.role,
    });
    const manifest = buildManifest({
      chatroomId,
      selection,
      window,
      session,
      collected,
      truncated,
      messages,
    });
    yield* writeManifest(fs, outputDir, manifest);

    yield* printDownloadSummary({
      chatroomId,
      role: options.role,
      absoluteOutputDir,
      session,
      count: collected.length,
      truncated,
      maxMessages,
      prevSessionId: window.prevSessionId,
      nextSessionId: window.nextSessionId,
    });
  });

export async function downloadMessages(
  chatroomId: string,
  options: DownloadMessagesOptions,
  deps?: CommandServicesDeps
): Promise<void> {
  const layer = await messagesCommandLayer(deps);

  // fallow-ignore-next-line code-duplication
  const handler = (err: Error | DownloadMessagesError): Effect.Effect<void> => {
    // fallow-ignore-next-line complexity
    return Effect.sync(() => {
      const line = messagesErrorLine(err, chatroomId, options.role);
      if (line !== null) {
        console.error(line);
        process.exit(1);
      }
      const tagged = err as DownloadMessagesError;
      if (tagged._tag === 'OutputDirError') {
        console.error(`\n❌ Failed to create output directory: ${tagged.cause.message}`);
        process.exit(1);
      } else if (tagged._tag === 'WriteFailed') {
        console.error(`\n❌ Failed to write ${tagged.path}: ${tagged.cause.message}`);
        process.exit(1);
      } else {
        console.error(`\n❌ Download failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    });
  };

  await Effect.runPromise(
    downloadMessagesEffect(chatroomId, options).pipe(
      Effect.catch(handler),
      Effect.provide(Layer.mergeAll(layer, MessagesFsServiceLive))
    )
  );
}

export interface DownloadCompleteMessagesOptions {
  role: string;
  sessionId: string;
  outputDir?: string | undefined;
}

type DownloadCompleteMessagesError =
  | DownloadMessagesError
  | { readonly _tag: 'PaginationStalled' }
  | { readonly _tag: 'SessionChanged'; readonly sessionId: string }
  | { readonly _tag: 'OutputExists'; readonly path: string };

interface StreamProgress {
  count: number;
  oldestDownloadedAt: number | undefined;
  newestDownloadedAt: number | undefined;
}

function writeFailure(path: string, cause: Error): DownloadMessagesError {
  return { _tag: 'WriteFailed', path, cause };
}

function createCompleteOutputDir(fs: MessagesFsServiceShape, outputDir: string) {
  return Effect.gen(function* () {
    yield* fs.mkdir(nodePath.dirname(outputDir), { recursive: true }).pipe(
      Effect.mapError((cause): DownloadCompleteMessagesError => ({
        _tag: 'OutputDirError',
        cause,
      }))
    );
    yield* fs
      .mkdir(outputDir, { recursive: false })
      .pipe(
        Effect.mapError((cause): DownloadCompleteMessagesError =>
          'code' in cause && cause.code === 'EEXIST'
            ? { _tag: 'OutputExists', path: outputDir }
            : { _tag: 'OutputDirError', cause }
        )
      );
  });
}

/** Write one page before the next backend request. Retain only incremental metadata. */
function appendCompletePage(args: {
  fs: MessagesFsServiceShape;
  outputDir: string;
  partialPath: string;
  chatroomId: string;
  role: string;
  session: SessionSummary;
  page: Message[];
  progress: StreamProgress;
}) {
  return Effect.gen(function* () {
    for (const message of args.page) {
      if (isNewSessionMarker(message) && message._id !== args.session.sessionId) return true;
      if (!isTimelineMessageType(message.type)) continue;
      yield* appendCompleteMessage(args, message);
    }
    return false;
  });
}

function isWithinSession(message: Message, session: SessionSummary): boolean {
  return (
    message._creationTime >= session.startedAt &&
    message._creationTime < (session.endExclusive ?? Infinity)
  );
}

function appendCompleteMessage(args: Parameters<typeof appendCompletePage>[0], message: Message) {
  return Effect.gen(function* () {
    const lastTime = args.progress.newestDownloadedAt ?? -Infinity;
    if (!isWithinSession(message, args.session) || message._creationTime <= lastTime) {
      return yield* Effect.fail<DownloadCompleteMessagesError>({ _tag: 'PaginationStalled' });
    }
    const entry = yield* writeMessageFile({
      ...args,
      message,
      startsNewSession: isNewSessionMarker(message),
    });
    const separator = args.progress.count === 0 ? '' : ',\n';
    yield* args.fs
      .appendFile(args.partialPath, separator + JSON.stringify(entry))
      .pipe(Effect.mapError((cause) => writeFailure(args.partialPath, cause)));
    if (args.progress.count === 0) args.progress.oldestDownloadedAt = message._creationTime;
    args.progress.count += 1;
    args.progress.newestDownloadedAt = message._creationTime;
  });
}

function advancingCursor(cursor: string | null, next: string) {
  return next && next !== cursor
    ? Effect.succeed(next)
    : Effect.fail<DownloadCompleteMessagesError>({ _tag: 'PaginationStalled' });
}

function streamCompleteSession(args: {
  backend: BackendServiceShape;
  fs: MessagesFsServiceShape;
  authSessionId: string;
  chatroomId: string;
  role: string;
  session: SessionSummary;
  outputDir: string;
  partialPath: string;
}) {
  return Effect.gen(function* () {
    const progress: StreamProgress = {
      count: 0,
      oldestDownloadedAt: undefined,
      newestDownloadedAt: undefined,
    };
    yield* args.fs
      .writeFile(args.partialPath, '{"messages":[\n')
      .pipe(Effect.mapError((cause) => writeFailure(args.partialPath, cause)));
    let cursor: string | null = null;
    while (true) {
      const batch: SessionMessagesBatch = yield* querySessionBatch(args.backend, args, cursor);
      const reachedMarker = yield* appendCompletePage({ ...args, page: batch.page, progress });
      if (reachedMarker || batch.isDone) return progress;
      cursor = yield* advancingCursor(cursor, batch.continueCursor);
    }
  });
}

function finalizeCompleteManifest(args: {
  fs: MessagesFsServiceShape;
  chatroomId: string;
  selection: SessionSelection;
  window: SessionWindow;
  session: SessionSummary;
  progress: StreamProgress;
  partialPath: string;
  outputDir: string;
}) {
  const metadata = buildManifestMetadata({
    ...args,
    ...args.progress,
    session: { ...args.session, messageCount: args.progress.count },
    truncated: false,
  });
  return Effect.gen(function* () {
    yield* args.fs
      .appendFile(args.partialPath, `\n],${JSON.stringify(metadata).slice(1)}`)
      .pipe(Effect.mapError((cause) => writeFailure(args.partialPath, cause)));
    const finalPath = nodePath.join(args.outputDir, 'manifest.json');
    yield* args.fs
      .rename(args.partialPath, finalPath)
      .pipe(Effect.mapError((cause) => writeFailure(finalPath, cause)));
  });
}

function sameSessionBoundary(
  initial: SessionSummary,
  current: SessionSummary | undefined
): boolean {
  return (
    current !== undefined &&
    initial.sessionId === current.sessionId &&
    initial.startedAt === current.startedAt &&
    initial.endExclusive === current.endExclusive
  );
}

function downloadValidatedSession(
  args: Parameters<typeof streamCompleteSession>[0] & {
    selection: SessionSelection;
    window: SessionWindow;
  }
) {
  return Effect.gen(function* () {
    const progress = yield* streamCompleteSession(args);
    const current = yield* resolveSessionRange(args.backend, { ...args, ...args.selection });
    if (!sameSessionBoundary(args.session, current.sessions.at(0))) {
      return yield* Effect.fail<DownloadCompleteMessagesError>({
        _tag: 'SessionChanged',
        sessionId: args.session.sessionId,
      });
    }
    yield* finalizeCompleteManifest({ ...args, progress });
    return progress;
  });
}

// Public Effect entry point, matching downloadMessagesEffect for embedded command consumers.
// fallow-ignore-next-line unused-export
export const downloadCompleteMessagesEffect = (
  chatroomId: string,
  options: DownloadCompleteMessagesOptions
) =>
  Effect.gen(function* () {
    const backend = yield* BackendService;
    const fs = yield* MessagesFsService;
    const authSessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const selection = { sessionId: options.sessionId, before: 0, after: 0 };
    const queryArgs = { authSessionId, chatroomId, ...selection };
    const window = yield* resolveSessionRange(backend, queryArgs);
    const session = window.sessions.at(0);
    if (!session)
      return yield* Effect.fail<DownloadCompleteMessagesError>({
        _tag: 'SessionNotFound',
        sessionId: options.sessionId,
      });
    const outputDir = nodePath.resolve(options.outputDir ?? resolveDownloadOutputDir());
    yield* createCompleteOutputDir(fs, outputDir);
    const partialPath = nodePath.join(outputDir, 'manifest.json.partial');
    const progress = yield* downloadValidatedSession({
      backend,
      fs,
      authSessionId,
      chatroomId,
      role: options.role,
      session,
      outputDir,
      partialPath,
      selection,
      window,
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          console.error(
            `Incomplete download: ${outputDir}. Run again with a new output directory.`
          );
        })
      )
    );
    yield* Effect.sync(() => {
      console.log(
        `Downloaded ${progress.count} messages from conversation session ${session.sessionId} to:`
      );
      console.log(outputDir);
      console.log(`complete=true truncated=false messageCount=${progress.count}`);
    });
  });

function completeDownloadErrorLine(
  err: Error | DownloadCompleteMessagesError,
  chatroomId: string,
  role: string
): string {
  const line = messagesErrorLine(err, chatroomId, role);
  if (line !== null) return line;
  if (err instanceof Error) return `Download failed: ${err.message}`;
  return completeOutputErrorLine(err);
}

function completeOutputErrorLine(err: DownloadCompleteMessagesError): string {
  switch (err._tag) {
    case 'OutputExists':
      return `Output directory already exists: ${err.path}. Choose a new directory.`;
    case 'OutputDirError':
      return `Failed to create output directory: ${err.cause.message}`;
    case 'WriteFailed':
      return `Failed to write ${err.path}: ${err.cause.message}`;
    default:
      return completeProtocolErrorLine(err);
  }
}

function completeProtocolErrorLine(err: DownloadCompleteMessagesError): string {
  if (err._tag === 'PaginationStalled')
    return 'PaginationStalled: session pagination did not advance in ascending order.';
  if (err._tag === 'SessionChanged')
    return `SessionChanged: ${err.sessionId}. Run again with a new output directory.`;
  return `Download failed: ${err._tag}`;
}

export async function downloadCompleteMessages(
  chatroomId: string,
  options: DownloadCompleteMessagesOptions,
  deps?: CommandServicesDeps
): Promise<void> {
  const layer = await messagesCommandLayer(deps);
  await Effect.runPromise(
    downloadCompleteMessagesEffect(chatroomId, options).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          console.error(`❌ ${completeDownloadErrorLine(err, chatroomId, options.role)}`);
          process.exit(1);
        })
      ),
      Effect.provide(Layer.mergeAll(layer, MessagesFsServiceLive))
    )
  );
}
