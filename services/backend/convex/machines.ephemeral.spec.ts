/**
 * machines.ephemeral — deletion, projections and cleanup for ephemeral rows.
 *
 * The slice 3 in-machine daemon writes an ephemeral row through
 * `machines.register` with a machine credential. These cases create that row the
 * same way, then cover the host delete path, the query projections and the
 * 90-day cleanup. The slice 2 mirror write is retired.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  createCliSessionFor,
  credentialRowsFor,
  mintCredential,
  registerWithCredential,
} from '../tests/helpers/machine-credentials';

const NINETY_ONE_DAYS_MS = 91 * 24 * 60 * 60 * 1000;
const FLEET_IMAGE = 'chatroom-ephemeral:1.166.0';

interface EphemeralOptions {
  fleetCreatedAt?: number;
}

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId! };
}

async function userIdFor(sessionId: SessionId): Promise<Id<'users'>> {
  return t.run(async (ctx) => {
    const session = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .first();
    if (!session) throw new Error(`No session for ${sessionId}`);
    return session.userId;
  });
}

async function machineRow(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

async function latestTombstone(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineDeletions')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .order('desc')
      .first()
  );
}

async function registerMachine(sessionId: SessionId, machineId: string): Promise<void> {
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'registered-host',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
}

/** Create one ephemeral row the way the in-machine daemon does. */
async function createEphemeralMachine(
  sessionId: SessionId,
  machineId: string,
  options: EphemeralOptions = {}
): Promise<{ credential: string; userId: Id<'users'> }> {
  const userId = await userIdFor(sessionId);
  const { cliSessionId } = await createCliSessionFor(userId, machineId);
  const { credential } = await mintCredential(cliSessionId, machineId);
  await registerWithCredential(credential, machineId, options);
  return { credential, userId };
}

async function setCapabilityLastSeen(machineId: string, lastSeenAt: number): Promise<void> {
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query('chatroom_machineCapabilities')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    if (!row) throw new Error(`No capability row for ${machineId}`);
    await ctx.db.patch(row._id, { lastSeenAt, updatedAt: lastSeenAt });
  });
}

// ─── 1. Query projections and filters ────────────────────────────────────────

describe('machine query projections', () => {
  test('getUserMachines normalizes registered rows and projects the ephemeral fleet fields', async () => {
    const { sessionId } = await createTestSession('ephemeral-projection');
    const registeredId = 'projection-registered';
    const ephemeralId = 'projection-ephemeral';

    await registerMachine(sessionId, registeredId);
    const createdAt = Date.now() - 120_000;
    await createEphemeralMachine(sessionId, ephemeralId, { fleetCreatedAt: createdAt });

    const { machines } = await t.query(api.machines.getUserMachines, { sessionId });
    expect(machines).toHaveLength(2);

    const registered = machines.find((machine) => machine.machineId === registeredId)!;
    expect(registered).toMatchObject({
      machineId: registeredId,
      hostname: 'registered-host',
      os: 'linux',
    });
    expect(registered.type).toBe('registered');
    expect(registered.registeredAt).toBeGreaterThan(0);
    expect('fleet' in registered).toBe(false);

    const ephemeral = machines.find((machine) => machine.machineId === ephemeralId)!;
    expect(ephemeral.type).toBe('ephemeral');
    // The union is discriminated: `fleet` is required once `type` is 'ephemeral'.
    if (ephemeral.type !== 'ephemeral') throw new Error('expected an ephemeral machine');
    expect(ephemeral.fleet.image).toBe(FLEET_IMAGE);
    expect(ephemeral.fleet.createdAt).toBe(createdAt);
  });

  test('daemon-oriented queries include ephemeral rows for status and last seen', async () => {
    const { sessionId } = await createTestSession('ephemeral-query-filters');
    const registeredId = 'filter-registered';
    const ephemeralId = 'filter-ephemeral';

    await registerMachine(sessionId, registeredId);
    await createEphemeralMachine(sessionId, ephemeralId);

    // Stable identity and usage stay registered-only.
    const list = await t.query(api.machines.listMachines, { sessionId });
    expect(list.machines.map((machine) => machine.machineId)).toEqual([registeredId]);

    const usage = await t.query(api.machines.getMachineUsage, { sessionId });
    expect(usage.machines.map((machine) => machine.machineId)).toEqual([registeredId]);

    // Status and last seen include the ephemeral row. It has no status or
    // liveness row yet, so it reads offline with no last-seen value.
    const connectivity = await t.query(api.machines.listMachineConnectivity, { sessionId });
    expect(connectivity.machines).toContainEqual({ machineId: ephemeralId, connected: false });

    const lastSeen = await t.query(api.machines.listMachineLastSeen, { sessionId });
    expect(lastSeen.machines).toContainEqual({ machineId: ephemeralId, lastSeenAt: null });
  });
});

// ─── 2. Deletion ─────────────────────────────────────────────────────────────

describe('machines.deleteEphemeralMachine', () => {
  test('deletes the row through the tombstone-first path', async () => {
    const { sessionId } = await createTestSession('ephemeral-delete');
    const machineId = 'ephemeral-delete';
    await createEphemeralMachine(sessionId, machineId);

    const result = await t.mutation(api.machines.deleteEphemeralMachine, { sessionId, machineId });
    expect(result).toEqual({ status: 'deleted' });
    expect(await machineRow(machineId)).toBeNull();

    const tombstone = await latestTombstone(machineId);
    expect(tombstone).not.toBeNull();
    expect(tombstone!.initiatedBy).toBe('user');
    expect(tombstone!.status).toBe('completed');
  });

  test('deletes a machine whose status reads online and revokes its credential', async () => {
    const { sessionId } = await createTestSession('ephemeral-delete-online');
    const machineId = 'ephemeral-delete-online';
    const { credential } = await createEphemeralMachine(sessionId, machineId);

    // A real in-machine daemon leaves the row online. The host already stopped the
    // container when it calls this path, so the status must not block the delete.
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineStatus', {
        machineId,
        status: 'online',
        lastTransitionAt: Date.now(),
      })
    );

    const result = await t.mutation(api.machines.deleteEphemeralMachine, { sessionId, machineId });
    expect(result).toEqual({ status: 'deleted' });
    expect(await machineRow(machineId)).toBeNull();

    const tombstone = await latestTombstone(machineId);
    expect(tombstone).not.toBeNull();
    expect(tombstone!.initiatedBy).toBe('user');

    // The inline purge may already remove the credential row; either way no active
    // credential survives the delete transaction.
    const active = (await credentialRowsFor(machineId)).filter(
      (row) => row.revokedAt === undefined
    );
    expect(active).toEqual([]);

    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHENTICATED' },
    });
  });

  test('returns already_deleted for a repeat or an absent row', async () => {
    const { sessionId } = await createTestSession('ephemeral-delete-repeat');
    const machineId = 'ephemeral-delete-repeat';
    await createEphemeralMachine(sessionId, machineId);

    await t.mutation(api.machines.deleteEphemeralMachine, { sessionId, machineId });
    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, { sessionId, machineId })
    ).resolves.toEqual({ status: 'already_deleted' });
    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, {
        sessionId,
        machineId: 'ephemeral-delete-never-existed',
      })
    ).resolves.toEqual({ status: 'already_deleted' });
  });

  test('refuses to delete a registered row', async () => {
    const { sessionId } = await createTestSession('ephemeral-delete-registered');
    const machineId = 'ephemeral-delete-registered';
    await registerMachine(sessionId, machineId);

    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, { sessionId, machineId })
    ).rejects.toMatchObject({ data: { code: 'MACHINE_TYPE_CONFLICT' } });
    expect(await machineRow(machineId)).not.toBeNull();
  });

  test("refuses another user's ephemeral row", async () => {
    const { sessionId: sessionA } = await createTestSession('ephemeral-delete-owner-a');
    const { sessionId: sessionB } = await createTestSession('ephemeral-delete-owner-b');
    const machineId = 'ephemeral-delete-owner';
    await createEphemeralMachine(sessionA, machineId);

    await expect(
      t.mutation(api.machines.deleteEphemeralMachine, { sessionId: sessionB, machineId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });
    expect(await machineRow(machineId)).not.toBeNull();
  });
});

describe('machines.deleteMachine', () => {
  test('refuses an ephemeral row and points at the fleet command', async () => {
    const { sessionId } = await createTestSession('ephemeral-delete-registered-path');
    const machineId = 'ephemeral-delete-registered-path';
    await createEphemeralMachine(sessionId, machineId);

    const failure = await t
      .mutation(api.machines.deleteMachine, { sessionId, machineId })
      .catch((error: unknown) => error);
    const data = (failure as { data?: { code?: string; message?: string } }).data;

    expect(data?.code).toBe('MACHINE_TYPE_CONFLICT');
    expect(data?.message).toContain('chatroom ephemeral machine delete');
    expect(await machineRow(machineId)).not.toBeNull();
    expect(await latestTombstone(machineId)).toBeNull();
  });
});

// ─── 3. 90-day cleanup ───────────────────────────────────────────────────────

describe('chatroomCleanup.cleanupMachines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('expires an ephemeral row through its stale capability row and leaves a fresh one alone', async () => {
    const { sessionId } = await createTestSession('ephemeral-cleanup');
    const staleId = 'ephemeral-cleanup-stale';
    const freshId = 'ephemeral-cleanup-fresh';
    const registeredId = 'ephemeral-cleanup-registered';

    await createEphemeralMachine(sessionId, staleId);
    await createEphemeralMachine(sessionId, freshId);
    await registerMachine(sessionId, registeredId);
    // The registering daemon writes the capability row; age one row and keep one
    // fresh to prove the capability scan covers ephemeral rows.
    await setCapabilityLastSeen(staleId, Date.now() - NINETY_ONE_DAYS_MS);
    await setCapabilityLastSeen(freshId, Date.now());

    await t.mutation(internal.chatroomCleanup.cleanupMachines, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());

    expect(await machineRow(staleId)).toBeNull();
    const tombstone = await latestTombstone(staleId);
    expect(tombstone).not.toBeNull();
    expect(tombstone!.initiatedBy).toBe('system');
    expect(tombstone!.status).toBe('completed');

    const fresh = await machineRow(freshId);
    expect(fresh).not.toBeNull();
    expect(await latestTombstone(freshId)).toBeNull();

    const registered = await machineRow(registeredId);
    expect(registered).not.toBeNull();
    expect(await latestTombstone(registeredId)).toBeNull();
  });

  test('leaves an ephemeral row with no capability row alone', async () => {
    const { sessionId } = await createTestSession('ephemeral-cleanup-no-capability');
    const machineId = 'ephemeral-cleanup-no-capability';
    const userId = await userIdFor(sessionId);
    // A slice 2 row that never registered has no capability row and no writer.
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machines', {
        machineId,
        userId,
        hostname: 'slice-2-host',
        os: 'darwin',
        registeredAt: Date.now(),
        type: 'ephemeral',
        fleetImage: FLEET_IMAGE,
        fleetCreatedAt: Date.now(),
      })
    );

    await t.mutation(internal.chatroomCleanup.cleanupMachines, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());

    expect(await machineRow(machineId)).not.toBeNull();
    expect(await latestTombstone(machineId)).toBeNull();
  });
});
