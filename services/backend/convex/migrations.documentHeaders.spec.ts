/**
 * Migration: backfillDocumentHeaders
 *
 * Seeds chatroom_documentHeaders from chatroom_artifacts. Idempotent: it also removes
 * headers whose artifact is no longer the latest version.
 */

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
    teamEntryPoint: 'builder',
  });
}

/** Force a fresh pass so each test exercises migrateOne for the rows it seeds. */
async function runMigration() {
  return await t.mutation(internal.migrations.backfillDocumentHeaders, {
    cursor: null,
    batchSize: 10,
    reset: true,
  });
}

function readHeaders(chatroomId: Id<'chatroom_rooms'>) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_documentHeaders')
      .withIndex('by_chatroom_createdAt', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

describe('migration: backfillDocumentHeaders', () => {
  test('creates one header per latest artifact and removes stale headers', async () => {
    const chatroomId = await createChatroom('mig-document-headers');

    const groupV1 = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-a',
        kind: 'note',
        authorRole: 'planner',
        filename: 'note.md',
        content: '# Note v1\n',
        version: 1,
        isLatest: false,
        createdBy: 'planner-session',
        createdAt: 100,
      })
    );
    const groupV2 = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-a',
        kind: 'note',
        authorRole: 'planner',
        filename: 'note.md',
        content: '# Note v2\n',
        version: 2,
        isLatest: true,
        previousVersionId: groupV1,
        createdBy: 'planner-session',
        createdAt: 200,
      })
    );
    const legacy = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'legacy-group',
        filename: 'legacy.md',
        content: '# Legacy\n',
        version: 1,
        isLatest: true,
        createdBy: 'legacy-session',
        createdAt: 300,
      })
    );

    // A stale header left over from when the v1 row was the latest version.
    await t.run((ctx) =>
      ctx.db.insert('chatroom_documentHeaders', {
        artifactId: groupV1,
        chatroomId,
        artifactGroupId: 'group-a',
        kind: 'note',
        filename: 'note.md',
        version: 1,
        createdAt: 100,
      })
    );
    expect(await readHeaders(chatroomId)).toHaveLength(1);

    await runMigration();

    const headers = await readHeaders(chatroomId);
    expect(headers.map((row) => row.artifactId).sort()).toEqual([groupV2, legacy].sort());
    expect(headers.some((row) => row.artifactId === groupV1)).toBe(false);

    const legacyHeader = headers.find((row) => row.artifactId === legacy);
    expect(legacyHeader?.kind).toBe('note');
    expect(legacyHeader?.authorRole).toBeUndefined();
    expect('authorRole' in (legacyHeader ?? {})).toBe(false);
  });

  test('is idempotent: a second run leaves the same rows and the same ids', async () => {
    const chatroomId = await createChatroom('mig-document-headers-idem');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-b',
        kind: 'design',
        authorRole: 'architect',
        filename: 'design.md',
        content: '# Design\n',
        version: 1,
        isLatest: true,
        createdBy: 'architect-session',
        createdAt: 10,
      })
    );

    await runMigration();
    const first = await readHeaders(chatroomId);
    await runMigration();
    const second = await readHeaders(chatroomId);

    expect(first).toHaveLength(1);
    expect(second.map((row) => row._id)).toEqual(first.map((row) => row._id));
  });
});
