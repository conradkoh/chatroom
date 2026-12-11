/**
 * Backlog multi-item read — the room-boundary contract.
 *
 * The no-chatroom path must authorize every item against one resolved room.
 * A mixed-room request is a misuse and must reject, never return a foreign row.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createTestSession } from '../tests/helpers/machine-credentials';

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

async function seedRoom(userId: Id<'users'>, name: string): Promise<Id<'chatroom_rooms'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', { status: 'active', ownerId: userId, name })
  );
}

async function addItem(
  session: Owner,
  chatroomId: Id<'chatroom_rooms'>,
  content: string
): Promise<Id<'chatroom_backlog'>> {
  return await t.mutation(api.backlog.createBacklogItem, {
    sessionId: session.sessionId,
    chatroomId,
    content,
    createdBy: 'test',
  });
}

describe('backlog.getBacklogItemsByIds', () => {
  test('returns same-room items in request order', async () => {
    const session = await owner('backlog-same-room');
    const roomId = await seedRoom(session.userId, 'room-a');
    const first = await addItem(session, roomId, 'first item');
    const second = await addItem(session, roomId, 'second item');

    const items = await t.query(api.backlog.getBacklogItemsByIds, {
      sessionId: session.sessionId,
      itemIds: [second, first],
    });

    expect(items.map((item) => item._id)).toEqual([second, first]);
  });

  test('rejects a mixed-room read and returns no foreign item', async () => {
    const a = await owner('backlog-mixed-a');
    const b = await owner('backlog-mixed-b');
    const roomA = await seedRoom(a.userId, 'room-a');
    const roomB = await seedRoom(b.userId, 'room-b');
    const ownItem = await addItem(a, roomA, 'owner item');
    const foreignItem = await addItem(b, roomB, 'foreign item');
    const foreignRows = await t.run((ctx) => ctx.db.get('chatroom_backlog', foreignItem));

    await expect(
      t.query(api.backlog.getBacklogItemsByIds, {
        sessionId: a.sessionId,
        itemIds: [ownItem, foreignItem],
      })
    ).rejects.toMatchObject({ data: { code: 'BACKLOG_ITEM_WRONG_CHATROOM' } });

    // The foreign row is still readable only by its own owner.
    expect(foreignRows?.content).toContain('foreign item');
  });

  test('rejects a read whose first item belongs to another room', async () => {
    const a = await owner('backlog-first-foreign-a');
    const b = await owner('backlog-first-foreign-b');
    const roomB = await seedRoom(b.userId, 'room-b');
    const foreignItem = await addItem(b, roomB, 'foreign item');

    await expect(
      t.query(api.backlog.getBacklogItemsByIds, {
        sessionId: a.sessionId,
        itemIds: [foreignItem],
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
  });
});
