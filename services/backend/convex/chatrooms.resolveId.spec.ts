/**
 * Chatroom route gate — `chatrooms.resolveId`.
 *
 * The route receives a raw `?id=` string. A link minted by another deployment
 * can decode to a different local table, so the gate normalizes the string and
 * checks ownership before the page mounts any typed chatroom query.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';

async function createUser(label: string) {
  const sessionId = label as SessionId;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  return { sessionId, userId: login.userId! as Id<'users'> };
}

async function seedRoom(userId: Id<'users'>, name: string): Promise<Id<'chatroom_rooms'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', { status: 'active', ownerId: userId, name })
  );
}

describe('chatrooms.resolveId', () => {
  test('returns the id of an owned chatroom', async () => {
    const { sessionId, userId } = await createUser('resolve-owner');
    const chatroomId = await seedRoom(userId, 'Owned room');

    const result = await t.query(api.chatrooms.resolveId, { sessionId, rawId: chatroomId });

    expect(result).toEqual({ status: 'valid', chatroomId });
  });

  test('returns not-found for an id from another table', async () => {
    const { sessionId, userId } = await createUser('resolve-cross-table');
    const chatroomId = await seedRoom(userId, 'Owned room');
    const messageId = await t.run((ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'hello',
        type: 'message',
      })
    );

    const result = await t.query(api.chatrooms.resolveId, { sessionId, rawId: messageId });

    expect(result).toEqual({ status: 'not-found' });
  });

  test('returns not-found for a malformed raw id', async () => {
    const { sessionId } = await createUser('resolve-malformed');

    const result = await t.query(api.chatrooms.resolveId, {
      sessionId,
      rawId: 'not-a-convex-id',
    });

    expect(result).toEqual({ status: 'not-found' });
  });

  test("returns not-found for another user's chatroom", async () => {
    const owner = await createUser('resolve-foreign-owner');
    const other = await createUser('resolve-foreign-caller');
    const chatroomId = await seedRoom(owner.userId, 'Foreign room');

    const result = await t.query(api.chatrooms.resolveId, {
      sessionId: other.sessionId,
      rawId: chatroomId,
    });

    expect(result).toEqual({ status: 'not-found' });
  });

  test('returns not-found when the resolved chatroom row is gone', async () => {
    const { sessionId, userId } = await createUser('resolve-deleted');
    const chatroomId = await seedRoom(userId, 'Deleted room');
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', chatroomId));

    const result = await t.query(api.chatrooms.resolveId, { sessionId, rawId: chatroomId });

    expect(result).toEqual({ status: 'not-found' });
  });

  test('rejects an unauthenticated session', async () => {
    const { userId } = await createUser('resolve-auth-owner');
    const chatroomId = await seedRoom(userId, 'Owned room');

    await expect(
      t.query(api.chatrooms.resolveId, {
        sessionId: 'stale-session' as SessionId,
        rawId: chatroomId,
      })
    ).rejects.toThrow(/NOT_AUTHENTICATED/);
  });
});
