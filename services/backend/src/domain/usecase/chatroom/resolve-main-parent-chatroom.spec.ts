/**
 * Unit proof for main-parent chatroom resolution.
 *
 * The row rule resolves a main room to itself, an ephemeral room to its stored
 * parent id, and an ephemeral room with no parent id to nothing. The id helper
 * fails on the empty case; the database resolver adds the ownership check and
 * the stored parent row check.
 */

import { ConvexError } from 'convex/values';
import { describe, expect, test } from 'vitest';

import {
  requireMainParentChatroomId,
  resolveMainParentChatroom,
  resolveMainParentTarget,
  type MainParentTarget,
} from './resolve-main-parent-chatroom';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import { createTestSession } from '../../../../tests/helpers/integration';

type RoomId = Id<'chatroom_rooms'>;
type RoomRow = Doc<'chatroom_rooms'>;

function roomRow(fields: {
  id: string;
  type?: RoomRow['type'];
  parentChatroomId?: string;
}): Pick<RoomRow, '_id' | 'type' | 'parentChatroomId'> {
  return {
    _id: fields.id as RoomId,
    type: fields.type,
    parentChatroomId: fields.parentChatroomId as RoomId | undefined,
  };
}

function parentTarget(chatroomId: string): MainParentTarget {
  return { status: 'parent', chatroomId: chatroomId as RoomId };
}

function errorDataOf(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return (error as ConvexError).data;
  }
  throw new Error('Expected the call to throw');
}

async function seedRoom(input: {
  ownerId: Id<'users'>;
  name: string;
  type?: 'main' | 'ephemeral';
  parentChatroomId?: RoomId;
}): Promise<RoomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: input.ownerId,
      name: input.name,
      ...(input.type === undefined ? {} : { type: input.type }),
      ...(input.parentChatroomId === undefined ? {} : { parentChatroomId: input.parentChatroomId }),
    })
  );
}

async function lookup(userId: Id<'users'>, chatroomId: RoomId) {
  return await t.run((ctx) => resolveMainParentChatroom(ctx, { userId, chatroomId }));
}

describe('resolveMainParentTarget', () => {
  test('a main room resolves to itself', () => {
    expect(resolveMainParentTarget(roomRow({ id: 'main', type: 'main' }))).toEqual({
      status: 'self',
    });
  });

  test('a legacy room with no type resolves to itself', () => {
    expect(resolveMainParentTarget(roomRow({ id: 'legacy' }))).toEqual({ status: 'self' });
  });

  test('an ephemeral room resolves to its stored parent id', () => {
    expect(
      resolveMainParentTarget(roomRow({ id: 'child', type: 'ephemeral', parentChatroomId: 'main' }))
    ).toEqual(parentTarget('main'));
  });

  test('an ephemeral room with no stored parent does not resolve', () => {
    expect(resolveMainParentTarget(roomRow({ id: 'child', type: 'ephemeral' }))).toEqual({
      status: 'unresolved',
    });
  });
});

describe('requireMainParentChatroomId', () => {
  test('a main room keeps its own id', () => {
    expect(requireMainParentChatroomId(roomRow({ id: 'main', type: 'main' }))).toBe('main');
  });

  test('a legacy room with no type keeps its own id', () => {
    expect(requireMainParentChatroomId(roomRow({ id: 'legacy' }))).toBe('legacy');
  });

  test('an ephemeral room resolves to its stored parent id', () => {
    expect(
      requireMainParentChatroomId(
        roomRow({ id: 'child', type: 'ephemeral', parentChatroomId: 'main' })
      )
    ).toBe('main');
  });

  test('an ephemeral room with no stored parent throws INVALID_STATE', () => {
    expect(
      errorDataOf(() => requireMainParentChatroomId(roomRow({ id: 'child', type: 'ephemeral' })))
    ).toEqual({
      code: 'INVALID_STATE',
      message: 'The ephemeral chatroom has no parent chatroom',
    });
  });
});

describe('resolveMainParentChatroom', () => {
  test('resolves an owned main room to itself', async () => {
    const user = await createTestSession('main-parent-owned-main');
    const mainId = await seedRoom({ ownerId: user.userId, name: 'main', type: 'main' });
    const stored = await t.run((ctx) => ctx.db.get('chatroom_rooms', mainId));

    expect(await lookup(user.userId, mainId)).toEqual({ status: 'resolved', parent: stored });
  });

  test('resolves a legacy room with no type as a main room', async () => {
    const user = await createTestSession('main-parent-legacy');
    const legacyId = await seedRoom({ ownerId: user.userId, name: 'legacy' });
    const stored = await t.run((ctx) => ctx.db.get('chatroom_rooms', legacyId));

    expect(await lookup(user.userId, legacyId)).toEqual({ status: 'resolved', parent: stored });
  });

  test('resolves an owned ephemeral room to its owned main parent', async () => {
    const user = await createTestSession('main-parent-child');
    const mainId = await seedRoom({ ownerId: user.userId, name: 'main', type: 'main' });
    const parent = await t.run((ctx) => ctx.db.get('chatroom_rooms', mainId));
    const childId = await seedRoom({
      ownerId: user.userId,
      name: 'child',
      type: 'ephemeral',
      parentChatroomId: mainId,
    });

    expect(await lookup(user.userId, childId)).toEqual({ status: 'resolved', parent });
  });

  test('resolves an owned ephemeral room to a legacy main parent with no type', async () => {
    const user = await createTestSession('main-parent-legacy-parent');
    const legacyParentId = await seedRoom({ ownerId: user.userId, name: 'legacy parent' });
    const parent = await t.run((ctx) => ctx.db.get('chatroom_rooms', legacyParentId));
    const childId = await seedRoom({
      ownerId: user.userId,
      name: 'child',
      type: 'ephemeral',
      parentChatroomId: legacyParentId,
    });

    expect(await lookup(user.userId, childId)).toEqual({ status: 'resolved', parent });
  });

  test('returns missing for a missing addressed room', async () => {
    const user = await createTestSession('main-parent-missing-room');
    const missingId = await seedRoom({ ownerId: user.userId, name: 'gone', type: 'main' });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', missingId));

    expect(await lookup(user.userId, missingId)).toEqual({ status: 'missing' });
  });

  test('returns not-owned for a foreign addressed room', async () => {
    const owner = await createTestSession('main-parent-foreign-owner');
    const other = await createTestSession('main-parent-foreign-other');
    const foreignId = await seedRoom({ ownerId: owner.userId, name: 'foreign', type: 'main' });

    expect(await lookup(other.userId, foreignId)).toEqual({ status: 'not-owned' });
  });

  test('returns no-main-parent when an ephemeral room stores no parent id', async () => {
    const user = await createTestSession('main-parent-no-parent-id');
    const childId = await seedRoom({ ownerId: user.userId, name: 'child', type: 'ephemeral' });

    expect(await lookup(user.userId, childId)).toEqual({ status: 'no-main-parent' });
  });

  test('returns missing when the stored parent row does not exist', async () => {
    const user = await createTestSession('main-parent-parent-gone');
    const mainId = await seedRoom({ ownerId: user.userId, name: 'main', type: 'main' });
    const childId = await seedRoom({
      ownerId: user.userId,
      name: 'child',
      type: 'ephemeral',
      parentChatroomId: mainId,
    });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', mainId));

    expect(await lookup(user.userId, childId)).toEqual({ status: 'missing' });
  });

  test('returns not-owned when the stored parent row belongs to another owner', async () => {
    const owner = await createTestSession('main-parent-parent-foreign-owner');
    const other = await createTestSession('main-parent-parent-foreign-other');
    const foreignParentId = await seedRoom({
      ownerId: other.userId,
      name: 'foreign parent',
      type: 'main',
    });
    const childId = await seedRoom({
      ownerId: owner.userId,
      name: 'child',
      type: 'ephemeral',
      parentChatroomId: foreignParentId,
    });

    expect(await lookup(owner.userId, childId)).toEqual({ status: 'not-owned' });
  });

  test('returns no-main-parent when the stored parent row is not main', async () => {
    const user = await createTestSession('main-parent-nested');
    const mainId = await seedRoom({ ownerId: user.userId, name: 'main', type: 'main' });
    const nestedParentId = await seedRoom({
      ownerId: user.userId,
      name: 'nested parent',
      type: 'ephemeral',
      parentChatroomId: mainId,
    });
    const nestedChildId = await seedRoom({
      ownerId: user.userId,
      name: 'nested child',
      type: 'ephemeral',
      parentChatroomId: nestedParentId,
    });

    expect(await lookup(user.userId, nestedChildId)).toEqual({ status: 'no-main-parent' });
  });
});
