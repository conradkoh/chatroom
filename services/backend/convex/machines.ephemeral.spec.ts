/**
 * machines.ephemeral — the ephemeral machine mirror contract.
 *
 * Covers the host-to-backend mirror write, the type and ownership guards, the
 * tombstone rule, deletion through the shared tombstone-first path, the query
 * projections, the daemon-oriented query filters, and the 90-day cleanup scan.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { MACHINE_SCOPED_TABLES } from '../src/domain/usecase/machine/machine-scoped-tables';
import { t } from '../test.setup';
import {
  createCliSessionFor,
  credentialRowsFor,
  mintCredential,
  registerWithCredential,
} from '../tests/helpers/machine-credentials';

const NINETY_ONE_DAYS_MS = 91 * 24 * 60 * 60 * 1000;
const FLEET_IMAGE = 'chatroom-ephemeral:1.166.0';

type WriteOverrides = Partial<{
  hostname: string;
  os: string;
  fleetState: 'running' | 'stopped';
  fleetImage: string;
  fleetCreatedAt: number;
}>;

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId };
}

function writeEphemeral(sessionId: SessionId, machineId: string, overrides: WriteOverrides = {}) {
  const base = {
    sessionId,
    machineId,
    hostname: 'ephemeral-host',
    os: 'darwin',
    fleetState: 'running' as const,
    fleetImage: FLEET_IMAGE,
    fleetCreatedAt: Date.now() - 60_000,
  };
  return t.mutation(api.machines.writeEphemeralMachine, { ...base, ...overrides });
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

async function machineRowsForUser(userId: Id<'users'>) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .collect()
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

/** Non-zero machine-scoped rows for a machine, keyed by table. */
async function machineScopedRowCounts(
  machineId: string,
  userId: Id<'users'>
): Promise<Record<string, number>> {
  return t.run(async (ctx) => {
    const counts: Record<string, number> = {};
    for (const entry of MACHINE_SCOPED_TABLES) {
      if (entry.table === 'chatroom_machines') continue;
      counts[entry.table] = (await entry.take(ctx, { machineId, userId }, 100)).length;
    }
    return counts;
  });
}

async function workspaceRowCount(machineId: string): Promise<number> {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_machine', (q) => q.eq('machineId', machineId))
      .collect();
    return rows.length;
  });
}

// ─── 1. Mirror write ─────────────────────────────────────────────────────────

describe('machines.writeEphemeralMachine', () => {
  test('rejects an unauthenticated call', async () => {
    await expect(
      t.mutation(api.machines.writeEphemeralMachine, {
        sessionId: 'not-a-real-session' as SessionId,
        machineId: 'ephemeral-unauthenticated',
        hostname: 'ephemeral-host',
        os: 'darwin',
        fleetState: 'running',
        fleetImage: FLEET_IMAGE,
        fleetCreatedAt: Date.now(),
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
  });

  test('inserts one ephemeral row and no machine-scoped projection rows', async () => {
    const { sessionId } = await createTestSession('ephemeral-write-insert');
    const machineId = 'ephemeral-write-insert';
    const fleetCreatedAt = Date.now() - 60_000;

    const result = await writeEphemeral(sessionId, machineId, { fleetCreatedAt });
    expect(result).toEqual({ status: 'written' });

    const row = await machineRow(machineId);
    expect(row).not.toBeNull();
    expect(row!.type).toBe('ephemeral');
    expect(row!.fleetState).toBe('running');
    expect(row!.fleetImage).toBe(FLEET_IMAGE);
    expect(row!.fleetCreatedAt).toBe(fleetCreatedAt);
    expect(row!.fleetSyncedAt).toBeGreaterThan(0);
    expect(row!.hostname).toBe('ephemeral-host');
    expect(row!.os).toBe('darwin');
    expect(row!.registeredAt).toBeGreaterThan(0);
    expect(row!.alias).toBeUndefined();

    const userId = await userIdFor(sessionId);
    const counts = await machineScopedRowCounts(machineId, userId);
    for (const [table, count] of Object.entries(counts)) {
      expect(count, table).toBe(0);
    }
    expect(await workspaceRowCount(machineId)).toBe(0);
  });

  test('a repeat write patches the same row, advances fleetSyncedAt and keeps the alias', async () => {
    const { sessionId } = await createTestSession('ephemeral-write-repeat');
    const machineId = 'ephemeral-write-repeat';
    const userId = await userIdFor(sessionId);

    await writeEphemeral(sessionId, machineId);
    await t.mutation(api.machines.setMachineAlias, {
      sessionId,
      machineId,
      alias: 'my ephemeral machine',
    });
    // Force a stale timestamp so the next write proves it advances the field.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      await ctx.db.patch(row!._id, { fleetSyncedAt: 1 });
    });

    const result = await writeEphemeral(sessionId, machineId, { fleetState: 'stopped' });
    expect(result).toEqual({ status: 'written' });

    const rows = await machineRowsForUser(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].fleetState).toBe('stopped');
    expect(rows[0].fleetSyncedAt).toBeGreaterThan(1);
    expect(rows[0].alias).toBe('my ephemeral machine');
  });

  test('refuses a machineId held by a registered row and changes nothing', async () => {
    const { sessionId } = await createTestSession('ephemeral-write-registered');
    const machineId = 'ephemeral-write-registered';
    await registerMachine(sessionId, machineId);

    await expect(writeEphemeral(sessionId, machineId)).rejects.toMatchObject({
      data: { code: 'MACHINE_TYPE_CONFLICT' },
    });

    const row = await machineRow(machineId);
    expect(row!.type).toBeUndefined();
    expect(row!.hostname).toBe('registered-host');
    expect(row!.fleetState).toBeUndefined();
    expect(row!.fleetSyncedAt).toBeUndefined();
  });

  test("refuses another user's ephemeral row and changes nothing", async () => {
    const { sessionId: sessionA } = await createTestSession('ephemeral-write-owner-a');
    const { sessionId: sessionB } = await createTestSession('ephemeral-write-owner-b');
    const machineId = 'ephemeral-write-owner';

    await writeEphemeral(sessionA, machineId, { fleetState: 'running' });

    await expect(
      writeEphemeral(sessionB, machineId, { fleetState: 'stopped' })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });

    const row = await machineRow(machineId);
    expect(row!.fleetState).toBe('running');
  });

  test('skips a write while a purging tombstone exists and inserts nothing', async () => {
    const { sessionId } = await createTestSession('ephemeral-write-tombstone');
    const machineId = 'ephemeral-write-tombstone';
    const userId = await userIdFor(sessionId);
    const now = Date.now();

    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineDeletions', {
        machineId,
        userId,
        initiatedBy: 'system',
        status: 'purging',
        requestedAt: now,
        updatedAt: now,
        batchCount: 0,
        restartCount: 0,
        deletedRowCount: 0,
        detachedWorkspaceCount: 0,
      })
    );

    const result = await writeEphemeral(sessionId, machineId);
    expect(result).toEqual({ status: 'skipped' });
    expect(await machineRow(machineId)).toBeNull();
  });

  test('rejects an invalid fleetCreatedAt', async () => {
    const { sessionId } = await createTestSession('ephemeral-write-validation');

    await expect(
      writeEphemeral(sessionId, 'ephemeral-write-validation', { fleetCreatedAt: 0 })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    expect(await machineRow('ephemeral-write-validation')).toBeNull();
  });

  test('rejects a fleetCreatedAt beyond the clock tolerance', async () => {
    const { sessionId } = await createTestSession('ephemeral-write-future');
    const machineId = 'ephemeral-write-future';

    await expect(
      writeEphemeral(sessionId, machineId, { fleetCreatedAt: Date.now() + 10 * 60 * 1000 })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    expect(await machineRow(machineId)).toBeNull();
  });
});

// ─── 2. Query projections and filters ────────────────────────────────────────

describe('machine query projections', () => {
  test('getUserMachines normalizes registered rows and projects fleet state', async () => {
    const { sessionId } = await createTestSession('ephemeral-projection');
    const registeredId = 'projection-registered';
    const ephemeralId = 'projection-ephemeral';

    await registerMachine(sessionId, registeredId);
    const createdAt = Date.now() - 120_000;
    await writeEphemeral(sessionId, ephemeralId, {
      fleetState: 'stopped',
      fleetCreatedAt: createdAt,
    });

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
    expect(ephemeral.fleet).toMatchObject({
      state: 'stopped',
      image: FLEET_IMAGE,
      createdAt,
    });
    expect(ephemeral.fleet.syncedAt).toBeGreaterThan(0);
  });

  test('daemon-oriented queries include ephemeral rows for status and last seen', async () => {
    const { sessionId } = await createTestSession('ephemeral-query-filters');
    const registeredId = 'filter-registered';
    const ephemeralId = 'filter-ephemeral';

    await registerMachine(sessionId, registeredId);
    await writeEphemeral(sessionId, ephemeralId);

    // Stable identity and usage stay registered-only.
    const list = await t.query(api.machines.listMachines, { sessionId });
    expect(list.machines.map((machine) => machine.machineId)).toEqual([registeredId]);

    const usage = await t.query(api.machines.getMachineUsage, { sessionId });
    expect(usage.machines.map((machine) => machine.machineId)).toEqual([registeredId]);

    // Status and last seen now include the ephemeral row. It has no status or
    // liveness row yet, so it reads offline with no last-seen value.
    const connectivity = await t.query(api.machines.listMachineConnectivity, { sessionId });
    expect(connectivity.machines).toContainEqual({ machineId: ephemeralId, connected: false });

    const lastSeen = await t.query(api.machines.listMachineLastSeen, { sessionId });
    expect(lastSeen.machines).toContainEqual({ machineId: ephemeralId, lastSeenAt: null });
  });
});

// ─── 3. Deletion ─────────────────────────────────────────────────────────────

describe('machines.deleteEphemeralMachine', () => {
  test('deletes the row through the tombstone-first path', async () => {
    const { sessionId } = await createTestSession('ephemeral-delete');
    const machineId = 'ephemeral-delete';
    await writeEphemeral(sessionId, machineId);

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
    await writeEphemeral(sessionId, machineId);

    const userId = await userIdFor(sessionId);
    const { cliSessionId } = await createCliSessionFor(userId, 'ephemeral-delete-online');
    const { credential } = await mintCredential(cliSessionId, machineId);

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
    await writeEphemeral(sessionId, machineId);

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
    await writeEphemeral(sessionA, machineId);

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
    await writeEphemeral(sessionId, machineId);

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

// ─── 4. 90-day cleanup ───────────────────────────────────────────────────────

describe('chatroomCleanup.cleanupMachines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function insertCapability(machineId: string, lastSeenAt: number): Promise<void> {
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCapabilities', {
        machineId,
        lastSeenAt,
        updatedAt: lastSeenAt,
      })
    );
  }

  test('expires an ephemeral row through its stale capability row and leaves a fresh one alone', async () => {
    const { sessionId } = await createTestSession('ephemeral-cleanup');
    const staleId = 'ephemeral-cleanup-stale';
    const freshId = 'ephemeral-cleanup-fresh';
    const registeredId = 'ephemeral-cleanup-registered';

    await writeEphemeral(sessionId, staleId);
    await writeEphemeral(sessionId, freshId);
    await registerMachine(sessionId, registeredId);
    // A registering daemon writes the capability row; the registered machine got
    // one from `register`, and the ephemeral rows get one here to prove the scan.
    await insertCapability(staleId, Date.now() - NINETY_ONE_DAYS_MS);
    await insertCapability(freshId, Date.now());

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
    await writeEphemeral(sessionId, machineId);

    await t.mutation(internal.chatroomCleanup.cleanupMachines, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());

    expect(await machineRow(machineId)).not.toBeNull();
    expect(await latestTombstone(machineId)).toBeNull();
  });
});
