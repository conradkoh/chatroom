/**
 * document timeline events — Integration Tests
 *
 * Drives `documents.publish`/`documents.revise` through the real convex-test
 * harness and asserts stored state only: the `type: 'document'` row is task-free
 * and the room's `lastActivityAt`, unread status and task set are unchanged,
 * matching `plans.publish` and `groundings.publish`.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
  joinParticipant,
} from '../helpers/integration';
import { readTimelineMessagesForTest } from '../helpers/timeline';

const DESIGN = '# Document timeline events\n\nA design body.\n';

/** Seed a user-origin message plus its task, and return both IDs. */
async function seedUserOriginTask(
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  assignedTo: string,
  status: 'pending' | 'acknowledged' | 'in_progress'
): Promise<{ userMessageId: Id<'chatroom_messages'>; taskId: Id<'chatroom_tasks'> }> {
  return await t.run(async (ctx) => {
    const userMessageId = await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: 'user',
      content,
      targetRole: assignedTo,
      type: 'message',
      acknowledgedAt: Date.now(),
    });
    const now = Date.now();
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content,
      status,
      assignedTo,
      sourceMessageId: userMessageId,
      createdAt: now,
      updatedAt: now,
      queuePosition: 1,
    });
    return { userMessageId, taskId };
  });
}

async function readUnreadStatus(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
    return await ctx.db
      .query('chatroom_unreadStatus')
      .withIndex('by_userId_chatroomId', (q) =>
        q.eq('userId', chatroom!.ownerId!).eq('chatroomId', chatroomId)
      )
      .first();
  });
}

async function countTasks(chatroomId: Id<'chatroom_rooms'>): Promise<number> {
  return await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect();
    return rows.length;
  });
}

/** Set up a duo chatroom with both participants joined and an architect task. */
async function setupActiveArchitect(sessionId: SessionId) {
  const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
  await joinParticipant(sessionId, chatroomId, 'planner');
  await joinParticipant(sessionId, chatroomId, 'builder');
  const { userMessageId, taskId } = await seedUserOriginTask(
    chatroomId,
    'Design work',
    'architect',
    'in_progress'
  );
  return { chatroomId, taskId, userMessageId };
}

/** The `type: 'document'` rows stored for a room. */
async function documentMessageRows(chatroomId: Id<'chatroom_rooms'>) {
  const timeline = await readTimelineMessagesForTest(t, chatroomId);
  return timeline.filter((row) => row.type === 'document');
}

describe('document timeline events', () => {
  test('publish leaves the room untouched and writes one timeline row', async () => {
    const { sessionId } = await createTestSession('document-message-publish');
    const { chatroomId } = await setupActiveArchitect(sessionId);

    const before = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      return { lastActivityAt: chatroom!.lastActivityAt };
    });
    const unreadBefore = await readUnreadStatus(chatroomId);
    const tasksBefore = await countTasks(chatroomId);

    await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: DESIGN,
    });

    const timeline = await readTimelineMessagesForTest(t, chatroomId);
    const rows = timeline.filter((row) => row.type === 'document');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.senderRole).toBe('architect');
    expect(row.documentKind).toBe('design');
    expect(row.documentVersion).toBe(1);
    expect(row.documentLabel).toBe('Document timeline events');
    expect(row.taskId).toBeUndefined();
    expect(row.taskOriginMessageId).toBeUndefined();
    expect(row.targetRole).toBeUndefined();
    expect(row.attachedTaskIds).toBeUndefined();
    expect(row.attachedArtifactIds).toBeUndefined();
    expect(row.attachedFileIds).toBeUndefined();
    expect(row.attachedMessageIds).toBeUndefined();

    const readModel = await t.run((ctx) =>
      ctx.db
        .query('chatroom_messageReadModels')
        .withIndex('by_messageId', (q) => q.eq('messageId', row._id))
        .first()
    );
    expect(readModel).not.toBeNull();
    expect(readModel!.type).toBe('document');
    expect(readModel!.isTimeline).toBe(true);

    const after = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      return { lastActivityAt: chatroom!.lastActivityAt };
    });
    expect(after.lastActivityAt).toBe(before.lastActivityAt);
    expect(await readUnreadStatus(chatroomId)).toEqual(unreadBefore);
    expect(await countTasks(chatroomId)).toBe(tasksBefore);
  });

  test('revise keeps parity', async () => {
    const { sessionId } = await createTestSession('document-message-revise');
    const { chatroomId } = await setupActiveArchitect(sessionId);

    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: DESIGN,
    });

    const before = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      return { lastActivityAt: chatroom!.lastActivityAt };
    });
    const unreadBefore = await readUnreadStatus(chatroomId);
    const tasksBefore = await countTasks(chatroomId);

    await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: '# Revised design\n\nSecond body.\n',
    });

    const rows = await documentMessageRows(chatroomId);
    expect(rows.map((row) => row.documentVersion)).toEqual([1, 2]);
    for (const row of rows) {
      expect(row.taskId).toBeUndefined();
      expect(row.targetRole).toBeUndefined();
      const readModel = await t.run((ctx) =>
        ctx.db
          .query('chatroom_messageReadModels')
          .withIndex('by_messageId', (q) => q.eq('messageId', row._id))
          .first()
      );
      expect(readModel).not.toBeNull();
      expect(readModel!.type).toBe('document');
      expect(readModel!.isTimeline).toBe(true);
    }

    const after = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      return { lastActivityAt: chatroom!.lastActivityAt };
    });
    expect(after.lastActivityAt).toBe(before.lastActivityAt);
    expect(await readUnreadStatus(chatroomId)).toEqual(unreadBefore);
    expect(await countTasks(chatroomId)).toBe(tasksBefore);
  });
});
