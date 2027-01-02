import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

async function createChatroom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
}

async function insertMessage(
  chatroomId: Id<'chatroom_rooms'>,
  senderRole: string,
  content: string,
  extra?: {
    type?: 'message' | 'handoff' | 'join' | 'progress' | undefined;
    targetRole?: string | undefined;
    startInNewSession?: boolean | undefined;
  }
): Promise<Id<'chatroom_messages'>> {
  return await t.run(async (ctx) => {
    return (await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole,
      content,
      type: extra?.type ?? 'message',
      ...(extra?.targetRole ? { targetRole: extra.targetRole } : {}),
      ...(extra?.startInNewSession !== undefined
        ? { startInNewSession: extra.startInNewSession }
        : {}),
    })) as Id<'chatroom_messages'>;
  });
}

async function insertMarker(
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_messages'>> {
  return await insertMessage(chatroomId, 'user', content, {
    targetRole: 'planner',
    startInNewSession: true,
  });
}

async function getMessageCreationTime(id: Id<'chatroom_messages'>): Promise<number> {
  return await t.run(async (ctx) => {
    const row = await ctx.db.get('chatroom_messages', id);
    return row!._creationTime;
  });
}

async function expectConvexErrorCode(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(ConvexError);
  expect((error as ConvexError).data).toMatchObject({ code });
}

describe('listSessions', () => {
  test('returns the marker chain ascending with counts and boundaries', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-chain');
    const chatroomId = await createChatroom(sessionId);

    // Pre-marker rows: one user message and one handoff. Neither is in a session.
    await insertMessage(chatroomId, 'user', 'before any marker', { targetRole: 'planner' });
    await insertMessage(chatroomId, 'planner', 'pre-marker handoff', { type: 'handoff' });

    const m1 = await insertMarker(chatroomId, '  start   one\nnew  ');
    await insertMessage(chatroomId, 'planner', 'one reply', { type: 'handoff' });
    // A progress row is not timeline content and must not count.
    await insertMessage(chatroomId, 'planner', 'progress update', { type: 'progress' });

    const m2 = await insertMarker(chatroomId, 'start two');
    await insertMessage(chatroomId, 'planner', 'two reply a', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'two reply b', { type: 'handoff' });

    const m3 = await insertMarker(chatroomId, 'start three');
    await insertMessage(chatroomId, 'planner', 'three reply', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'join event', { type: 'join' });

    const [m2Time, m3Time] = await Promise.all([
      getMessageCreationTime(m2),
      getMessageCreationTime(m3),
    ]);

    const result = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      before: 9,
      after: 0,
    });

    expect(result.sessions.map((session) => session.sessionId)).toEqual([m1, m2, m3]);
    expect(result.sessions.map((session) => session.endExclusive)).toEqual([m2Time, m3Time, null]);
    expect(result.sessions.map((session) => session.contentPreview)).toEqual([
      'start one new',
      'start two',
      'start three',
    ]);
    expect(result.selectedSessionId).toBe(m3);
    expect(result.prevSessionId).toBeNull();
    expect(result.nextSessionId).toBeNull();
    expect(result.hasTimelineMessages).toBe(true);
    expect(result.sessions[0]!.startedAt).toBe(await getMessageCreationTime(m1));
    // The list carries no message count; a separate query owns each count.
    expect(Object.keys(result.sessions[0]!).sort()).toEqual([
      'contentPreview',
      'endExclusive',
      'sessionId',
      'startedAt',
    ]);
  });

  test('caps the maximum window without reading session rows', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-large-window');
    const chatroomId = await createChatroom(sessionId);

    for (let index = 0; index < 60; index += 1) {
      await insertMarker(chatroomId, `session ${index}`);
    }

    const result = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      before: 50,
      after: 50,
    });

    expect(result.sessions).toHaveLength(51);
    for (const session of result.sessions) {
      expect(session).not.toHaveProperty('messageCount');
    }
  });

  test('centres the window on the selected marker and reports adjacent sessions', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-centre');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'one');
    const m2 = await insertMarker(chatroomId, 'two');
    const m3 = await insertMarker(chatroomId, 'three');
    const m4 = await insertMarker(chatroomId, 'four');

    const result = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      selectedSessionMarkerId: m2,
      before: 1,
      after: 1,
    });

    expect(result.sessions.map((session) => session.sessionId)).toEqual([m1, m2, m3]);
    expect(result.selectedSessionId).toBe(m2);
    expect(result.prevSessionId).toBeNull();
    expect(result.nextSessionId).toBe(m4);

    const latest = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      before: 0,
      after: 0,
    });
    expect(latest.sessions.map((session) => session.sessionId)).toEqual([m4]);
    expect(latest.selectedSessionId).toBe(m4);
    expect(latest.prevSessionId).toBe(m3);
    expect(latest.nextSessionId).toBeNull();
  });

  test('clamps an oversized span and ignores rows that are not markers', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-clamp');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'one');
    await insertMessage(chatroomId, 'user', 'no marker field', { targetRole: 'planner' });
    await insertMessage(chatroomId, 'user', 'explicit false', {
      targetRole: 'planner',
      startInNewSession: false,
    });
    const m2 = await insertMarker(chatroomId, 'two');

    const result = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      before: 999,
      after: 999,
    });

    expect(result.sessions.map((session) => session.sessionId)).toEqual([m1, m2]);

    const negative = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      before: -5,
      after: -1,
    });
    expect(negative.sessions.map((session) => session.sessionId)).toEqual([m2]);
    expect(negative.prevSessionId).toBe(m1);
    expect(negative.nextSessionId).toBeNull();
  });

  test('ignores a row that carries the field but is not a page start', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-stray-marker');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'one');
    // A non-page-start row that carries the marker field must not split a session.
    const stray = await insertMessage(chatroomId, 'planner', 'stray row', {
      type: 'handoff',
      startInNewSession: true,
    });
    const m2 = await insertMarker(chatroomId, 'two');

    const [m1Time, m2Time, strayTime] = await Promise.all([
      getMessageCreationTime(m1),
      getMessageCreationTime(m2),
      getMessageCreationTime(stray),
    ]);
    expect(strayTime).toBeGreaterThan(m1Time);
    expect(strayTime).toBeLessThan(m2Time);

    const result = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      before: 9,
      after: 0,
    });

    expect(result.sessions.map((session) => session.sessionId)).toEqual([m1, m2]);
    expect(result.sessions.map((session) => session.endExclusive)).toEqual([m2Time, null]);

    const count = await t.query(api.conversation.getSessionMessageCount, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
    });
    expect(count).toEqual({ messageCount: 2, capped: false });
  });

  test('rejects a selected id that is not a marker in this chatroom', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-errors');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);

    const plainUser = await insertMessage(chatroomId, 'user', 'no marker', {
      targetRole: 'planner',
    });
    const foreignMarker = await insertMarker(otherChatroomId, 'foreign marker');
    const deletedMarker = await insertMarker(chatroomId, 'deleted marker');
    await t.run((ctx) => ctx.db.delete('chatroom_messages', deletedMarker));

    await expectConvexErrorCode(
      t.query(api.conversation.listSessions, {
        sessionId,
        chatroomId,
        selectedSessionMarkerId: plainUser,
      }),
      'NOT_A_SESSION_START'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listSessions, {
        sessionId,
        chatroomId,
        selectedSessionMarkerId: foreignMarker,
      }),
      'SESSION_NOT_FOUND'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listSessions, {
        sessionId,
        chatroomId,
        selectedSessionMarkerId: deletedMarker,
      }),
      'SESSION_NOT_FOUND'
    );
  });

  test('reports an empty window when the chatroom has messages but no marker', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-no-marker');
    const chatroomId = await createChatroom(sessionId);
    await insertMessage(chatroomId, 'user', 'a message without a marker', {
      targetRole: 'planner',
    });

    const result = await t.query(api.conversation.listSessions, { sessionId, chatroomId });

    expect(result).toEqual({
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: { endExclusive: null, nextSessionId: null },
    });
  });

  test('reports the empty chatroom state when no timeline row exists', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-empty');
    const chatroomId = await createChatroom(sessionId);

    const result = await t.query(api.conversation.listSessions, { sessionId, chatroomId });

    expect(result).toEqual({
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: false,
      preSession: null,
    });
  });

  test('reports preSession with the first marker time and id when rows precede it', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-pre-session');
    const chatroomId = await createChatroom(sessionId);

    await insertMessage(chatroomId, 'user', 'before any marker', { targetRole: 'planner' });
    const m1 = await insertMarker(chatroomId, 'session one');
    const m1Time = await getMessageCreationTime(m1);
    await insertMessage(chatroomId, 'planner', 'one reply', { type: 'handoff' });

    const result = await t.query(api.conversation.listSessions, { sessionId, chatroomId });

    expect(result.preSession).toEqual({ endExclusive: m1Time, nextSessionId: m1 });
    expect(result.sessions.map((session) => session.sessionId)).toEqual([m1]);
  });

  test('reports preSession: null when the first timeline row is the first marker', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-no-pre-session');
    const chatroomId = await createChatroom(sessionId);

    // A non-timeline row before the marker is not a pre-session row.
    await insertMessage(chatroomId, 'planner', 'progress only', { type: 'progress' });
    await insertMarker(chatroomId, 'session one');

    const result = await t.query(api.conversation.listSessions, { sessionId, chatroomId });

    expect(result.preSession).toBeNull();
  });

  test('falls back to the latest session when fallbackToLatest is true', async () => {
    const { sessionId } = await createTestSession('conversation-sessions-fallback');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'one');
    const m2 = await insertMarker(chatroomId, 'two');
    const plainUser = await insertMessage(chatroomId, 'user', 'no marker', {
      targetRole: 'planner',
    });
    const foreignMarker = await insertMarker(otherChatroomId, 'foreign marker');
    const deletedMarker = await insertMarker(chatroomId, 'deleted marker');
    await t.run((ctx) => ctx.db.delete('chatroom_messages', deletedMarker));

    for (const selectedSessionMarkerId of [plainUser, foreignMarker, deletedMarker]) {
      const result = await t.query(api.conversation.listSessions, {
        sessionId,
        chatroomId,
        selectedSessionMarkerId,
        fallbackToLatest: true,
      });
      expect(result.selectedSessionId).toBe(m2);
      expect(result.sessions.map((session) => session.sessionId)).toEqual([m2]);
      expect(result.prevSessionId).toBe(m1);
    }

    // Without a marker anywhere, the fallback returns the pre-session window.
    const markerlessRoomId = await createChatroom(sessionId);
    await insertMessage(markerlessRoomId, 'user', 'orphan row', { targetRole: 'planner' });
    const empty = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId: markerlessRoomId,
      selectedSessionMarkerId: plainUser,
      fallbackToLatest: true,
    });
    expect(empty).toEqual({
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: { endExclusive: null, nextSessionId: null },
    });
  });
});

describe('getSessionMessageCount', () => {
  test('counts one session and excludes non-timeline rows', async () => {
    const { sessionId } = await createTestSession('conversation-count');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'one');
    await insertMessage(chatroomId, 'planner', 'reply', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'progress', { type: 'progress' });
    await insertMessage(chatroomId, 'planner', 'join', { type: 'join' });

    const m2 = await insertMarker(chatroomId, 'two');
    await insertMessage(chatroomId, 'planner', 'two reply', { type: 'handoff' });

    const first = await t.query(api.conversation.getSessionMessageCount, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
    });
    const latest = await t.query(api.conversation.getSessionMessageCount, {
      sessionId,
      chatroomId,
      sessionMarkerId: m2,
    });

    expect(first).toEqual({ messageCount: 2, capped: false });
    expect(latest).toEqual({ messageCount: 2, capped: false });
  });

  test('rejects a missing or deleted session id', async () => {
    const { sessionId } = await createTestSession('conversation-count-errors');
    const chatroomId = await createChatroom(sessionId);

    const deleted = await insertMarker(chatroomId, 'deleted');
    await t.run((ctx) => ctx.db.delete('chatroom_messages', deleted));

    await expectConvexErrorCode(
      t.query(api.conversation.getSessionMessageCount, {
        sessionId,
        chatroomId,
        sessionMarkerId: deleted,
      }),
      'SESSION_NOT_FOUND'
    );
  });
});

describe('getLatestTimelineCreationTime', () => {
  test('returns the newest timeline row time and ignores later join and progress rows', async () => {
    const { sessionId } = await createTestSession('conversation-latest-time');
    const chatroomId = await createChatroom(sessionId);

    const marker = await insertMarker(chatroomId, 'session one');
    const reply = await insertMessage(chatroomId, 'planner', 'reply', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'join row', { type: 'join' });
    await insertMessage(chatroomId, 'planner', 'progress row', { type: 'progress' });

    const latest = await t.query(api.conversation.getLatestTimelineCreationTime, {
      sessionId,
      chatroomId,
    });

    expect(latest).toBe(await getMessageCreationTime(reply));
    expect(latest).toBeGreaterThan(await getMessageCreationTime(marker));
  });

  test('returns null when the chatroom has no timeline row', async () => {
    const { sessionId } = await createTestSession('conversation-latest-time-empty');
    const emptyChatroomId = await createChatroom(sessionId);
    const progressOnlyChatroomId = await createChatroom(sessionId);
    await insertMessage(progressOnlyChatroomId, 'planner', 'progress only', { type: 'progress' });

    const empty = await t.query(api.conversation.getLatestTimelineCreationTime, {
      sessionId,
      chatroomId: emptyChatroomId,
    });
    const progressOnly = await t.query(api.conversation.getLatestTimelineCreationTime, {
      sessionId,
      chatroomId: progressOnlyChatroomId,
    });

    expect(empty).toBeNull();
    expect(progressOnly).toBeNull();
  });

  test('rejects a caller without chatroom access', async () => {
    const { sessionId } = await createTestSession('conversation-latest-time-owner');
    const { sessionId: foreignSessionId } = await createTestSession(
      'conversation-latest-time-foreign'
    );
    const chatroomId = await createChatroom(sessionId);
    await insertMarker(chatroomId, 'session one');

    await expectConvexErrorCode(
      t.query(api.conversation.getLatestTimelineCreationTime, {
        sessionId: foreignSessionId,
        chatroomId,
      }),
      'ACCESS_DENIED'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.getLatestTimelineCreationTime, {
        sessionId: 'unknown-session-id' as SessionId,
        chatroomId,
      }),
      'AUTH_FAILED'
    );
  });
});

describe('listSessionMessages', () => {
  test('returns the middle session range and excludes earlier rows, later markers, and progress', async () => {
    const { sessionId } = await createTestSession('conversation-session-middle');
    const chatroomId = await createChatroom(sessionId);

    const preMarker = await insertMessage(chatroomId, 'user', 'before any marker', {
      targetRole: 'planner',
    });
    const m1 = await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'one reply', { type: 'handoff' });

    const m2 = await insertMarker(chatroomId, 'session two');
    const twoReply = await insertMessage(chatroomId, 'planner', 'two reply', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'two progress', { type: 'progress' });
    await insertMessage(chatroomId, 'planner', 'two join', { type: 'join' });

    const m3 = await insertMarker(chatroomId, 'session three');
    await insertMessage(chatroomId, 'planner', 'three reply', { type: 'handoff' });

    const m3Time = await getMessageCreationTime(m3);

    const result = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m2,
      endExclusive: m3Time,
      paginationOpts: { numItems: 50, cursor: null },
      includeDocumentBodies: true,
    });

    const ids = result.page.map((message) => message._id);
    expect(ids).toEqual([m2, twoReply]);
    expect(ids).not.toContain(preMarker);
    expect(ids).not.toContain(m1);
    expect(ids).not.toContain(m3);
    expect(result.page.map((message) => message.type)).toEqual(['message', 'handoff']);
    expect(result.isDone).toBe(true);
  });

  test('derives the session end and refuses a boundary past the next marker', async () => {
    const { sessionId } = await createTestSession('conversation-session-bounded');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const oneReply = await insertMessage(chatroomId, 'planner', 'one reply', { type: 'handoff' });
    const m2 = await insertMarker(chatroomId, 'session two');
    const twoReply = await insertMessage(chatroomId, 'planner', 'two reply', { type: 'handoff' });

    const paginationOpts = { numItems: 50, cursor: null };
    const m2Time = await getMessageCreationTime(m2);

    // `null` on a closed session cannot open the range into the next session.
    const withNull = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts,
    });
    expect(withNull.page.map((message) => message._id)).toEqual([m1, oneReply]);

    // A boundary past the next marker is clamped to the derived session end.
    const withWideBoundary = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: m2Time + 1_000_000,
      paginationOpts,
    });
    expect(withWideBoundary.page.map((message) => message._id)).toEqual([m1, oneReply]);
    expect(withWideBoundary.page.map((message) => message._id)).not.toContain(m2);
    expect(withWideBoundary.page.map((message) => message._id)).not.toContain(twoReply);
  });

  test('runs open when endExclusive is null and stops at the chatroom end', async () => {
    const { sessionId } = await createTestSession('conversation-session-open');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'only session');
    const reply = await insertMessage(chatroomId, 'planner', 'reply', { type: 'handoff' });

    const result = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 50, cursor: null },
    });

    expect(result.page.map((message) => message._id)).toEqual([m1, reply]);
    expect(result.isDone).toBe(true);
  });

  test('paginates one session without duplicates or gaps and keeps the later marker out', async () => {
    const { sessionId } = await createTestSession('conversation-session-pagination');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const expected = [m1];
    for (let index = 0; index < 24; index += 1) {
      expected.push(
        await insertMessage(chatroomId, 'planner', `reply ${index}`, { type: 'handoff' })
      );
      await insertMessage(chatroomId, 'planner', `progress ${index}`, { type: 'progress' });
    }
    const m2 = await insertMarker(chatroomId, 'session two');
    await insertMessage(chatroomId, 'planner', 'later reply', { type: 'handoff' });

    const endExclusive = await getMessageCreationTime(m2);
    const collected: string[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const batch = await t.query(api.conversation.listSessionMessages, {
        sessionId,
        chatroomId,
        sessionMarkerId: m1,
        endExclusive,
        paginationOpts: { numItems: 10, cursor },
      });
      collected.push(...batch.page.map((message) => message._id));
      cursor = batch.continueCursor;
      isDone = batch.isDone;
    }

    expect(collected).toEqual(expected);
    expect(new Set(collected).size).toBe(collected.length);
    expect(collected).not.toContain(m2);
  });

  test('rejects missing, deleted, foreign, and non-marker session ids', async () => {
    const { sessionId } = await createTestSession('conversation-session-errors');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);

    const plainUser = await insertMessage(chatroomId, 'user', 'no marker', {
      targetRole: 'planner',
    });
    const foreignMarker = await insertMarker(otherChatroomId, 'foreign');
    const deletedMarker = await insertMarker(chatroomId, 'deleted');
    await t.run((ctx) => ctx.db.delete('chatroom_messages', deletedMarker));

    const paginationOpts = { numItems: 10, cursor: null };

    await expectConvexErrorCode(
      t.query(api.conversation.listSessionMessages, {
        sessionId,
        chatroomId,
        sessionMarkerId: plainUser,
        endExclusive: null,
        paginationOpts,
      }),
      'NOT_A_SESSION_START'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listSessionMessages, {
        sessionId,
        chatroomId,
        sessionMarkerId: foreignMarker,
        endExclusive: null,
        paginationOpts,
      }),
      'SESSION_NOT_FOUND'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listSessionMessages, {
        sessionId,
        chatroomId,
        sessionMarkerId: deletedMarker,
        endExclusive: null,
        paginationOpts,
      }),
      'SESSION_NOT_FOUND'
    );
  });

  test('newestFirst walks from the newest row to the marker without gaps or duplicates', async () => {
    const { sessionId } = await createTestSession('conversation-session-newest-first');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const expected: Id<'chatroom_messages'>[] = [m1];
    for (let index = 0; index < 24; index += 1) {
      expected.push(
        await insertMessage(chatroomId, 'planner', `reply ${index}`, { type: 'handoff' })
      );
      await insertMessage(chatroomId, 'planner', `progress ${index}`, { type: 'progress' });
    }
    const m2 = await insertMarker(chatroomId, 'session two');
    await insertMessage(chatroomId, 'planner', 'later reply', { type: 'handoff' });
    const endExclusive = await getMessageCreationTime(m2);

    const batches: Id<'chatroom_messages'>[][] = [];
    const doneFlags: boolean[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const batch = await t.query(api.conversation.listSessionMessages, {
        sessionId,
        chatroomId,
        sessionMarkerId: m1,
        endExclusive,
        paginationOpts: { numItems: 10, cursor },
        newestFirst: true,
      });
      batches.push(batch.page.map((message) => message._id));
      doneFlags.push(batch.isDone);
      cursor = batch.continueCursor;
      isDone = batch.isDone;
    }

    // Each batch is chronological, batches start at the newest row, and the
    // walk reaches the marker without a duplicate or a gap.
    expect(batches).toEqual([expected.slice(15), expected.slice(5, 15), expected.slice(0, 5)]);
    expect(doneFlags).toEqual([false, false, true]);
    const flattened = batches.flat();
    expect(flattened).not.toContain(m2);
    expect(new Set(flattened).size).toBe(flattened.length);
    expect(flattened).toHaveLength(expected.length);
  });

  test('newestFirst false keeps the ascending batch identical to the default', async () => {
    const { sessionId } = await createTestSession('conversation-session-ascending-default');
    const chatroomId = await createChatroom(sessionId);
    const m1 = await insertMarker(chatroomId, 'session one');
    for (let index = 0; index < 4; index += 1) {
      await insertMessage(chatroomId, 'planner', `reply ${index}`, { type: 'handoff' });
    }

    const args = {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 3, cursor: null },
    };
    const omitted = await t.query(api.conversation.listSessionMessages, args);
    const explicitFalse = await t.query(api.conversation.listSessionMessages, {
      ...args,
      newestFirst: false,
    });

    expect(explicitFalse.page.map((message) => message._id)).toEqual(
      omitted.page.map((message) => message._id)
    );
    expect(explicitFalse.continueCursor).toBe(omitted.continueCursor);
    expect(explicitFalse.isDone).toBe(omitted.isDone);
  });

  test('newestCreationTime includes the bound and excludes rows above it', async () => {
    const { sessionId } = await createTestSession('conversation-session-snapshot-bound');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const replyOne = await insertMessage(chatroomId, 'planner', 'reply one', { type: 'handoff' });
    const replyTwo = await insertMessage(chatroomId, 'planner', 'reply two', { type: 'handoff' });
    const replyThree = await insertMessage(chatroomId, 'planner', 'reply three', {
      type: 'handoff',
    });
    const bound = await getMessageCreationTime(replyTwo);
    await insertMarker(chatroomId, 'session two');

    const result = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 50, cursor: null },
      newestFirst: true,
      newestCreationTime: bound,
    });

    expect(result.page.map((message) => message._id)).toEqual([m1, replyOne, replyTwo]);
    expect(result.page.map((message) => message._id)).not.toContain(replyThree);
    expect(result.isDone).toBe(true);
  });

  test('newestCreationTime at the marker keeps the marker and below it returns an empty batch', async () => {
    const { sessionId } = await createTestSession('conversation-session-bound-edges');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'reply', { type: 'handoff' });
    const markerTime = await getMessageCreationTime(m1);
    const paginationOpts = { numItems: 50, cursor: null };

    const atMarker = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts,
      newestFirst: true,
      newestCreationTime: markerTime,
    });
    expect(atMarker.page.map((message) => message._id)).toEqual([m1]);

    const belowMarker = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts,
      newestFirst: true,
      newestCreationTime: markerTime - 1,
    });
    expect(belowMarker.page).toEqual([]);
    expect(belowMarker.isDone).toBe(true);
  });

  test('endExclusive wins a tie with newestCreationTime and a closed session is never widened', async () => {
    const { sessionId } = await createTestSession('conversation-session-bound-tie');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const reply = await insertMessage(chatroomId, 'planner', 'reply', { type: 'handoff' });
    const m2 = await insertMarker(chatroomId, 'session two');
    const m2Time = await getMessageCreationTime(m2);
    const m3 = await insertMarker(chatroomId, 'session three');
    const m3Time = await getMessageCreationTime(m3);
    const paginationOpts = { numItems: 50, cursor: null };

    const tie = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: m2Time,
      paginationOpts,
      newestFirst: true,
      newestCreationTime: m2Time,
    });
    expect(tie.page.map((message) => message._id)).toEqual([m1, reply]);
    expect(tie.page.map((message) => message._id)).not.toContain(m2);
    expect(tie.page.map((message) => message._id)).not.toContain(m3);

    const widened = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts,
      newestFirst: true,
      newestCreationTime: m3Time,
    });
    expect(widened.page.map((message) => message._id)).toEqual([m1, reply]);
    expect(widened.page.map((message) => message._id)).not.toContain(m2);
    expect(widened.page.map((message) => message._id)).not.toContain(m3);
  });

  test('unbounded newest-first batches shift on insert and a stored cursor skips the row that left', async () => {
    const { sessionId } = await createTestSession('conversation-session-unbounded-shift');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const replies: Id<'chatroom_messages'>[] = [];
    for (let index = 0; index < 10; index += 1) {
      replies.push(
        await insertMessage(chatroomId, 'planner', `reply ${index}`, { type: 'handoff' })
      );
    }

    const firstBefore = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 5, cursor: null },
      newestFirst: true,
    });
    expect(firstBefore.page.map((message) => message._id)).toEqual(replies.slice(5));

    const newReply = await insertMessage(chatroomId, 'planner', 'new reply', { type: 'handoff' });

    const firstAfter = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 5, cursor: null },
      newestFirst: true,
    });
    expect(firstAfter.page.map((message) => message._id)).toEqual([...replies.slice(6), newReply]);
    expect(firstAfter.continueCursor).not.toBe(firstBefore.continueCursor);

    // The stored cursor from the older first batch skips `replies[5]`, the row
    // that left the first batch when `newReply` arrived.
    const storedCursorBatch = await t.query(api.conversation.listSessionMessages, {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 5, cursor: firstBefore.continueCursor },
      newestFirst: true,
    });
    expect(storedCursorBatch.page.map((message) => message._id)).toEqual(replies.slice(0, 5));
    expect(storedCursorBatch.page.map((message) => message._id)).not.toContain(replies[5]);
  });

  test('newestCreationTime freezes the batch and cursor while newer rows arrive and the tail sees them', async () => {
    const { sessionId } = await createTestSession('conversation-session-snapshot-stable');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const replies: Id<'chatroom_messages'>[] = [];
    for (let index = 0; index < 10; index += 1) {
      replies.push(
        await insertMessage(chatroomId, 'planner', `reply ${index}`, { type: 'handoff' })
      );
    }
    const bound = await t.query(api.conversation.getLatestTimelineCreationTime, {
      sessionId,
      chatroomId,
    });
    if (bound === null) throw new Error('expected the newest timeline row time');
    expect(bound).toBe(await getMessageCreationTime(replies[9]));

    const args = {
      sessionId,
      chatroomId,
      sessionMarkerId: m1,
      endExclusive: null,
      paginationOpts: { numItems: 5, cursor: null },
      newestFirst: true,
      newestCreationTime: bound,
    };
    const before = await t.query(api.conversation.listSessionMessages, args);
    expect(before.page.map((message) => message._id)).toEqual(replies.slice(5));

    const newReply = await insertMessage(chatroomId, 'planner', 'new reply', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'new progress', { type: 'progress' });

    const after = await t.query(api.conversation.listSessionMessages, args);
    expect(after.page.map((message) => message._id)).toEqual(
      before.page.map((message) => message._id)
    );
    expect(after.continueCursor).toBe(before.continueCursor);
    expect(after.isDone).toBe(before.isDone);

    const second = await t.query(api.conversation.listSessionMessages, {
      ...args,
      paginationOpts: { numItems: 5, cursor: before.continueCursor },
    });
    expect(second.page.map((message) => message._id)).toEqual(replies.slice(0, 5));
    expect(second.page.map((message) => message._id)).not.toContain(newReply);
    expect(second.isDone).toBe(false);

    const third = await t.query(api.conversation.listSessionMessages, {
      ...args,
      paginationOpts: { numItems: 5, cursor: second.continueCursor },
    });
    expect(third.page.map((message) => message._id)).toEqual([m1]);
    expect(third.page.map((message) => message._id)).not.toContain(newReply);
    expect(third.isDone).toBe(true);

    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: bound,
      endExclusive: null,
    });
    expect(tail?.map((message) => message._id)).toEqual([newReply]);
  });

  test('rejects missing, deleted, foreign, and non-marker session ids when newestFirst is true', async () => {
    const { sessionId } = await createTestSession('conversation-session-errors-newest-first');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);

    const plainUser = await insertMessage(chatroomId, 'user', 'no marker', {
      targetRole: 'planner',
    });
    const foreignMarker = await insertMarker(otherChatroomId, 'foreign');
    const deletedMarker = await insertMarker(chatroomId, 'deleted');
    await t.run((ctx) => ctx.db.delete('chatroom_messages', deletedMarker));

    const base = {
      sessionId,
      chatroomId,
      endExclusive: null,
      paginationOpts: { numItems: 10, cursor: null },
      newestFirst: true,
    };

    await expectConvexErrorCode(
      t.query(api.conversation.listSessionMessages, { ...base, sessionMarkerId: plainUser }),
      'NOT_A_SESSION_START'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listSessionMessages, { ...base, sessionMarkerId: foreignMarker }),
      'SESSION_NOT_FOUND'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listSessionMessages, { ...base, sessionMarkerId: deletedMarker }),
      'SESSION_NOT_FOUND'
    );
  });
});

describe('listPreSessionMessages', () => {
  test('returns only timeline rows before the first marker', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-range');
    const chatroomId = await createChatroom(sessionId);

    const preMessage = await insertMessage(chatroomId, 'user', 'before any marker', {
      targetRole: 'planner',
    });
    const preReply = await insertMessage(chatroomId, 'planner', 'pre reply', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'progress row', { type: 'progress' });
    await insertMessage(chatroomId, 'planner', 'join row', { type: 'join' });
    const m1 = await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'session reply', { type: 'handoff' });

    const result = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: null,
      paginationOpts: { numItems: 50, cursor: null },
    });

    expect(result.page.map((message) => message._id)).toEqual([preMessage, preReply]);
    expect(result.page.map((message) => message.type)).toEqual(['message', 'handoff']);
    expect(result.page.map((message) => message._id)).not.toContain(m1);
    expect(result.isDone).toBe(true);
  });

  test('clamps a wide or null endExclusive to the first marker and lets a narrow one narrow', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-clamp');
    const chatroomId = await createChatroom(sessionId);

    const preMessage = await insertMessage(chatroomId, 'user', 'before any marker', {
      targetRole: 'planner',
    });
    const m1 = await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'session reply', { type: 'handoff' });

    const [preTime, m1Time] = await Promise.all([
      getMessageCreationTime(preMessage),
      getMessageCreationTime(m1),
    ]);
    const paginationOpts = { numItems: 50, cursor: null };

    const wide = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: m1Time + 1_000_000,
      paginationOpts,
    });
    expect(wide.page.map((message) => message._id)).toEqual([preMessage]);
    expect(wide.page.map((message) => message._id)).not.toContain(m1);

    const open = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: null,
      paginationOpts,
    });
    expect(open.page.map((message) => message._id)).toEqual([preMessage]);

    const narrow = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: preTime,
      paginationOpts,
    });
    expect(narrow.page).toEqual([]);
    expect(narrow.isDone).toBe(true);
  });

  test('returns every timeline row when the chatroom has no marker', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-no-marker');
    const chatroomId = await createChatroom(sessionId);

    const first = await insertMessage(chatroomId, 'user', 'one', { targetRole: 'planner' });
    const second = await insertMessage(chatroomId, 'planner', 'two', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'progress', { type: 'progress' });

    const result = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: null,
      paginationOpts: { numItems: 50, cursor: null },
    });

    expect(result.page.map((message) => message._id)).toEqual([first, second]);
    expect(result.isDone).toBe(true);
  });

  test('returns an empty page when no row precedes the first marker', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-empty');
    const chatroomId = await createChatroom(sessionId);

    await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'session reply', { type: 'handoff' });

    const result = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: null,
      paginationOpts: { numItems: 50, cursor: null },
    });

    expect(result.page).toEqual([]);
    expect(result.isDone).toBe(true);
  });

  test('paginates the pre-session range without duplicates or gaps', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-pagination');
    const chatroomId = await createChatroom(sessionId);

    const expected: Id<'chatroom_messages'>[] = [];
    for (let index = 0; index < 24; index += 1) {
      expected.push(
        await insertMessage(chatroomId, 'user', `pre ${index}`, { targetRole: 'planner' })
      );
      await insertMessage(chatroomId, 'planner', `progress ${index}`, { type: 'progress' });
    }
    const m1 = await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'session reply', { type: 'handoff' });

    const collected: Id<'chatroom_messages'>[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const batch = await t.query(api.conversation.listPreSessionMessages, {
        sessionId,
        chatroomId,
        endExclusive: null,
        paginationOpts: { numItems: 10, cursor },
      });
      collected.push(...batch.page.map((message) => message._id));
      cursor = batch.continueCursor;
      isDone = batch.isDone;
    }

    expect(collected).toEqual(expected);
    expect(new Set(collected).size).toBe(collected.length);
    expect(collected).not.toContain(m1);
  });

  test('newestFirst walks from the newest pre-session row to the earliest without gaps', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-newest-first');
    const chatroomId = await createChatroom(sessionId);

    const expected: Id<'chatroom_messages'>[] = [];
    for (let index = 0; index < 24; index += 1) {
      expected.push(
        await insertMessage(chatroomId, 'user', `pre ${index}`, { targetRole: 'planner' })
      );
      await insertMessage(chatroomId, 'planner', `progress ${index}`, { type: 'progress' });
    }
    const m1 = await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'session reply', { type: 'handoff' });

    const batches: Id<'chatroom_messages'>[][] = [];
    const doneFlags: boolean[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const batch = await t.query(api.conversation.listPreSessionMessages, {
        sessionId,
        chatroomId,
        endExclusive: null,
        paginationOpts: { numItems: 10, cursor },
        newestFirst: true,
      });
      batches.push(batch.page.map((message) => message._id));
      doneFlags.push(batch.isDone);
      cursor = batch.continueCursor;
      isDone = batch.isDone;
    }

    expect(batches).toEqual([expected.slice(14), expected.slice(4, 14), expected.slice(0, 4)]);
    expect(doneFlags).toEqual([false, false, true]);
    const flattened = batches.flat();
    expect(flattened).not.toContain(m1);
    expect(new Set(flattened).size).toBe(flattened.length);
    expect(flattened).toHaveLength(expected.length);
  });

  test('newestFirst with newestCreationTime bounds the pre-session page and keeps newer rows out', async () => {
    const { sessionId } = await createTestSession('conversation-pre-session-snapshot-bound');
    const chatroomId = await createChatroom(sessionId);

    const preOne = await insertMessage(chatroomId, 'user', 'pre one', { targetRole: 'planner' });
    const preTwo = await insertMessage(chatroomId, 'planner', 'pre two', { type: 'handoff' });
    await insertMessage(chatroomId, 'planner', 'pre three', { type: 'handoff' });
    const bound = await getMessageCreationTime(preTwo);

    const result = await t.query(api.conversation.listPreSessionMessages, {
      sessionId,
      chatroomId,
      endExclusive: null,
      paginationOpts: { numItems: 50, cursor: null },
      newestFirst: true,
      newestCreationTime: bound,
    });

    expect(result.page.map((message) => message._id)).toEqual([preOne, preTwo]);
    expect(result.isDone).toBe(true);
  });
});

describe('subscribePageTail', () => {
  test('bounds a session tail at the next marker from listSessions', async () => {
    const { sessionId } = await createTestSession('conversation-tail-session');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertMarker(chatroomId, 'session one');
    const replyOne = await insertMessage(chatroomId, 'planner', 'one reply', { type: 'handoff' });
    const m2 = await insertMarker(chatroomId, 'session two');
    await insertMessage(chatroomId, 'planner', 'two reply', { type: 'handoff' });

    const window = await t.query(api.conversation.listSessions, {
      sessionId,
      chatroomId,
      selectedSessionMarkerId: m1,
    });
    const m1Time = await getMessageCreationTime(m1);

    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: m1Time,
      endExclusive: window.sessions[0]!.endExclusive,
    });

    expect(tail?.map((message) => message._id)).toEqual([replyOne]);
    expect(tail?.map((message) => message._id)).not.toContain(m2);
  });

  test('bounds a pre-session tail at the first marker from listSessions', async () => {
    const { sessionId } = await createTestSession('conversation-tail-pre-session');
    const chatroomId = await createChatroom(sessionId);

    const preMessage = await insertMessage(chatroomId, 'user', 'before any marker', {
      targetRole: 'planner',
    });
    const preReply = await insertMessage(chatroomId, 'planner', 'pre reply', { type: 'handoff' });
    await insertMarker(chatroomId, 'session one');
    await insertMessage(chatroomId, 'planner', 'session reply', { type: 'handoff' });

    const window = await t.query(api.conversation.listSessions, { sessionId, chatroomId });
    const preTime = await getMessageCreationTime(preMessage);

    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: preTime,
      endExclusive: window.preSession!.endExclusive,
    });

    expect(tail?.map((message) => message._id)).toEqual([preReply]);
  });
});
