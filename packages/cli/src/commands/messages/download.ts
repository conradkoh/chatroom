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
  type SessionWindow,
} from '@workspace/backend/src/domain/entities/conversation-session';
import type { Message } from '@workspace/backend/src/domain/entities/message';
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
      const batch: SessionMessagesBatch = yield* backend.query<SessionMessagesBatch>(
        api.conversation.listSessionMessages,
        {
          sessionId: args.authSessionId,
          chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
          sessionMarkerId: args.session.sessionId,
          endExclusive: args.session.endExclusive,
          paginationOpts: { numItems: FETCH_BATCH_SIZE, cursor },
          // Agent history: each document row carries its pinned excerpt.
          includeDocumentBodies: true,
        }
      );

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
    for (const { message, startsNewSession } of args.collected) {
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
      entries.push({
        id: message._id,
        file,
        createdAt: new Date(message._creationTime).toISOString(),
        senderRole: message.senderRole,
        targetRole: message.targetRole ?? null,
        senderAgent: message.senderAgent,
        startsNewSession,
      });
    }
    return entries;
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
  const oldest = args.collected[0];
  const newest = args.collected[args.collected.length - 1];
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
    count: args.collected.length,
    complete: !args.truncated,
    truncated: args.truncated,
    oldestDownloadedAt: oldest ? new Date(oldest.message._creationTime).toISOString() : null,
    newestDownloadedAt: newest ? new Date(newest.message._creationTime).toISOString() : null,
    messages: args.messages,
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
