/**
 * chatroomCleanup.cleanupCliSessions — inactive and stale session cleanup.
 *
 * Cleanup deletes old CLI session rows and their last-used projection. Retired
 * machine credentials are gone, so no credential cascade runs here.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { modules, t } from '../test.setup';

const DAY_MS = 24 * 60 * 60 * 1000;

type Harness = typeof t;

async function createOwner(harness: Harness, id: string): Promise<Id<'users'>> {
  const login = await harness.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return login.userId!;
}

async function createCliSession(
  harness: Harness,
  userId: Id<'users'>,
  id: string
): Promise<{ cliSessionId: SessionId; docId: Id<'cliSessions'> }> {
  const docId = await harness.run((ctx) =>
    ctx.db.insert('cliSessions', {
      sessionId: `cli-${id}`,
      userId,
      isActive: true,
      createdAt: Date.now(),
    })
  );
  return { cliSessionId: `cli-${id}` as SessionId, docId };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('chatroomCleanup.cleanupCliSessions', () => {
  test('deletes an inactive session older than 30 days', async () => {
    const harness = convexTest(schema, modules);
    const userId = await createOwner(harness, 'cleanup-inactive-owner');
    const { docId } = await createCliSession(harness, userId, 'cleanup-inactive');

    await harness.run((ctx) => ctx.db.patch('cliSessions', docId, { isActive: false }));
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now + 31 * DAY_MS);

    await harness.mutation(internal.chatroomCleanup.cleanupCliSessions, {});

    expect(await harness.run((ctx) => ctx.db.get('cliSessions', docId))).toBeNull();
  });

  test('deletes a stale active session whose last-used projection is older than 90 days', async () => {
    const userId = await createOwner(t, 'cleanup-stale-owner');
    const { cliSessionId, docId } = await createCliSession(t, userId, 'cleanup-stale');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_cliSessionLastUsedAt', {
        cliSessionId: docId,
        lastUsedAt: 1,
      })
    );
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now + 91 * DAY_MS);

    await t.mutation(internal.chatroomCleanup.cleanupCliSessions, {});

    expect(await t.run((ctx) => ctx.db.get('cliSessions', docId))).toBeNull();
    expect(await t.query(api.cliAuth.validateSession, { sessionId: cliSessionId })).toMatchObject({
      valid: false,
    });
  });

  test('keeps a fresh active session', async () => {
    const userId = await createOwner(t, 'cleanup-fresh-owner');
    const { docId } = await createCliSession(t, userId, 'cleanup-fresh');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_cliSessionLastUsedAt', {
        cliSessionId: docId,
        lastUsedAt: Date.now(),
      })
    );

    await t.mutation(internal.chatroomCleanup.cleanupCliSessions, {});

    expect(await t.run((ctx) => ctx.db.get('cliSessions', docId))).not.toBeNull();
  });
});
