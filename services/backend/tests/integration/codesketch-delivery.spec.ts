/**
 * Codesketch delivery — primary proof.
 *
 * Creates a draft, writes two files, sends a message with the sketch, and
 * asserts both the primary delivery prompt and the task read carry every
 * file path and content.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createDuoTeamChatroom, createTestSession, joinParticipant } from '../helpers/integration';

const ENTRIES = [
  { kind: 'folder' as const, path: 'src' },
  { kind: 'folder' as const, path: 'src/auth' },
  { kind: 'file' as const, path: 'src/auth/login.ts', content: 'export function login() {}' },
  { kind: 'file' as const, path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
];

describe('codesketch delivery', () => {
  test('draft files reach getTaskDeliveryPrompt and readTask', async () => {
    const { sessionId } = await createTestSession('codesketch-delivery');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const { draftId } = await t.mutation(api.codesketches.createDraft, {
      sessionId,
      name: 'Auth redesign',
    });
    await t.mutation(api.codesketches.writeDraft, {
      sessionId,
      draftId,
      name: 'Auth redesign',
      entries: ENTRIES,
    });

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Please build this auth design',
      type: 'message',
      attachedCodeSketchDraftIds: [draftId],
    });

    const message = await t.run(async (ctx) => await ctx.db.get('chatroom_messages', messageId));
    expect(message?.attachedCodesketches).toHaveLength(1);
    expect(message?.attachedCodesketches?.[0]?.name).toBe('Auth redesign');
    expect(message?.attachedCodesketches?.[0]?.files).toEqual([
      { path: 'src/auth/login.ts', content: 'export function login() {}' },
      { path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
    ]);

    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('sourceMessageId'), messageId))
        .first();
    });
    expect(task).not.toBeNull();
    const taskId = task!._id;

    const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId,
      messageId,
      convexUrl: 'http://127.0.0.1:3210',
    });
    const prompt = delivery.fullCliOutput;
    expect(prompt).toContain('<attachment type="codesketch"');
    expect(prompt).toContain('name="Auth redesign"');
    expect(prompt).toContain('<file path="src/auth/login.ts">');
    expect(prompt).toContain('<file path="src/auth/session.ts">');
    expect(prompt).toContain('export function login() {}');
    expect(prompt).toContain('export const TTL = 60;');

    const read = await t.mutation(api.tasks.readTask, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId,
    });
    expect(read.attachedCodesketches).toEqual([
      {
        name: 'Auth redesign',
        files: [
          { path: 'src/auth/login.ts', content: 'export function login() {}' },
          { path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
        ],
      },
    ]);
    const readJson = JSON.stringify(read);
    expect(readJson).toContain('src/auth/login.ts');
    expect(readJson).toContain('export const TTL = 60;');
  });

  test('sent sketch is immutable after later draft edits', async () => {
    const { sessionId } = await createTestSession('codesketch-immutable');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'builder');

    const { draftId } = await t.mutation(api.codesketches.createDraft, {
      sessionId,
      name: 'Original',
      entries: [{ kind: 'file', path: 'a.ts', content: 'original' }],
    });
    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Build original',
      type: 'message',
      attachedCodeSketchDraftIds: [draftId],
    });

    await t.mutation(api.codesketches.writeDraft, {
      sessionId,
      draftId,
      name: 'Original',
      entries: [{ kind: 'file', path: 'a.ts', content: 'changed' }],
    });

    const message = await t.run(async (ctx) => await ctx.db.get('chatroom_messages', messageId));
    expect(message?.attachedCodesketches?.[0]?.files[0]?.content).toBe('original');
  });

  test('another user cannot send a foreign draft', async () => {
    const owner = await createTestSession('codesketch-foreign-owner');
    const { draftId } = await t.mutation(api.codesketches.createDraft, {
      sessionId: owner.sessionId,
      name: 'Private',
      entries: [{ kind: 'file', path: 'a.ts', content: 'secret' }],
    });

    const intruder = await createTestSession('codesketch-foreign-intruder');
    const chatroomId = await createDuoTeamChatroom(intruder.sessionId);

    await expect(
      t.mutation(api.messages.sendMessage, {
        sessionId: intruder.sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'Steal this sketch',
        type: 'message',
        attachedCodeSketchDraftIds: [draftId],
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });

    await expect(
      t.query(api.codesketches.getDraft, {
        sessionId: intruder.sessionId,
        draftId,
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
  });
});

describe('codesketch queue path', () => {
  test('queued sketch survives promotion', async () => {
    const { sessionId } = await createTestSession('codesketch-queue');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const { draftId } = await t.mutation(api.codesketches.createDraft, {
      sessionId,
      name: 'Queued sketch',
      entries: [{ kind: 'file', path: 'q.ts', content: 'queued-content' }],
    });
    // First message creates an active task, so the second send queues.
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'First task',
      type: 'message',
    });
    const queuedId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Second with sketch',
      type: 'message',
      attachedCodeSketchDraftIds: [draftId],
    });

    const queued = await t.run(async (ctx) => {
      // queuedId may be a queue row id; read it directly when it is in the queue table.
      try {
        return await ctx.db.get('chatroom_messageQueue', queuedId as Id<'chatroom_messageQueue'>);
      } catch {
        return null;
      }
    });
    if (queued) {
      expect(queued.attachedCodesketches?.[0]?.files[0]?.content).toBe('queued-content');
      const { promoteQueuedMessage } = await import(
        '../../src/domain/usecase/task/promote-queued-message'
      );
      const promoted = await t.run(async (ctx) =>
        promoteQueuedMessage(ctx, queued._id)
      );
      expect(promoted).not.toBeNull();
      const message = await t.run(async (ctx) =>
        ctx.db.get('chatroom_messages', promoted!.messageId)
      );
      expect(message?.attachedCodesketches?.[0]?.files[0]?.path).toBe('q.ts');
    } else {
      // If the send went straight to messages, the sketch is already there.
      const message = await t.run(async (ctx) =>
        ctx.db.get('chatroom_messages', queuedId as Id<'chatroom_messages'>)
      );
      expect(message?.attachedCodesketches?.[0]?.files[0]?.content).toBe('queued-content');
    }
  });
});
