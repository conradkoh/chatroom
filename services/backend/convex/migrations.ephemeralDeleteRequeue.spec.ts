/**
 * Migration: requeue ephemeral cleanups that failed for a time reason.
 *
 * Seeded setup rows cover the two time-failed reasons, a host-reported failure
 * and a row that is not failed. One requeued row is claimed and acknowledged on
 * the public mutation surface to prove it converges.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;
const OLD_TIME = T0 - 60_000;

type ChatroomId = Id<'chatroom_rooms'>;
type SetupId = Id<'chatroom_ephemeralSetups'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
  parentId: ChatroomId;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  const parentId = await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name: `${label}-parent`,
      type: 'main',
    })
  );
  return { sessionId, userId, parentId };
}

interface SetupSeed {
  cleanupKind: 'delete' | 'archive';
  deleteState: 'requested' | 'claimed' | 'failed';
  deleteError?: string;
  deleteHostId?: string;
  remainingCleanupHostIds?: string[];
  deleteAttemptCount?: number;
  deleteLeaseExpiresAt?: number;
  deleteRequestedAt?: number;
}

let seedCount = 0;

async function seedSetup(
  session: Owner,
  fields: SetupSeed
): Promise<{ chatroomId: ChatroomId; setupId: SetupId }> {
  seedCount += 1;
  const label = `requeue-${seedCount}`;
  const chatroomId = await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: fields.cleanupKind === 'archive' ? 'completed' : 'active',
      ownerId: session.userId,
      name: label,
      type: 'ephemeral',
      parentChatroomId: session.parentId,
    })
  );
  const setupId = await t.run((ctx) =>
    ctx.db.insert('chatroom_ephemeralSetups', {
      chatroomId,
      parentChatroomId: session.parentId,
      userId: session.userId,
      idempotencyKey: label,
      sourceMachineId: 'machine-source',
      sourceWorkingDir: '/Users/proof/repo',
      createdAt: OLD_TIME,
      updatedAt: OLD_TIME,
      ...fields,
    })
  );
  return { chatroomId, setupId };
}

async function setupById(setupId: SetupId) {
  return await t.run((ctx) => ctx.db.get('chatroom_ephemeralSetups', setupId));
}

async function runMigration(): Promise<void> {
  await t.mutation(internal.migrations.requeueTimeFailedEphemeralCleanups, {
    cursor: null,
    batchSize: 100,
    reset: true,
  });
}

describe('migration: requeueTimeFailedEphemeralCleanups', () => {
  test('requeues host-offline and host-lost rows and keeps their host queue', async () => {
    const session = await owner('requeue-time');
    const offline = await seedSetup(session, {
      cleanupKind: 'archive',
      deleteState: 'failed',
      deleteError: 'host-offline',
      deleteHostId: 'host-a',
      remainingCleanupHostIds: ['host-b'],
      deleteAttemptCount: 2,
      deleteLeaseExpiresAt: OLD_TIME + 5_000,
      deleteRequestedAt: OLD_TIME,
    });
    const lost = await seedSetup(session, {
      cleanupKind: 'delete',
      deleteState: 'failed',
      deleteError: 'host-lost',
      deleteHostId: 'host-a',
      deleteAttemptCount: 3,
      deleteRequestedAt: OLD_TIME,
    });

    await runMigration();

    const offlineAfter = await setupById(offline.setupId);
    expect(offlineAfter).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      deleteHostId: 'host-a',
      remainingCleanupHostIds: ['host-b'],
      deleteAttemptCount: 0,
      deleteRequestedAt: T0,
      updatedAt: T0,
    });
    expect(offlineAfter?.deleteError).toBeUndefined();
    expect(offlineAfter?.deleteLeaseExpiresAt).toBeUndefined();

    const lostAfter = await setupById(lost.setupId);
    expect(lostAfter).toMatchObject({
      cleanupKind: 'delete',
      deleteState: 'requested',
      deleteHostId: 'host-a',
      deleteAttemptCount: 0,
      deleteRequestedAt: T0,
      updatedAt: T0,
    });
    expect(lostAfter?.deleteError).toBeUndefined();

    // A second pass changes nothing, even after the clock moves on.
    vi.setSystemTime(T0 + 1_000);
    await runMigration();
    expect(await setupById(offline.setupId)).toEqual(offlineAfter);
    expect(await setupById(lost.setupId)).toEqual(lostAfter);
  });

  test('keeps a host-reported failure, a claimed row and a requested row unchanged', async () => {
    const session = await owner('requeue-host-reason');
    const hostFailed = await seedSetup(session, {
      cleanupKind: 'delete',
      deleteState: 'failed',
      deleteError: 'The container is still running.',
      deleteHostId: 'host-a',
      deleteAttemptCount: 2,
      deleteRequestedAt: OLD_TIME,
    });
    const claimed = await seedSetup(session, {
      cleanupKind: 'delete',
      deleteState: 'claimed',
      deleteHostId: 'host-a',
      deleteAttemptCount: 1,
      deleteLeaseExpiresAt: OLD_TIME + 5_000,
      deleteRequestedAt: OLD_TIME,
    });
    const requested = await seedSetup(session, {
      cleanupKind: 'archive',
      deleteState: 'requested',
      deleteHostId: 'host-a',
      deleteAttemptCount: 1,
      deleteRequestedAt: OLD_TIME,
    });

    await runMigration();

    expect(await setupById(hostFailed.setupId)).toMatchObject({
      deleteState: 'failed',
      deleteError: 'The container is still running.',
      deleteAttemptCount: 2,
      deleteRequestedAt: OLD_TIME,
      updatedAt: OLD_TIME,
    });
    expect(await setupById(claimed.setupId)).toMatchObject({
      deleteState: 'claimed',
      deleteAttemptCount: 1,
      deleteLeaseExpiresAt: OLD_TIME + 5_000,
      deleteRequestedAt: OLD_TIME,
      updatedAt: OLD_TIME,
    });
    expect(await setupById(requested.setupId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      deleteAttemptCount: 1,
      deleteRequestedAt: OLD_TIME,
      updatedAt: OLD_TIME,
    });
  });

  test('a requeued row is claimed by its host and the acknowledgement converges it', async () => {
    const session = await owner('requeue-converge');
    const setup = await seedSetup(session, {
      cleanupKind: 'delete',
      deleteState: 'failed',
      deleteError: 'host-offline',
      deleteHostId: 'host-a',
      deleteAttemptCount: 3,
      deleteRequestedAt: OLD_TIME,
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: setup.chatroomId,
        machineId: 'machine-source',
        workingDir: '/Users/proof/copy',
        hostname: 'proof-host',
        registeredAt: OLD_TIME,
        registeredBy: 'host',
      })
    );

    await runMigration();

    const claimed = await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: 'host-a',
    });
    expect(claimed).toEqual({ chatroomId: setup.chatroomId, attemptCount: 1 });

    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: setup.chatroomId,
        hostId: 'host-a',
      })
    ).resolves.toEqual({ deleted: true });

    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', setup.chatroomId))).toBeNull();
    expect(await setupById(setup.setupId)).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_workspaces')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', setup.chatroomId))
          .collect()
      )
    ).toEqual([]);
  });
});
