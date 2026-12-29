/**
 * Sensitive chatroom mark — the backend storage and listing contract.
 *
 * `chatroom_rooms.sensitive` is an optional owner-set boolean. An absent value
 * reads false. Ephemeral children expose their own mark and the derived
 * `effectiveSensitive` (own mark OR parent mark). Both child queries return the
 * same values. Only the owner can set the mark.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { t } from './test.setup';
import { createTestSession } from '../tests/helpers/machine-credentials';

type ChatroomId = Id<'chatroom_rooms'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

async function seedRoom(
  userId: Id<'users'>,
  input: {
    name: string;
    type?: 'main' | 'ephemeral';
    parentChatroomId?: ChatroomId;
    sensitive?: boolean;
    status?: 'active' | 'completed';
  }
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: input.status ?? 'active',
      ownerId: userId,
      name: input.name,
      ...(input.type === undefined ? {} : { type: input.type }),
      ...(input.parentChatroomId === undefined ? {} : { parentChatroomId: input.parentChatroomId }),
      ...(input.sensitive === undefined ? {} : { sensitive: input.sensitive }),
    })
  );
}

async function setSensitive(
  session: Owner,
  chatroomId: ChatroomId,
  sensitive: boolean
): Promise<{ sensitive: boolean }> {
  return await t.mutation(api.chatrooms.setSensitive, {
    sessionId: session.sessionId,
    chatroomId,
    sensitive,
  });
}

async function storedSensitive(chatroomId: ChatroomId): Promise<boolean | undefined> {
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  return room?.sensitive;
}

async function readChildFromBothQueries(
  session: Owner,
  parentChatroomId: ChatroomId,
  childId: ChatroomId
) {
  const perParent = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId: session.sessionId,
    parentChatroomId,
  });
  const owned = await t.query(api.chatrooms.listOwnedEphemeralChildren, {
    sessionId: session.sessionId,
  });
  return {
    perParent: perParent.find((child) => child.chatroomId === childId),
    owned: owned.find((child) => child.chatroomId === childId),
  };
}

describe('chatroom_rooms.sensitive storage', () => {
  test('an absent mark reads false through get, listByUser and both child queries', async () => {
    const session = await owner('sensitive-absent');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    const room = await t.query(api.chatrooms.get, {
      sessionId: session.sessionId,
      chatroomId: parentId,
    });
    expect(room.sensitive === true).toBe(false);

    const listed = await t.query(api.chatrooms.listByUser, { sessionId: session.sessionId });
    const listedRoom = listed.find((entry) => entry._id === parentId);
    expect(listedRoom?.sensitive === true).toBe(false);

    const { perParent, owned } = await readChildFromBothQueries(session, parentId, childId);
    expect(perParent).toMatchObject({ sensitive: false, effectiveSensitive: false });
    expect(owned).toMatchObject({ sensitive: false, effectiveSensitive: false });
  });

  test('setSensitive stores the exact boolean on a main room and repeats are idempotent', async () => {
    const session = await owner('sensitive-main');
    const roomId = await seedRoom(session.userId, { name: 'Main', type: 'main' });

    expect(await setSensitive(session, roomId, true)).toEqual({ sensitive: true });
    expect(await storedSensitive(roomId)).toBe(true);

    expect(await setSensitive(session, roomId, true)).toEqual({ sensitive: true });
    expect(await storedSensitive(roomId)).toBe(true);

    const room = await t.query(api.chatrooms.get, {
      sessionId: session.sessionId,
      chatroomId: roomId,
    });
    expect(room.sensitive).toBe(true);
    const listed = await t.query(api.chatrooms.listByUser, { sessionId: session.sessionId });
    expect(listed.find((entry) => entry._id === roomId)?.sensitive).toBe(true);

    expect(await setSensitive(session, roomId, false)).toEqual({ sensitive: false });
    expect(await storedSensitive(roomId)).toBe(false);
  });

  test('setSensitive stores the exact boolean on an ephemeral child and accepts a completed room', async () => {
    const session = await owner('sensitive-child');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });
    const completedId = await seedRoom(session.userId, {
      name: 'Completed',
      type: 'main',
      status: 'completed',
    });

    expect(await setSensitive(session, childId, true)).toEqual({ sensitive: true });
    expect(await storedSensitive(childId)).toBe(true);

    expect(await setSensitive(session, completedId, true)).toEqual({ sensitive: true });
    expect(await storedSensitive(completedId)).toBe(true);
  });

  test('marking a child changes only that child own mark', async () => {
    const session = await owner('sensitive-sibling');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });
    const siblingId = await seedRoom(session.userId, {
      name: 'Sibling',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    await setSensitive(session, childId, true);

    expect(await storedSensitive(childId)).toBe(true);
    expect(await storedSensitive(siblingId)).toBeUndefined();
    expect(await storedSensitive(parentId)).toBeUndefined();
  });
});

describe('effectiveSensitive inheritance', () => {
  test('a parent mark makes every child effective while the child own mark stays false', async () => {
    const session = await owner('sensitive-inherit');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    await setSensitive(session, parentId, true);

    const { perParent, owned } = await readChildFromBothQueries(session, parentId, childId);
    expect(perParent).toMatchObject({ sensitive: false, effectiveSensitive: true });
    expect(owned).toMatchObject({ sensitive: false, effectiveSensitive: true });

    await setSensitive(session, parentId, false);

    const cleared = await readChildFromBothQueries(session, parentId, childId);
    expect(cleared.perParent).toMatchObject({ sensitive: false, effectiveSensitive: false });
    expect(cleared.owned).toMatchObject({ sensitive: false, effectiveSensitive: false });
  });

  test('a child own mark stays effective after the parent mark is cleared', async () => {
    const session = await owner('sensitive-own-stays');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    await setSensitive(session, childId, true);
    await setSensitive(session, parentId, true);
    await setSensitive(session, parentId, false);

    const { perParent, owned } = await readChildFromBothQueries(session, parentId, childId);
    expect(perParent).toMatchObject({ sensitive: true, effectiveSensitive: true });
    expect(owned).toMatchObject({ sensitive: true, effectiveSensitive: true });
  });

  test('both marks true give effectiveSensitive true', async () => {
    const session = await owner('sensitive-both');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });

    await setSensitive(session, parentId, true);
    await setSensitive(session, childId, true);

    const { perParent, owned } = await readChildFromBothQueries(session, parentId, childId);
    expect(perParent).toMatchObject({ sensitive: true, effectiveSensitive: true });
    expect(owned).toMatchObject({ sensitive: true, effectiveSensitive: true });
  });

  test('a missing parent gives effectiveSensitive equal to the child own mark', async () => {
    const session = await owner('sensitive-missing-parent');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const unmarkedChild = await seedRoom(session.userId, {
      name: 'Unmarked child',
      type: 'ephemeral',
      parentChatroomId: parentId,
    });
    const markedChild = await seedRoom(session.userId, {
      name: 'Marked child',
      type: 'ephemeral',
      parentChatroomId: parentId,
      sensitive: true,
    });

    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));

    const unmarked = await readChildFromBothQueries(session, parentId, unmarkedChild);
    expect(unmarked.perParent).toMatchObject({
      sensitive: false,
      effectiveSensitive: false,
      missingParent: true,
    });
    expect(unmarked.owned).toMatchObject({
      sensitive: false,
      effectiveSensitive: false,
      missingParent: true,
    });

    const marked = await readChildFromBothQueries(session, parentId, markedChild);
    expect(marked.perParent).toMatchObject({
      sensitive: true,
      effectiveSensitive: true,
      missingParent: true,
    });
    expect(marked.owned).toMatchObject({
      sensitive: true,
      effectiveSensitive: true,
      missingParent: true,
    });
  });

  test('both child queries return the same mark values for the same child', async () => {
    const session = await owner('sensitive-same-values');
    const parentId = await seedRoom(session.userId, { name: 'Parent', type: 'main' });
    const childId = await seedRoom(session.userId, {
      name: 'Child',
      type: 'ephemeral',
      parentChatroomId: parentId,
      sensitive: true,
    });

    const { perParent, owned } = await readChildFromBothQueries(session, parentId, childId);
    expect(perParent).toBeDefined();
    expect(owned).toBeDefined();
    expect(perParent?.sensitive).toBe(owned?.sensitive);
    expect(perParent?.effectiveSensitive).toBe(owned?.effectiveSensitive);
    expect(perParent?.sensitive).toBe(true);
    expect(perParent?.effectiveSensitive).toBe(true);
  });
});

describe('setSensitive access control', () => {
  test('a non-owner session fails with ACCESS_DENIED and writes nothing', async () => {
    const session = await owner('sensitive-non-owner');
    const other = await owner('sensitive-non-owner-other');
    const roomId = await seedRoom(session.userId, { name: 'Main', type: 'main' });

    await expect(setSensitive(other, roomId, true)).rejects.toMatchObject({
      data: { code: 'ACCESS_DENIED' },
    });
    expect(await storedSensitive(roomId)).toBeUndefined();
  });

  test('an unknown session fails with AUTH_FAILED and writes nothing', async () => {
    const session = await owner('sensitive-unknown-session');
    const roomId = await seedRoom(session.userId, { name: 'Main', type: 'main' });
    const unknown = 'sensitive-never-logged-in' as SessionId;

    await expect(
      t.mutation(api.chatrooms.setSensitive, {
        sessionId: unknown,
        chatroomId: roomId,
        sensitive: true,
      })
    ).rejects.toMatchObject({ data: { code: 'AUTH_FAILED' } });
    expect(await storedSensitive(roomId)).toBeUndefined();
  });

  test('a missing chatroom fails with ACCESS_DENIED and changes no row', async () => {
    const session = await owner('sensitive-missing-room');
    const survivingId = await seedRoom(session.userId, { name: 'Surviving', type: 'main' });
    const deletedId = await seedRoom(session.userId, { name: 'Deleted', type: 'main' });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', deletedId));

    await expect(setSensitive(session, deletedId, true)).rejects.toMatchObject({
      data: { code: 'ACCESS_DENIED' },
    });

    expect(await storedSensitive(survivingId)).toBeUndefined();
    expect(await storedSensitive(deletedId)).toBeUndefined();
  });
});
