/**
 * `messages sessions` — list the conversation session window.
 *
 * A conversation session starts at a New Session marker and runs until the
 * instant before the next marker. The output shows each session's marker id,
 * start time, preview, message count, and the `[latest]` / `[selected]` tags so
 * an agent can choose a session to download.
 */

import { toSessionPreview } from '@workspace/backend/src/domain/entities/conversation-session';
import { Effect } from 'effect';

import type { MessagesError } from './errors.js';
import { messagesCommandLayer, messagesErrorLine } from './errors.js';
import {
  parseSessionSelection,
  resolveSessionMessageCounts,
  resolveSessionRange,
  type SessionSelectionError,
} from './session-selection.js';
import {
  BackendService,
  requireSessionForChatroomEffect,
  type CommandServicesDeps,
} from '../../infrastructure/services/index.js';

const DEFAULT_BEFORE = 9;
const DEFAULT_AFTER = 0;

export interface ListSessionsOptions {
  role: string;
  sessionId?: string | undefined;
  before?: string | undefined;
  after?: string | undefined;
}

// fallow-ignore-next-line unused-export complexity
export const listSessionsEffect = (chatroomId: string, options: ListSessionsOptions) =>
  Effect.gen(function* () {
    const backend = yield* BackendService;
    const authSessionId = yield* requireSessionForChatroomEffect({ chatroomId });
    const selection = yield* parseSessionSelection(
      { sessionId: options.sessionId, before: options.before, after: options.after },
      { before: DEFAULT_BEFORE, after: DEFAULT_AFTER }
    );
    const window = yield* resolveSessionRange(backend, {
      authSessionId,
      chatroomId,
      ...selection,
    });

    if (window.sessions.length === 0) {
      yield* Effect.sync(() => {
        console.log('📭 No conversation sessions: this chatroom has no messages yet.');
      });
      return;
    }

    // One count query per visible session. No query reads every visible row range.
    const counts = yield* resolveSessionMessageCounts(backend, {
      authSessionId,
      chatroomId,
      sessionIds: window.sessions.map((session) => session.sessionId),
    });

    // fallow-ignore-next-line complexity
    yield* Effect.sync(() => {
      const lines = [
        `🗂 Conversation sessions in chatroom ${chatroomId} (${window.sessions.length} shown)`,
      ];
      for (const [index, session] of window.sessions.entries()) {
        const tags: string[] = [];
        if (session.endExclusive === null) tags.push('[latest]');
        if (session.sessionId === window.selectedSessionId) tags.push('[selected]');
        const suffix = tags.length > 0 ? `  ${tags.join('  ')}` : '';
        const count = counts[index];
        const msgs = `${count?.messageCount ?? 0}${count?.capped === true ? '+' : ''}`;
        lines.push(
          `  ${session.sessionId}  ${new Date(session.startedAt).toISOString()}  ${toSessionPreview(session.contentPreview)}  msgs=${msgs}${suffix}`
        );
      }
      lines.push(
        `prev session: ${window.prevSessionId ?? 'none'}   next session: ${window.nextSessionId ?? 'none'}`
      );
      lines.push('');
      lines.push(
        `💡 Download the latest session:  chatroom messages download --chatroom-id=${chatroomId} --role=${options.role}`
      );
      lines.push(
        `💡 Download an older session:    chatroom messages download --chatroom-id=${chatroomId} --role=${options.role} --session-id=<sessionId>`
      );
      console.log(lines.join('\n'));
    });
  });

export async function listSessions(
  chatroomId: string,
  options: ListSessionsOptions,
  deps?: CommandServicesDeps
): Promise<void> {
  const layer = await messagesCommandLayer(deps);

  // fallow-ignore-next-line code-duplication
  const handler = (err: Error | MessagesError | SessionSelectionError): Effect.Effect<void> => {
    return Effect.sync(() => {
      const line = messagesErrorLine(err, chatroomId, options.role);
      if (line !== null) {
        console.error(line);
        process.exit(1);
      }
      console.error(
        `❌ Failed to list conversation sessions: ${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    });
  };

  await Effect.runPromise(
    listSessionsEffect(chatroomId, options).pipe(Effect.catch(handler), Effect.provide(layer))
  );
}
