/**
 * Handoff document references — end-to-end proof.
 *
 * Drives the real chain against `convex-test`: two seeded artifact versions,
 * `messages.handoff` with `attachedArtifactIds`, enrichment at read time, and
 * `serializeMessage` in both agent-history profiles. The reference renders as
 * identity plus the read command — never a body — and a superseded pin states the
 * group's current version without substituting it.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { serializeMessage } from '../../src/domain/usecase/message/serialize-message';
import { t } from '../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
  joinParticipant,
} from '../helpers/integration';

const V1_BODY = 'BODY-MARKER-V1-NEVER-IN-AGENT-HISTORY';
const V2_BODY = 'BODY-MARKER-V2-NEVER-IN-AGENT-HISTORY';

describe('handoff document references', () => {
  test('renders a pinned reference in both agent-history profiles', async () => {
    const { sessionId } = await createTestSession('handoff-document-references-e2e');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    await joinParticipant(sessionId, chatroomId, 'builder');

    const { v1Id, v2Id } = await t.run(async (ctx) => {
      const now = Date.now();
      const v1 = await ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-1',
        kind: 'design',
        authorRole: 'architect',
        filename: 'design.md',
        description: 'Design v1',
        content: V1_BODY,
        version: 1,
        isLatest: false,
        createdBy: 'architect',
        createdAt: now,
      });
      const v2 = await ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-1',
        kind: 'design',
        authorRole: 'architect',
        filename: 'design.md',
        description: 'Design v2',
        content: V2_BODY,
        version: 2,
        isLatest: true,
        createdBy: 'architect',
        createdAt: now + 1,
      });
      return { v1Id: v1, v2Id: v2 };
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'Read the design.',
      type: 'message',
    });

    const handoff = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'builder',
      content: 'The design is attached for reference.',
      attachedArtifactIds: [v1Id, v2Id],
    });
    expect(handoff.success).toBe(true);

    const stored = await t.run(async (ctx) =>
      ctx.db.get('chatroom_messages', handoff.messageId as Id<'chatroom_messages'>)
    );
    expect(stored?.attachedArtifactIds).toEqual([v1Id, v2Id]);

    // The target picks up its task; `getContextForRole` hides a row whose task is
    // still pending/acknowledged (agents discover those through get-next-task).
    await t.run(async (ctx) => {
      if (handoff.newTaskId) {
        await ctx.db.patch(handoff.newTaskId, {
          status: 'in_progress',
          acknowledgedAt: Date.now(),
        });
      }
    });

    const pages = await t.query(api.conversation.listPages, { sessionId, chatroomId });
    const page = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId: pages.selectedPageId as Id<'chatroom_messages'>,
      paginationOpts: { numItems: 50, cursor: null },
    });
    const row = page.page.find((message) => message.type === 'handoff');
    expect(row).toBeDefined();

    const linear = serializeMessage(row!, {
      profile: 'linear',
      chatroomId,
      role: 'builder',
    });
    expect(linear).toContain(`<attachment type="document" document-id="${v1Id}"`);
    expect(linear).toContain(`<citation>${v1Id}@1</citation>`);
    expect(linear).toContain('<current-version>2</current-version>');
    expect(linear).toContain(
      `<read-command>chatroom document read --chatroom-id="${chatroomId}" --role="builder" --document-id "${v1Id}"</read-command>`
    );
    expect(linear.match(/type="document"/g)).toHaveLength(2);
    expect(linear).not.toContain(V1_BODY);
    expect(linear).not.toContain(V2_BODY);

    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'builder',
    });
    const contextRow = context.messages.find((message) => message._id === row!._id);
    expect(contextRow).toBeDefined();

    const xml = serializeMessage(contextRow!, {
      profile: 'context-xml',
      chatroomId,
      role: 'builder',
    });
    expect(xml).toContain(`     <attachment type="document" document-id="${v1Id}"`);
    expect(xml).toContain(`<citation>${v1Id}@1</citation>`);
    expect(xml).toContain('<current-version>2</current-version>');
    expect(xml).toContain(
      `<read-command>chatroom document read --chatroom-id="${chatroomId}" --role="builder" --document-id "${v1Id}"</read-command>`
    );
    expect(xml.match(/type="document"/g)).toHaveLength(2);
    expect(xml).not.toContain(V1_BODY);
    expect(xml).not.toContain(V2_BODY);
  });
});
