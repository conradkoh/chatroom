/**
 * Ephemeral child archive — the backend contract.
 *
 * Archive stops the child's work, cancels a live start, keeps the room archived
 * and retires the machine through the existing host-pulled delete queue. A late
 * start result cannot revive the child, a failed cleanup keeps one retry path,
 * and the child view keeps reporting archived and unread state.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { EPHEMERAL_START_STEPS } from '../src/domain/entities/ephemeral-start';
import {
  createCliSessionFor,
  createTestSession,
  mintCredential,
} from '../tests/helpers/machine-credentials';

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

async function allStepsSucceeded(session: Owner, requestId: RequestId): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
}

async function seedChildMachine(session: Owner, machineId: string): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId,
      userId: session.userId,
      hostname: 'child-host',
      os: 'linux',
      registeredAt: T0,
      type: 'ephemeral',
      fleetImage: 'chatroom-ephemeral:proof',
      fleetCreatedAt: T0,
    })
  );
}

/** A recorded host credential for one ephemeral machine. */
async function seedCredential(session: Owner, label: string, machineId: string): Promise<void> {
  const { cliSessionId } = await createCliSessionFor(session.userId, label);
  await mintCredential(cliSessionId, machineId);
}

/**
 * A ready child with a copied workspace on the source machine and one pending
 * command run, so archive has real agents and command work to stop.
 */
async function readyChild(
  session: Owner,
  seed: { parentId: ChatroomId; hostId: string; machineId: string },
  key: string,
  childMachineId: string
): Promise<{ chatroomId: ChatroomId; startRequestId: RequestId; workingDir: string }> {
  const child = await createChild(session, seed.parentId, key);
  const requestId = await claimStart(session, seed.hostId, seed.machineId);
  expect(requestId).toBe(child.startRequestId);
  await allStepsSucceeded(session, requestId);
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId,
    status: 'ready',
    machineId: childMachineId,
  });
  const workingDir = `/Volumes/proof/${key}`;
  await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
    sessionId: session.sessionId,
    chatroomId: child.chatroomId,
    machineId: childMachineId,
    workingDir,
  });
  await seedChildMachine(session, childMachineId);
  await t.run((ctx) =>
    ctx.db.insert('chatroom_commandRunsV2', {
      machineId: seed.machineId,
      workingDir,
      commandName: 'build',
      script: 'pnpm build',
      status: 'pending',
      startedAt: T0,
      requestedBy: session.userId,
    })
  );
  return { ...child, workingDir };
}

async function setupFor(chatroomId: ChatroomId) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function roomFor(chatroomId: ChatroomId) {
  return await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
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

async function acknowledge(session: Owner, chatroomId: ChatroomId, hostId: string) {
  return await t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
    sessionId: session.sessionId,
    chatroomId,
    hostId,
  });
}

async function sweep(): Promise<void> {
  await t.mutation(internal.ephemeralStarts.sweep, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

async function workspaceRows(chatroomId: ChatroomId) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function stopCommands(machineId: string) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', machineId).eq('status', 'pending')
      )
      .collect()
  );
  return rows.filter((row) => row.command.type === 'agent.stop');
}

// ─── Archive a ready child ───────────────────────────────────────────────────

describe('archive a ready child', () => {
  test('stops the work, archives the room and queues the machine cleanup', async () => {
    const session = await owner('archive-ready');
    const seed = await seedParent(session, 'archive-ready');
    const child = await readyChild(session, seed, 'key-ready', 'machine-child-ready');
    const [workspace] = await workspaceRows(child.chatroomId);

    const result = await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(result).toEqual({ success: true, disabledPromptCount: 0 });

    // One stop command for the child's own workspace, not a room-wide barrier.
    const stops = await stopCommands(seed.machineId);
    expect(stops).toHaveLength(1);
    expect(stops[0]?.command).toMatchObject({
      type: 'agent.stop',
      chatroomId: child.chatroomId,
      workspaceId: workspace?._id,
      workingDir: child.workingDir,
    });
    const runs = await t.run((ctx) =>
      ctx.db
        .query('chatroom_commandRunsV2')
        .withIndex('by_machine_workingDir', (q) =>
          q.eq('machineId', seed.machineId).eq('workingDir', child.workingDir)
        )
        .collect()
    );
    expect(runs.map((run) => run.status)).toEqual(['stopped']);

    // The room is archived at once and keeps its row.
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      deleteRequestedAt: T0,
      deleteHostId: seed.hostId,
      deleteAttemptCount: 0,
    });
    expect((await setupFor(child.chatroomId))?.deleteError).toBeUndefined();

    const [view] = await childView(session, seed.parentId);
    expect(view).toMatchObject({ archived: true, cleanupState: 'pending', hasUnread: false });
    expect(view?.chatroomId).toBe(child.chatroomId);
  });

  test('a repeated archive queues nothing new and changes no attempt count', async () => {
    const session = await owner('archive-repeat');
    const seed = await seedParent(session, 'archive-repeat');
    const child = await readyChild(session, seed, 'key-repeat', 'machine-child-repeat');

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await claimDelete(session, seed.hostId)).toMatchObject({ attemptCount: 1 });
    const claimed = await setupFor(child.chatroomId);
    expect(claimed).toMatchObject({ deleteState: 'claimed', deleteAttemptCount: 1 });

    await expect(
      t.mutation(api.chatrooms.archive, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0 });

    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'claimed',
      deleteAttemptCount: 1,
      deleteHostId: seed.hostId,
    });
    expect(await stopCommands(seed.machineId)).toHaveLength(1);
  });

  test('the acknowledgement removes machine facts and keeps the archived room', async () => {
    const session = await owner('archive-ack');
    const seed = await seedParent(session, 'archive-ack');
    const child = await readyChild(session, seed, 'key-ack', 'machine-child-ack');
    await seedCredential(session, 'archive-ack', 'machine-child-ack');
    const messageId = await t.run((ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId: child.chatroomId,
        senderRole: 'builder',
        content: 'The build passed.',
        type: 'message',
      })
    );
    await t.mutation(api.chatrooms.markAsUnread, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await claimDelete(session, seed.hostId)).not.toBeNull();
    await expect(acknowledge(session, child.chatroomId, seed.hostId)).resolves.toEqual({
      deleted: true,
    });

    // The room, its message and its read state survive; the facts do not.
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await t.run((ctx) => ctx.db.get('chatroom_messages', messageId))).not.toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_unreadStatus')
          .withIndex('by_userId_chatroomId', (q) =>
            q.eq('userId', session.userId).eq('chatroomId', child.chatroomId)
          )
          .first()
      )
    ).toMatchObject({ hasUnread: true });
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(await workspaceRows(child.chatroomId)).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-ack'))
          .first()
      )
    ).toBeNull();
    const credentials = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCredentials')
        .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-ack'))
        .collect()
    );
    // The delete revokes the credential in the same transaction; the purge may
    // remove the row, so no active credential may remain either way.
    expect(credentials.filter((row) => row.revokedAt === undefined)).toEqual([]);

    const [view] = await childView(session, seed.parentId);
    expect(view).toMatchObject({ archived: true, hasUnread: true });
    expect(view?.cleanupState).toBeUndefined();
  });

  test('a repeat archive after the finished cleanup is still a success', async () => {
    const session = await owner('archive-repeat-finished');
    const seed = await seedParent(session, 'archive-repeat-finished');
    const child = await readyChild(
      session,
      seed,
      'key-repeat-finished',
      'machine-child-repeat-finished'
    );

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await claimDelete(session, seed.hostId)).not.toBeNull();
    await acknowledge(session, child.chatroomId, seed.hostId);
    // The finished cleanup removes the setup row and keeps the archived room.
    expect(await setupFor(child.chatroomId)).toBeNull();

    await expect(
      t.mutation(api.chatrooms.archive, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0 });

    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(await stopCommands(seed.machineId)).toHaveLength(1);
  });
});

// ─── Archive a failed child ─────────────────────────────────────────────────

describe('archive a failed child', () => {
  test('archives a failed setup, keeps its failure and queues the host cleanup', async () => {
    const session = await owner('archive-failed');
    const seed = await seedParent(session, 'archive-failed');
    const child = await createChild(session, seed.parentId, 'key-failed');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId,
      status: 'failed',
      errorCategory: 'docker-unavailable',
      failedStep: 'prepare-image',
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      phase: 'failed',
      archived: false,
    });

    await expect(
      t.mutation(api.chatrooms.archive, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0 });

    // The archived room keeps the failure for history; the host is queued.
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toMatchObject({ status: 'failed', errorCategory: 'docker-unavailable' });
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      deleteHostId: seed.hostId,
    });

    expect(await claimDelete(session, seed.hostId)).not.toBeNull();
    await acknowledge(session, child.chatroomId, seed.hostId);

    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toBeNull();
    const [failedView] = await childView(session, seed.parentId);
    expect(failedView?.archived).toBe(true);
    expect(failedView?.cleanupState).toBeUndefined();
  });
});

// ─── Archive guards ─────────────────────────────────────────────────────────

describe('archive guards', () => {
  test('a delete in progress blocks the archive and leaves the delete queued', async () => {
    const session = await owner('archive-during-delete');
    const seed = await seedParent(session, 'archive-during-delete');
    const child = await readyChild(
      session,
      seed,
      'key-during-delete',
      'machine-child-during-delete'
    );

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });

    await expect(
      t.mutation(api.chatrooms.archive, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });

    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'delete',
      deleteState: 'requested',
    });
    expect((await roomFor(child.chatroomId))?.status).toBe('active');
    // The refusal comes before the stop step, so no agent stop is queued.
    expect(await stopCommands(seed.machineId)).toEqual([]);
  });
});

// ─── Cleanup pending, failure and retry ─────────────────────────────────────

describe('archive cleanup recovery', () => {
  test('a host that never claims leaves it pending, then the sweep fails it', async () => {
    const session = await owner('archive-offline');
    const seed = await seedParent(session, 'archive-offline');
    const child = await readyChild(session, seed, 'key-offline', 'machine-child-offline');

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      archived: true,
      cleanupState: 'pending',
    });

    at(5 * 60_000 + 1);
    await sweep();

    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'failed',
      deleteError: 'host-offline',
      cleanupKind: 'archive',
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      archived: true,
      cleanupState: 'failed',
      deleteError: 'host-offline',
    });
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
  });

  test('three lost claims fail the archive cleanup with host-lost', async () => {
    const session = await owner('archive-lost');
    const seed = await seedParent(session, 'archive-lost');
    const child = await readyChild(session, seed, 'key-lost', 'machine-child-lost');

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    await claimDelete(session, seed.hostId);
    at(121_000);
    await sweep();
    expect(await setupFor(child.chatroomId)).toMatchObject({ deleteState: 'requested' });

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

    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'failed',
      deleteError: 'host-lost',
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      archived: true,
      cleanupState: 'failed',
      deleteError: 'host-lost',
    });
  });

  test('a retry requeues the cleanup and a later acknowledgement keeps the room', async () => {
    const session = await owner('archive-retry');
    const seed = await seedParent(session, 'archive-retry');
    const child = await readyChild(session, seed, 'key-retry', 'machine-child-retry');

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    at(5 * 60_000 + 1);
    await sweep();
    expect((await setupFor(child.chatroomId))?.deleteState).toBe('failed');

    await expect(
      t.mutation(api.chatrooms.retryEphemeralArchiveCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      deleteAttemptCount: 0,
    });
    expect((await setupFor(child.chatroomId))?.deleteHostId).toBe(seed.hostId);
    expect((await setupFor(child.chatroomId))?.deleteError).toBeUndefined();

    await expect(claimDelete(session, 'other-host')).resolves.toBeNull();
    expect(await claimDelete(session, seed.hostId)).toMatchObject({ attemptCount: 1 });
    await acknowledge(session, child.chatroomId, seed.hostId);

    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toBeNull();
    const [retriedView] = await childView(session, seed.parentId);
    expect(retriedView?.archived).toBe(true);
    expect(retriedView?.cleanupState).toBeUndefined();

    // Nothing is left to retry once the facts are gone.
    await expect(
      t.mutation(api.chatrooms.retryEphemeralArchiveCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
  });

  test('a retry refuses a room that is not archived', async () => {
    const session = await owner('archive-retry-active');
    const seed = await seedParent(session, 'archive-retry-active');
    const child = await readyChild(session, seed, 'key-active', 'machine-child-active');

    await expect(
      t.mutation(api.chatrooms.retryEphemeralArchiveCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    expect((await roomFor(child.chatroomId))?.status).toBe('active');
  });

  test('a retry refuses an active child whose delete is queued or claimed', async () => {
    const session = await owner('archive-retry-deleting');
    const seed = await seedParent(session, 'archive-retry-deleting');
    const child = await readyChild(session, seed, 'key-deleting', 'machine-child-deleting');

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'delete',
      deleteState: 'requested',
      deleteAttemptCount: 0,
    });

    // An active room has no archive to retry, even while its delete is queued.
    await expect(
      t.mutation(api.chatrooms.retryEphemeralArchiveCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({
      data: {
        code: 'CONFLICT',
        message: 'This chatroom is not archived; retry the delete instead',
      },
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'delete',
      deleteState: 'requested',
      deleteAttemptCount: 0,
    });

    expect(await claimDelete(session, seed.hostId)).toMatchObject({ attemptCount: 1 });
    await expect(
      t.mutation(api.chatrooms.retryEphemeralArchiveCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({
      data: {
        code: 'CONFLICT',
        message: 'This chatroom is not archived; retry the delete instead',
      },
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'delete',
      deleteState: 'claimed',
      deleteAttemptCount: 1,
    });
    expect((await roomFor(child.chatroomId))?.status).toBe('active');
  });
});

// ─── Cancellation and late writes ───────────────────────────────────────────

describe('archive during setup', () => {
  test('cancels a live start and revokes the recorded credential', async () => {
    const session = await owner('archive-starting');
    const seed = await seedParent(session, 'archive-starting');
    const child = await createChild(session, seed.parentId, 'key-starting');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId,
      step: 'prepare-image',
      state: 'running',
      machineId: 'machine-child-starting',
    });
    await seedCredential(session, 'archive-starting', 'machine-child-starting');

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    const request = await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId));
    expect(request).toMatchObject({ status: 'cancelled' });
    expect(request?.currentStep).toBeUndefined();
    expect(request?.leaseExpiresAt).toBeUndefined();
    expect(request?.runDeadline).toBeUndefined();
    expect(request?.expiresAt).toBe(T0 + 7 * 24 * 60 * 60_000);
    const credential = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCredentials')
        .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-starting'))
        .first()
    );
    expect(credential?.revokedReason).toBe('machine-deleted');
    expect((await setupFor(child.chatroomId))?.machineId).toBe('machine-child-starting');
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect((await childView(session, seed.parentId))[0]).toMatchObject({ archived: true });
  });

  test('a late machine report stays cancelled and lets its host remove the container', async () => {
    const session = await owner('archive-late');
    const seed = await seedParent(session, 'archive-late');
    const child = await createChild(session, seed.parentId, 'key-late');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: session.sessionId,
        requestId,
        step: 'prepare-image',
        state: 'succeeded',
        machineId: 'machine-child-late',
      })
    ).resolves.toEqual({ ok: true, ignored: true });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      machineId: 'machine-child-late',
    });
    await seedChildMachine(session, 'machine-child-late');
    await seedCredential(session, 'archive-late', 'machine-child-late');
    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: session.sessionId,
        requestId,
        status: 'ready',
        machineId: 'machine-child-late',
      })
    ).resolves.toEqual({ ok: true, ignored: true });
    await expect(
      t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        machineId: 'machine-child-late',
        workingDir: '/Volumes/proof/late-copy',
      })
    ).resolves.toMatchObject({ ignored: true });

    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toMatchObject({ status: 'cancelled' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      machineId: 'machine-child-late',
    });
    expect(await workspaceRows(child.chatroomId)).toEqual([]);
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');

    await expect(claimDelete(session, seed.hostId)).resolves.toMatchObject({
      chatroomId: child.chatroomId,
      machineId: 'machine-child-late',
    });
    await acknowledge(session, child.chatroomId, seed.hostId);
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-late'))
          .first()
      )
    ).toBeNull();
    const credentials = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCredentials')
        .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-late'))
        .collect()
    );
    expect(credentials.filter((row) => row.revokedAt === undefined)).toEqual([]);
  });

  test('a late completion supplies the first machine id for cleanup and keeps history', async () => {
    const session = await owner('archive-late-complete');
    const seed = await seedParent(session, 'archive-late-complete');
    const child = await createChild(session, seed.parentId, 'key-late-complete');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    const messageId = await t.run((ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId: child.chatroomId,
        senderRole: 'builder',
        content: 'The child history stays.',
        type: 'message',
      })
    );

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    await seedChildMachine(session, 'machine-child-late-complete');
    await seedCredential(session, 'archive-late-complete', 'machine-child-late-complete');

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: session.sessionId,
        requestId,
        status: 'ready',
        machineId: 'machine-child-late-complete',
      })
    ).resolves.toEqual({ ok: true, ignored: true });

    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toMatchObject({ status: 'cancelled' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
      machineId: 'machine-child-late-complete',
    });
    const credential = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCredentials')
        .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-late-complete'))
        .first()
    );
    expect(credential?.revokedReason).toBe('machine-deleted');

    await expect(claimDelete(session, seed.hostId)).resolves.toMatchObject({
      chatroomId: child.chatroomId,
      machineId: 'machine-child-late-complete',
    });
    await acknowledge(session, child.chatroomId, seed.hostId);

    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-late-complete'))
          .first()
      )
    ).toBeNull();
    expect(await t.run((ctx) => ctx.db.get('chatroom_messages', messageId))).not.toBeNull();
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect((await childView(session, seed.parentId))[0]).toMatchObject({ archived: true });
    const credentials = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCredentials')
        .withIndex('by_machineId', (q) => q.eq('machineId', 'machine-child-late-complete'))
        .collect()
    );
    expect(credentials.filter((row) => row.revokedAt === undefined)).toEqual([]);
  });
});

// ─── No host work ───────────────────────────────────────────────────────────

describe('archive without host work', () => {
  test('a never-claimed child archives locally and removes its setup', async () => {
    const session = await owner('archive-local');
    const seed = await seedParent(session, 'archive-local');
    const child = await createChild(session, seed.parentId, 'key-local');

    await expect(
      t.mutation(api.chatrooms.archive, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0 });

    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toBeNull();
    const [localView] = await childView(session, seed.parentId);
    expect(localView?.archived).toBe(true);
    expect(localView?.cleanupState).toBeUndefined();

    // A repeated archive succeeds after the setup is gone, with no destructive work.
    await expect(
      t.mutation(api.chatrooms.archive, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0 });
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
  });
});

// ─── Child view read state ──────────────────────────────────────────────────

describe('listEphemeralChildren read state', () => {
  test('reports archived and unread through the child view', async () => {
    const session = await owner('archive-unread');
    const seed = await seedParent(session, 'archive-unread');
    const child = await readyChild(session, seed, 'key-unread', 'machine-child-unread');

    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      archived: false,
      hasUnread: false,
    });

    await t.mutation(api.chatrooms.markAsUnread, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await childView(session, seed.parentId))[0]?.hasUnread).toBe(true);

    await t.mutation(api.chatrooms.markAsRead, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await childView(session, seed.parentId))[0]?.hasUnread).toBe(false);

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await childView(session, seed.parentId))[0]?.archived).toBe(true);
  });
});

// ─── Main and parent archive ────────────────────────────────────────────────

describe('archive outside the child', () => {
  test('archiving a main chatroom does not touch its child or the child setup', async () => {
    const session = await owner('archive-parent');
    const seed = await seedParent(session, 'archive-parent');
    const child = await readyChild(session, seed, 'key-parent', 'machine-child-parent');
    const before = await setupFor(child.chatroomId);

    await t.mutation(api.chatrooms.archive, {
      sessionId: session.sessionId,
      chatroomId: seed.parentId,
    });

    expect((await roomFor(seed.parentId))?.status).toBe('completed');
    expect((await roomFor(child.chatroomId))?.status).toBe('active');
    expect((await childView(session, seed.parentId))[0]).toMatchObject({ archived: false });
    expect(await setupFor(child.chatroomId)).toEqual(before);
    expect(await stopCommands(seed.machineId)).toEqual([]);
  });
});
