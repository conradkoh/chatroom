import { getFunctionName } from 'convex/server';
import { ConvexError } from 'convex/values';
import { Cause, Effect } from 'effect';
import type { Exit } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import {
  formatSessionSelectionError,
  parseSessionSelection,
  resolveSessionMessageCount,
  resolveSessionMessageCounts,
  resolveSessionRange,
} from './session-selection.js';
import { api } from '../../api.js';
import type { BackendServiceShape } from '../../infrastructure/services/index.js';

const CHATROOM_ID = 'jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2';
const SESSION_ID = 'msg_session_marker_1234567890';

/** Extracts a typed error from a Failure exit. */
function extractError<E>(exit: Exit.Exit<unknown, E>): E | null {
  if (exit._tag !== 'Failure') return null;
  const option = Cause.findErrorOption(exit.cause);
  return option._tag === 'Some' ? option.value : null;
}

function backendReturning(window: unknown) {
  const query = vi.fn((_endpoint: unknown, _args: unknown) => Effect.succeed(window));
  const backend = {
    query,
    mutation: () => Effect.succeed(undefined),
    action: () => Effect.succeed(undefined),
  } as unknown as BackendServiceShape;
  return { backend, query };
}

function backendFailing(error: Error) {
  const query = vi.fn((_endpoint: unknown, _args: unknown) => Effect.fail(error));
  const backend = {
    query,
    mutation: () => Effect.succeed(undefined),
    action: () => Effect.succeed(undefined),
  } as unknown as BackendServiceShape;
  return { backend, query };
}

const WINDOW = {
  sessions: [
    {
      sessionId: SESSION_ID,
      startedAt: 1_000,
      endExclusive: null,
      contentPreview: 'do it',
    },
  ],
  selectedSessionId: SESSION_ID,
  prevSessionId: null,
  nextSessionId: null,
  hasTimelineMessages: true,
};

describe('parseSessionSelection', () => {
  test('uses the defaults when no flags are present', async () => {
    const selection = await Effect.runPromise(parseSessionSelection({}, { before: 9, after: 0 }));
    expect(selection).toEqual({ sessionId: undefined, before: 9, after: 0 });
  });

  test('parses the session id and both spans', async () => {
    const selection = await Effect.runPromise(
      parseSessionSelection(
        { sessionId: SESSION_ID, before: '3', after: '2' },
        { before: 9, after: 0 }
      )
    );
    expect(selection).toEqual({ sessionId: SESSION_ID, before: 3, after: 2 });
  });

  test('accepts the maximum span of 50', async () => {
    const selection = await Effect.runPromise(
      parseSessionSelection({ before: '50' }, { before: 9, after: 0 })
    );
    expect(selection.before).toBe(50);
  });

  test('rejects a before value over the maximum', async () => {
    const exit = await Effect.runPromiseExit(
      parseSessionSelection({ before: '51' }, { before: 9, after: 0 })
    );
    expect(extractError(exit)).toEqual({
      _tag: 'InvalidSessionSelection',
      flag: '--before',
      value: '51',
    });
  });

  test.each(['-1', '1.5', 'abc'])('rejects after=%s', async (raw) => {
    const exit = await Effect.runPromiseExit(
      parseSessionSelection({ after: raw }, { before: 9, after: 0 })
    );
    expect(extractError(exit)).toEqual({
      _tag: 'InvalidSessionSelection',
      flag: '--after',
      value: raw,
    });
  });
});

describe('resolveSessionRange', () => {
  test('queries listSessions with the auth session and the marker selector', async () => {
    const { backend, query } = backendReturning(WINDOW);

    const window = await Effect.runPromise(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: SESSION_ID,
        before: 2,
        after: 3,
      })
    );

    expect(window).toEqual(WINDOW);
    expect(getFunctionName(query.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.conversation.listSessions)
    );
    expect(query.mock.calls[0]?.[1]).toMatchObject({
      sessionId: 'sess123',
      chatroomId: CHATROOM_ID,
      selectedSessionMarkerId: SESSION_ID,
      before: 2,
      after: 3,
    });
  });

  test('omits the selector for the latest session', async () => {
    const { backend, query } = backendReturning(WINDOW);

    await Effect.runPromise(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: undefined,
        before: 9,
        after: 0,
      })
    );

    expect(query.mock.calls[0]?.[1]).not.toHaveProperty('selectedSessionMarkerId');
  });

  test('fails with NoNewSessionMarker when the room has messages but no marker', async () => {
    const { backend } = backendReturning({
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
    });

    const exit = await Effect.runPromiseExit(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: undefined,
        before: 9,
        after: 0,
      })
    );

    expect(extractError(exit)).toEqual({ _tag: 'NoNewSessionMarker' });
  });

  test('returns the empty window for an empty chatroom', async () => {
    const empty = {
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: false,
    };
    const { backend } = backendReturning(empty);

    const window = await Effect.runPromise(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: undefined,
        before: 9,
        after: 0,
      })
    );

    expect(window).toEqual(empty);
  });

  test('maps SESSION_NOT_FOUND to SessionNotFound', async () => {
    const { backend } = backendFailing(
      new ConvexError({ code: 'SESSION_NOT_FOUND', message: 'not found' })
    );

    const exit = await Effect.runPromiseExit(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: SESSION_ID,
        before: 0,
        after: 0,
      })
    );

    expect(extractError(exit)).toEqual({ _tag: 'SessionNotFound', sessionId: SESSION_ID });
  });

  test('maps NOT_A_SESSION_START to NotASessionStart', async () => {
    const { backend } = backendFailing(
      new ConvexError({ code: 'NOT_A_SESSION_START', message: 'not a marker' })
    );

    const exit = await Effect.runPromiseExit(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: SESSION_ID,
        before: 0,
        after: 0,
      })
    );

    expect(extractError(exit)).toEqual({ _tag: 'NotASessionStart', sessionId: SESSION_ID });
  });

  test('maps an unknown function to BackendWithoutSessions without a retry', async () => {
    const { backend, query } = backendFailing(
      new Error("Could not find public function for 'conversation:listSessions'")
    );

    const exit = await Effect.runPromiseExit(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: undefined,
        before: 9,
        after: 0,
      })
    );

    expect(extractError(exit)).toEqual({ _tag: 'BackendWithoutSessions' });
    expect(query).toHaveBeenCalledTimes(1);
  });

  test('maps any other failure to QueryFailed', async () => {
    const cause = new Error('network down');
    const { backend } = backendFailing(cause);

    const exit = await Effect.runPromiseExit(
      resolveSessionRange(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: undefined,
        before: 0,
        after: 0,
      })
    );

    expect(extractError(exit)).toEqual({ _tag: 'QueryFailed', cause });
  });
});

describe('resolveSessionMessageCount', () => {
  test('queries the count for one session marker', async () => {
    const { backend, query } = backendReturning({ messageCount: 4, capped: false });

    const count = await Effect.runPromise(
      resolveSessionMessageCount(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: SESSION_ID,
      })
    );

    expect(count).toEqual({ messageCount: 4, capped: false });
    expect(getFunctionName(query.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.conversation.getSessionMessageCount)
    );
    expect(query.mock.calls[0]?.[1]).toMatchObject({
      sessionId: 'sess123',
      chatroomId: CHATROOM_ID,
      sessionMarkerId: SESSION_ID,
    });
  });

  test('queries one count per session and preserves the input order', async () => {
    const ids = ['msg_a', 'msg_b', 'msg_c'];
    const query = vi.fn((_endpoint: unknown, args: unknown) => {
      const id = (args as { sessionMarkerId: string }).sessionMarkerId;
      return Effect.succeed({ messageCount: ids.indexOf(id) + 1, capped: false });
    });
    const backend = {
      query,
      mutation: () => Effect.succeed(undefined),
      action: () => Effect.succeed(undefined),
    } as unknown as BackendServiceShape;

    const counts = await Effect.runPromise(
      resolveSessionMessageCounts(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionIds: ids,
      })
    );

    expect(query).toHaveBeenCalledTimes(3);
    expect(counts).toEqual([
      { messageCount: 1, capped: false },
      { messageCount: 2, capped: false },
      { messageCount: 3, capped: false },
    ]);
  });

  test('maps a missing marker to SessionNotFound', async () => {
    const error = new ConvexError({ code: 'SESSION_NOT_FOUND', message: 'not found' });
    const { backend } = backendFailing(error as unknown as Error);

    const exit = await Effect.runPromiseExit(
      resolveSessionMessageCount(backend, {
        authSessionId: 'sess123',
        chatroomId: CHATROOM_ID,
        sessionId: SESSION_ID,
      })
    );

    expect(extractError(exit)).toEqual({ _tag: 'SessionNotFound', sessionId: SESSION_ID });
  });
});

describe('formatSessionSelectionError', () => {
  test('SessionNotFound names the sessions command', () => {
    expect(
      formatSessionSelectionError(
        { _tag: 'SessionNotFound', sessionId: SESSION_ID },
        CHATROOM_ID,
        'builder'
      )
    ).toBe(
      `❌ Conversation session not found: ${SESSION_ID}. It was deleted or is not in this chatroom.\n   List sessions: chatroom messages sessions --chatroom-id=${CHATROOM_ID} --role=builder`
    );
  });

  test('NotASessionStart states that earlier messages are not in a session', () => {
    expect(
      formatSessionSelectionError(
        { _tag: 'NotASessionStart', sessionId: SESSION_ID },
        CHATROOM_ID,
        'builder'
      )
    ).toBe(
      `❌ ${SESSION_ID} does not start a conversation session: it is not a New Session marker, and earlier messages are not in a session.\n   List sessions: chatroom messages sessions --chatroom-id=${CHATROOM_ID} --role=builder`
    );
  });

  test('NoNewSessionMarker names the missing marker and offers no page fallback', () => {
    const line = formatSessionSelectionError(
      { _tag: 'NoNewSessionMarker' },
      CHATROOM_ID,
      'builder'
    );
    expect(line).toBe(
      '❌ Conversation sessions are not available until the first New Session marker is recorded.\n   Ask the user to set the New Session toggle on a message, then run this command again.'
    );
    expect(line).not.toContain('pages');
    expect(line).not.toContain('--page-id');
  });

  test('BackendWithoutSessions names the version mismatch', () => {
    expect(
      formatSessionSelectionError({ _tag: 'BackendWithoutSessions' }, CHATROOM_ID, 'builder')
    ).toBe(
      '❌ This backend does not support conversation sessions. Update the CLI and the backend to matching versions.'
    );
  });

  test('InvalidSessionSelection reports the flag and raw value', () => {
    expect(
      formatSessionSelectionError(
        { _tag: 'InvalidSessionSelection', flag: '--after', value: 'abc' },
        CHATROOM_ID,
        'builder'
      )
    ).toBe('❌ --after must be an integer from 0 to 50 (got "abc")');
  });

  test('QueryFailed reports the cause message', () => {
    expect(
      formatSessionSelectionError(
        { _tag: 'QueryFailed', cause: new Error('boom') },
        CHATROOM_ID,
        'builder'
      )
    ).toBe('❌ Error reading conversation sessions: boom');
  });
});
