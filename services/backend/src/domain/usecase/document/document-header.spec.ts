/**
 * Document header projection — behaviour through the public document mutations.
 *
 * `chatroom_documentHeaders` must hold exactly one slim row per latest artifact
 * (invariant H1), with fields equal to the artifact's projected fields (H2). Every
 * assertion reads the database with `t.run`, so a header the writers forgot, a
 * header left on a superseded row, or a field projected wrongly fails here.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { syncDocumentHeader } from './document-header';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import {
  createPlannerBuilderDuoChatroom,
  createTestSession,
} from '../../../../tests/helpers/integration';

const NOTE_MARKDOWN = '# Note: header projection\n\nBody for the projection.\n';
const NOTE_REVISION = '# Note: header projection\n\nRevised body for the projection.\n';

/** Seed an in-progress task assigned to `role` so agent writes pass the active-task guard. */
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

async function setup(
  suffix: string,
  roles: readonly string[] = ['planner', 'builder']
): Promise<{ sessionId: SessionId; chatroomId: Id<'chatroom_rooms'> }> {
  const { sessionId } = await createTestSession(`document-header-${suffix}`);
  const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
  for (const role of roles) await seedActiveTask(chatroomId, role);
  return { sessionId, chatroomId };
}

function headerRows(chatroomId: Id<'chatroom_rooms'>) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_documentHeaders')
      .withIndex('by_chatroom_createdAt', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

function artifactRow(documentId: Id<'chatroom_artifacts'>) {
  return t.run((ctx) => ctx.db.get('chatroom_artifacts', documentId));
}

function latestArtifactCount(chatroomId: Id<'chatroom_rooms'>) {
  return t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_artifacts')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ).filter((row) => row.isLatest).length
  );
}

describe('document header projection', () => {
  test('publish writes one header equal to the artifact projection', async () => {
    const { sessionId, chatroomId } = await setup('publish');

    const published = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      kind: 'note',
      content: NOTE_MARKDOWN,
    });

    const headers = await headerRows(chatroomId);
    expect(headers).toHaveLength(1);
    expect(headers.length).toBe(await latestArtifactCount(chatroomId));

    const artifact = await artifactRow(published.documentId);
    expect(artifact).not.toBeNull();
    const header = headers[0];
    expect(header.artifactId).toBe(published.documentId);
    expect(header.chatroomId).toBe(chatroomId);
    expect(header.artifactGroupId).toBe(artifact?.artifactGroupId);
    expect(header.kind).toBe('note');
    expect(header.authorRole).toBe('planner');
    expect(header.filename).toBe(artifact?.filename);
    expect(header.description).toBe(artifact?.description);
    expect(header.version).toBe(1);
    expect(header.createdAt).toBe(artifact?.createdAt);
  });

  test('revise moves the header to the newest version', async () => {
    const { sessionId, chatroomId } = await setup('revise');

    const first = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      kind: 'note',
      content: NOTE_MARKDOWN,
    });
    const second = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: first.documentId,
      senderRole: 'planner',
      content: NOTE_REVISION,
    });
    expect((await headerRows(chatroomId)).length).toBe(await latestArtifactCount(chatroomId));

    const third = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: second.documentId,
      senderRole: 'planner',
      content: `${NOTE_REVISION}\nThird pass.\n`,
    });

    const headers = await headerRows(chatroomId);
    expect(headers).toHaveLength(1);
    expect(headers.length).toBe(await latestArtifactCount(chatroomId));
    expect(headers[0].artifactId).toBe(third.documentId);
    expect(headers[0].version).toBe(3);
    expect(headers.some((row) => row.artifactId === first.documentId)).toBe(false);
    expect(headers.some((row) => row.artifactId === second.documentId)).toBe(false);
  });

  test('a legacy row without kind or author projects as note with no author', async () => {
    const { chatroomId } = await setup('legacy');

    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'legacy-group',
        filename: 'legacy.md',
        content: '# Legacy\n',
        version: 1,
        isLatest: true,
        createdBy: 'legacy-session',
        createdAt: 500,
      })
    );
    const legacy = await artifactRow(legacyId);
    expect(legacy).not.toBeNull();

    await t.run((ctx) => syncDocumentHeader(ctx, legacy!));

    const headers = await headerRows(chatroomId);
    expect(headers).toHaveLength(1);
    const header = headers[0];
    expect(header.artifactId).toBe(legacyId);
    expect(header.kind).toBe('note');
    expect(header.authorRole).toBeUndefined();
    expect('authorRole' in header).toBe(false);

    // A re-sync of an unchanged artifact writes nothing: same row, same id.
    await t.run((ctx) => syncDocumentHeader(ctx, legacy!));
    const again = await headerRows(chatroomId);
    expect(again.map((row) => row._id)).toEqual([header._id]);
    expect(again[0]._creationTime).toBe(header._creationTime);
  });

  test('list reads headers only: a latest artifact without a header is not listed', async () => {
    const { sessionId, chatroomId } = await setup('list-headers-only', ['planner']);
    const unheaded = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'unheaded-group',
        kind: 'note',
        authorRole: 'planner',
        filename: 'unheaded.md',
        content: '# Unheaded\n',
        version: 1,
        isLatest: true,
        createdBy: 'raw-writer',
        createdAt: Date.now(),
      })
    );

    // The row exists: the single-document read finds it through the artifact table.
    const view = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: unheaded,
    });
    expect(view.latestVersion).toBe(1);

    // The list reads only headers, so an artifact with no header is absent.
    const listed = await t.query(api.documents.list, { sessionId, chatroomId });
    expect(listed.map((row) => row.id)).not.toContain(unheaded);
  });

  test('orders headers with the same createdAt newest-inserted first', async () => {
    const { sessionId, chatroomId } = await setup('list-tie', ['planner']);
    const older = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      kind: 'note',
      content: 'older note',
    });
    const newer = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      kind: 'note',
      content: 'newer note',
    });

    // Force a createdAt tie, then re-sync the headers as the backfill would.
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_artifacts', older.documentId, { createdAt: 5000 });
      await ctx.db.patch('chatroom_artifacts', newer.documentId, { createdAt: 5000 });
      for (const id of [older.documentId, newer.documentId]) {
        const row = await ctx.db.get('chatroom_artifacts', id);
        await syncDocumentHeader(ctx, row!);
      }
    });

    const listed = await t.query(api.documents.list, { sessionId, chatroomId });
    expect(listed.map((row) => row.id)).toEqual([newer.documentId, older.documentId]);
  });

  test('kind filter and limit return the newest matching rows, in order', async () => {
    const { sessionId, chatroomId } = await setup('list-kind-limit', ['planner', 'architect']);
    const notes: Id<'chatroom_artifacts'>[] = [];
    for (const label of ['first', 'second', 'third']) {
      const note = await t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'planner',
        kind: 'note',
        content: `${label} note`,
      });
      notes.push(note.documentId);
    }
    await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: '# Design: header limit\n\nBody.\n',
    });

    const twoNotes = await t.query(api.documents.list, {
      sessionId,
      chatroomId,
      kind: 'note',
      limit: 2,
    });
    expect(twoNotes.map((row) => row.id)).toEqual([notes[2], notes[1]]);
    expect(twoNotes.every((row) => row.kind === 'note')).toBe(true);
  });
});
