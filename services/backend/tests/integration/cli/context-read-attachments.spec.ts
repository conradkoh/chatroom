import { describe, expect, test } from 'vitest';

import { api } from '../../../convex/_generated/api';
import { t } from '../../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  joinParticipant,
} from '../../helpers/integration';

describe('getContextForRole attachment enrichment', () => {
  test('returns snippets and attached messages', async () => {
    const { sessionId } = await createTestSession('context-read-attachments');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    const attachedMessageId = await t.mutation(api.messages.sendMessage, {
      sessionId: sessionId as any,
      chatroomId,
      senderRole: 'user',
      content: 'source',
      type: 'message',
    });
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'context message',
        type: 'message',
        attachedMessageIds: [attachedMessageId],
        attachedSnippets: [
          {
            reference: 'attachment-reference-snippet-1',
            fileSource: 'src/a.ts',
            selectedContent: 'const a = 1;',
          },
        ],
      })
    );
    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'planner',
    });
    const message = context.messages.find((item) => item._id === messageId);
    expect(message?.attachedSnippets).toHaveLength(1);
    expect(message?.attachedMessages).toHaveLength(1);
  });

  test('returns the pinned document body for a document row', async () => {
    const { sessionId } = await createTestSession('context-read-document-body');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    const content = '# Design\n\nBody read at render time.';
    const artifactId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-context-doc',
        kind: 'design',
        authorRole: 'architect',
        filename: 'design.md',
        description: 'Design',
        content,
        version: 1,
        isLatest: true,
        createdBy: 'architect',
        createdAt: Date.now(),
      })
    );
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'architect',
        type: 'document',
        content: `**Design** (design, version 1)\n\nCite as: ${artifactId}@1`,
        documentId: artifactId,
        documentGroupId: 'group-context-doc',
        documentVersion: 1,
        documentKind: 'design',
        documentLabel: 'Design',
      })
    );

    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'planner',
    });
    const message = context.messages.find((item) => item._id === messageId);

    expect(message?.documentId).toBe(artifactId);
    expect(message?.documentVersion).toBe(1);
    expect(message?.documentBody).toEqual({
      status: 'rendered',
      version: 1,
      currentVersion: 1,
      text: content,
      truncated: false,
    });
  });

  test('authorizes the parent before returning an ephemeral backlog attachment', async () => {
    const reader = await createTestSession('context-backlog-child-reader');
    const parentOwner = await createTestSession('context-backlog-parent-owner');
    const parentChatroomId = await createDuoTeamChatroom(parentOwner.sessionId);
    const childChatroomId = await t.run(async (ctx) => {
      const parent = await ctx.db.get('chatroom_rooms', parentChatroomId);
      if (!parent) throw new Error('Parent chatroom not found');
      return ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: reader.userId,
        type: 'ephemeral',
        parentChatroomId,
        name: 'child with inaccessible parent',
        teamId: parent.teamId,
        teamName: parent.teamName,
        teamRoles: parent.teamRoles,
        teamEntryPoint: parent.teamEntryPoint,
      });
    });
    const backlogItemId = await t.mutation(api.backlog.createBacklogItem, {
      sessionId: parentOwner.sessionId,
      chatroomId: parentChatroomId,
      content: 'Private parent backlog content',
      createdBy: 'user',
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId: childChatroomId,
        senderRole: 'user',
        content: 'Child message',
        type: 'message',
        attachedBacklogItemIds: [backlogItemId],
      })
    );

    await expect(
      t.query(api.messages.getContextForRole, {
        sessionId: reader.sessionId,
        chatroomId: childChatroomId,
        role: 'planner',
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
  });

  test('returns a backlog attachment when the caller owns the parent and child', async () => {
    const owner = await createTestSession('context-backlog-authorized-owner');
    const parentChatroomId = await createDuoTeamChatroom(owner.sessionId);
    const childChatroomId = await t.run(async (ctx) => {
      const parent = await ctx.db.get('chatroom_rooms', parentChatroomId);
      if (!parent) throw new Error('Parent chatroom not found');
      return ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: owner.userId,
        type: 'ephemeral',
        parentChatroomId,
        name: 'child with authorized parent',
        teamId: parent.teamId,
        teamName: parent.teamName,
        teamRoles: parent.teamRoles,
        teamEntryPoint: parent.teamEntryPoint,
      });
    });
    const backlogItemId = await t.mutation(api.backlog.createBacklogItem, {
      sessionId: owner.sessionId,
      chatroomId: childChatroomId,
      content: 'Visible parent backlog content',
      createdBy: 'user',
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId: childChatroomId,
        senderRole: 'user',
        content: 'Child message',
        type: 'message',
        attachedBacklogItemIds: [backlogItemId],
      })
    );

    const context = await t.query(api.messages.getContextForRole, {
      sessionId: owner.sessionId,
      chatroomId: childChatroomId,
      role: 'planner',
    });
    expect(context.messages[0]?.attachedBacklogItems).toEqual([
      { id: backlogItemId, content: 'Visible parent backlog content', status: 'backlog' },
    ]);
  });
});
