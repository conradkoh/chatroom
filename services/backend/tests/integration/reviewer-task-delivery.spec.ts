/**
 * Entry-point reviewer gate — Integration Tests
 *
 * End-to-end `getTaskDeliveryPrompt` coverage for the reviewer gate: an
 * entry-point role is told to obtain a `reviewer` verification before delivering
 * to the user when the task changes a file, in every conversation mode. A
 * no-file deliverable is verified only when the user asks for verification, and
 * the skip is disclosed. The reviewer's own return delivery is exempt. Covers
 * both the duo planner (rework delegates to `builder`) and the solo entry point
 * (rework is done by the entry point itself).
 *
 * The gate is prompt policy only; the inlined `<handoff-templates>` advertise
 * the reviewer capability regardless of mode.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { setupPlannerWorkspaceForSession, setupSoloWorkspaceForSession } from './harness-fixtures';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { joinParticipant } from '../helpers/integration';

/** Advertise `reviewer` as a configured duo capability for this chatroom. */
async function addReviewerToDuoTeamRoles(chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await addTeamRoles(chatroomId, ['planner', 'builder', 'reviewer']);
}

/** Advertise `reviewer` as a configured solo capability (no builder) for this chatroom. */
async function addReviewerToSoloTeamRoles(chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await addTeamRoles(chatroomId, ['solo', 'reviewer']);
}

async function addTeamRoles(chatroomId: Id<'chatroom_rooms'>, roles: string[]): Promise<void> {
  await t.run(async (ctx) => {
    const room = await ctx.db.get('chatroom_rooms', chatroomId);
    if (!room) return;
    const next = new Set(room.teamRoles ?? []);
    for (const role of roles) next.add(role);
    await ctx.db.patch(chatroomId, { teamRoles: [...next] });
  });
}

async function createEntryPointTaskFromUserMessage(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content: string,
  conversationMode: 'chat' | 'code',
  targetRole: 'planner' | 'solo'
): Promise<{ messageId: Id<'chatroom_messages'>; taskId: Id<'chatroom_tasks'> }> {
  const messageId = await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content,
    targetRole,
    type: 'message',
    conversationMode,
  });

  const task = await t.run(async (ctx) => {
    return await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .filter((q) => q.eq(q.field('sourceMessageId'), messageId))
      .first();
  });
  if (!task) throw new Error('missing user-origin task');

  return { messageId, taskId: task._id };
}

async function getDeliveryPrompt(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  role: 'planner' | 'solo',
  taskId: Id<'chatroom_tasks'>,
  messageId: Id<'chatroom_messages'>
): Promise<string> {
  const { fullCliOutput } = await t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId,
    chatroomId,
    role,
    taskId,
    messageId,
    convexUrl: 'http://127.0.0.1:3210',
  });
  return fullCliOutput;
}

describe('getTaskDeliveryPrompt — duo planner reviewer gate', () => {
  test.each([['code' as const]])(
    'entry-point planner in %s mode is told to obtain a reviewer verification',
    async (conversationMode) => {
      const { sessionId, chatroomId } = await setupPlannerWorkspaceForSession(
        `reviewer-gate-${conversationMode.replace(':', '-')}`
      );
      await addReviewerToDuoTeamRoles(chatroomId);
      await joinParticipant(sessionId, chatroomId, 'planner');

      const { messageId, taskId } = await createEntryPointTaskFromUserMessage(
        sessionId,
        chatroomId,
        'Add dark mode to settings',
        conversationMode,
        'planner'
      );

      const output = await getDeliveryPrompt(sessionId, chatroomId, 'planner', taskId, messageId);

      expect(output).toContain('<reviewer-gate>');
      expect(output).toContain('delegate to `builder`, then request round 2');
      expect(output).toContain('### Handoff template `planner` → `reviewer`');
      expect(output).toContain('--next-role="reviewer"');
    }
  );

  test('delivery includes the reviewer gate and concise user reply', async () => {
    const { sessionId, chatroomId } = await setupPlannerWorkspaceForSession('reviewer-gate-chat');
    await addReviewerToDuoTeamRoles(chatroomId);
    await joinParticipant(sessionId, chatroomId, 'planner');

    const { messageId, taskId } = await createEntryPointTaskFromUserMessage(
      sessionId,
      chatroomId,
      'Keep this conversational',
      'chat',
      'planner'
    );

    const output = await getDeliveryPrompt(sessionId, chatroomId, 'planner', taskId, messageId);

    expect(output).toContain('<reviewer-gate>');
    expect(output).toContain('## Reviewer Verification Gate');
    expect(output).toContain('Reviewer verification: not required (no file changes)');
    expect(output).toContain('concise response the user should see');
  });

  test('reviewer return delivery hands back to planner without the gate', async () => {
    const { sessionId, chatroomId } = await setupPlannerWorkspaceForSession('reviewer-gate-return');
    await addReviewerToDuoTeamRoles(chatroomId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    await joinParticipant(sessionId, chatroomId, 'reviewer');

    const { taskId } = await createEntryPointTaskFromUserMessage(
      sessionId,
      chatroomId,
      'Ship the feature',
      'code',
      'planner'
    );
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_tasks', taskId, { status: 'in_progress' });
    });

    const handoff = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'reviewer',
      content: 'Verify the feature against the logs',
    });
    expect(handoff.success).toBe(true);
    const reviewerTaskId = handoff.newTaskId;
    if (!reviewerTaskId) throw new Error('missing reviewer task');

    const handoffMessage = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('type'), 'handoff'))
        .filter((q) => q.eq(q.field('senderRole'), 'planner'))
        .first();
    });
    if (!handoffMessage) throw new Error('missing planner handoff message');

    const { fullCliOutput } = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'reviewer',
      taskId: reviewerTaskId,
      messageId: handoffMessage._id,
      convexUrl: 'http://127.0.0.1:3210',
    });

    expect(fullCliOutput).toContain('### Handoff template `reviewer` → `planner`');
    expect(fullCliOutput).not.toContain('<reviewer-gate>');
  });
});

describe('getTaskDeliveryPrompt — solo entry-point reviewer gate', () => {
  test.each([['code' as const]])(
    'solo entry point in %s mode is told to obtain a reviewer verification and rework itself',
    async (conversationMode) => {
      const { sessionId, chatroomId } = await setupSoloWorkspaceForSession(
        `solo-reviewer-gate-${conversationMode.replace(':', '-')}`
      );
      await addReviewerToSoloTeamRoles(chatroomId);
      await joinParticipant(sessionId, chatroomId, 'solo');

      const { messageId, taskId } = await createEntryPointTaskFromUserMessage(
        sessionId,
        chatroomId,
        'Ship the solo feature',
        conversationMode,
        'solo'
      );

      const output = await getDeliveryPrompt(sessionId, chatroomId, 'solo', taskId, messageId);

      expect(output).toContain('<reviewer-gate>');
      expect(output).toContain('do it yourself, then request round 2');
      expect(output).not.toContain('delegate to `builder`');
      expect(output).toContain('### Handoff template `solo` → `reviewer`');
      expect(output).toContain('--next-role="reviewer"');
    }
  );

  test('solo Chat mode also includes the reviewer gate', async () => {
    const { sessionId, chatroomId } = await setupSoloWorkspaceForSession('solo-reviewer-gate-chat');
    await addReviewerToSoloTeamRoles(chatroomId);
    await joinParticipant(sessionId, chatroomId, 'solo');

    const { messageId, taskId } = await createEntryPointTaskFromUserMessage(
      sessionId,
      chatroomId,
      'Keep this conversational',
      'chat',
      'solo'
    );

    const output = await getDeliveryPrompt(sessionId, chatroomId, 'solo', taskId, messageId);

    expect(output).toContain('<reviewer-gate>');
    expect(output).toContain('## Reviewer Verification Gate');
  });
});
