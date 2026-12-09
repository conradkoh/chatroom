/**
 * New Session marker — delivery integration tests.
 *
 * Proves the delivered `<task>` envelope states the user's one-shot session
 * request end to end, and that the same request is stored on the user message
 * row and projected onto the page history surfaces. Each case sends through
 * `api.messages.sendMessage`, then reads either the created task or the page
 * messages.
 */

import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import type { Message } from '../../src/domain/entities/message';
import { serializeMessage } from '../../src/domain/usecase/message/serialize-message';
import { promoteQueuedMessage } from '../../src/domain/usecase/task/promote-queued-message';
import { t } from '../../test.setup';
import { createDuoTeamChatroom, createTestSession, joinParticipant } from '../helpers/integration';

const CONVEX_URL = 'http://127.0.0.1:3210';

interface DeliveryFixture {
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
}

async function setupDeliveryFixture(prefix: string): Promise<DeliveryFixture> {
  const { sessionId } = await createTestSession(prefix);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  await joinParticipant(sessionId, chatroomId, 'builder');
  return { sessionId, chatroomId };
}

async function findTaskForSourceMessage(
  chatroomId: Id<'chatroom_rooms'>,
  messageId: Id<'chatroom_messages'>
): Promise<Id<'chatroom_tasks'>> {
  const task = await t.run(async (ctx) => {
    return await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .filter((q) => q.eq(q.field('sourceMessageId'), messageId))
      .first();
  });
  if (!task) throw new Error('missing task for source message');
  return task._id;
}

async function deliveryPrompt(
  fixture: DeliveryFixture,
  taskId: Id<'chatroom_tasks'>
): Promise<string> {
  const { fullCliOutput } = await t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId: fixture.sessionId,
    chatroomId: fixture.chatroomId,
    role: 'builder',
    taskId,
    convexUrl: CONVEX_URL,
  });
  return fullCliOutput;
}

async function sendUserMessage(
  fixture: DeliveryFixture,
  content: string,
  policy: { sessionPolicy?: 'new' | 'continue'; startInNewSession?: boolean }
): Promise<Id<'chatroom_messages'>> {
  return await t.mutation(api.messages.sendMessage, {
    sessionId: fixture.sessionId,
    chatroomId: fixture.chatroomId,
    senderRole: 'user',
    targetRole: 'builder',
    content,
    type: 'message',
    ...(policy.sessionPolicy === undefined
      ? {}
      : { taskEnvelope: createTaskEnvelope({ sessionPolicy: policy.sessionPolicy }) }),
    ...(policy.startInNewSession === undefined
      ? {}
      : { startInNewSession: policy.startInNewSession }),
  });
}

function taskOpenTag(output: string): string {
  const end = output.indexOf('>');
  if (!output.startsWith('<task ') || end === -1) {
    throw new Error('Expected a <task> open tag in the delivery output');
  }
  return output.slice(0, end + 1);
}

/** Makes the room busy so the next send is staged in the message queue. */
async function seedActiveTask(chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'active work',
      status: 'in_progress',
      createdAt: now,
      updatedAt: now,
      queuePosition: 0,
    });
    await ctx.db.insert('chatroom_taskCounts', {
      chatroomId,
      pending: 0,
      acknowledged: 0,
      inProgress: 1,
      completed: 0,
      queueSize: 0,
      backlogCount: 0,
      pendingReviewCount: 0,
    });
  });
}

async function readPageMessages(
  fixture: DeliveryFixture,
  pageId: Id<'chatroom_messages'>
): Promise<Message[]> {
  const result = await t.query(api.conversation.listPageMessages, {
    sessionId: fixture.sessionId,
    chatroomId: fixture.chatroomId,
    pageId,
    paginationOpts: { numItems: 50, cursor: null },
  });
  return result.page;
}

/** The `linear` header that `messages download` writes for one wire message. */
function linearHeader(message: Message): string {
  const serialized = serializeMessage(message, {
    profile: 'linear',
    startsNewSession: message.startInNewSession === true,
  });
  return serialized.split('\n')[0]!;
}

describe('getTaskDeliveryPrompt — new-session marker', () => {
  test('a user message sent with sessionPolicy new delivers new-session="true"', async () => {
    const fixture = await setupDeliveryFixture('new-session-delivery-new');
    const messageId = await sendUserMessage(fixture, 'Start a fresh session', {
      sessionPolicy: 'new',
    });
    const taskId = await findTaskForSourceMessage(fixture.chatroomId, messageId);

    const openTag = taskOpenTag(await deliveryPrompt(fixture, taskId));

    expect(openTag).toContain('sender="user"');
    expect(openTag).toContain('new-session="true"');
    expect(openTag).toContain(`origin-message-id="${messageId}"`);
  });

  test('a user message sent with sessionPolicy continue delivers new-session="false"', async () => {
    const fixture = await setupDeliveryFixture('new-session-delivery-continue');
    const messageId = await sendUserMessage(fixture, 'Carry on with the same session', {
      sessionPolicy: 'continue',
    });
    const taskId = await findTaskForSourceMessage(fixture.chatroomId, messageId);

    const openTag = taskOpenTag(await deliveryPrompt(fixture, taskId));

    expect(openTag).toContain('sender="user"');
    expect(openTag).toContain('new-session="false"');
  });

  test('a legacy user message with startInNewSession true delivers new-session="true"', async () => {
    const fixture = await setupDeliveryFixture('new-session-delivery-legacy');
    const messageId = await sendUserMessage(fixture, 'Legacy new session request', {
      startInNewSession: true,
    });
    const taskId = await findTaskForSourceMessage(fixture.chatroomId, messageId);

    const openTag = taskOpenTag(await deliveryPrompt(fixture, taskId));

    expect(openTag).toContain('new-session="true"');
  });

  test('a stored retired-mode envelope delivers new-session="true" without throwing', async () => {
    const fixture = await setupDeliveryFixture('new-session-delivery-retired-mode');
    const taskId = await t.run(async (ctx) => {
      const now = Date.now();
      const messageId = await ctx.db.insert('chatroom_messages', {
        chatroomId: fixture.chatroomId,
        senderRole: 'user',
        targetRole: 'builder',
        type: 'message',
        content: 'Retired mode request',
      });
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId: fixture.chatroomId,
        createdBy: 'user',
        content: 'Retired mode request',
        status: 'pending',
        assignedTo: 'builder',
        sourceMessageId: messageId,
        createdAt: now,
        updatedAt: now,
        queuePosition: 1,
        taskEnvelope: {
          version: 1,
          conversationMode: 'code:enhanced',
          sessionPolicy: 'new',
          handoffWorkflow: { preset: 'enhanced-team', phase: 'enhancement' },
        },
      });
    });

    const openTag = taskOpenTag(await deliveryPrompt(fixture, taskId));

    expect(openTag).toContain('sender="user"');
    expect(openTag).toContain('new-session="true"');
  });

  test('a handoff task delivers no new-session attribute', async () => {
    const fixture = await setupDeliveryFixture('new-session-delivery-handoff');
    const taskId = await t.run(async (ctx) => {
      const now = Date.now();
      const messageId = await ctx.db.insert('chatroom_messages', {
        chatroomId: fixture.chatroomId,
        senderRole: 'planner',
        targetRole: 'builder',
        type: 'handoff',
        content: 'Handoff body',
      });
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId: fixture.chatroomId,
        createdBy: 'planner',
        content: 'Handoff body',
        status: 'pending',
        assignedTo: 'builder',
        sourceMessageId: messageId,
        createdAt: now,
        updatedAt: now,
        queuePosition: 1,
        taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
        startInNewSession: true,
      });
    });

    const openTag = taskOpenTag(await deliveryPrompt(fixture, taskId));

    expect(openTag).toContain('sender="planner"');
    expect(openTag).not.toContain('new-session');
  });

  test('a task with no source message delivers no new-session attribute', async () => {
    const fixture = await setupDeliveryFixture('new-session-delivery-no-source');
    const taskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId: fixture.chatroomId,
        createdBy: 'user',
        content: 'Task without a source message',
        status: 'pending',
        assignedTo: 'builder',
        createdAt: now,
        updatedAt: now,
        queuePosition: 1,
        taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
      });
    });

    const openTag = taskOpenTag(await deliveryPrompt(fixture, taskId));

    expect(openTag).not.toContain('origin-message-id');
    expect(openTag).not.toContain('new-session');
  });
});

describe('message-level marker', () => {
  test('a direct send with sessionPolicy new marks the page message and its linear header', async () => {
    const fixture = await setupDeliveryFixture('message-marker-direct-new');
    const messageId = await sendUserMessage(fixture, 'Start a fresh session', {
      sessionPolicy: 'new',
    });

    const page = await readPageMessages(fixture, messageId);

    expect(page[0]?._id).toBe(messageId);
    expect(page[0]?.startInNewSession).toBe(true);
    expect(linearHeader(page[0]!)).toMatch(/ \| new-session$/);
  });

  test('a direct send with sessionPolicy continue leaves the marker absent', async () => {
    const fixture = await setupDeliveryFixture('message-marker-direct-continue');
    const messageId = await sendUserMessage(fixture, 'Carry on', {
      sessionPolicy: 'continue',
    });

    const page = await readPageMessages(fixture, messageId);

    expect(page[0]?.startInNewSession).toBeUndefined();
    expect(linearHeader(page[0]!)).not.toContain('new-session');
  });

  test('a promoted queued message carries the marker on the promoted row only', async () => {
    const fixture = await setupDeliveryFixture('message-marker-promoted');
    await seedActiveTask(fixture.chatroomId);

    const queuedId = await t.mutation(api.messages.sendMessage, {
      sessionId: fixture.sessionId,
      chatroomId: fixture.chatroomId,
      senderRole: 'user',
      targetRole: 'builder',
      content: 'Queued fresh session',
      type: 'message',
      taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
    });
    const beforePromotion = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', fixture.chatroomId))
        .collect();
    });
    expect(beforePromotion).toHaveLength(0);

    const promoted = await t.run(async (ctx) =>
      promoteQueuedMessage(ctx, queuedId as Id<'chatroom_messageQueue'>)
    );
    expect(promoted).not.toBeNull();

    const page = await readPageMessages(fixture, promoted!.messageId);

    expect(page[0]?._id).toBe(promoted!.messageId);
    expect(page[0]?.startInNewSession).toBe(true);
    expect(linearHeader(page[0]!)).toMatch(/ \| new-session$/);
  });

  test('the pending-task toggle clears the marker and the linear header tag', async () => {
    const fixture = await setupDeliveryFixture('message-marker-toggle-off');
    const messageId = await sendUserMessage(fixture, 'Start fresh, then continue', {
      sessionPolicy: 'new',
    });
    const taskId = await findTaskForSourceMessage(fixture.chatroomId, messageId);

    await t.mutation(api.tasks.updateTaskStartInNewSession, {
      sessionId: fixture.sessionId,
      taskId,
      startInNewSession: false,
    });

    const page = await readPageMessages(fixture, messageId);

    expect(page[0]?.startInNewSession).toBeUndefined();
    expect(linearHeader(page[0]!)).not.toContain('new-session');
  });
});
