/**
 * Ephemeral chatroom delete — the host-pulled state machine (slice 5).
 *
 * The chatroom row must survive until a host removes the container and the temp
 * folder. Only the acknowledgement deletes the chatroom, setup and workspace
 * rows. A failure is retryable, a lost lease requeues, and an unclaimed delete
 * fails after the queue window.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { EPHEMERAL_START_STEPS } from '../src/domain/entities/ephemeral-start';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;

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

/** A main parent with one workspace, a fresh bound host and Docker available. */
async function seedParent(
  session: Owner,
  label: string
): Promise<{ parentId: ChatroomId; hostId: string; machineId: string }> {
  const hostId = `host-${label}`;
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
      fleetHostId: hostId,
      hostName: hostId,
      servedMachineId: machineId,
      lastSeenAt: T0,
      createdAt: T0,
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machineCapabilities', {
      machineId,
      dockerAvailable: true,
      dockerCheckedAt: T0,
      updatedAt: T0,
    })
  );
  return { parentId, hostId, machineId };
}

async function createChild(
  session: Owner,
  parentId: ChatroomId,
  key: string
): Promise<{ chatroomId: ChatroomId; startRequestId: RequestId }> {
  return await t.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: session.sessionId,
    parentChatroomId: parentId,
    idempotencyKey: key,
  });
}

async function claimStart(session: Owner, hostId: string, machineId: string): Promise<RequestId> {
  const claimed = await t.mutation(api.ephemeralStarts.claimNext, {
    sessionId: session.sessionId,
    hostId,
    hostName: `${hostId}-name`,
    servedMachineId: machineId,
  });
  expect(claimed).not.toBeNull();
  return claimed!.requestId;
}

async function completeReady(
  session: Owner,
  requestId: RequestId,
  machineId: string
): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId,
    status: 'ready',
    machineId,
  });
}

/** A ready child with a machine row and one workspace row the delete must remove. */
async function readyChild(
  session: Owner,
  seed: { parentId: ChatroomId; hostId: string; machineId: string },
  key: string,
  childMachineId: string
): Promise<{ chatroomId: ChatroomId; startRequestId: RequestId }> {
  const child = await createChild(session, seed.parentId, key);
  const requestId = await claimStart(session, seed.hostId, seed.machineId);
  expect(requestId).toBe(child.startRequestId);
  await completeReady(session, requestId, childMachineId);
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId: childMachineId,
      userId: session.userId,
      hostname: 'child-host',
      os: 'linux',
      registeredAt: T0,
      type: 'ephemeral',
      fleetImage: 'chatroom-ephemeral:proof',
      fleetCreatedAt: T0,
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId: child.chatroomId,
      machineId: childMachineId,
      workingDir: '/workspace',
      hostname: 'child-host',
      registeredAt: T0,
      registeredBy: 'user',
    })
  );
  return child;
}

async function setupFor(chatroomId: ChatroomId) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function childView(session: Owner, parentId: ChatroomId) {
  return await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId: session.sessionId,
    parentChatroomId: parentId,
  });
}

async function claimDelete(session: Owner, hostId: string) {
  return await t.mutation(api.ephemeralDeletes.claimNext, {
    sessionId: session.sessionId,
    hostId,
  });
}

async function sweep(): Promise<void> {
  await t.mutation(internal.ephemeralStarts.sweep, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

// ─── No host work ────────────────────────────────────────────────────────────

describe('delete without host work', () => {
  test('a never-claimed setup deletes immediately and leaves no row', async () => {
    const session = await owner('delete-immediate');
    const seed = await seedParent(session, 'delete-immediate');
    const child = await createChild(session, seed.parentId, 'key-immediate');

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'deleted' });

    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toBeNull();
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_workspaces')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', child.chatroomId))
          .collect()
      )
    ).toEqual([]);
    expect(await childView(session, seed.parentId)).toEqual([]);
  });
});

// ─── Pending, claim and acknowledge ──────────────────────────────────────────

describe('host-pulled delete', () => {
  test('a machine-backed child waits for the host and only the target host claims', async () => {
    const session = await owner('delete-pending');
    const seed = await seedParent(session, 'delete-pending');
    const child = await readyChild(session, seed, 'key-pending', 'machine-child-pending');

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });

    const requested = await setupFor(child.chatroomId);
    expect(requested).toMatchObject({
      deleteState: 'requested',
      deleteHostId: seed.hostId,
    });
    expect((await childView(session, seed.parentId))[0]?.phase).toBe('deleting');
    // The row survives until the host acknowledges.
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).not.toBeNull();

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });

    await expect(claimDelete(session, 'host-other')).resolves.toBeNull();
    const claimed = await claimDelete(session, seed.hostId);
    expect(claimed).toMatchObject({
      chatroomId: child.chatroomId,
      machineId: 'machine-child-pending',
      attemptCount: 1,
    });

    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: 'host-other',
      })
    ).rejects.toBeTruthy();

    await expect(
      t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        hostId: seed.hostId,
      })
    ).resolves.toEqual({ deleted: true });

    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toBeNull();
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_workspaces')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', child.chatroomId))
          .collect()
      )
    ).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-pending'))
          .first()
      )
    ).toBeNull();
    expect(await childView(session, seed.parentId)).toEqual([]);
  });

  test('a delete on an archived child is refused and leaves it archived', async () => {
    const session = await owner('delete-archived');
    const seed = await seedParent(session, 'delete-archived');
    const child = await readyChild(session, seed, 'key-archived', 'machine-child-archived');

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });

    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toMatchObject({
      status: 'completed',
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({ cleanupKind: 'archive' });
    expect((await childView(session, seed.parentId))[0]?.archived).toBe(true);
  });

  test('a late copy report after a requested delete is ignored', async () => {
    const session = await owner('delete-late-copy');
    const seed = await seedParent(session, 'delete-late-copy');
    const child = await readyChild(session, seed, 'key-late-copy', 'machine-child-late-copy');

    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    await expect(
      t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        machineId: 'machine-child-late-copy',
        workingDir: '/workspace/late',
      })
    ).resolves.toMatchObject({ ignored: true });

    const workspaces = await t.run((ctx) =>
      ctx.db
        .query('chatroom_workspaces')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', child.chatroomId))
        .collect()
    );
    expect(workspaces.map((workspace) => workspace.workingDir)).toEqual(['/workspace']);
    expect((await setupFor(child.chatroomId))?.copyCompletedAt).toBeUndefined();
  });

  test('a failed delete shows its reason and a user retry resets it', async () => {
    const session = await owner('delete-failed');
    const seed = await seedParent(session, 'delete-failed');
    const child = await readyChild(session, seed, 'key-failed', 'machine-child-failed');

    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    const claimed = await claimDelete(session, seed.hostId);
    expect(claimed).not.toBeNull();

    await t.mutation(api.chatrooms.writeEphemeralDeleteFailed, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      hostId: seed.hostId,
      reason: 'The container is still running.',
    });
    const failed = await childView(session, seed.parentId);
    expect(failed[0]).toMatchObject({
      phase: 'delete-failed',
      deleteError: 'The container is still running.',
    });

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });
    const retried = await setupFor(child.chatroomId);
    expect(retried?.deleteState).toBe('requested');
    expect(retried?.deleteHostId).toBe(seed.hostId);
    expect(retried?.deleteError).toBeUndefined();

    // The original host keeps ownership after retry; another host cannot claim it.
    await expect(claimDelete(session, 'host-other')).resolves.toBeNull();
    const reclaimed = await claimDelete(session, seed.hostId);
    expect(reclaimed).toMatchObject({ chatroomId: child.chatroomId, attemptCount: 1 });
    expect((await setupFor(child.chatroomId))?.deleteHostId).toBe(seed.hostId);
    await t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      hostId: seed.hostId,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toBeNull();
    expect(await setupFor(child.chatroomId)).toBeNull();
  });

  test('a lease expiry requeues the delete; a lost host at three attempts fails it', async () => {
    const session = await owner('delete-lease');
    const seed = await seedParent(session, 'delete-lease');
    const child = await readyChild(session, seed, 'key-lease', 'machine-child-lease');

    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    await claimDelete(session, seed.hostId);
    at(121_000);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({ deleteState: 'requested' });

    // Attempt two is lost, then attempt three fails with host-lost.
    await claimDelete(session, seed.hostId);
    at(242_000);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'requested',
      deleteAttemptCount: 2,
    });
    await claimDelete(session, seed.hostId);
    at(363_000);
    await sweep();
    const failed = await setupFor(child.chatroomId);
    expect(failed).toMatchObject({ deleteState: 'failed', deleteError: 'host-lost' });
  });

  test('a requested delete past the queue window fails with host-offline', async () => {
    const session = await owner('delete-offline');
    const seed = await seedParent(session, 'delete-offline');
    const child = await readyChild(session, seed, 'key-offline', 'machine-child-offline');

    await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    at(5 * 60_000 + 1);
    await sweep();
    const failed = await setupFor(child.chatroomId);
    expect(failed).toMatchObject({ deleteState: 'failed', deleteError: 'host-offline' });
    expect((await childView(session, seed.parentId))[0]?.phase).toBe('delete-failed');
  });

  test('a foreign user cannot delete or claim the child', async () => {
    const session = await owner('delete-owner');
    const other = await owner('delete-intruder');
    const seed = await seedParent(session, 'delete-owner');
    const child = await readyChild(session, seed, 'key-owner', 'machine-child-owner');

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: other.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toBeTruthy();
    await expect(claimDelete(other, seed.hostId)).resolves.toBeNull();
  });
});

// ─── Parent delete ───────────────────────────────────────────────────────────

describe('parent delete', () => {
  test('children keep their rows with missingParent and still delete', async () => {
    const session = await owner('delete-parent');
    const seed = await seedParent(session, 'delete-parent');
    const first = await createChild(session, seed.parentId, 'key-child-1');
    at(1);
    const second = await createChild(session, seed.parentId, 'key-child-2');

    await t.run((ctx) => ctx.db.delete('chatroom_rooms', seed.parentId));

    const children = await childView(session, seed.parentId);
    expect(children).toHaveLength(2);
    expect(children.every((child) => child.missingParent)).toBe(true);
    expect(children.map((child) => child.chatroomId)).toEqual([
      second.chatroomId,
      first.chatroomId,
    ]);

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: first.chatroomId,
      })
    ).resolves.toEqual({ status: 'deleted' });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', first.chatroomId))).toBeNull();
    expect((await childView(session, seed.parentId)).map((child) => child.chatroomId)).toEqual([
      second.chatroomId,
    ]);
  });
});
