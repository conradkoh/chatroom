/**
 * Document history — end-to-end proof.
 *
 * Drives the real chain against `convex-test`: `documents.publish` writes a
 * `type: 'document'` timeline row, `conversation.listPageMessages` reads the
 * pinned artifact version's bounded excerpt at render time, and `serializeMessage`
 * prints it in both agent-history profiles. A `documents.revise` then proves the
 * earlier row stays pinned, and `subscribePageTail` proves the webapp path carries
 * no bodies.
 */

import { readFileSync } from 'node:fs';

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

const VALID_PRD = readFileSync(
  new URL('../../src/domain/prd/__fixtures__/prd-v1.md', import.meta.url),
  'utf8'
);

const REVISED_PRD = VALID_PRD.replace(
  'The backend document contract and its read façade.',
  'The backend document contract and its read façade, revised.'
);

async function seedActiveTask(chatroomId: Id<'chatroom_rooms'>, role: string): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: `Work for ${role}`,
      status: 'in_progress',
      assignedTo: role,
      createdAt: now,
      updatedAt: now,
      queuePosition: 1,
    });
  });
}

describe('document history', () => {
  test('renders a pinned excerpt and read command on both agent surfaces', async () => {
    const { sessionId } = await createTestSession('document-history-e2e');
    const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    await joinParticipant(sessionId, chatroomId, 'product-manager');
    await seedActiveTask(chatroomId, 'product-manager');

    const pageStart = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'Write the PRD.',
        type: 'message',
      })
    );
    const pageStartTime = await t.run(async (ctx) => {
      const row = await ctx.db.get('chatroom_messages', pageStart);
      return row!._creationTime;
    });

    const published = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'prd',
      content: VALID_PRD,
    });

    const stored = await t.run(async (ctx) =>
      ctx.db.get('chatroom_artifacts', published.documentId)
    );
    expect(stored).not.toBeNull();
    const storedContent = stored!.content;

    const pages = await t.query(api.conversation.listPages, { sessionId, chatroomId });
    const pageId = pages.selectedPageId as Id<'chatroom_messages'>;

    const page = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 50, cursor: null },
      includeDocumentBodies: true,
    });
    const row = page.page.find((message) => message.type === 'document');
    expect(row).toBeDefined();
    const body = row!.documentBody;
    expect(body?.status).toBe('rendered');
    if (body?.status !== 'rendered') throw new Error('expected a rendered document body');

    const linear = serializeMessage(row!, {
      profile: 'linear',
      chatroomId,
      role: 'coordinator',
    });

    expect(linear.split('\n')[0]).toBe(
      `${new Date(row!._creationTime).toISOString()} | product-manager | type=document`
    );
    expect(linear).toContain(`[document ${published.documentId}@1]`);
    expect(linear).toContain('Kind: prd');
    expect(linear).toContain('Label: ');
    expect(linear).toContain('Author: product-manager');
    expect(linear).toContain('Version: 1');
    expect(linear).toContain(
      `Read: chatroom document read --chatroom-id="${chatroomId}" --role="coordinator" --document-id "${published.documentId}"`
    );
    expect(body.text.length).toBeGreaterThan(0);
    expect(storedContent.startsWith(body.text.replace('\n\n[… truncated …]', ''))).toBe(true);

    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'planner',
    });
    const contextRow = context.messages.find((message) => message._id === row!._id);
    expect(contextRow?.documentBody).toEqual(body);

    const xml = serializeMessage(contextRow!, {
      profile: 'context-xml',
      chatroomId,
      role: 'planner',
    });
    expect(xml).toContain(`<document document-id="${published.documentId}" status="rendered">`);
    expect(xml).toContain(`<citation>${published.documentId}@1</citation>`);
    expect(xml).toContain('<kind>prd</kind>');
    expect(xml).toContain('<author>product-manager</author>');
    expect(xml).toContain('<version>1</version>');
    expect(xml).toMatch(/<body truncated="(true|false)">/);
    expect(xml).toContain(
      `<read-command>chatroom document read --chatroom-id="${chatroomId}" --role="planner" --document-id "${published.documentId}"</read-command>`
    );
    expect(xml).toContain(body.text.slice(0, 40));

    // A revise leaves the earlier row's excerpt pinned and states the current version.
    await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: published.documentId,
      senderRole: 'product-manager',
      content: REVISED_PRD,
    });
    const reReadPage = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId,
      paginationOpts: { numItems: 50, cursor: null },
      includeDocumentBodies: true,
    });
    const earlierRow = reReadPage.page.find((message) => message._id === row!._id);
    expect(earlierRow?.documentBody).toEqual({ ...body, currentVersion: 2 });
    const reReadLinear = serializeMessage(earlierRow!, {
      profile: 'linear',
      chatroomId,
      role: 'coordinator',
    });
    expect(reReadLinear).toContain('Version: 1 (current version: 2)');

    // The webapp's reactive tail never carries a document body.
    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: pageStartTime - 1,
      endExclusive: null,
    });
    expect(tail).not.toBeNull();
    for (const message of tail!) {
      expect(message).not.toHaveProperty('documentBody');
    }
  });
});
