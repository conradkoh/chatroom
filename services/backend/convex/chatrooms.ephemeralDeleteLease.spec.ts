/**
 * Ephemeral delete lease — convergence after a late acknowledgement.
 *
 * A reachable host whose copied-folder removal outlives the delete lease or
 * the queue deadline must still converge: the cleanup finishes and the setup
 * row is gone. Only the recorded host may acknowledge.
 *
 * This spec drives the real state machine through the public mutation surface
 * only: `chatrooms.complete`, `ephemeralDeletes.claimNext`,
 * `internal.ephemeralStarts.sweep`, `chatrooms.writeEphemeralDeleteAcknowledged`.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  EPHEMERAL_DELETE_DEADLINE_MS,
  EPHEMERAL_DELETE_LEASE_MS,
} from '../src/domain/entities/chatroom';
import {
  EPHEMERAL_START_RUN_DEADLINE_MS,
  EPHEMERAL_START_STEPS,
} from '../src/domain/entities/ephemeral-start';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;
const HOST = 'host-lease';

type ChatroomId = Id<'chatroom_rooms'>;
type RequestId = Id<'chatroom_ephemeralStartRequests'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

function at(offsetMs: number): void {
  vi.setSystemTime(T0 + offsetMs);
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

/** Seed a main parent with one workspace and a fresh fleet host. */
async function seedParent(session: Owner, label: string): Promise<ChatroomId> {
  const machineId = `machine-${label}`;
  const parentId = await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: session.userId,
      name: label,
      type: 'main',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId,
      userId: session.userId,
      hostname: 'proof-host',
      os: 'darwin',
      registeredAt: T0,
    })
  );
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId: parentId,
      machineId,
      workingDir: '/Users/proof/repo',
      hostname: 'proof-host',
      registeredAt: T0,
      registeredBy: 'user',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId: parentId,
      workspaceId,
      updatedAt: T0,
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_fleetHosts', {
      userId: session.userId,
      fleetHostId: HOST,
      hostName: HOST,
      servedMachineId: machineId,
      lastSeenAt: T0,
      createdAt: T0,
    })
  );
  return parentId;
}

/** A ready child whose copied workspace is recorded on the host. */
async function readyChild(
  session: Owner,
  parentId: ChatroomId,
  label: string
): Promise<{ chatroomId: ChatroomId; startRequestId: RequestId }> {
  const machineId = `machine-${label}`;
  const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: session.sessionId,
    parentChatroomId: parentId,
    idempotencyKey: `key-${label}`,
  });
  const claimed = await t.mutation(api.ephemeralStarts.claimNext, {
    sessionId: session.sessionId,
    hostId: HOST,
    hostName: `${HOST}-name`,
    servedMachineId: machineId,
  });
  expect(claimed).not.toBeNull();
  await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
    sessionId: session.sessionId,
    chatroomId: child.chatroomId,
    workingDir: `/Volumes/proof/${label}`,
  });
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      step,
      state: 'succeeded',
    });
  }
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId: claimed!.requestId,
    status: 'ready',
  });
  return { chatroomId: child.chatroomId, startRequestId: claimed!.requestId };
}

async function setupFor(chatroomId: ChatroomId) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function workspacesFor(chatroomId: ChatroomId) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function sweep(): Promise<void> {
  await t.mutation(internal.ephemeralStarts.sweep, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

describe('ephemeral delete lease', () => {
  test('a host that finishes the removal after the lease expiry still converges', async () => {
    const session = await owner('lease-slow-host');
    const parentId = await seedParent(session, 'lease-slow-host');
    const child = await readyChild(session, parentId, 'lease-slow-host');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    // The host claims the delete at T0 and starts removing the copied folder.
    const claimed = await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: HOST,
    });
    expect(claimed).toMatchObject({ chatroomId: child.chatroomId, attemptCount: 1 });

    // Another host cannot acknowledge the claimed cleanup.
    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: 'host-other',
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });

    // The removal outlives the lease. The sweep requeues the expired claim.
    const leaseExpiry = EPHEMERAL_DELETE_LEASE_MS + 1;
    at(leaseExpiry);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({ deleteState: 'requested' });

    // The host is still working when the queue deadline passes.
    const failedAt = leaseExpiry + EPHEMERAL_DELETE_DEADLINE_MS + 1;
    at(failedAt);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'failed',
      deleteError: 'host-offline',
    });

    // Another host cannot acknowledge the failed cleanup.
    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: 'host-other',
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });

    // The recorded host is reachable and finishes: it removes the folder and acknowledges.
    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: HOST,
      })
    ).resolves.toEqual({ deleted: true });
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toMatchObject({
      status: 'completed',
    });
    expect(await workspacesFor(child.chatroomId)).toEqual([]);
  });

  test('a delete queued for a full start run stays claimable and converges', async () => {
    const session = await owner('lease-queued');
    const parentId = await seedParent(session, 'lease-queued');
    const child = await readyChild(session, parentId, 'lease-queued');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    // One start run can hold the poller for the full start run deadline.
    at(EPHEMERAL_START_RUN_DEADLINE_MS);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({ deleteState: 'requested' });

    // Another host cannot acknowledge the requested cleanup.
    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: 'host-other',
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });

    const claimed = await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: HOST,
    });
    expect(claimed).toMatchObject({ chatroomId: child.chatroomId, attemptCount: 1 });

    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: HOST,
      })
    ).resolves.toEqual({ deleted: true });
    expect(await setupFor(child.chatroomId)).toBeNull();
  });

  test('a late acknowledgement hands off to the next host and clears the failed state', async () => {
    const session = await owner('lease-handoff');
    const parentId = await seedParent(session, 'lease-handoff');
    const child = await readyChild(session, parentId, 'lease-handoff');

    // Record a second host due cleanup so the acknowledgement has a next host.
    const setup = await setupFor(child.chatroomId);
    expect(setup).not.toBeNull();
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', setup!._id, {
        staleCopyHostIds: ['host-next'],
      })
    );

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'requested',
      deleteHostId: HOST,
      remainingCleanupHostIds: ['host-next'],
    });

    await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: HOST,
    });
    at(EPHEMERAL_DELETE_LEASE_MS + 1);
    await sweep();
    const failedAt = EPHEMERAL_DELETE_LEASE_MS + 1 + EPHEMERAL_DELETE_DEADLINE_MS + 1;
    at(failedAt);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'failed',
      deleteError: 'host-offline',
      deleteHostId: HOST,
      remainingCleanupHostIds: ['host-next'],
    });

    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: HOST,
      })
    ).resolves.toEqual({ deleted: true });

    const handedOff = await setupFor(child.chatroomId);
    expect(handedOff).toMatchObject({
      deleteState: 'requested',
      deleteHostId: 'host-next',
      deleteAttemptCount: 0,
      deleteRequestedAt: T0 + failedAt,
    });
    expect(handedOff?.deleteError).toBeUndefined();
    expect(handedOff?.deleteLeaseExpiresAt).toBeUndefined();
  });
});
