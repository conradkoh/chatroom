import { Effect } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { listSessionsEffect } from './sessions.js';
import { commandServicesLayerFromDeps } from '../../infrastructure/services/index.js';

const CHATROOM_ID = 'jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2';
const S1 = 'msg_session_one_1234567890';
const S2 = 'msg_session_two_1234567890';
const S3 = 'msg_session_three_123456789';

function layerReturning(window: unknown) {
  const query = vi.fn(async (_endpoint: unknown, _args: unknown) => window);
  return {
    query,
    layer: commandServicesLayerFromDeps({
      backend: {
        query,
        mutation: async () => ({}),
      },
      session: {
        getSessionId: async () => 'sess123' as never,
        getConvexUrl: () => 'http://test:3210',
        getOtherSessionUrls: async () => [],
      },
    }),
  };
}

function windowWith(
  sessions: {
    sessionId: string;
    startedAt: number;
    endExclusive: number | null;
    contentPreview: string;
    messageCount: number;
  }[],
  selectedSessionId: string | null,
  extras: Record<string, unknown> = {}
) {
  return {
    sessions,
    selectedSessionId,
    prevSessionId: null,
    nextSessionId: null,
    hasTimelineMessages: sessions.length > 0,
    ...extras,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('listSessionsEffect', () => {
  test('prints sessions oldest first with message counts and the latest and selected tags', async () => {
    const window = windowWith(
      [
        {
          sessionId: S1,
          startedAt: 1_000,
          endExclusive: 2_000,
          contentPreview: 'first  session\ncontent',
          messageCount: 4,
        },
        {
          sessionId: S2,
          startedAt: 2_000,
          endExclusive: null,
          contentPreview: 'latest session',
          messageCount: 7,
        },
      ],
      S2
    );
    const { layer } = layerReturning(window);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await Effect.runPromise(
      listSessionsEffect(CHATROOM_ID, { role: 'builder' }).pipe(Effect.provide(layer))
    );

    const output = log.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(output).toContain(`🗂 Conversation sessions in chatroom ${CHATROOM_ID} (2 shown)`);
    expect(output).toContain(`  ${S1}  1970-01-01T00:00:01.000Z  first session content  msgs=4`);
    expect(output).toContain(
      `  ${S2}  1970-01-01T00:00:02.000Z  latest session  msgs=7  [latest]  [selected]`
    );
    expect(output).toContain('prev session: none   next session: none');
    expect(output).toContain(
      `💡 Download the latest session:  chatroom messages download --chatroom-id=${CHATROOM_ID} --role=builder`
    );
    expect(output).toContain(
      `💡 Download an older session:    chatroom messages download --chatroom-id=${CHATROOM_ID} --role=builder --session-id=<sessionId>`
    );
  });

  test('prints the empty-chatroom line and nothing else', async () => {
    const { layer } = layerReturning(windowWith([], null, { hasTimelineMessages: false }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await Effect.runPromise(
      listSessionsEffect(CHATROOM_ID, { role: 'builder' }).pipe(Effect.provide(layer))
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toBe(
      '📭 No conversation sessions: this chatroom has no messages yet.'
    );
  });

  test('tags a selected non-latest session and prints neighbour ids', async () => {
    const window = windowWith(
      [
        {
          sessionId: S1,
          startedAt: 1_000,
          endExclusive: 2_000,
          contentPreview: 'older session',
          messageCount: 1,
        },
        {
          sessionId: S2,
          startedAt: 2_000,
          endExclusive: null,
          contentPreview: 'latest session',
          messageCount: 1,
        },
      ],
      S1,
      { prevSessionId: S3, nextSessionId: S2 }
    );
    const { layer } = layerReturning(window);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await Effect.runPromise(
      listSessionsEffect(CHATROOM_ID, { role: 'builder', sessionId: S1 }).pipe(
        Effect.provide(layer)
      )
    );

    const output = log.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(output).toContain(
      `  ${S1}  1970-01-01T00:00:01.000Z  older session  msgs=1  [selected]`
    );
    expect(output).toContain(`  ${S2}  1970-01-01T00:00:02.000Z  latest session  msgs=1  [latest]`);
    expect(output).toContain(`prev session: ${S3}   next session: ${S2}`);
  });

  test('passes the defaults and the explicit selection to the backend', async () => {
    const { layer, query } = layerReturning(windowWith([], null, { hasTimelineMessages: false }));
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await Effect.runPromise(
      listSessionsEffect(CHATROOM_ID, {
        role: 'builder',
        sessionId: S2,
        before: '3',
        after: '2',
      }).pipe(Effect.provide(layer))
    );

    expect(query.mock.calls[0]?.[1]).toMatchObject({
      chatroomId: CHATROOM_ID,
      selectedSessionMarkerId: S2,
      before: 3,
      after: 2,
    });
  });

  test('rejects a chatroom with messages but no marker', async () => {
    const { layer } = layerReturning(windowWith([], null, { hasTimelineMessages: true }));

    const exit = await Effect.runPromiseExit(
      listSessionsEffect(CHATROOM_ID, { role: 'builder' }).pipe(Effect.provide(layer))
    );

    expect(exit._tag).toBe('Failure');
  });
});
