/**
 * Migration: backfillMessageStartInNewSession
 *
 * Reads the linked task policy once for historical user messages and patches
 * only the markers. Idempotent: a row that already carries the field is skipped,
 * and absence stays absence, which means `continue`.
 */

import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';

async function createChatroom(id: string): Promise<Id<'chatroom_rooms'>> {
  const sessionId = id as SessionId;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
}

/** Force a fresh pass so each test exercises migrateOne for the rows it seeds. */
async function runMigration() {
  return await t.mutation(internal.migrations.backfillMessageStartInNewSession, {
    cursor: null,
    batchSize: 25,
    reset: true,
  });
}

async function seedMessage(
  chatroomId: Id<'chatroom_rooms'>,
  fields: {
    content: string;
    taskId?: Id<'chatroom_tasks'>;
    startInNewSession?: boolean;
    senderRole?: 'user' | 'planner';
    type?: 'message' | 'handoff';
  }
): Promise<Id<'chatroom_messages'>> {
  return await t.run(async (ctx) =>
    ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: fields.senderRole ?? 'user',
      type: fields.type ?? 'message',
      content: fields.content,
      ...(fields.taskId === undefined ? {} : { taskId: fields.taskId }),
      ...(fields.startInNewSession === undefined
        ? {}
        : { startInNewSession: fields.startInNewSession }),
    })
  );
}

async function seedTask(
  chatroomId: Id<'chatroom_rooms'>,
  policy: { envelopeNew?: boolean; startInNewSession?: boolean }
): Promise<Id<'chatroom_tasks'>> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'task for the message',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
      queuePosition: 0,
      ...(policy.envelopeNew === true
        ? { taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }) }
        : {}),
      ...(policy.startInNewSession === undefined
        ? {}
        : { startInNewSession: policy.startInNewSession }),
    });
  });
}

function readMarkers(chatroomId: Id<'chatroom_rooms'>) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

describe('migration: backfillMessageStartInNewSession', () => {
  test('marks only messages whose linked task requests a new session', async () => {
    const chatroomId = await createChatroom('mig-marker-main');
    const otherChatroomId = await createChatroom('mig-marker-other');

    const envelopeNewTask = await seedTask(chatroomId, { envelopeNew: true });
    const legacyNewTask = await seedTask(chatroomId, { startInNewSession: true });
    const continueTask = await seedTask(chatroomId, { startInNewSession: false });
    const foreignTask = await seedTask(otherChatroomId, { envelopeNew: true });

    const envelopeNew = await seedMessage(chatroomId, {
      content: 'envelope new',
      taskId: envelopeNewTask,
    });
    const legacyNew = await seedMessage(chatroomId, {
      content: 'legacy new',
      taskId: legacyNewTask,
    });
    const continued = await seedMessage(chatroomId, { content: 'continue', taskId: continueTask });
    const noTask = await seedMessage(chatroomId, { content: 'no task' });
    const foreign = await seedMessage(chatroomId, {
      content: 'foreign task',
      taskId: foreignTask,
    });
    const alreadyMarked = await seedMessage(chatroomId, {
      content: 'already marked',
      taskId: continueTask,
      startInNewSession: true,
    });
    const deletedTaskId = await seedTask(chatroomId, { envelopeNew: true });
    const deletedTask = await seedMessage(chatroomId, {
      content: 'deleted task',
      taskId: deletedTaskId,
    });
    await t.run(async (ctx) => {
      await ctx.db.delete('chatroom_tasks', deletedTaskId);
    });

    await runMigration();

    const rows = await readMarkers(chatroomId);
    const marker = (id: Id<'chatroom_messages'>) =>
      rows.find((row) => row._id === id)?.startInNewSession;

    expect(marker(envelopeNew)).toBe(true);
    expect(marker(legacyNew)).toBe(true);
    expect(marker(continued)).toBeUndefined();
    expect(marker(noTask)).toBeUndefined();
    expect(marker(foreign)).toBeUndefined();
    expect(marker(alreadyMarked)).toBe(true);
    expect(marker(deletedTask)).toBeUndefined();
  });

  test('resolves a stored retired-mode envelope through the policy reader', async () => {
    const chatroomId = await createChatroom('mig-marker-retired-mode');
    const taskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'retired mode task',
        status: 'completed',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
        taskEnvelope: {
          version: 1,
          conversationMode: 'code:enhanced',
          sessionPolicy: 'new',
          handoffWorkflow: { preset: 'enhanced-team', phase: 'enhancement' },
        },
      });
    });
    const messageId = await seedMessage(chatroomId, {
      content: 'retired mode request',
      taskId,
    });

    await runMigration();

    const message = await t.run(async (ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(message?.startInNewSession).toBe(true);
  });

  test('leaves a non-start linked message unmarked even when its task requests new', async () => {
    const chatroomId = await createChatroom('mig-marker-non-start');
    const newTask = await seedTask(chatroomId, { envelopeNew: true });
    const handoff = await seedMessage(chatroomId, {
      content: 'handoff body',
      taskId: newTask,
      senderRole: 'planner',
      type: 'handoff',
    });
    const agentMessage = await seedMessage(chatroomId, {
      content: 'agent message body',
      taskId: newTask,
      senderRole: 'planner',
    });

    await runMigration();

    const rows = await readMarkers(chatroomId);
    const marker = (id: Id<'chatroom_messages'>) =>
      rows.find((row) => row._id === id)?.startInNewSession;
    expect(marker(handoff)).toBeUndefined();
    expect(marker(agentMessage)).toBeUndefined();
  });

  test('never writes false and is idempotent across runs', async () => {
    const chatroomId = await createChatroom('mig-marker-idem');
    const newTask = await seedTask(chatroomId, { envelopeNew: true });
    const continueTask = await seedTask(chatroomId, { startInNewSession: false });
    const marked = await seedMessage(chatroomId, { content: 'marked', taskId: newTask });
    const unmarked = await seedMessage(chatroomId, { content: 'unmarked', taskId: continueTask });

    await runMigration();
    const first = await readMarkers(chatroomId);
    await runMigration();
    const second = await readMarkers(chatroomId);

    const marker = (rows: Awaited<ReturnType<typeof readMarkers>>, id: Id<'chatroom_messages'>) =>
      rows.find((row) => row._id === id)?.startInNewSession;

    expect(marker(first, marked)).toBe(true);
    expect(marker(first, unmarked)).toBeUndefined();
    expect(second).toEqual(first);
    expect(second.every((row) => row.startInNewSession !== false)).toBe(true);
  });
});
