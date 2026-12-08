import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { PersistedTaskEnvelopeV1 } from './lib/taskEnvelope';
import { readTimelineMessagesForTest } from '../tests/helpers/timeline';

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

async function insertTimelineMessage(
  chatroomId: Id<'chatroom_rooms'>,
  senderRole: string,
  content: string,
  extra?: {
    type?: 'message' | 'handoff' | 'join' | 'progress' | undefined;
    targetRole?: string | undefined;
  }
): Promise<Id<'chatroom_messages'>> {
  return await t.run(async (ctx) => {
    return (await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole,
      content,
      type: extra?.type ?? 'message',
      ...(extra?.targetRole ? { targetRole: extra.targetRole } : {}),
    })) as Id<'chatroom_messages'>;
  });
}

/** Seed an active task so `messages.notifyUser` accepts the sender role. */
async function seedActiveTask(
  chatroomId: Id<'chatroom_rooms'>,
  assignedTo: string
): Promise<Id<'chatroom_tasks'>> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return (await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'Active work',
      status: 'in_progress',
      assignedTo,
      createdAt: now,
      updatedAt: now,
      queuePosition: 1,
    })) as Id<'chatroom_tasks'>;
  });
}

/** Send a real notice through `messages.notifyUser` and return its id. */
async function sendNotice(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_messages'>> {
  const { messageId } = await t.mutation(api.messages.notifyUser, {
    sessionId,
    chatroomId,
    senderRole: 'builder',
    content,
  });
  return messageId;
}

async function getMessageCreationTime(id: Id<'chatroom_messages'>): Promise<number> {
  return await t.run(async (ctx) => {
    const row = await ctx.db.get('chatroom_messages', id);
    return row!._creationTime;
  });
}

/**
 * Inserts a task that owns the given message's policy snapshot and links it.
 * `sessionPolicy` writes an explicit envelope; `startInNewSession` writes only
 * the legacy scalar. Both omitted means a task with no stored policy.
 */
async function insertTaskForMessage(
  chatroomId: Id<'chatroom_rooms'>,
  messageId: Id<'chatroom_messages'>,
  policy: {
    sessionPolicy?: 'new' | 'continue';
    startInNewSession?: boolean;
    /** Stored envelope, including the retired literals a read path must remap. */
    taskEnvelope?: PersistedTaskEnvelopeV1;
  }
): Promise<Id<'chatroom_tasks'>> {
  const envelope =
    policy.taskEnvelope ??
    (policy.sessionPolicy === undefined
      ? undefined
      : createTaskEnvelope({ sessionPolicy: policy.sessionPolicy }));
  return await t.run(async (ctx) => {
    const now = Date.now();
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'Task for the page start',
      status: 'pending',
      assignedTo: 'planner',
      createdAt: now,
      updatedAt: now,
      queuePosition: 1,
      ...(envelope === undefined ? {} : { taskEnvelope: envelope }),
      ...(policy.startInNewSession === undefined
        ? {}
        : { startInNewSession: policy.startInNewSession }),
    });
    await ctx.db.patch('chatroom_messages', messageId, { taskId });
    return taskId;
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

describe('listPages', () => {
  test('returns an empty window when no messages exist', async () => {
    const { sessionId } = await createTestSession('conversation-nav-empty');
    const chatroomId = await createChatroom(sessionId);

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
    });

    expect(result).toEqual({
      pages: [],
      selectedPageId: null,
      prevPageId: null,
      nextPageId: null,
    });
  });

  test('defaults to the latest page and resolves prev/next for three user messages', async () => {
    const { sessionId } = await createTestSession('conversation-nav-3');
    const chatroomId = await createChatroom(sessionId);

    await insertTimelineMessage(chatroomId, 'user', 'oldest msg');
    const m2 = await insertTimelineMessage(chatroomId, 'user', 'middle msg');
    const m3 = await insertTimelineMessage(chatroomId, 'user', 'newest msg');

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
    });

    expect(result.selectedPageId).toBe(m3);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]!.pageId).toBe(m3);
    expect(result.pages[0]!.contentPreview).toBe('newest msg');
    expect(result.pages[0]!.endExclusive).toBeNull();
    expect(result.prevPageId).toBe(m2);
    expect(result.nextPageId).toBeNull();
  });

  test('respects an explicit pageId and resolves adjacent pages', async () => {
    const { sessionId } = await createTestSession('conversation-nav-explicit');
    const chatroomId = await createChatroom(sessionId);

    const m1 = await insertTimelineMessage(chatroomId, 'user', 'first');
    await insertTimelineMessage(chatroomId, 'builder', 'agent reply');
    const m3 = await insertTimelineMessage(chatroomId, 'user', 'second');
    const m4 = await insertTimelineMessage(chatroomId, 'user', 'third');

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: m3,
    });

    expect(result.selectedPageId).toBe(m3);
    expect(result.pages[0]!.pageId).toBe(m3);
    expect(result.pages[0]!.contentPreview).toBe('second');
    expect(result.prevPageId).toBe(m1);
    expect(result.nextPageId).toBe(m4);
    expect(result.pages[0]!.endExclusive).not.toBeNull();
  });

  test('throws when pageId is not a user message', async () => {
    const { sessionId } = await createTestSession('conversation-nav-notuser');
    const chatroomId = await createChatroom(sessionId);
    const builderMsg = await insertTimelineMessage(chatroomId, 'builder', 'builder msg');

    await expect(
      t.query(api.conversation.listPages, {
        sessionId,
        chatroomId,
        pageId: builderMsg,
      })
    ).rejects.toThrow();
  });

  test('latest page ignores non-start rows and reports the open end', async () => {
    const { sessionId } = await createTestSession('conversation-nav-latest');
    const chatroomId = await createChatroom(sessionId);

    await insertTimelineMessage(chatroomId, 'user', 'u1');
    await insertTimelineMessage(chatroomId, 'builder', 'h1', { type: 'handoff' });
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'u2');
    await insertTimelineMessage(chatroomId, 'builder', 'h2', { type: 'handoff' });
    const u3 = await insertTimelineMessage(chatroomId, 'user', 'u3');
    await insertTimelineMessage(chatroomId, 'builder', 'h3', { type: 'handoff' });

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
    });

    expect(result.pages.map((p) => p.pageId)).toEqual([u3]);
    expect(result.pages[0]!.endExclusive).toBeNull();
    expect(result.prevPageId).toBe(u2);
    expect(result.nextPageId).toBeNull();
  });

  test('returns a contiguous window with boundaries equal to the next start', async () => {
    const { sessionId } = await createTestSession('conversation-nav-window');
    const chatroomId = await createChatroom(sessionId);

    const u1 = await insertTimelineMessage(chatroomId, 'user', 'u1');
    await insertTimelineMessage(chatroomId, 'builder', 'h1', { type: 'handoff' });
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'u2');
    await insertTimelineMessage(chatroomId, 'builder', 'h2', { type: 'handoff' });
    const u3 = await insertTimelineMessage(chatroomId, 'user', 'u3');
    await insertTimelineMessage(chatroomId, 'builder', 'h3', { type: 'handoff' });

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u2,
      before: 2,
      after: 1,
    });

    expect(result.pages.map((p) => p.pageId)).toEqual([u1, u2, u3]);
    expect(result.pages[0]!.endExclusive).toBe(result.pages[1]!.startedAt);
    expect(result.pages[1]!.endExclusive).toBe(result.pages[2]!.startedAt);
    expect(result.pages[2]!.endExclusive).toBeNull();
    expect(result.prevPageId).toBeNull();
    expect(result.nextPageId).toBeNull();

    const selectedOnly = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u2,
      before: 0,
      after: 0,
    });

    expect(selectedOnly.pages).toHaveLength(1);
    expect(selectedOnly.pages[0]!.pageId).toBe(u2);
    expect(selectedOnly.pages[0]!.endExclusive).toBe(await getMessageCreationTime(u3));
    expect(selectedOnly.prevPageId).toBe(u1);
    expect(selectedOnly.nextPageId).toBe(u3);
  });

  test('a deleted explicit page falls back to the latest page', async () => {
    const { sessionId } = await createTestSession('conversation-nav-deleted-window');
    const chatroomId = await createChatroom(sessionId);
    const u1 = await insertTimelineMessage(chatroomId, 'user', 'u1');
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'u2');
    const u3 = await insertTimelineMessage(chatroomId, 'user', 'u3');

    await t.run((ctx) => ctx.db.delete('chatroom_messages', u2));

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u2,
    });

    expect(result.selectedPageId).toBe(u3);
    expect(result.pages.map((p) => p.pageId)).toEqual([u3]);
    expect(result.pages[0]!.contentPreview).toBe('u3');
    expect(result.prevPageId).toBe(u1);
  });

  test('rejects invalid page ids with the documented error codes', async () => {
    const { sessionId } = await createTestSession('conversation-nav-errors');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);

    const handoff = await insertTimelineMessage(chatroomId, 'builder', 'handoff', {
      type: 'handoff',
    });
    const wrongCase = await insertTimelineMessage(chatroomId, 'User', 'wrong case');
    const foreign = await insertTimelineMessage(otherChatroomId, 'user', 'foreign');

    await expectConvexErrorCode(
      t.query(api.conversation.listPages, { sessionId, chatroomId, pageId: handoff }),
      'INVALID_PAGE'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listPages, { sessionId, chatroomId, pageId: wrongCase }),
      'INVALID_PAGE'
    );
    await expectConvexErrorCode(
      t.query(api.conversation.listPages, { sessionId, chatroomId, pageId: foreign }),
      'INVALID_MESSAGE'
    );
  });

  test('clamps an oversized before span to the available pages', async () => {
    const { sessionId } = await createTestSession('conversation-nav-clamp');
    const chatroomId = await createChatroom(sessionId);

    const u1 = await insertTimelineMessage(chatroomId, 'user', 'u1');
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'u2');
    const u3 = await insertTimelineMessage(chatroomId, 'user', 'u3');

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u3,
      before: 999,
    });

    expect(result.pages.map((p) => p.pageId)).toEqual([u1, u2, u3]);
    expect(result.nextPageId).toBeNull();
  });

  test('omits startsNewSession from every page unless the caller asks for markers', async () => {
    const { sessionId } = await createTestSession('conversation-markers-off');
    const chatroomId = await createChatroom(sessionId);
    const u1 = await insertTimelineMessage(chatroomId, 'user', 'u1');
    await insertTaskForMessage(chatroomId, u1, { sessionPolicy: 'new' });

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u1,
    });

    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]).not.toHaveProperty('startsNewSession');
  });

  test('marks exactly the page whose linked task requests a new session', async () => {
    const { sessionId } = await createTestSession('conversation-markers-on');
    const chatroomId = await createChatroom(sessionId);
    const u1 = await insertTimelineMessage(chatroomId, 'user', 'u1');
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'u2');
    const u3 = await insertTimelineMessage(chatroomId, 'user', 'u3');
    await insertTaskForMessage(chatroomId, u1, { sessionPolicy: 'new' });
    await insertTaskForMessage(chatroomId, u2, { sessionPolicy: 'continue' });
    await insertTaskForMessage(chatroomId, u3, { sessionPolicy: 'new' });

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u3,
      before: 2,
      includeNewSessionMarkers: true,
    });

    expect(result.pages.map((p) => [p.pageId, p.startsNewSession])).toEqual([
      [u1, true],
      [u2, false],
      [u3, true],
    ]);
  });

  test('treats a legacy startInNewSession marker and an absent policy correctly', async () => {
    const { sessionId } = await createTestSession('conversation-markers-legacy');
    const chatroomId = await createChatroom(sessionId);
    const legacyNew = await insertTimelineMessage(chatroomId, 'user', 'legacy new');
    const noPolicy = await insertTimelineMessage(chatroomId, 'user', 'no policy');
    const legacyFalse = await insertTimelineMessage(chatroomId, 'user', 'legacy false');
    await insertTaskForMessage(chatroomId, legacyNew, { startInNewSession: true });
    await insertTaskForMessage(chatroomId, noPolicy, {});
    await insertTaskForMessage(chatroomId, legacyFalse, { startInNewSession: false });

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: legacyFalse,
      before: 2,
      includeNewSessionMarkers: true,
    });

    expect(result.pages.map((p) => [p.pageId, p.startsNewSession])).toEqual([
      [legacyNew, true],
      [noPolicy, false],
      [legacyFalse, false],
    ]);
  });

  test('remaps retired enhanced literals on a linked task instead of throwing', async () => {
    const { sessionId } = await createTestSession('conversation-markers-retired-mode');
    const chatroomId = await createChatroom(sessionId);
    const u1 = await insertTimelineMessage(chatroomId, 'user', 'retired mode');
    await insertTaskForMessage(chatroomId, u1, {
      taskEnvelope: {
        version: 1,
        conversationMode: 'code:enhanced',
        sessionPolicy: 'new',
        handoffWorkflow: { preset: 'enhanced-team', phase: 'enhancement' },
      },
    });

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u1,
      includeNewSessionMarkers: true,
    });

    expect(result.pages[0]!.startsNewSession).toBe(true);
  });

  test('treats a page start with no linked task as not marked', async () => {
    const { sessionId } = await createTestSession('conversation-markers-no-task');
    const chatroomId = await createChatroom(sessionId);
    const u1 = await insertTimelineMessage(chatroomId, 'user', 'no linked task');

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u1,
      includeNewSessionMarkers: true,
    });

    expect(result.pages[0]!.startsNewSession).toBe(false);
  });

  test('treats a deleted linked task as not marked', async () => {
    const { sessionId } = await createTestSession('conversation-markers-deleted-task');
    const chatroomId = await createChatroom(sessionId);
    const u1 = await insertTimelineMessage(chatroomId, 'user', 'deleted task');
    const taskId = await insertTaskForMessage(chatroomId, u1, { sessionPolicy: 'new' });
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', taskId));

    const result = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u1,
      includeNewSessionMarkers: true,
    });

    expect(result.pages[0]!.startsNewSession).toBe(false);
  });
});

describe('listPageMessages', () => {
  test('returns an empty completed page when the requested page was deleted', async () => {
    const { sessionId } = await createTestSession('conversation-slice-deleted-anchor');
    const chatroomId = await createChatroom(sessionId);
    const deletedPage = await insertTimelineMessage(chatroomId, 'user', 'deleted page');

    await t.run((ctx) => ctx.db.delete('chatroom_messages', deletedPage));

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId: deletedPage,
      paginationOpts: { numItems: 10, cursor: null },
    });

    expect(result.page).toEqual([]);
    expect(result.isDone).toBe(true);
    expect(result.continueCursor).toBe('');
  });

  test('defaults endExclusive to the open latest page when the field is omitted', async () => {
    const { sessionId } = await createTestSession('conversation-slice-omit-bound');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply');
    await insertTimelineMessage(chatroomId, 'user', 'next user');

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
    });

    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('reply');
    expect(contents).toContain('next user');
  });

  test('returns the page start plus replies and excludes the next page start', async () => {
    const { sessionId } = await createTestSession('conversation-slice-basic');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply1');
    await insertTimelineMessage(chatroomId, 'planner', 'reply2');
    await insertTimelineMessage(chatroomId, 'user', 'next user');
    const pageNav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId,
    });

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: pageNav.pages[0]!.endExclusive,
    });

    expect(pageNav.pages[0]!.endExclusive).not.toBeNull();
    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('reply1');
    expect(contents).toContain('reply2');
    expect(contents).not.toContain('next user');
  });

  test('a user message ends the previous page', async () => {
    const { sessionId } = await createTestSession('conversation-slice-followup');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'work');
    await insertTimelineMessage(chatroomId, 'user', 'follow up');
    const pageNav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId,
    });

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: pageNav.pages[0]!.endExclusive,
    });

    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('work');
    expect(contents).not.toContain('follow up');
  });

  test('the next page start provides the endExclusive bound', async () => {
    const { sessionId } = await createTestSession('conversation-slice-bound-fu');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'work');
    const followUpId = await insertTimelineMessage(chatroomId, 'user', 'follow up');

    const followUpTime = await getMessageCreationTime(followUpId);

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: followUpTime,
    });

    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('work');
    expect(contents).not.toContain('follow up');
  });

  test('honours an explicit endExclusive bound', async () => {
    const { sessionId } = await createTestSession('conversation-slice-explicit');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply1');
    const nextUser = await insertTimelineMessage(chatroomId, 'user', 'next user');
    await insertTimelineMessage(chatroomId, 'builder', 'after page');

    const bound = await getMessageCreationTime(nextUser);

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: bound,
    });

    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('reply1');
    expect(contents).not.toContain('next user');
    expect(contents).not.toContain('after page');
  });

  test('excludes messages after the page end', async () => {
    const { sessionId } = await createTestSession('conversation-slice-postbound');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'in-slice reply');
    await insertTimelineMessage(chatroomId, 'user', 'next user msg');
    for (let i = 0; i < 20; i++) {
      await insertTimelineMessage(chatroomId, 'builder', `post-page ${i}`);
    }
    const pageNav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId,
    });

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: pageNav.pages[0]!.endExclusive,
    });

    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('in-slice reply');
    expect(contents).not.toContain('next user msg');
    expect(contents).not.toContain('post-page');
  });

  test('excludes join and progress rows from the timeline', async () => {
    const { sessionId } = await createTestSession('conversation-slice-exclude');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply', { type: 'message' });
    await insertTimelineMessage(chatroomId, 'builder', 'join event', { type: 'join' });
    await insertTimelineMessage(chatroomId, 'builder', 'progress update', { type: 'progress' });

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: null,
    });

    const contents = result.page.map((m) => m.content);
    expect(contents).toContain('anchor');
    expect(contents).toContain('reply');
    expect(contents).not.toContain('join event');
    expect(contents).not.toContain('progress update');
  });

  test('paginates with a stable cursor when endExclusive is null', async () => {
    const { sessionId } = await createTestSession('conversation-slice-null-cursor');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    for (let i = 0; i < 35; i++) {
      await insertTimelineMessage(
        chatroomId,
        'builder',
        `reply ${i}`,
        i % 3 === 0 ? { type: 'join' } : undefined
      );
    }

    const firstPage = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: null,
    });
    const secondPage = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: firstPage.continueCursor },
      endExclusive: null,
    });

    expect(firstPage.isDone).toBe(false);
    const combined = [...firstPage.page, ...secondPage.page];
    const ids = combined.map((message) => message._id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(combined.map((message) => message._creationTime)).toEqual(
      combined.map((message) => message._creationTime).sort((a, b) => a - b)
    );
  });

  test('paginates with a stable cursor when the bound comes from listPages', async () => {
    const { sessionId } = await createTestSession('conversation-slice-bound-cursor');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    for (let i = 0; i < 25; i++) {
      await insertTimelineMessage(chatroomId, 'builder', `reply ${i}`);
    }
    await insertTimelineMessage(chatroomId, 'user', 'next anchor');

    const pageNav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId,
    });
    const endExclusive = pageNav.pages[0]!.endExclusive;
    expect(endExclusive).not.toBeNull();

    const firstPage = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive,
    });
    const secondPage = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 10, cursor: firstPage.continueCursor },
      endExclusive,
    });

    expect(firstPage.isDone).toBe(false);
    const ids = [...firstPage.page, ...secondPage.page].map((message) => message._id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...firstPage.page, ...secondPage.page].at(-1)!._creationTime).toBeLessThan(
      endExclusive!
    );
  });

  test('returns every timeline row once when following continueCursor across filtered rows', async () => {
    const { sessionId } = await createTestSession('conversation-slice-pagination-complete');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    const expectedHandoffIds: Id<'chatroom_messages'>[] = [];
    const progressIds = new Set<Id<'chatroom_messages'>>();
    for (let i = 0; i < 120; i++) {
      expectedHandoffIds.push(
        await insertTimelineMessage(chatroomId, 'builder', `h${i}`, { type: 'handoff' })
      );
      progressIds.add(
        await insertTimelineMessage(chatroomId, 'builder', `p${i}`, { type: 'progress' })
      );
    }

    const collected: Id<'chatroom_messages'>[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const batch = await t.query(api.conversation.listPageMessages, {
        sessionId,
        chatroomId,
        pageId,
        paginationOpts: { numItems: 50, cursor },
        endExclusive: null,
      });
      collected.push(...batch.page.map((m) => m._id as Id<'chatroom_messages'>));
      cursor = batch.continueCursor;
      isDone = batch.isDone;
    }

    const collectedHandoffs = collected.filter((id) => id !== pageId);
    expect(collectedHandoffs).toEqual(expectedHandoffIds);
    expect(collectedHandoffs.some((id) => progressIds.has(id))).toBe(false);
  });

  test('a document row is content of its page and never starts one', async () => {
    const { sessionId } = await createTestSession('conversation-document-row');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId, 'architect');
    const anchorId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    const published = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: '# Contract\n\nBody.',
    });
    const followUpId = await insertTimelineMessage(chatroomId, 'user', 'follow up');

    const nav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: anchorId,
    });
    expect(nav.pages.map((page) => page.pageId)).toEqual([anchorId]);

    const page = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId: anchorId,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: nav.pages[0]!.endExclusive,
    });
    const content = page.page.map((message) => message.content);
    expect(content).toContain('anchor');
    expect(content).toContain(
      `**Contract** (design, version 1)\n\nCite as: ${published.documentId}@1`
    );
    expect(content).not.toContain('follow up');

    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: await getMessageCreationTime(anchorId),
      endExclusive: nav.pages[0]!.endExclusive,
    });
    expect(tail?.map((message) => message.type)).toEqual(['document']);
    expect(followUpId).toBeDefined();
    expect(published.documentId).toBeDefined();
  });
});

describe('listPageMessages — notice isolation', () => {
  test("a notice stays inside the page start's page and does not end it", async () => {
    const { sessionId } = await createTestSession('conversation-slice-notice');
    const chatroomId = await createChatroom(sessionId);

    const u1 = await insertTimelineMessage(chatroomId, 'user', 'U1 anchor');
    await seedActiveTask(chatroomId, 'builder');
    const noticeId = await sendNotice(sessionId, chatroomId, 'N notice inside U1 page');
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'U2 next user');

    const pageNav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u1,
    });
    const u2CreationTime = await getMessageCreationTime(u2);
    const noticeCreationTime = await getMessageCreationTime(noticeId);
    expect(pageNav.nextPageId).toBe(u2);
    expect(pageNav.pages[0]!.endExclusive).toBe(u2CreationTime);
    expect(pageNav.pages[0]!.endExclusive).not.toBe(noticeCreationTime);

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId: u1,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: pageNav.pages[0]!.endExclusive,
    });

    const ids = result.page.map((m) => m._id);
    const types = result.page.map((m) => m.type);
    expect(ids).toContain(u1);
    expect(ids).toContain(noticeId);
    expect(ids).not.toContain(u2);
    expect(ids.indexOf(u1)).toBeLessThan(ids.indexOf(noticeId));
    expect(types[ids.indexOf(noticeId)]).toBe('notice');

    const u1CreationTime = await getMessageCreationTime(u1);
    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: u1CreationTime,
      endExclusive: pageNav.pages[0]!.endExclusive,
    });
    expect(tail).not.toBeNull();
    const tailNotice = tail!.find((m) => m._id === noticeId);
    expect(tailNotice).toBeDefined();
    expect(tailNotice!.type).toBe('notice');
    expect(tail!.some((m) => m._id === u2)).toBe(false);
  });

  test('a notice sent after the next user message belongs to that page', async () => {
    const { sessionId } = await createTestSession('conversation-slice-notice-after');
    const chatroomId = await createChatroom(sessionId);

    const u1 = await insertTimelineMessage(chatroomId, 'user', 'U1 anchor');
    await seedActiveTask(chatroomId, 'builder');
    const u2 = await insertTimelineMessage(chatroomId, 'user', 'U2 next user');
    const noticeId = await sendNotice(sessionId, chatroomId, 'N2 notice after U2');

    const pageNav = await t.query(api.conversation.listPages, {
      sessionId,
      chatroomId,
      pageId: u2,
    });
    expect(pageNav.nextPageId).toBeNull();

    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId: u2,
      paginationOpts: { numItems: 10, cursor: null },
      endExclusive: pageNav.pages[0]!.endExclusive,
    });

    const ids = result.page.map((m) => m._id);
    expect(ids).toContain(u2);
    expect(ids).toContain(noticeId);
    expect(ids).not.toContain(u1);
  });
});

describe('subscribePageTail', () => {
  test('returns new messages after the cursor within the page bound', async () => {
    const { sessionId } = await createTestSession('conversation-tail-new');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply1');

    const afterTime = await getMessageCreationTime(pageId);

    const result = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: afterTime,
      endExclusive: null,
    });

    expect(result).not.toBeNull();
    expect(result!.length).toBe(1);
    expect(result![0]!.content).toBe('reply1');
  });

  test('returns null when no new messages follow the cursor', async () => {
    const { sessionId } = await createTestSession('conversation-tail-empty');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');

    const afterTime = await getMessageCreationTime(pageId);

    const result = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: afterTime,
      endExclusive: null,
    });

    expect(result).toBeNull();
  });

  test('excludes messages at or above endExclusive', async () => {
    const { sessionId } = await createTestSession('conversation-tail-upper');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply1');
    const nextUser = await insertTimelineMessage(chatroomId, 'user', 'next user');

    const after = await getMessageCreationTime(pageId);
    const upper = await getMessageCreationTime(nextUser);

    const result = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: after,
      endExclusive: upper,
    });

    expect(result).not.toBeNull();
    expect(result!.length).toBe(1);
    expect(result![0]!.content).toBe('reply1');
  });

  test('returns at most 100 rows', async () => {
    const { sessionId } = await createTestSession('conversation-tail-cap');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    for (let i = 0; i < 120; i++) {
      await insertTimelineMessage(chatroomId, 'builder', `reply ${i}`, { type: 'handoff' });
    }

    const after = await getMessageCreationTime(pageId);

    const result = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: after,
      endExclusive: null,
    });

    expect(result).not.toBeNull();
    expect(result!.length).toBe(100);
  });

  test('excludes join and progress rows from the tail', async () => {
    const { sessionId } = await createTestSession('conversation-tail-filter');
    const chatroomId = await createChatroom(sessionId);
    const pageId = await insertTimelineMessage(chatroomId, 'user', 'anchor');
    await insertTimelineMessage(chatroomId, 'builder', 'reply one');
    await insertTimelineMessage(chatroomId, 'builder', 'reply two');
    await insertTimelineMessage(chatroomId, 'builder', 'join event', { type: 'join' });
    await insertTimelineMessage(chatroomId, 'builder', 'progress update', { type: 'progress' });

    const after = await getMessageCreationTime(pageId);

    const result = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: after,
      endExclusive: null,
    });

    expect(result).not.toBeNull();
    expect(result!.length).toBe(2);
    for (const message of result!) {
      expect(message.type).not.toBe('join');
      expect(message.type).not.toBe('progress');
    }
  });
});

describe('listPageMessages — document bodies', () => {
  async function insertArtifact(
    chatroomId: Id<'chatroom_rooms'>,
    input: {
      content: string;
      version?: number;
      isLatest?: boolean;
      groupId?: string;
      filename?: string;
    }
  ): Promise<Id<'chatroom_artifacts'>> {
    return await t.run(async (ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: input.groupId ?? 'group-1',
        kind: 'note',
        authorRole: 'builder',
        filename: input.filename ?? 'notes.md',
        description: 'Release notes',
        content: input.content,
        version: input.version ?? 1,
        isLatest: input.isLatest ?? true,
        createdBy: 'builder',
        createdAt: Date.now(),
      })
    );
  }

  async function insertDocumentRow(
    chatroomId: Id<'chatroom_rooms'>,
    artifactId: Id<'chatroom_artifacts'>,
    input: { label?: string; version?: number; groupId?: string } = {}
  ): Promise<Id<'chatroom_messages'>> {
    return await t.run(async (ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'builder',
        type: 'document',
        content: `**${input.label ?? 'Release notes'}** (note, version ${input.version ?? 1})\n\nCite as: ${artifactId}@${input.version ?? 1}`,
        documentId: artifactId,
        documentGroupId: input.groupId ?? 'group-1',
        documentVersion: input.version ?? 1,
        documentKind: 'note',
        documentLabel: input.label ?? 'Release notes',
      })
    );
  }

  async function documentPage(
    sessionId: SessionId,
    chatroomId: Id<'chatroom_rooms'>
  ): Promise<{ pageId: Id<'chatroom_messages'> }> {
    const pageResult = await t.query(api.conversation.listPages, { sessionId, chatroomId });
    return { pageId: pageResult.selectedPageId as Id<'chatroom_messages'> };
  }

  test('renders the six newest document bodies and states the rest as not rendered', async () => {
    const { sessionId } = await createTestSession('conversation-doc-bodies');
    const chatroomId = await createChatroom(sessionId);
    await insertTimelineMessage(chatroomId, 'user', 'page start');

    const versions: { id: Id<'chatroom_artifacts'>; content: string }[] = [];
    for (let index = 1; index <= 8; index += 1) {
      const content = `# Doc ${index}\n\n${'x'.repeat(3000)}`;
      const id = await insertArtifact(chatroomId, { content, groupId: `group-${index}` });
      versions.push({ id, content });
      await insertDocumentRow(chatroomId, id, { groupId: `group-${index}` });
    }

    const { pageId } = await documentPage(sessionId, chatroomId);
    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 50, cursor: null },
      includeDocumentBodies: true,
    });

    const documentRows = result.page.filter((message) => message.type === 'document');
    expect(documentRows).toHaveLength(8);
    const bodies = documentRows.map((message) => message.documentBody);
    expect(bodies.slice(0, 2)).toEqual([
      { status: 'not-rendered', version: 1 },
      { status: 'not-rendered', version: 1 },
    ]);
    for (const body of bodies.slice(2)) {
      expect(body?.status).toBe('rendered');
    }

    const newest = bodies[bodies.length - 1];
    const newestContent = versions[versions.length - 1].content;
    if (newest?.status !== 'rendered') throw new Error('expected the newest body rendered');
    expect(newest.text.startsWith('# Doc 8')).toBe(true);
    expect(newestContent.startsWith(newest.text.replace('\n\n[… truncated …]', ''))).toBe(true);
  });

  test('omits every document body when the flag is omitted', async () => {
    const { sessionId } = await createTestSession('conversation-doc-bodies-off');
    const chatroomId = await createChatroom(sessionId);
    await insertTimelineMessage(chatroomId, 'user', 'page start');
    const artifactId = await insertArtifact(chatroomId, { content: '# Doc\n\nBody.' });
    await insertDocumentRow(chatroomId, artifactId);

    const { pageId } = await documentPage(sessionId, chatroomId);
    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 50, cursor: null },
    });

    expect(result.page.some((message) => message.type === 'document')).toBe(true);
    for (const message of result.page) {
      expect(message).not.toHaveProperty('documentBody');
    }
  });

  test('keeps an earlier row pinned to its own version after a revision', async () => {
    const { sessionId } = await createTestSession('conversation-doc-revised');
    const chatroomId = await createChatroom(sessionId);
    await insertTimelineMessage(chatroomId, 'user', 'page start');

    const v1Content = '# Release notes\n\nVersion one body.';
    const v2Content = '# Release notes\n\nVersion two body.';
    const v1 = await insertArtifact(chatroomId, {
      content: v1Content,
      version: 1,
      isLatest: false,
      groupId: 'group-release',
    });
    const earlier = await insertDocumentRow(chatroomId, v1, {
      version: 1,
      groupId: 'group-release',
    });
    const v2 = await insertArtifact(chatroomId, {
      content: v2Content,
      version: 2,
      isLatest: true,
      groupId: 'group-release',
    });
    const later = await insertDocumentRow(chatroomId, v2, { version: 2, groupId: 'group-release' });

    const { pageId } = await documentPage(sessionId, chatroomId);
    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 50, cursor: null },
      includeDocumentBodies: true,
    });

    const earlierBody = result.page.find((message) => message._id === earlier)?.documentBody;
    const laterBody = result.page.find((message) => message._id === later)?.documentBody;
    expect(earlierBody).toEqual({
      status: 'rendered',
      version: 1,
      currentVersion: 2,
      text: v1Content,
      truncated: false,
    });
    expect(laterBody).toEqual({
      status: 'rendered',
      version: 2,
      currentVersion: 2,
      text: v2Content,
      truncated: false,
    });
  });

  test('states a foreign room artifact as unavailable and renders the rest of the page', async () => {
    const { sessionId } = await createTestSession('conversation-doc-foreign');
    const chatroomId = await createChatroom(sessionId);
    const otherRoom = await createChatroom(sessionId);
    await insertTimelineMessage(chatroomId, 'user', 'page start');

    const foreignMarker = 'FOREIGN-BODY-NEVER-LEAVES-THE-ROOM';
    const foreign = await insertArtifact(otherRoom, { content: foreignMarker });
    await insertDocumentRow(chatroomId, foreign);
    const own = await insertArtifact(chatroomId, {
      content: '# Mine\n\nOwn body.',
      groupId: 'group-own',
    });
    await insertDocumentRow(chatroomId, own, { groupId: 'group-own' });

    const { pageId } = await documentPage(sessionId, chatroomId);
    const result = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 50, cursor: null },
      includeDocumentBodies: true,
    });

    const bodies = result.page
      .filter((message) => message.type === 'document')
      .map((message) => message.documentBody);
    expect(bodies).toContainEqual({ status: 'unavailable', version: 1 });
    expect(bodies).toContainEqual({
      status: 'rendered',
      version: 1,
      currentVersion: 1,
      text: '# Mine\n\nOwn body.',
      truncated: false,
    });
    expect(JSON.stringify(result.page)).not.toContain(foreignMarker);
  });
});

describe('readTimelineMessagesForTest', () => {
  test('returns timeline rows in ascending order and excludes join and progress', async () => {
    const { sessionId } = await createTestSession('conversation-timeline-order');
    const chatroomId = await createChatroom(sessionId);

    await insertTimelineMessage(chatroomId, 'user', 'first');
    await insertTimelineMessage(chatroomId, 'builder', 'handoff one', { type: 'handoff' });
    await insertTimelineMessage(chatroomId, 'builder', 'join event', { type: 'join' });
    await insertTimelineMessage(chatroomId, 'builder', 'progress update', { type: 'progress' });
    await insertTimelineMessage(chatroomId, 'user', 'second');

    const timeline = await readTimelineMessagesForTest(t, chatroomId);

    expect(timeline.map((message) => message.content)).toEqual(['first', 'handoff one', 'second']);
    expect(timeline.map((message) => message._creationTime)).toEqual(
      timeline.map((message) => message._creationTime).sort((a, b) => a - b)
    );
  });
});
