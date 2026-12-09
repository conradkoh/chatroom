/**
 * Conversation session selection shared by `messages sessions` and
 * `messages download`.
 *
 * A conversation session is the timeline span from a New Session marker to the
 * instant before the next marker; its id is the marker message `_id`. This module
 * parses `--session-id` / `--before` / `--after` and resolves one session window
 * through a single `conversation.listSessions` query. It never falls back to the
 * page queries: a backend without the session query is a version mismatch.
 */

import {
  MAX_SESSION_SPAN,
  type SessionMessageCount,
  type SessionWindow,
} from '@workspace/backend/src/domain/entities/conversation-session';
import { Effect } from 'effect';

import { api, type Id } from '../../api.js';
import type { BackendServiceShape } from '../../infrastructure/services/index.js';
import { getConvexErrorCode } from '../../utils/convex-error.js';

export interface SessionSelectionFlags {
  sessionId?: string | undefined;
  /** Raw commander value. */
  before?: string | undefined;
  /** Raw commander value. */
  after?: string | undefined;
}

export interface SessionSelection {
  sessionId: string | undefined;
  before: number;
  after: number;
}

export type SessionSelectionError =
  | {
      readonly _tag: 'InvalidSessionSelection';
      readonly flag: '--before' | '--after';
      readonly value: string;
    }
  | { readonly _tag: 'SessionNotFound'; readonly sessionId: string }
  | { readonly _tag: 'NotASessionStart'; readonly sessionId: string }
  | { readonly _tag: 'NoNewSessionMarker' }
  | { readonly _tag: 'BackendWithoutSessions' }
  | { readonly _tag: 'QueryFailed'; readonly cause: Error };

/**
 * Parses one span flag. A flag is valid when it matches `/^\d+$/` and its
 * value is in `0..MAX_SESSION_SPAN`; a missing value takes the default.
 */
function parseSessionSpan(
  flag: '--before' | '--after',
  raw: string | undefined,
  fallback: number
): Effect.Effect<number, SessionSelectionError> {
  if (raw === undefined) return Effect.succeed(fallback);
  const value = Number(raw);
  const valid = /^\d+$/.test(raw) && value <= MAX_SESSION_SPAN;
  return valid
    ? Effect.succeed(value)
    : Effect.fail({ _tag: 'InvalidSessionSelection', flag, value: raw });
}

/** Integer in `0..MAX_SESSION_SPAN`, else `InvalidSessionSelection`. */
export function parseSessionSelection(
  flags: SessionSelectionFlags,
  defaults: { before: number; after: number }
): Effect.Effect<SessionSelection, SessionSelectionError> {
  return Effect.gen(function* () {
    const before = yield* parseSessionSpan('--before', flags.before, defaults.before);
    const after = yield* parseSessionSpan('--after', flags.after, defaults.after);
    return { sessionId: flags.sessionId, before, after };
  });
}

/**
 * True when Convex rejected `conversation.listSessions` because the backend does
 * not expose it — a backend older than this CLI. R8 forbids a page fallback.
 */
function isUnknownSessionQueryError(cause: Error): boolean {
  return /Could not find public function|is not a function|No such function/i.test(cause.message);
}

// fallow-ignore-next-line complexity
function mapSessionQueryError(cause: Error, sessionId: string | undefined): SessionSelectionError {
  if (isUnknownSessionQueryError(cause)) return { _tag: 'BackendWithoutSessions' };
  if (sessionId !== undefined) {
    const code = getConvexErrorCode(cause);
    if (code === 'SESSION_NOT_FOUND') return { _tag: 'SessionNotFound', sessionId };
    if (code === 'NOT_A_SESSION_START') return { _tag: 'NotASessionStart', sessionId };
    // A wire-serialized ConvexError may arrive as a plain message.
    if (cause.message.includes('SESSION_NOT_FOUND')) return { _tag: 'SessionNotFound', sessionId };
    if (cause.message.includes('NOT_A_SESSION_START')) {
      return { _tag: 'NotASessionStart', sessionId };
    }
  }
  return { _tag: 'QueryFailed', cause };
}

/**
 * Calls `api.conversation.listSessions` for the requested window.
 *
 * A chatroom with timeline messages but no marker fails with
 * `NoNewSessionMarker`, which is the documented pre-marker state. An empty
 * chatroom resolves to an empty window; the command then prints the empty state.
 */
export const resolveSessionRange = (
  backend: BackendServiceShape,
  args: { authSessionId: string; chatroomId: string } & SessionSelection
): Effect.Effect<SessionWindow, SessionSelectionError> => {
  return Effect.gen(function* () {
    const window = yield* backend
      .query<SessionWindow>(api.conversation.listSessions, {
        sessionId: args.authSessionId,
        chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
        ...(args.sessionId !== undefined
          ? { selectedSessionMarkerId: args.sessionId as Id<'chatroom_messages'> }
          : {}),
        before: args.before,
        after: args.after,
      })
      .pipe(Effect.mapError((cause) => mapSessionQueryError(cause, args.sessionId)));

    if (window.sessions.length === 0 && window.hasTimelineMessages) {
      return yield* Effect.fail<SessionSelectionError>({ _tag: 'NoNewSessionMarker' });
    }

    return window;
  });
};

/**
 * Calls `conversation.getSessionMessageCount` for one session.
 *
 * The count is a separate query so the list never reads every visible session's
 * row range in one execution.
 */
export const resolveSessionMessageCount = (
  backend: BackendServiceShape,
  args: { authSessionId: string; chatroomId: string; sessionId: string }
): Effect.Effect<SessionMessageCount, SessionSelectionError> =>
  backend
    .query<SessionMessageCount>(api.conversation.getSessionMessageCount, {
      sessionId: args.authSessionId,
      chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
      sessionMarkerId: args.sessionId as Id<'chatroom_messages'>,
    })
    .pipe(Effect.mapError((cause) => mapSessionQueryError(cause, args.sessionId)));

/**
 * Calls the count query once per session, one call at a time.
 *
 * The calls are sequential on purpose: each query reads at most one session's
 * row range and the list never multiplies a full-row read across the window.
 */
export const resolveSessionMessageCounts = (
  backend: BackendServiceShape,
  args: { authSessionId: string; chatroomId: string; sessionIds: readonly string[] }
): Effect.Effect<readonly SessionMessageCount[], SessionSelectionError> =>
  Effect.forEach(
    args.sessionIds,
    (sessionId) =>
      resolveSessionMessageCount(backend, {
        authSessionId: args.authSessionId,
        chatroomId: args.chatroomId,
        sessionId,
      }),
    { concurrency: 1 }
  );

/** One message per error, naming the command to run next. */
// fallow-ignore-next-line complexity
export function formatSessionSelectionError(
  err: SessionSelectionError,
  chatroomId: string,
  role: string
): string {
  switch (err._tag) {
    case 'SessionNotFound':
      return `❌ Conversation session not found: ${err.sessionId}. It was deleted or is not in this chatroom.\n   List sessions: chatroom messages sessions --chatroom-id=${chatroomId} --role=${role}`;
    case 'NotASessionStart':
      return `❌ ${err.sessionId} does not start a conversation session: it is not a New Session marker, and earlier messages are not in a session.\n   List sessions: chatroom messages sessions --chatroom-id=${chatroomId} --role=${role}`;
    case 'NoNewSessionMarker':
      return '❌ Conversation sessions are not available until the first New Session marker is recorded.\n   Ask the user to set the New Session toggle on a message, then run this command again.';
    case 'BackendWithoutSessions':
      return '❌ This backend does not support conversation sessions. Update the CLI and the backend to matching versions.';
    case 'InvalidSessionSelection':
      return `❌ ${err.flag} must be an integer from 0 to ${MAX_SESSION_SPAN} (got "${err.value}")`;
    case 'QueryFailed':
      return `❌ Error reading conversation sessions: ${err.cause.message}`;
  }
}
