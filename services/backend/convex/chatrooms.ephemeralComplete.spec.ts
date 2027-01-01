/**
 * Ephemeral child completion — the backend contract.
 *
 * Completion stops the child's work, cancels a live start, keeps the room completed
 * and retires the machine through the existing host-pulled delete queue. A late
 * start result cannot revive the child, a failed cleanup keeps one retry path,
 * and the child view keeps reporting completed and unread state.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { EPHEMERAL_DELETE_DEADLINE_MS } from '../src/domain/entities/chatroom';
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

/**
 * A ready child with a copied workspace on the source machine and one pending
 * command run, so completion has real agents and command work to stop.
 */
async function readyChild(
  session: Owner,
  seed: { parentId: ChatroomId; hostId: string; machineId: string },
  key: string
): Promise<{ chatroomId: ChatroomId; startRequestId: RequestId; workingDir: string }> {
  const child = await createChild(session, seed.parentId, key);
  const requestId = await claimStart(session, seed.hostId, seed.machineId);
  expect(requestId).toBe(child.startRequestId);
  const workingDir = `/Volumes/proof/${key}`;
  await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
    sessionId: session.sessionId,
    chatroomId: child.chatroomId,
    workingDir,
  });
  await allStepsSucceeded(session, requestId);
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId,
    status: 'ready',
  });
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

// ─── Complete a ready child ───────────────────────────────────────────────────

describe('complete a ready child', () => {
  test('stops the work, completes the room and queues the workspace cleanup', async () => {
    const session = await owner('complete-ready');
    const seed = await seedParent(session, 'complete-ready');
    const child = await readyChild(session, seed, 'key-ready');
    const [workspace] = await workspaceRows(child.chatroomId);

    const result = await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(result).toEqual({ success: true, disabledPromptCount: 0, cleanup: 'requested' });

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

    // The room is completed at once and keeps its row.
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
    expect(view).toMatchObject({ completed: true, cleanupState: 'pending', hasUnread: false });
    // The deprecated `archived` field carries the same value.
    expect(view?.archived).toBe(true);
    expect(view?.chatroomId).toBe(child.chatroomId);
  });

  test('a repeated complete queues nothing new and changes no attempt count', async () => {
    const session = await owner('complete-repeat');
    const seed = await seedParent(session, 'complete-repeat');
    const child = await readyChild(session, seed, 'key-repeat');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await claimDelete(session, seed.hostId)).toMatchObject({ attemptCount: 1 });
    const claimed = await setupFor(child.chatroomId);
    expect(claimed).toMatchObject({ deleteState: 'claimed', deleteAttemptCount: 1 });

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: null });

    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'claimed',
      deleteAttemptCount: 1,
      deleteHostId: seed.hostId,
    });
    expect(await stopCommands(seed.machineId)).toHaveLength(1);
  });

  test('the acknowledgement removes workspace facts and keeps the completed room', async () => {
    const session = await owner('complete-ack');
    const seed = await seedParent(session, 'complete-ack');
    const child = await readyChild(session, seed, 'key-ack');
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

    await t.mutation(api.chatrooms.complete, {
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

    const [view] = await childView(session, seed.parentId);
    expect(view).toMatchObject({ completed: true, hasUnread: true });
    expect(view?.cleanupState).toBeUndefined();
  });

  test('an ephemeralOnly complete returns the cleanup state and a repeat returns null', async () => {
    const session = await owner('complete-ephemeral-only');
    const seed = await seedParent(session, 'complete-ephemeral-only');
    const child = await readyChild(session, seed, 'key-ephemeral-only');

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        ephemeralOnly: true,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: 'requested' });
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await stopCommands(seed.machineId)).toHaveLength(1);

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        ephemeralOnly: true,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: null });
    expect(await stopCommands(seed.machineId)).toHaveLength(1);
  });

  test('a repeat complete after the finished cleanup is still a success', async () => {
    const session = await owner('complete-repeat-finished');
    const seed = await seedParent(session, 'complete-repeat-finished');
    const child = await readyChild(session, seed, 'key-repeat-finished');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await claimDelete(session, seed.hostId)).not.toBeNull();
    await acknowledge(session, child.chatroomId, seed.hostId);
    // The finished cleanup removes the setup row and keeps the completed room.
    expect(await setupFor(child.chatroomId)).toBeNull();

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: null });

    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(await stopCommands(seed.machineId)).toHaveLength(1);
  });
});

// ─── Complete a failed child ─────────────────────────────────────────────────

describe('complete a failed child', () => {
  test('completes a failed setup, keeps its failure and queues the host cleanup', async () => {
    const session = await owner('complete-failed');
    const seed = await seedParent(session, 'complete-failed');
    const child = await createChild(session, seed.parentId, 'key-failed');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId,
      status: 'failed',
      errorCategory: 'workspace-copy-failed',
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      phase: 'failed',
      completed: false,
    });

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: 'requested' });

    // The completed room keeps the failure for history; the host is queued.
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toMatchObject({ status: 'failed', errorCategory: 'workspace-copy-failed' });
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
    expect(failedView?.completed).toBe(true);
    expect(failedView?.cleanupState).toBeUndefined();
  });
});

// ─── Complete guards ─────────────────────────────────────────────────────────

describe('complete guards', () => {
  test('a delete in progress blocks the complete and leaves the delete queued', async () => {
    const session = await owner('complete-during-delete');
    const seed = await seedParent(session, 'complete-during-delete');
    const child = await readyChild(session, seed, 'key-during-delete');

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });

    await expect(
      t.mutation(api.chatrooms.complete, {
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

  test('a missing setup row still throws CONFLICT with its own message', async () => {
    const session = await owner('complete-no-setup');
    const seed = await seedParent(session, 'complete-no-setup');
    const childId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: session.userId,
        type: 'ephemeral',
        parentChatroomId: seed.parentId,
        name: 'No setup child',
      })
    );

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: childId,
      })
    ).rejects.toMatchObject({
      data: {
        code: 'CONFLICT',
        message: 'The ephemeral chatroom has no setup record',
      },
    });
  });
});

// ─── Cleanup pending, failure and retry ─────────────────────────────────────

describe('completion cleanup recovery', () => {
  test('a host that never claims leaves it pending, then the sweep fails it', async () => {
    const session = await owner('complete-offline');
    const seed = await seedParent(session, 'complete-offline');
    const child = await readyChild(session, seed, 'key-offline');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      completed: true,
      cleanupState: 'pending',
    });

    at(EPHEMERAL_DELETE_DEADLINE_MS + 1);
    await sweep();

    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'failed',
      deleteError: 'host-offline',
      cleanupKind: 'archive',
    });
    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      completed: true,
      cleanupState: 'failed',
      deleteError: 'host-offline',
    });
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
  });

  test('three lost claims fail the completion cleanup with host-lost', async () => {
    const session = await owner('complete-lost');
    const seed = await seedParent(session, 'complete-lost');
    const child = await readyChild(session, seed, 'key-lost');

    await t.mutation(api.chatrooms.complete, {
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
      completed: true,
      cleanupState: 'failed',
      deleteError: 'host-lost',
    });
  });

  test('a retry requeues the cleanup and a later acknowledgement keeps the room', async () => {
    const session = await owner('complete-retry');
    const seed = await seedParent(session, 'complete-retry');
    const child = await readyChild(session, seed, 'key-retry');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    at(EPHEMERAL_DELETE_DEADLINE_MS + 1);
    await sweep();
    expect((await setupFor(child.chatroomId))?.deleteState).toBe('failed');

    await expect(
      t.mutation(api.chatrooms.retryEphemeralCompletionCleanup, {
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
    expect(retriedView?.completed).toBe(true);
    expect(retriedView?.cleanupState).toBeUndefined();

    // Nothing is left to retry once the facts are gone.
    await expect(
      t.mutation(api.chatrooms.retryEphemeralCompletionCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
  });

  test('deprecated retryEphemeralArchiveCleanup alias still requeues the cleanup', async () => {
    const session = await owner('complete-retry-alias');
    const seed = await seedParent(session, 'complete-retry-alias');
    const child = await readyChild(session, seed, 'key-retry-alias');

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    at(EPHEMERAL_DELETE_DEADLINE_MS + 1);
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
  });

  test('a retry refuses a room that is not completed', async () => {
    const session = await owner('complete-retry-active');
    const seed = await seedParent(session, 'complete-retry-active');
    const child = await readyChild(session, seed, 'key-active');

    await expect(
      t.mutation(api.chatrooms.retryEphemeralCompletionCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });
    expect((await roomFor(child.chatroomId))?.status).toBe('active');
  });

  test('a retry refuses an active child whose delete is queued or claimed', async () => {
    const session = await owner('complete-retry-deleting');
    const seed = await seedParent(session, 'complete-retry-deleting');
    const child = await readyChild(session, seed, 'key-deleting');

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

    // An active room has no completion to retry, even while its delete is queued.
    await expect(
      t.mutation(api.chatrooms.retryEphemeralCompletionCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({
      data: {
        code: 'CONFLICT',
        message: 'This chatroom is not completed; retry the delete instead',
      },
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'delete',
      deleteState: 'requested',
      deleteAttemptCount: 0,
    });

    expect(await claimDelete(session, seed.hostId)).toMatchObject({ attemptCount: 1 });
    await expect(
      t.mutation(api.chatrooms.retryEphemeralCompletionCleanup, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({
      data: {
        code: 'CONFLICT',
        message: 'This chatroom is not completed; retry the delete instead',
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

describe('complete during setup', () => {
  test('cancels a live start and completes the room', async () => {
    const session = await owner('complete-starting');
    const seed = await seedParent(session, 'complete-starting');
    const child = await createChild(session, seed.parentId, 'key-starting');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId,
      step: 'copy-workspace',
      state: 'running',
    });

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    const request = await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId));
    expect(request).toMatchObject({ status: 'cancelled' });
    expect(request?.currentStep).toBeUndefined();
    expect(request?.leaseExpiresAt).toBeUndefined();
    expect(request?.runDeadline).toBeUndefined();
    expect(request?.expiresAt).toBe(T0 + 7 * 24 * 60 * 60_000);
    expect((await setupFor(child.chatroomId))?.machineId).toBeUndefined();
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect((await childView(session, seed.parentId))[0]).toMatchObject({ completed: true });
  });

  test('a late report stays cancelled and lets its host remove the copied folder', async () => {
    const session = await owner('complete-late');
    const seed = await seedParent(session, 'complete-late');
    const child = await createChild(session, seed.parentId, 'key-late');
    const requestId = await claimStart(session, seed.hostId, seed.machineId);
    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: session.sessionId,
        requestId,
        step: 'copy-workspace',
        state: 'succeeded',
      })
    ).resolves.toEqual({ ok: true, ignored: true });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
    });
    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: session.sessionId,
        requestId,
        status: 'ready',
      })
    ).resolves.toEqual({ ok: true, ignored: true });
    await expect(
      t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        workingDir: '/Volumes/proof/late-copy',
      })
    ).resolves.toMatchObject({ ignored: true });

    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toMatchObject({ status: 'cancelled' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
    });
    expect(await workspaceRows(child.chatroomId)).toEqual([]);
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');

    await expect(claimDelete(session, seed.hostId)).resolves.toMatchObject({
      chatroomId: child.chatroomId,
      attemptCount: 1,
    });
    await acknowledge(session, child.chatroomId, seed.hostId);
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', seed.machineId))
          .first()
      )
    ).not.toBeNull();
  });

  test('a late completion stays cancelled and keeps history', async () => {
    const session = await owner('complete-late-complete');
    const seed = await seedParent(session, 'complete-late-complete');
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

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: session.sessionId,
        requestId,
        status: 'ready',
      })
    ).resolves.toEqual({ ok: true, ignored: true });

    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toMatchObject({ status: 'cancelled' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      cleanupKind: 'archive',
      deleteState: 'requested',
    });

    await expect(claimDelete(session, seed.hostId)).resolves.toMatchObject({
      chatroomId: child.chatroomId,
      attemptCount: 1,
    });
    await acknowledge(session, child.chatroomId, seed.hostId);

    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(await t.run((ctx) => ctx.db.get('chatroom_messages', messageId))).not.toBeNull();
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect((await childView(session, seed.parentId))[0]).toMatchObject({ completed: true });
  });
});

// ─── No host work ───────────────────────────────────────────────────────────

describe('complete without host work', () => {
  test('a never-claimed child completes locally and removes its setup', async () => {
    const session = await owner('complete-local');
    const seed = await seedParent(session, 'complete-local');
    const child = await createChild(session, seed.parentId, 'key-local');

    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: 'finished' });

    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
    expect(await setupFor(child.chatroomId)).toBeNull();
    const [localView] = await childView(session, seed.parentId);
    expect(localView?.completed).toBe(true);
    expect(localView?.cleanupState).toBeUndefined();

    // A repeated complete succeeds after the setup is gone, with no destructive work.
    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ success: true, disabledPromptCount: 0, cleanup: null });
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect((await roomFor(child.chatroomId))?.status).toBe('completed');
  });
});

// ─── Child view read state ──────────────────────────────────────────────────

describe('listEphemeralChildren read state', () => {
  test('reports completed and unread through the child view', async () => {
    const session = await owner('complete-unread');
    const seed = await seedParent(session, 'complete-unread');
    const child = await readyChild(session, seed, 'key-unread');

    expect((await childView(session, seed.parentId))[0]).toMatchObject({
      completed: false,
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

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await childView(session, seed.parentId))[0]?.completed).toBe(true);
  });
});

// ─── Main and parent complete ────────────────────────────────────────────────

describe('complete outside the child', () => {
  test('completing a main chatroom does not touch its child or the child setup', async () => {
    const session = await owner('complete-parent');
    const seed = await seedParent(session, 'complete-parent');
    const child = await readyChild(session, seed, 'key-parent');
    const before = await setupFor(child.chatroomId);

    await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: seed.parentId,
    });

    expect((await roomFor(seed.parentId))?.status).toBe('completed');
    expect((await roomFor(child.chatroomId))?.status).toBe('active');
    expect((await childView(session, seed.parentId))[0]).toMatchObject({ completed: false });
    expect(await setupFor(child.chatroomId)).toEqual(before);
    expect(await stopCommands(seed.machineId)).toEqual([]);
  });
});
