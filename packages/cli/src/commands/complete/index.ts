/**
 * Mark the current ephemeral chatroom complete.
 *
 * Calls `chatrooms.complete` with `ephemeralOnly: true`, so a main chatroom is
 * refused atomically and an active ephemeral child completes, stops its agents,
 * and retires its copied workspace. The command prints one success line that
 * names the chatroom and the workspace cleanup state; a repeat prints one short
 * line.
 */

import { Effect } from 'effect';

import { api, type Id } from '../../api.js';
import type { ConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';
import {
  BackendService,
  getConvexErrorData,
  isSessionFailure,
  printSessionFailure,
  requireSessionForChatroomEffect,
  runConvexCommand,
  type CommandSessionFailure,
  type ConvexErrorData,
  type SessionService,
} from '../convex-command.js';

// ─── Types ─────────────────────────────────────────────────────────────────

export interface CompleteChatroomOptions {
  role: string;
}

interface CompleteChatroomResult {
  success: boolean;
  disabledPromptCount: number;
  /** Workspace cleanup state of an ephemeral completion; null when no new work ran. */
  cleanup: 'requested' | 'finished' | null;
}

type CompleteChatroomError =
  | CommandSessionFailure
  | {
      readonly _tag: 'CompleteChatroomFailed';
      readonly cause: Error;
      readonly errorData?: ConvexErrorData | undefined;
    };

// ─── Effect Program ────────────────────────────────────────────────────────

/**
 * Pure Effect program — no process.exit, no console.error inside.
 * All errors are typed; the caller decides how to handle them.
 */
function completeChatroomEffect(
  chatroomId: string
): Effect.Effect<void, CompleteChatroomError, BackendService | SessionService> {
  return Effect.gen(function* () {
    const sessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const backend = yield* BackendService;

    const result = yield* backend
      .mutation<CompleteChatroomResult>(api.chatrooms.complete, {
        sessionId,
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        ephemeralOnly: true,
      })
      .pipe(
        Effect.mapError((cause): CompleteChatroomError => ({
          _tag: 'CompleteChatroomFailed',
          cause,
          errorData: getConvexErrorData<ConvexErrorData>(cause),
        }))
      );

    yield* Effect.sync(() => {
      if (result.cleanup === null) {
        console.log(`✅ Chatroom ${chatroomId} is already complete. No changes made.`);
      } else {
        console.log(`✅ Chatroom ${chatroomId} is complete. Workspace cleanup: ${result.cleanup}.`);
      }
    });
  });
}

// ─── Error Handlers ────────────────────────────────────────────────────────

/**
 * Maps typed errors to console.error + process.exit(1) effects.
 * This is the ONLY place process.exit is called in the pipeline.
 */
// fallow-ignore-next-line complexity
function handleCompleteChatroomError(
  err: CompleteChatroomError,
  chatroomId: string
): Effect.Effect<void> {
  // fallow-ignore-next-line complexity
  return Effect.sync(() => {
    if (isSessionFailure(err)) {
      printSessionFailure(err);
      process.exit(1);
      return;
    }
    if (err.errorData?.code === 'CHATROOM_NOT_EPHEMERAL') {
      console.error(
        `❌ This command completes an ephemeral chatroom only. Chatroom ${chatroomId} is not ephemeral.`
      );
    } else {
      console.error(`❌ ${err.errorData?.message ?? err.cause.message}`);
    }
    process.exit(1);
  });
}

// ─── Entry Point ───────────────────────────────────────────────────────────

/** Mark one ephemeral chatroom complete. */
export async function completeChatroom(
  chatroomId: string,
  _options: CompleteChatroomOptions,
  deps?: ConvexCommandDeps
): Promise<void> {
  await runConvexCommand(deps, completeChatroomEffect(chatroomId), (err) =>
    handleCompleteChatroomError(err, chatroomId)
  );
}
