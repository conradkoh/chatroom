/**
 * chatroomCleanup.cleanupCliSessions — the delegated-credential cascade.
 *
 * Cleanup deletes a CLI session, so it must revoke the machine credentials that
 * session minted, exactly like `cliAuth.revokeSession`. Each case proves three
 * facts: the session row is gone, its credential row carries the revocation, and
 * the raw token is rejected on the next call.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { modules, t } from '../test.setup';

const DAY_MS = 24 * 60 * 60 * 1000;
const FLEET_IMAGE = 'chatroom-ephemeral:1.166.0';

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

async function mint(harness: Harness, cliSessionId: SessionId, machineId: string): Promise<string> {
  const result = await harness.mutation(api.machines.createMachineCredential, {
    sessionId: cliSessionId,
    machineId,
  });
  return result.credential;
}

function registerWithCredential(harness: Harness, credential: string, machineId: string) {
  return harness.mutation(api.machines.register, {
    sessionId: credential as SessionId,
    machineId,
    hostname: 'ephemeral-a1b2c3',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
    fleetImage: FLEET_IMAGE,
    fleetCreatedAt: Date.now() - 60_000,
  });
}

function credentialRows(harness: Harness, machineId: string) {
  return harness.run((ctx) =>
    ctx.db
      .query('chatroom_machineCredentials')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

/** The session row is gone, its credential is revoked, and its raw token fails. */
async function expectSessionCleanup(
  harness: Harness,
  docId: Id<'cliSessions'>,
  machineId: string,
  credential: string
): Promise<void> {
  expect(await harness.run((ctx) => ctx.db.get('cliSessions', docId))).toBeNull();

  const rows = await credentialRows(harness, machineId);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.revokedReason).toBe('host-session-revoked');
  expect(rows[0]!.revokedAt).toBeTypeOf('number');

  await expect(registerWithCredential(harness, credential, machineId)).rejects.toMatchObject({
    data: { code: 'NOT_AUTHENTICATED' },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('chatroomCleanup.cleanupCliSessions credential cascade', () => {
  test('deleting an inactive session revokes the credential it delegated', async () => {
    // A dedicated harness keeps the clock jump local: convex-test derives
    // `_creationTime` from `Date.now()`, so the session only becomes 30 days old
    // when this deployment's clock moves forward.
    const harness = convexTest(schema, modules);
    const userId = await createOwner(harness, 'cleanup-inactive-owner');
    const { cliSessionId, docId } = await createCliSession(harness, userId, 'cleanup-inactive');
    const machineId = 'cleanup-inactive-machine';
    const credential = await mint(harness, cliSessionId, machineId);

    await harness.run((ctx) => ctx.db.patch('cliSessions', docId, { isActive: false }));
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now + 31 * DAY_MS);

    await harness.mutation(internal.chatroomCleanup.cleanupCliSessions, {});

    await expectSessionCleanup(harness, docId, machineId, credential);
  });

  test('deleting a stale session revokes the credential it delegated', async () => {
    const userId = await createOwner(t, 'cleanup-stale-owner');
    const { cliSessionId, docId } = await createCliSession(t, userId, 'cleanup-stale');
    const machineId = 'cleanup-stale-machine';
    const credential = await mint(t, cliSessionId, machineId);

    // The session stays active; only its last-used projection is 91 days old, so
    // the stale branch is the only one that can select it.
    await t.run((ctx) =>
      ctx.db.insert('chatroom_cliSessionLastUsedAt', {
        cliSessionId: docId,
        lastUsedAt: Date.now() - 91 * DAY_MS,
      })
    );

    await t.mutation(internal.chatroomCleanup.cleanupCliSessions, {});

    await expectSessionCleanup(t, docId, machineId, credential);
  });
});
