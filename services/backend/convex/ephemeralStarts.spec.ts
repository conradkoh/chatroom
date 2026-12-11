/**
 * Ephemeral start requests — the backend contract (slice 4).
 *
 * Covers accept and read, the host claim/lease/step/complete path, every
 * time-based sweep transition, all nine error categories, retention, presence,
 * credential revocation and machine-delete removal.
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
import type {
  EphemeralStartError,
  EphemeralStartStepId,
} from '../src/domain/entities/ephemeral-start';
import {
  createCliSessionFor,
  createTestSession,
  mintCredential,
  registerWithCredential,
} from '../tests/helpers/machine-credentials';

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
  const { cliSessionId } = await createCliSessionFor(userId, label);
  return { sessionId, userId, hostSessionId: cliSessionId };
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
  errorCategory: EphemeralStartError,
  failedStep: EphemeralStartStepId
): Promise<void> {
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId,
    requestId,
    status: 'failed',
    errorCategory,
    failedStep,
  });
}

async function machineCredential(userId: Id<'users'>, label: string, machineId: string) {
  const { cliSessionId } = await createCliSessionFor(userId, label);
  await mintCredential(cliSessionId, machineId);
}

async function credentialFor(machineId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCredentials')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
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

    const rows = await t.run((ctx) => ctx.db.query('chatroom_ephemeralStartRequests').collect());
    expect(rows).toEqual([]);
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

  test('queues one row with six pending steps and a five-minute deadline', async () => {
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
    expect(record).not.toBeNull();
    expect(record?.steps).toHaveLength(6);

    expect(
      await t.query(api.ephemeralStarts.get, { sessionId: other.sessionId, requestId })
    ).toBeNull();
    expect(
      await t.query(api.ephemeralStarts.get, {
        sessionId: 'missing-session' as SessionId,
        requestId,
      })
    ).toBeNull();
  });

  test('never returns the claim session id to the reader', async () => {
    const { sessionId, hostSessionId } = await owner('request-read-claim');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    const record = await t.query(api.ephemeralStarts.get, { sessionId, requestId });
    expect(record).not.toBeNull();
    expect(Object.keys(record as object)).not.toContain('claimedBySessionId');
    expect(record?.status).toBe('claimed');

    // The stored row keeps the claim so renew and step reports can prove it.
    expect((await rowFor(requestId)).claimedBySessionId).toBe(hostSessionId);
  });
});

// ─── Claim, lease and steps ─────────────────────────────────────────────────

describe('claimNext', () => {
  test('publishes host presence even when no request is queued', async () => {
    const { hostSessionId, userId } = await owner('claim-presence');
    expect(await claim(hostSessionId)).toBeNull();

    const hosts = await t.run((ctx) =>
      ctx.db
        .query('chatroom_fleetHosts')
        .withIndex('by_userId_fleetHostId', (q) => q.eq('userId', userId))
        .collect()
    );
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({
      fleetHostId: 'host-a',
      hostName: 'host-a-name',
      lastSeenAt: T0,
    });
  });

  test('claims the oldest unexpired request and marks the claim step', async () => {
    const { sessionId, hostSessionId } = await owner('claim-fields');
    const first = await requestIdFor(sessionId, 'first');
    at(1_000);
    await requestIdFor(sessionId, 'second');

    const claimed = await claim(hostSessionId);
    expect(claimed).toMatchObject({ requestId: first, attemptCount: 1 });
    expect(claimed?.runDeadline).toBe(T0 + 1_000 + EPHEMERAL_START_RUN_DEADLINE_MS);

    const row = await rowFor(first);
    expect(row).toMatchObject({
      status: 'claimed',
      hostId: 'host-a',
      hostName: 'host-a-name',
      claimedBySessionId: hostSessionId,
      attemptCount: 1,
      currentStep: 'prepare-image',
      leaseExpiresAt: T0 + 1_000 + EPHEMERAL_START_LEASE_MS,
      runDeadline: T0 + 1_000 + EPHEMERAL_START_RUN_DEADLINE_MS,
    });
    expect(row.steps[0]).toMatchObject({
      id: 'claim-host',
      state: 'succeeded',
      startedAt: T0 + 1_000,
      finishedAt: T0 + 1_000,
    });
    expect(row.steps.slice(1).every((step) => step.state === 'pending')).toBe(true);
  });

  test('never claims a request whose queue deadline has passed', async () => {
    const { sessionId, hostSessionId } = await owner('claim-expired');
    const requestId = await requestIdFor(sessionId);
    at(EPHEMERAL_START_QUEUE_DEADLINE_MS + 1);

    expect(await claim(hostSessionId)).toBeNull();
    expect((await rowFor(requestId)).status).toBe('queued');
  });

  test('lets exactly one of two hosts claim one request', async () => {
    const { sessionId, userId } = await owner('claim-two-hosts');
    const hostA = await createCliSessionFor(userId, 'claim-host-a');
    const hostB = await createCliSessionFor(userId, 'claim-host-b');
    const requestId = await requestIdFor(sessionId);

    const [a, b] = await Promise.all([
      claim(hostA.cliSessionId, 'host-a'),
      claim(hostB.cliSessionId, 'host-b'),
    ]);

    expect([a, b].filter((result) => result !== null)).toHaveLength(1);
    const row = await rowFor(requestId);
    expect(row.status).toBe('claimed');
    expect(row.attemptCount).toBe(1);
  });

  test('rejects a claim for a user that does not own the request', async () => {
    const { sessionId } = await owner('claim-owner');
    const other = await owner('claim-owner-other');
    await requestIdFor(sessionId);

    expect(await claim(other.hostSessionId)).toBeNull();
  });

  test('rejects an empty host id or name', async () => {
    const { sessionId } = await owner('claim-validation');
    await expect(
      t.mutation(api.ephemeralStarts.claimNext, {
        sessionId,
        hostId: '',
        hostName: 'host',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });
});

describe('renew', () => {
  test('extends only the lease and never moves the run deadline', async () => {
    const { sessionId, hostSessionId } = await owner('renew-lease');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    at(30_000);
    const renewed = await t.mutation(api.ephemeralStarts.renew, {
      sessionId: hostSessionId,
      requestId,
    });
    expect(renewed).toEqual({ leaseExpiresAt: T0 + 30_000 + EPHEMERAL_START_LEASE_MS });

    const row = await rowFor(requestId);
    expect(row.runDeadline).toBe(T0 + EPHEMERAL_START_RUN_DEADLINE_MS);
    expect(row.leaseExpiresAt).toBe(T0 + 30_000 + EPHEMERAL_START_LEASE_MS);
  });

  test('clamps the lease to the run deadline', async () => {
    const { sessionId, hostSessionId } = await owner('renew-clamp');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    at(EPHEMERAL_START_RUN_DEADLINE_MS - 10_000);
    const renewed = await t.mutation(api.ephemeralStarts.renew, {
      sessionId: hostSessionId,
      requestId,
    });
    expect(renewed).toEqual({ leaseExpiresAt: T0 + EPHEMERAL_START_RUN_DEADLINE_MS });
  });

  test('rejects a session that does not hold the claim', async () => {
    const { sessionId, userId, hostSessionId } = await owner('renew-session');
    const otherHost = await createCliSessionFor(userId, 'renew-other-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.renew, {
        sessionId: otherHost.cliSessionId,
        requestId,
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
  });

  test('returns null for a request that is not claimed', async () => {
    const { sessionId, hostSessionId } = await owner('renew-queued');
    const requestId = await requestIdFor(sessionId);
    expect(
      await t.mutation(api.ephemeralStarts.renew, { sessionId: hostSessionId, requestId })
    ).toBeNull();
  });

  test('rejects a session that does not own the request', async () => {
    const first = await owner('renew-owner');
    const other = await owner('renew-owner-other');
    const requestId = await requestIdFor(first.sessionId);
    await claim(first.hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.renew, {
        sessionId: other.hostSessionId,
        requestId,
      })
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
      step: 'prepare-image',
      state: 'succeeded',
    });

    const row = await rowFor(requestId);
    expect(row.status).toBe('running');
    expect(row.currentStep).toBe('deliver-credentials');
    expect(row.steps[1]).toMatchObject({
      id: 'prepare-image',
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
      step: 'prepare-image',
      state: 'succeeded',
    });
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'deliver-credentials',
      state: 'succeeded',
    });
    expect((await rowFor(requestId)).currentStep).toBe('create-machine');

    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'prepare-image',
      state: 'succeeded',
    });
    expect((await rowFor(requestId)).currentStep).toBe('create-machine');
  });

  test('rejects a step before the previous step succeeded', async () => {
    const { sessionId, hostSessionId } = await owner('step-order');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: hostSessionId,
        requestId,
        step: 'create-machine',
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

  test('stores the machine id when the container exists', async () => {
    const { sessionId, hostSessionId } = await owner('step-machine-id');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'prepare-image',
      state: 'succeeded',
    });

    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'deliver-credentials',
      state: 'running',
      machineId: 'machine-0123',
    });
    expect((await rowFor(requestId)).machineId).toBe('machine-0123');
  });

  test('rejects a session that does not hold the claim', async () => {
    const { sessionId, userId, hostSessionId } = await owner('step-session');
    const otherHost = await createCliSessionFor(userId, 'step-other-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    const claimed = await rowFor(requestId);

    await expect(
      t.mutation(api.ephemeralStarts.reportStep, {
        sessionId: otherHost.cliSessionId,
        requestId,
        step: 'prepare-image',
        state: 'succeeded',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
    expect(claimed.status).toBe('claimed');
  });

  test('ignores a step report on a terminal request', async () => {
    const { sessionId, hostSessionId } = await owner('step-terminal');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, 'image-unavailable', 'prepare-image');
    const before = await rowFor(requestId);

    const result = await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: hostSessionId,
      requestId,
      step: 'prepare-image',
      state: 'succeeded',
    });
    expect(result).toEqual({ ok: true, ignored: true });
    expect(await rowFor(requestId)).toEqual(before);
  });
});

describe('complete', () => {
  test('rejects ready while a step is still pending', async () => {
    const { sessionId, hostSessionId } = await owner('complete-pending');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: hostSessionId,
        requestId,
        status: 'ready',
        machineId: 'machine-1',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects ready without a machine id', async () => {
    const { sessionId, hostSessionId } = await owner('complete-no-machine');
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

  test('stores ready, the machine id and the retention deadline after all six steps', async () => {
    const { sessionId, hostSessionId } = await owner('complete-ready');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await allStepsSucceeded(requestId, hostSessionId);
    at(10_000);

    const result = await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'ready',
      machineId: 'machine-ready',
    });
    expect(result).toEqual({ ok: true });

    const row = await rowFor(requestId);
    expect(row.status).toBe('ready');
    expect(row.machineId).toBe('machine-ready');
    expect(row.currentStep).toBeUndefined();
    expect(row.completedAt).toBe(T0 + 10_000);
    expect(row.expiresAt).toBe(T0 + 10_000 + EPHEMERAL_START_RETENTION_MS);
    expect(row.steps.every((step) => step.state === 'succeeded')).toBe(true);
  });

  test('stores a failed category, the failed step and the fixed copy', async () => {
    const { sessionId, hostSessionId } = await owner('complete-failed');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    at(4_000);

    await completeFailed(requestId, hostSessionId, 'credential-failed', 'deliver-credentials');

    const row = await rowFor(requestId);
    expect(row.status).toBe('failed');
    expect(row.errorCategory).toBe('credential-failed');
    expect(row.failedStep).toBe('deliver-credentials');
    expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES['credential-failed']);
    expect(row.completedAt).toBe(T0 + 4_000);
    expect(row.expiresAt).toBe(T0 + 4_000 + EPHEMERAL_START_RETENTION_MS);
    expect(row.steps.find((step) => step.id === 'deliver-credentials')?.state).toBe('failed');
  });

  test('ignores a repeated terminal call and changes nothing', async () => {
    const { sessionId, hostSessionId } = await owner('complete-repeat');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, 'image-unavailable', 'prepare-image');
    const before = await rowFor(requestId);

    at(60_000);
    const result = await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'failed',
      errorCategory: 'docker-unavailable',
      failedStep: 'create-machine',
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
        failedStep: 'prepare-image',
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
  });

  test('rejects a host failure at the claim step', async () => {
    const { sessionId, hostSessionId } = await owner('complete-claim-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      completeFailed(requestId, hostSessionId, 'image-unavailable', 'claim-host')
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    expect((await rowFor(requestId)).status).toBe('claimed');
  });

  test('rejects a session that does not hold the claim', async () => {
    const { sessionId, userId, hostSessionId } = await owner('complete-session');
    const otherHost = await createCliSessionFor(userId, 'complete-other-host');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);

    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: otherHost.cliSessionId,
        requestId,
        status: 'failed',
        errorCategory: 'image-unavailable',
        failedStep: 'prepare-image',
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED' } });
  });

  test('never stores a credential, a token or a command line in the row', async () => {
    const { sessionId, hostSessionId } = await owner('complete-no-secret');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await allStepsSucceeded(requestId, hostSessionId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: hostSessionId,
      requestId,
      status: 'ready',
      machineId: 'machine-no-secret',
    });

    const serialized = JSON.stringify(await rowFor(requestId));
    expect(serialized).not.toContain('crm_');
    const keys = Object.keys(await rowFor(requestId));
    expect(keys).not.toContain('credential');
    expect(keys).not.toContain('token');
    expect(keys).not.toContain('command');
  });
});

// ─── Time-based sweep and the nine categories ──────────────────────────────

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
    expect(row.queueDeadline).toBe(
      T0 + EPHEMERAL_START_LEASE_MS + 1 + EPHEMERAL_START_QUEUE_DEADLINE_MS
    );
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
    expect(row.failedStep).toBe('prepare-image');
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
    expect(row.failedStep).toBe('prepare-image');
    expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES['setup-timeout']);
    expect(row.attemptCount).toBe(1);
    expect(row.hostId).toBe('host-a');
    expect(row.queueDeadline).toBe(T0 + EPHEMERAL_START_QUEUE_DEADLINE_MS);
    expect(row.runDeadline).toBe(T0 + EPHEMERAL_START_RUN_DEADLINE_MS);
  });

  test('revokes the recorded credential on a setup timeout', async () => {
    const { sessionId, userId, hostSessionId } = await owner('sweep-revoke-timeout');
    const machineId = 'machine-timeout';
    await machineCredential(userId, 'sweep-revoke-timeout', machineId);
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await t.run((ctx) => ctx.db.patch('chatroom_ephemeralStartRequests', requestId, { machineId }));

    await sweepAt(EPHEMERAL_START_RUN_DEADLINE_MS + 1);

    const credential = await credentialFor(machineId);
    expect(credential?.revokedAt).toBe(T0 + EPHEMERAL_START_RUN_DEADLINE_MS + 1);
    expect(credential?.revokedReason).toBe('setup-timeout');
  });

  test('revokes the recorded credential on a lost lease', async () => {
    const { sessionId, userId, hostSessionId } = await owner('sweep-revoke-lease');
    const machineId = 'machine-lost';
    await machineCredential(userId, 'sweep-revoke-lease', machineId);
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await t.run((ctx) => ctx.db.patch('chatroom_ephemeralStartRequests', requestId, { machineId }));

    await sweepAt(EPHEMERAL_START_LEASE_MS + 1);

    expect((await rowFor(requestId)).status).toBe('queued');
    const credential = await credentialFor(machineId);
    expect(credential?.revokedAt).toBe(T0 + EPHEMERAL_START_LEASE_MS + 1);
    expect(credential?.revokedReason).toBe('start-request-lost');
  });

  test('revokes the recorded credential when host-lost fires at the third claim', async () => {
    const { sessionId, userId, hostSessionId } = await owner('sweep-revoke-host-lost');
    const machineId = 'machine-host-lost';
    await machineCredential(userId, 'sweep-revoke-host-lost', machineId);
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralStartRequests', requestId, {
        machineId,
        attemptCount: 3,
      })
    );

    await sweepAt(EPHEMERAL_START_LEASE_MS + 1);

    expect((await rowFor(requestId)).status).toBe('failed');
    const credential = await credentialFor(machineId);
    expect(credential?.revokedAt).toBe(T0 + EPHEMERAL_START_LEASE_MS + 1);
    expect(credential?.revokedReason).toBe('start-request-lost');
  });

  test.each([
    ['image-unavailable', 'prepare-image'],
    ['docker-unavailable', 'prepare-image'],
    ['docker-unavailable', 'create-machine'],
    ['credential-failed', 'deliver-credentials'],
    ['channel-failed', 'open-channel'],
    ['registration-failed', 'register-daemon'],
    ['credential-revoked', 'register-daemon'],
  ] as const)('stores %s at %s with the exact copy', async (category, failedStep) => {
    const { sessionId, hostSessionId } = await owner(`category-${category}-${failedStep}`);
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, category, failedStep);

    const row = await rowFor(requestId);
    expect(row.status).toBe('failed');
    expect(row.errorCategory).toBe(category);
    expect(row.failedStep).toBe(failedStep);
    expect(row.errorMessage).toBe(EPHEMERAL_START_ERROR_MESSAGES[category]);
  });
});

// ─── Retention, presence and delete ────────────────────────────────────────

describe('retention and presence', () => {
  test('deletes a terminal request after seven days', async () => {
    const { sessionId, hostSessionId } = await owner('retention-terminal');
    const requestId = await requestIdFor(sessionId);
    await claim(hostSessionId);
    await completeFailed(requestId, hostSessionId, 'image-unavailable', 'prepare-image');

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

describe('machine delete', () => {
  test('removes the machine start requests in the tombstone transaction', async () => {
    const { sessionId, userId } = await owner('delete-requests');
    const machineId = 'machine-delete-requests';
    const { cliSessionId } = await createCliSessionFor(userId, 'delete-requests');
    const { credential } = await mintCredential(cliSessionId, machineId);
    await registerWithCredential(credential, machineId);

    const requestId = await requestIdFor(sessionId);
    await claim(sessionId, 'delete-host');
    await t.run((ctx) => ctx.db.patch('chatroom_ephemeralStartRequests', requestId, { machineId }));

    const result = await t.mutation(api.machines.deleteEphemeralMachine, {
      sessionId,
      machineId,
    });
    expect(result).toEqual({ status: 'deleted' });

    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_ephemeralStartRequests')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .collect()
    );
    expect(rows).toEqual([]);
  });
});
