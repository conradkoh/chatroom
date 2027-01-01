/**
 * Ephemeral start requests — the host-only backend contract.
 *
 * Covers accept and read, the host claim/lease/step/complete path, every
 * time-based sweep transition, the six active error categories, retention,
 * presence and the legacy stored literal acceptance.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import {
  EPHEMERAL_START_ERROR_MESSAGES,
  EPHEMERAL_START_LEASE_MS,
  EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH,
  EPHEMERAL_START_QUEUE_DEADLINE_MS,
  EPHEMERAL_START_RETENTION_MS,
  EPHEMERAL_START_RUN_DEADLINE_MS,
  EPHEMERAL_START_STEPS,
  FLEET_HOST_PRESENCE_WINDOW_MS,
  FLEET_HOST_RETENTION_MS,
} from '../src/domain/entities/ephemeral-start';
import type { EphemeralStartError } from '../src/domain/entities/ephemeral-start';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;

type RequestRow = Doc<'chatroom_ephemeralStartRequests'>;
type RequestId = Id<'chatroom_ephemeralStartRequests'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
  hostSessionId: SessionId;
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
  return { sessionId, userId, hostSessionId: sessionId };
}

/** Insert a second session for the same user, to exercise claim ownership. */
async function secondHostSession(userId: Id<'users'>, label: string): Promise<SessionId> {
  await t.run((ctx) =>
    ctx.db.insert('cliSessions', {
      sessionId: `cli-${label}`,
      userId,
      isActive: true,
      createdAt: T0,
    })
  );
  return `cli-${label}` as SessionId;
}

async function requestIdFor(sessionId: SessionId, key = 'key-1'): Promise<RequestId> {
  const result = await t.mutation(api.ephemeralStarts.request, { sessionId, idempotencyKey: key });
  return result.requestId;
}

async function rowFor(requestId: RequestId): Promise<RequestRow> {
  const row = await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId));
  expect(row).not.toBeNull();
  return row as RequestRow;
}

async function claim(
  sessionId: SessionId,
  hostId = 'host-a'
): Promise<{ requestId: RequestId; attemptCount: number; runDeadline?: number } | null> {
  return await t.mutation(api.ephemeralStarts.claimNext, {
    sessionId,
    hostId,
    hostName: `${hostId}-name`,
  });
}

async function sweepAt(offsetMs: number): Promise<void> {
  at(offsetMs);
  await t.mutation(internal.ephemeralStarts.sweep, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

async function allStepsSucceeded(requestId: RequestId, sessionId: SessionId): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
}

async function completeFailed(
  requestId: RequestId,
  sessionId: SessionId,
  errorCategory: EphemeralStartError
): Promise<void> {
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId,
    requestId,
    status: 'failed',
    errorCategory,
  });
}

/** Seed the setup facts a ready transition requires: copy fact + primary workspace. */
async function seedCopiedSetup(
  userId: Id<'users'>,
  requestId: RequestId
): Promise<{ chatroomId: Id<'chatroom_rooms'>; setupId: Id<'chatroom_ephemeralSetups'> }> {
  const chatroomId = await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name: 'child',
      type: 'ephemeral',
    })
  );
  const setupId = await t.run((ctx) =>
    ctx.db.insert('chatroom_ephemeralSetups', {
      chatroomId,
      parentChatroomId: chatroomId,
      userId,
      idempotencyKey: `setup-${String(requestId)}`,
      sourceMachineId: 'machine-source',
      sourceWorkingDir: '/tmp/source',
      startRequestId: requestId,
      copyCompletedAt: T0,
      copyHostId: 'host-a',
      createdAt: T0,
      updatedAt: T0,
    })
  );
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId: 'machine-source',
      workingDir: '/tmp/copy',
      hostname: 'host',
      registeredAt: T0,
      registeredBy: 'host',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId,
      workspaceId,
      updatedAt: T0,
    })
  );
  return { chatroomId, setupId };
}

// ─── Request and read ───────────────────────────────────────────────────────

describe('ephemeralStarts.request and get', () => {
  test('rejects an unauthenticated call and inserts nothing', async () => {
    await expect(
      t.mutation(api.ephemeralStarts.request, {
        sessionId: 'missing-session' as SessionId,
        idempotencyKey: 'key-1',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
    expect(await t.run((ctx) => ctx.db.query('chatroom_ephemeralStartRequests').collect())).toEqual(
      []
    );
  });

  test('rejects an empty, whitespace-only or over-long key and inserts nothing', async () => {
    const { sessionId, userId } = await owner('request-validation');
    for (const key of ['', '   ', 'a'.repeat(EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH + 1)]) {
      await expect(
        t.mutation(api.ephemeralStarts.request, { sessionId, idempotencyKey: key })
      ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    }
    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_ephemeralStartRequests')
        .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', userId))
        .collect()
    );
    expect(rows).toEqual([]);
  });

  test('queues one row with three pending steps and a five-minute deadline', async () => {
    const { sessionId } = await owner('request-defaults');
    const { requestId, status } = await t.mutation(api.ephemeralStarts.request, {
      sessionId,
      idempotencyKey: '  key-1  ',
    });

    expect(status).toBe('queued');
    const row = await rowFor(requestId);
    expect(row).toMatchObject({
      status: 'queued',
      idempotencyKey: 'key-1',
      attemptCount: 0,
      queueDeadline: T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS,
      createdAt: T0,
      updatedAt: T0,
    });
    expect(row.steps.map((step) => step.id)).toEqual([...EPHEMERAL_START_STEPS]);
    expect(row.steps.every((step) => step.state === 'pending')).toBe(true);
    expect(row.currentStep).toBeUndefined();
    expect(row.runDeadline).toBeUndefined();
    expect(row.expiresAt).toBeUndefined();
  });

  test('returns the same request for the same user and key, and a new one for a new key', async () => {
    const { sessionId, userId } = await owner('request-idempotency');
    const first = await t.mutation(api.ephemeralStarts.request, {
      sessionId,
      idempotencyKey: 'same-key',
    });
    at(1_000);
    const second = await t.mutation(api.ephemeralStarts.request, {
      sessionId,
      idempotencyKey: 'same-key',
    });
    expect(second.requestId).toBe(first.requestId);
    expect(second.status).toBe('queued');

    const secondKey = await t.mutation(api.ephemeralStarts.request, {
      sessionId,
      idempotencyKey: 'other-key',
    });
    expect(secondKey.requestId).not.toBe(first.requestId);

    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_ephemeralStartRequests')
        .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', userId))
        .collect()
    );
    expect(rows).toHaveLength(2);
  });

  test('keeps a key scoped to its user', async () => {
    const first = await owner('request-scope-a');
    const second = await owner('request-scope-b');
    const a = await requestIdFor(first.sessionId, 'shared-key');
    const b = await requestIdFor(second.sessionId, 'shared-key');
    expect(a).not.toBe(b);
  });

  test('returns the whole record to the owner and null to another user', async () => {
    const { sessionId } = await owner('request-read');
    const other = await owner('request-read-other');
    const requestId = await requestIdFor(sessionId);

    const record = await t.query(api.ephemeralStarts.get, { sessionId, requestId });
    expect(record).toMatchObject({ _id: requestId, status: 'queued' });
    expect(await t.query(api.ephemeralStarts.get, { sessionId: other.sessionId, requestId })).toBe(
      null
    );
  });

  test('never returns the claim session id to the reader', async () => {
    const { sessionId, hostSessionId } = await owner('request-hide-session');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    const record = await t.query(api.ephemeralStarts.get, {
      sessionId: hostSessionId,
      requestId,
    });
    expect(record).not.toBeNull();
    expect(JSON.stringify(record)).not.toContain(hostSessionId);
  });
});

// ─── Chatroom-scoped setup progress ─────────────────────────────────────────

/** The three active setup steps in their initial state, written out as a reader can check them. */
const PENDING_STEPS = [
  { id: 'claim-host', state: 'pending' },
  { id: 'copy-workspace', state: 'pending' },
  { id: 'register-workspace', state: 'pending' },
];

describe('getForChatroom', () => {
  async function progressRead(sessionId: SessionId, chatroomId: Id<'chatroom_rooms'>) {
    return await t.query(api.ephemeralStarts.getForChatroom, { sessionId, chatroomId });
  }

  async function seedProgressChild(
    sessionId: SessionId,
    userId: Id<'users'>,
    key: string
  ): Promise<{
    chatroomId: Id<'chatroom_rooms'>;
    requestId: RequestId;
    setupId: Id<'chatroom_ephemeralSetups'>;
  }> {
    const requestId = await requestIdFor(sessionId, key);
    const { chatroomId, setupId } = await seedCopiedSetup(userId, requestId);
    return { chatroomId, requestId, setupId };
  }

  test('returns null to an unauthenticated caller, another owner, a main chatroom, an unknown id, and a chatroom with no setup', async () => {
    const { sessionId, userId } = await owner('progress-null');
    const other = await owner('progress-null-other');
    const { chatroomId } = await seedProgressChild(sessionId, userId, 'key-1');

    // Control: the owner reads the child's setup progress.
    expect(await progressRead(sessionId, chatroomId)).toMatchObject({ phase: 'preparing' });

    expect(await progressRead('missing-session' as SessionId, chatroomId)).toBeNull();
    expect(await progressRead(other.sessionId, chatroomId)).toBeNull();

    // A main chatroom stays null even when a setup row exists for it.
    const mainChatroomId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: userId,
        name: 'main',
        type: 'main',
      })
    );
    await t.run((ctx) =>
      ctx.db.insert('chatroom_ephemeralSetups', {
        chatroomId: mainChatroomId,
        parentChatroomId: mainChatroomId,
        userId,
        idempotencyKey: 'main-setup',
        sourceMachineId: 'machine-source',
        sourceWorkingDir: '/tmp/source',
        createdAt: T0,
        updatedAt: T0,
      })
    );
    expect(await progressRead(sessionId, mainChatroomId)).toBeNull();

    // A room row that no longer exists.
    const goneChatroomId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: userId,
        name: 'gone',
        type: 'ephemeral',
      })
    );
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', goneChatroomId));
    expect(await progressRead(sessionId, goneChatroomId)).toBeNull();

    // An ephemeral room with no setup row.
    const noSetupChatroomId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: userId,
        name: 'no-setup',
        type: 'ephemeral',
      })
    );
    expect(await progressRead(sessionId, noSetupChatroomId)).toBeNull();
  });

  test('returns the derived phase and current steps for preparing, starting, ready, and completed children', async () => {
    const { sessionId, userId, hostSessionId } = await owner('progress-phases');
    const { chatroomId, requestId } = await seedProgressChild(sessionId, userId, 'key-1');
    const read = () => progressRead(sessionId, chatroomId);

    // Queued: three pending steps.
    expect(await read()).toEqual({
      phase: 'preparing',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
    });

    // A claimed host with the copy fact reads starting and exposes the claim step.
    await claim(hostSessionId);
    const claimed = await read();
    expect(claimed).toMatchObject({ phase: 'starting', completed: false, archived: false });
    expect(claimed?.steps.map((step) => [step.id, step.state])).toEqual([
      ['claim-host', 'succeeded'],
      ['copy-workspace', 'pending'],
      ['register-workspace', 'pending'],
    ]);

    // A host step report shows on the next read.
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'copy-workspace',
      state: 'succeeded',
    });
    const progressed = await read();
    expect(progressed).toMatchObject({ phase: 'starting' });
    expect(progressed?.steps[1]).toMatchObject({ id: 'copy-workspace', state: 'succeeded' });

    await allStepsSucceeded(requestId, hostSessionId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'ready',
    });
    const ready = await read();
    expect(ready).toMatchObject({ phase: 'ready', completed: false, archived: false });
    expect(ready?.steps.map((step) => [step.id, step.state])).toEqual([
      ['claim-host', 'succeeded'],
      ['copy-workspace', 'succeeded'],
      ['register-workspace', 'succeeded'],
    ]);

    // Completion flips the completed flag and keeps the derived phase.
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', chatroomId, { status: 'completed' }));
    expect(await read()).toMatchObject({ phase: 'ready', completed: true, archived: true });
  });

  test('defaults steps to the initial three pending steps when the current request is absent', async () => {
    const { sessionId, userId } = await owner('progress-no-request');
    const other = await owner('progress-no-request-other');

    // The setup names no request.
    const noRequest = await seedProgressChild(sessionId, userId, 'key-1');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', noRequest.setupId, {
        startRequestId: undefined,
        copyCompletedAt: undefined,
      })
    );
    expect(await progressRead(sessionId, noRequest.chatroomId)).toEqual({
      phase: 'preparing',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
    });

    // The named request belongs to another owner.
    const foreignRequestId = await requestIdFor(other.sessionId, 'foreign-key');
    const foreign = await seedProgressChild(sessionId, userId, 'key-2');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', foreign.setupId, {
        startRequestId: foreignRequestId,
        copyCompletedAt: undefined,
      })
    );
    expect(await progressRead(sessionId, foreign.chatroomId)).toEqual({
      phase: 'preparing',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
    });

    // The named request was deleted.
    const gone = await seedProgressChild(sessionId, userId, 'key-3');
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_ephemeralSetups', gone.setupId, { copyCompletedAt: undefined });
      await ctx.db.delete('chatroom_ephemeralStartRequests', gone.requestId);
    });
    expect(await progressRead(sessionId, gone.chatroomId)).toEqual({
      phase: 'preparing',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
    });
  });

  test('returns an active error category, error message, and failed step, and maps retired stored literals to undefined', async () => {
    const { sessionId, userId } = await owner('progress-error');

    const active = await seedProgressChild(sessionId, userId, 'key-active');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralStartRequests', active.requestId, {
        status: 'failed',
        errorCategory: 'host-lost',
        failedStep: 'copy-workspace',
        errorMessage: EPHEMERAL_START_ERROR_MESSAGES['host-lost'],
      })
    );
    expect(await progressRead(sessionId, active.chatroomId)).toEqual({
      phase: 'failed',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
      errorCategory: 'host-lost',
      failedStep: 'copy-workspace',
      errorMessage: EPHEMERAL_START_ERROR_MESSAGES['host-lost'],
    });

    // A retired Docker-era category and step map to undefined, and the stored
    // message is dropped with them.
    const retired = await seedProgressChild(sessionId, userId, 'key-retired');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralStartRequests', retired.requestId, {
        status: 'failed',
        errorCategory: 'credential-failed',
        failedStep: 'prepare-image',
        errorMessage: 'Legacy host text',
      })
    );
    expect(await progressRead(sessionId, retired.chatroomId)).toEqual({
      phase: 'failed',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
    });

    // A stored message with no active category is dropped too.
    const messageOnly = await seedProgressChild(sessionId, userId, 'key-message-only');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralStartRequests', messageOnly.requestId, {
        status: 'failed',
        errorMessage: 'Stored text with no category',
      })
    );
    expect(await progressRead(sessionId, messageOnly.chatroomId)).toEqual({
      phase: 'failed',
      completed: false,
      archived: false,
      steps: PENDING_STEPS,
    });
  });

  test('returns the credential warning and derives deleting and delete-failed from the delete state', async () => {
    const { sessionId, userId } = await owner('progress-warning');

    const warned = await seedProgressChild(sessionId, userId, 'key-warn');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', warned.setupId, { credentialWarning: 'git-missing' })
    );
    expect(await progressRead(sessionId, warned.chatroomId)).toMatchObject({
      phase: 'preparing',
      completed: false,
      archived: false,
      credentialWarning: 'git-missing',
    });

    const deleting = await seedProgressChild(sessionId, userId, 'key-deleting');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', deleting.setupId, { deleteState: 'requested' })
    );
    expect(await progressRead(sessionId, deleting.chatroomId)).toMatchObject({
      phase: 'deleting',
      completed: false,
      archived: false,
    });

    const deleteFailed = await seedProgressChild(sessionId, userId, 'key-delete-failed');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', deleteFailed.setupId, { deleteState: 'failed' })
    );
    expect(await progressRead(sessionId, deleteFailed.chatroomId)).toMatchObject({
      phase: 'delete-failed',
      completed: false,
      archived: false,
    });
  });
});

// ─── Claim, lease, steps ────────────────────────────────────────────────────

describe('claimNext', () => {
  test('publishes host presence even when no request is queued', async () => {
    const { sessionId, userId } = await owner('claim-presence');
    await expect(claim(sessionId)).resolves.toBeNull();
    const hosts = await t.run((ctx) =>
      ctx.db
        .query('chatroom_fleetHosts')
        .withIndex('by_userId_fleetHostId', (q) =>
          q.eq('userId', userId).eq('fleetHostId', 'host-a')
        )
        .first()
    );
    expect(hosts).toMatchObject({ hostName: 'host-a-name', lastSeenAt: T0 });
  });

  test('claims the oldest unexpired request and marks the claim step', async () => {
    const { sessionId, hostSessionId } = await owner('claim-oldest');
    const first = await requestIdFor(sessionId, 'key-1');
    at(1);
    const second = await requestIdFor(sessionId, 'key-2');
    at(2);
    const claimed = await claim(hostSessionId, 'host-a');
    expect(claimed).toMatchObject({ requestId: first, attemptCount: 1 });
    const row = await rowFor(first);
    expect(row).toMatchObject({
      status: 'claimed',
      hostId: 'host-a',
      hostName: 'host-a-name',
      currentStep: 'copy-workspace',
    });
    expect(row.steps[0]).toMatchObject({ id: 'claim-host', state: 'succeeded' });
    expect(row.steps.slice(1).every((step) => step.state === 'pending')).toBe(true);
    expect(second).not.toBe(first);
  });

  test('never claims a request whose queue deadline has passed', async () => {
    const { sessionId, hostSessionId } = await owner('claim-expired');
    await requestIdFor(sessionId);
    at(EPHEMERAL_START_QUEUE_DEADLINE_MS + 1);
    await expect(claim(hostSessionId)).resolves.toBeNull();
  });

  test('lets exactly one of two hosts claim one request', async () => {
    const { sessionId, hostSessionId, userId } = await owner('claim-one');
    const otherHost = await secondHostSession(userId, 'claim-one-other');
    const requestId = await requestIdFor(sessionId);
    const first = await claim(hostSessionId, 'host-a');
    expect(first?.requestId).toBe(requestId);
    await expect(claim(otherHost, 'host-b')).resolves.toBeNull();
  });

  test('rejects an empty host id or name', async () => {
    const { sessionId } = await owner('claim-validation');
    await expect(
      t.mutation(api.ephemeralStarts.claimNext, { sessionId, hostId: '', hostName: 'host' })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    await expect(
      t.mutation(api.ephemeralStarts.claimNext, { sessionId, hostId: 'host', hostName: '' })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });
});

describe('renew', () => {
  test('extends only the lease and never moves the run deadline', async () => {
    const { sessionId, hostSessionId } = await owner('renew-lease');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    at(10_000);
    const result = await t.mutation(api.ephemeralStarts.renew, {
      sessionId: hostSessionId,
      requestId,
    });
    expect(result).toEqual({ leaseExpiresAt: T0 + 10_000 + EPHEMERAL_START_LEASE_MS });
    const row = await rowFor(requestId);
    expect(row.runDeadline).toBe(T0 + EPHEMERAL_START_RUN_DEADLINE_MS);
  });

  test('clamps the lease to the run deadline', async () => {
    const { sessionId, hostSessionId } = await owner('renew-clamp');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    at(EPHEMERAL_START_RUN_DEADLINE_MS - 1_000);
    const result = await t.mutation(api.ephemeralStarts.renew, {
      sessionId: hostSessionId,
      requestId,
    });
    expect(result).toEqual({ leaseExpiresAt: T0 + EPHEMERAL_START_RUN_DEADLINE_MS });
  });

  test('rejects a session that does not hold the claim', async () => {
    const { sessionId, hostSessionId, userId } = await owner('renew-session');
    const otherHost = await secondHostSession(userId, 'renew-other');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await expect(
      t.mutation(api.ephemeralStarts.renew, { sessionId: otherHost, requestId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
  });

  test('returns null for a request that is not claimed', async () => {
    const { sessionId } = await owner('renew-queued');
    const requestId = await requestIdFor(sessionId);
    await expect(
      t.mutation(api.ephemeralStarts.renew, { sessionId, requestId })
    ).resolves.toBeNull();
  });

  test('rejects a session that does not own the request', async () => {
    const { sessionId, hostSessionId } = await owner('renew-owner');
    const other = await owner('renew-owner-other');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await expect(
      t.mutation(api.ephemeralStarts.renew, { sessionId: other.sessionId, requestId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
  });
});

describe('reportStep', () => {
  test('moves a step forward, records timestamps and advances currentStep', async () => {
    const { sessionId, hostSessionId } = await owner('step-forward');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    at(5_000);
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'copy-workspace',
      state: 'succeeded',
    });

    const row = await rowFor(requestId);
    expect(row.status).toBe('running');
    expect(row.currentStep).toBe('register-workspace');
    expect(row.steps[1]).toMatchObject({
      id: 'copy-workspace',
      state: 'succeeded',
      startedAt: T0 + 5_000,
      finishedAt: T0 + 5_000,
    });
  });

  test('keeps currentStep forward when an earlier report is replayed', async () => {
    const { sessionId, hostSessionId } = await owner('step-replay');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'copy-workspace',
      state: 'succeeded',
    });
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'register-workspace',
      state: 'succeeded',
    });
    expect((await rowFor(requestId)).currentStep).toBeUndefined();

    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'copy-workspace',
      state: 'succeeded',
    });
    expect((await rowFor(requestId)).currentStep).toBeUndefined();
  });

  test('rejects a step before the previous step succeeded', async () => {
    const { sessionId, hostSessionId } = await owner('step-order');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: hostSessionId,
        requestId,
        step: 'register-workspace',
        state: 'running',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects a change to the claim-host step', async () => {
    const { sessionId, hostSessionId } = await owner('step-claim-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: hostSessionId,
        requestId,
        step: 'claim-host',
        state: 'running',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects a retired step id on the host surface', async () => {
    const { sessionId, hostSessionId } = await owner('step-retired');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: hostSessionId,
        requestId,
        step: 'prepare-image' as never,
        state: 'running',
      })
    ).rejects.toThrow(/Validator error/);
  });

  test('rejects a session that does not hold the claim', async () => {
    const { sessionId, hostSessionId, userId } = await owner('step-session');
    const otherHost = await secondHostSession(userId, 'step-other-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    const claimed = await rowFor(requestId);

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: otherHost,
        requestId,
        step: 'copy-workspace',
        state: 'succeeded',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
    expect(claimed.status).toBe('claimed');
  });

  test('ignores a step report on a terminal request', async () => {
    const { sessionId, hostSessionId } = await owner('step-terminal');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, 'workspace-copy-failed');
    const before = await rowFor(requestId);

    const result = await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'copy-workspace',
      state: 'succeeded',
    });
    expect(result).toEqual({ ok: true, ignored: true });
    expect(await rowFor(requestId)).toEqual(before);
  });
});

describe('complete', () => {
  test('rejects ready while a step is still pending', async () => {
    const { sessionId, userId, hostSessionId } = await owner('complete-pending');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await seedCopiedSetup(userId, requestId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'ready',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects ready without a copy fact and accepted workspace', async () => {
    const { sessionId, hostSessionId } = await owner('complete-no-copy');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await allStepsSucceeded(requestId, hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'ready',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects ready without a registered primary workspace', async () => {
    const { sessionId, userId, hostSessionId } = await owner('complete-no-workspace');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await allStepsSucceeded(requestId, hostSessionId);
    const chatroomId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: userId,
        name: 'child',
        type: 'ephemeral',
      })
    );
    await t.run((ctx) =>
      ctx.db.insert('chatroom_ephemeralSetups', {
        chatroomId,
        parentChatroomId: chatroomId,
        userId,
        idempotencyKey: 'no-workspace',
        sourceMachineId: 'machine-source',
        sourceWorkingDir: '/tmp/source',
        startRequestId: requestId,
        copyCompletedAt: T0,
        createdAt: T0,
        updatedAt: T0,
      })
    );

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'ready',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('stores ready and the retention deadline after all three steps', async () => {
    const { sessionId, userId, hostSessionId } = await owner('complete-ready');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    const { chatroomId } = await seedCopiedSetup(userId, requestId);
    await allStepsSucceeded(requestId, hostSessionId);
    at(10_000);

    const result = await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'ready',
    });
    expect(result).toEqual({ ok: true, chatroomId });

    const row = await rowFor(requestId);
    expect(row.status).toBe('ready');
    expect(row.machineId).toBeUndefined();
    expect(row.currentStep).toBeUndefined();
    expect(row.completedAt).toBe(T0 + 10_000);
    expect(row.expiresAt).toBe(T0 + 10_000 + EPHEMERAL_START_RETENTION_MS);
    expect(row.steps.every((step) => step.state === 'succeeded')).toBe(true);
  });

  test.each(['workspace-missing', 'workspace-copy-failed', 'workspace-register-failed'] as const)(
    'stores %s with fixed copy and no failed step',
    async (category) => {
      const { sessionId, hostSessionId } = await owner(`complete-${category}`);
      const requestId = await requestIdFor(sessionId);
      await claim(hostSessionId);
      at(4_000);

      await completeFailed(requestId, hostSessionId, category);

      const row = await rowFor(requestId);
      expect(row.status).toBe('failed');
      expect(row.errorCategory).toBe(category);
      expect(row.failedStep).toBeUndefined();
      expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES[category]);
      expect(row.completedAt).toBe(T0 + 4_000);
      expect(row.expiresAt).toBe(T0 + 4_000 + EPHEMERAL_START_RETENTION_MS);
    }
  );

  test('rejects a failed step on a workspace category', async () => {
    const { sessionId, hostSessionId } = await owner('complete-workspace-step');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'failed',
        errorCategory: 'workspace-copy-failed',
        failedStep: 'copy-workspace',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('ignores a repeated terminal call and changes nothing', async () => {
    const { sessionId, hostSessionId } = await owner('complete-repeat');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, 'workspace-missing');
    const before = await rowFor(requestId);

    at(60_000);
    const result = await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'failed',
      errorCategory: 'workspace-copy-failed',
    });
    expect(result).toEqual({ ok: true, ignored: true });
    expect(await rowFor(requestId)).toEqual(before);
  });

  test('rejects a time-based category from the host', async () => {
    const { sessionId, hostSessionId } = await owner('complete-time-cause');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'failed',
        errorCategory: 'setup-timeout',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects a retired error category from the host', async () => {
    const { sessionId, hostSessionId } = await owner('complete-retired-cause');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'failed',
        errorCategory: 'docker-unavailable' as never,
      })
    ).rejects.toThrow(/Validator error/);
  });

  test('rejects a session that does not hold the claim', async () => {
    const { sessionId, hostSessionId, userId } = await owner('complete-session');
    const otherHost = await secondHostSession(userId, 'complete-other-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: otherHost,
        requestId,
        status: 'failed',
        errorCategory: 'workspace-missing',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
  });

  test('never stores a credential, a token or a command line in the row', async () => {
    const { sessionId, userId, hostSessionId } = await owner('complete-no-secret');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await seedCopiedSetup(userId, requestId);
    await allStepsSucceeded(requestId, hostSessionId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'ready',
    });

    const serialized = JSON.stringify(await rowFor(requestId));
    expect(serialized).not.toContain('crm_');
    const keys = Object.keys(await rowFor(requestId));
    expect(keys).not.toContain('credential');
    expect(keys).not.toContain('token');
    expect(keys).not.toContain('command');
  });
});

// ─── Time-based sweep ───────────────────────────────────────────────────────

describe('sweep', () => {
  test('expires a queued request with no-host after five minutes', async () => {
    const { sessionId } = await owner('sweep-no-host');
    const requestId = await requestIdFor(sessionId);

    await sweepAt(EPHEMERAL_START_QUEUE_DEADLINE_MS + 1);

    const row = await rowFor(requestId);
    expect(row.status).toBe('timed_out');
    expect(row.errorCategory).toBe('no-host');
    expect(row.failedStep).toBe('claim-host');
    expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES['no-host']);
    expect(row.completedAt).toBe(T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS + 1);
    expect(row.expiresAt).toBe(
      T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS + 1 + EPHEMERAL_START_RETENTION_MS
    );
    expect(row.steps[0].state).toBe('failed');
    expect(row.steps.slice(1).every((step) => step.state === 'skipped')).toBe(true);
  });

  test('requeues a lost lease and keeps the attempt count', async () => {
    const { sessionId, hostSessionId } = await owner('sweep-requeue');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await sweepAt(EPHEMERAL_START_LEASE_MS + 1);

    const row = await rowFor(requestId);
    expect(row.status).toBe('queued');
    expect(row.attemptCount).toBe(1);
    expect(row.hostId).toBeUndefined();
    expect(row.hostName).toBeUndefined();
    expect(row.claimedBySessionId).toBeUndefined();
    expect(row.leaseExpiresAt).toBeUndefined();
    expect(row.runDeadline).toBeUndefined();
    expect(row.steps.every((step) => step.state === 'pending')).toBe(true);
  });

  test('fails with host-lost after three lost claims', async () => {
    const { sessionId, hostSessionId } = await owner('sweep-host-lost');
    const requestId = await requestIdFor(sessionId);

    await claim(hostSessionId);
    await sweepAt(EPHEMERAL_START_LEASE_MS + 1);
    await claim(hostSessionId);
    await sweepAt(2 * EPHEMERAL_START_LEASE_MS + 2);
    await claim(hostSessionId);
    expect((await rowFor(requestId)).attemptCount).toBe(3);
    await sweepAt(3 * EPHEMERAL_START_LEASE_MS + 3);

    const row = await rowFor(requestId);
    expect(row.status).toBe('failed');
    expect(row.errorCategory).toBe('host-lost');
    expect(row.failedStep).toBe('copy-workspace');
    expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES['host-lost']);
    expect(row.attemptCount).toBe(3);
  });

  test('times out a slow run with setup-timeout and never requeues it', async () => {
    const { sessionId, hostSessionId } = await owner('sweep-setup-timeout');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    at(EPHEMERAL_START_RUN_DEADLINE_MS - 60_000);
    await t.mutation(api.ephemeralStarts.renew, { sessionId: hostSessionId, requestId });
    await sweepAt(EPHEMERAL_START_RUN_DEADLINE_MS + 1);

    const row = await rowFor(requestId);
    expect(row.status).toBe('timed_out');
    expect(row.errorCategory).toBe('setup-timeout');
    expect(row.failedStep).toBe('copy-workspace');
    expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES['setup-timeout']);
    expect(row.attemptCount).toBe(1);
    expect(row.hostId).toBe('host-a');
    expect(row.queueDeadline).toBe(T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS);
    expect(row.runDeadline).toBe(T0 + EPHEMERAL_START_RUN_DEADLINE_MS);
  });

  test('uses register-workspace as the active step fallback', async () => {
    const { sessionId, hostSessionId } = await owner('sweep-fallback');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralStartRequests', requestId, { currentStep: undefined })
    );
    await sweepAt(EPHEMERAL_START_RUN_DEADLINE_MS + 1);
    expect((await rowFor(requestId)).failedStep).toBe('register-workspace');
  });
});

// ─── Retention, presence and legacy stored literals ─────────────────────────

describe('retention and presence', () => {
  test('deletes a terminal request after seven days', async () => {
    const { sessionId, hostSessionId } = await owner('retention-terminal');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, 'workspace-missing');

    at(EPHEMERAL_START_RETENTION_MS - 1_000);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(await rowFor(requestId)).not.toBeNull();

    await sweepAt(EPHEMERAL_START_RETENTION_MS + 1);
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_ephemeralStartRequests', requestId))
    ).toBeNull();
  });

  test('never deletes a live request without a retention deadline', async () => {
    const { sessionId } = await owner('retention-live');
    const requestId = await requestIdFor(sessionId);

    await sweepAt(1_000);
    expect(await rowFor(requestId)).not.toBeNull();
    expect((await rowFor(requestId)).expiresAt).toBeUndefined();
  });

  test('upserts presence on claim and renew and cleans it after a day', async () => {
    const { sessionId, userId, hostSessionId } = await owner('presence');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    const hostsFor = () =>
      t.run((ctx) =>
        ctx.db
          .query('chatroom_fleetHosts')
          .withIndex('by_userId_fleetHostId', (q) => q.eq('userId', userId))
          .collect()
      );
    let hosts = await hostsFor();
    expect(hosts).toHaveLength(1);
    expect(hosts[0].lastSeenAt).toBe(T0);

    at(5_000);
    await t.mutation(api.ephemeralStarts.renew, { sessionId: hostSessionId, requestId });
    hosts = await hostsFor();
    expect(hosts[0].lastSeenAt).toBe(T0);

    at(20_000);
    await t.mutation(api.ephemeralStarts.renew, { sessionId: hostSessionId, requestId });
    hosts = await hostsFor();
    expect(hosts[0].lastSeenAt).toBe(T0 + 20_000);

    await sweepAt(20_000 + FLEET_HOST_RETENTION_MS + 1);
    hosts = await hostsFor();
    expect(hosts).toEqual([]);
  });

  test('accepts a legacy stored request row and sweeps it without crashing', async () => {
    const { sessionId, userId, hostSessionId } = await owner('legacy-stored');
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_ephemeralStartRequests', {
        userId,
        idempotencyKey: 'legacy-key',
        status: 'running',
        steps: [
          { id: 'claim-host', state: 'succeeded' },
          { id: 'prepare-image', state: 'running' },
          { id: 'deliver-credentials', state: 'pending' },
          { id: 'create-machine', state: 'pending' },
          { id: 'open-channel', state: 'pending' },
          { id: 'register-daemon', state: 'pending' },
        ],
        currentStep: 'prepare-image',
        attemptCount: 1,
        hostId: 'host-a',
        hostName: 'host-a-name',
        claimedBySessionId: hostSessionId,
        leaseExpiresAt: T0 + EPHEMERAL_START_LEASE_MS,
        runDeadline: T0 + EPHEMERAL_START_RUN_DEADLINE_MS,
        queueDeadline: T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS,
        createdAt: T0,
        updatedAt: T0,
      })
    );
    const view = await t.query(api.ephemeralStarts.get, { sessionId, requestId: legacyId });
    expect(view?.steps).toHaveLength(6);

    await sweepAt(EPHEMERAL_START_RUN_DEADLINE_MS + 1);
    const row = await rowFor(legacyId);
    expect(row.status).toBe('timed_out');
    expect(row.errorCategory).toBe('setup-timeout');
    expect(row.failedStep).toBe('register-workspace');
  });

  test.each([
    'image-unavailable',
    'docker-unavailable',
    'credential-failed',
    'channel-failed',
    'registration-failed',
    'credential-revoked',
    'workspace-copy-failed',
  ] as const)('read path accepts legacy stored error %s', async (category) => {
    const { sessionId, userId } = await owner(`legacy-error-${category}`);
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_ephemeralStartRequests', {
        userId,
        idempotencyKey: `legacy-${category}`,
        status: 'failed',
        steps: [{ id: 'claim-host', state: 'succeeded' }],
        attemptCount: 1,
        queueDeadline: T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS,
        errorCategory: category,
        createdAt: T0,
        updatedAt: T0,
      })
    );
    const row = await rowFor(legacyId);
    expect(row.errorCategory).toBe(category);
    expect(
      await t.query(api.ephemeralStarts.get, { sessionId, requestId: legacyId })
    ).not.toBeNull();
  });
});

describe('hasConnectedHost', () => {
  test('returns no presence for an unauthenticated session', async () => {
    const result = await t.query(api.ephemeralStarts.hasConnectedHost, {
      sessionId: 'missing-session' as SessionId,
    });
    expect(result).toEqual({ connected: false, hostCount: 0 });
  });

  test('counts a fresh host owned by the caller', async () => {
    const { sessionId, userId } = await owner('presence-gate-fresh');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_fleetHosts', {
        userId,
        fleetHostId: 'host-fresh',
        hostName: 'Host Fresh',
        lastSeenAt: T0 - 1,
        createdAt: T0 - 1,
      })
    );

    expect(await t.query(api.ephemeralStarts.hasConnectedHost, { sessionId })).toEqual({
      connected: true,
      hostCount: 1,
    });
  });

  test('ignores a host at the edge of the presence window', async () => {
    const { sessionId, userId } = await owner('presence-gate-stale');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_fleetHosts', {
        userId,
        fleetHostId: 'host-stale',
        hostName: 'Host Stale',
        lastSeenAt: T0 - FLEET_HOST_PRESENCE_WINDOW_MS,
        createdAt: T0 - FLEET_HOST_PRESENCE_WINDOW_MS,
      })
    );

    expect(await t.query(api.ephemeralStarts.hasConnectedHost, { sessionId })).toEqual({
      connected: false,
      hostCount: 0,
    });
  });

  test('never counts another owner host', async () => {
    const caller = await owner('presence-gate-caller');
    const other = await owner('presence-gate-other');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_fleetHosts', {
        userId: other.userId,
        fleetHostId: 'host-other',
        hostName: 'Host Other',
        lastSeenAt: T0,
        createdAt: T0,
      })
    );

    expect(
      await t.query(api.ephemeralStarts.hasConnectedHost, { sessionId: caller.sessionId })
    ).toEqual({ connected: false, hostCount: 0 });
  });

  test('finds the caller host behind more than 50 fresher hosts of other owners', async () => {
    const caller = await owner('presence-gate-crowded-caller');
    const other = await owner('presence-gate-crowded-other');
    await t.run(async (ctx) => {
      for (let index = 0; index < 60; index += 1) {
        await ctx.db.insert('chatroom_fleetHosts', {
          userId: other.userId,
          fleetHostId: `host-crowd-${index}`,
          hostName: `Host Crowd ${index}`,
          lastSeenAt: T0,
          createdAt: T0,
        });
      }
      await ctx.db.insert('chatroom_fleetHosts', {
        userId: caller.userId,
        fleetHostId: 'host-caller',
        hostName: 'Host Caller',
        lastSeenAt: T0 - 1,
        createdAt: T0 - 1,
      });
    });

    expect(
      await t.query(api.ephemeralStarts.hasConnectedHost, { sessionId: caller.sessionId })
    ).toEqual({ connected: true, hostCount: 1 });
  });

  test('returns no presence for an owner with no hosts', async () => {
    const { sessionId } = await owner('presence-gate-none');

    expect(await t.query(api.ephemeralStarts.hasConnectedHost, { sessionId })).toEqual({
      connected: false,
      hostCount: 0,
    });
  });

  test('counts every fresh host of the caller', async () => {
    const { sessionId, userId } = await owner('presence-gate-many');
    await t.run(async (ctx) => {
      for (const suffix of ['a', 'b']) {
        await ctx.db.insert('chatroom_fleetHosts', {
          userId,
          fleetHostId: `host-${suffix}`,
          hostName: `Host ${suffix}`,
          lastSeenAt: T0,
          createdAt: T0,
        });
      }
    });

    expect(await t.query(api.ephemeralStarts.hasConnectedHost, { sessionId })).toEqual({
      connected: true,
      hostCount: 2,
    });
  });
});
