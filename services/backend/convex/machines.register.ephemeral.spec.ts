/**
 * machines.register with a machine credential — registration and in-place upgrade.
 *
 * A credential registers one ephemeral row, keeps it on a repeat registration, and
 * upgrades a slice 2 mirror row without changing its id or alias. A host session
 * still cannot register an ephemeral id, and a credential cannot claim a registered
 * row or another user's row.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  capabilityRow,
  createCliSessionFor,
  createTestSession,
  FLEET_IMAGE,
  machineRow,
  machineStatus,
  mintCredential,
  registerWithCredential,
} from '../tests/helpers/machine-credentials';

const now = () => Date.now();

function registerAsSession(sessionId: SessionId, machineId: string, hostname = 'host-a') {
  return t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname,
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
}

/** Insert the row shape that slice 2 wrote, with no writer left in the codebase. */
function insertSlice2Row(userId: Id<'users'>, machineId: string, fleetCreatedAt: number) {
  return t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId,
      userId,
      hostname: 'slice-2-host',
      os: 'darwin',
      registeredAt: Date.now(),
      type: 'ephemeral',
      fleetState: 'running',
      fleetImage: FLEET_IMAGE,
      fleetCreatedAt,
      fleetSyncedAt: Date.now(),
    })
  );
}

async function rowsForUser(userId: Id<'users'>) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .collect()
  );
}

describe('machines.register with a machine credential', () => {
  test('inserts one ephemeral row with the fleet fields and a capability row', async () => {
    const { userId } = await createTestSession('reg-ephemeral-new');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-ephemeral-new');
    const machineId = 'reg-ephemeral-new-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);
    const fleetCreatedAt = now() - 60_000;

    await expect(
      registerWithCredential(credential, machineId, { fleetCreatedAt })
    ).resolves.toEqual({ machineId, isNew: true });

    const row = await machineRow(machineId);
    expect(row).not.toBeNull();
    expect(row!.type).toBe('ephemeral');
    expect(row!.userId).toBe(userId);
    expect(row!.fleetImage).toBe(FLEET_IMAGE);
    expect(row!.fleetCreatedAt).toBe(fleetCreatedAt);
    expect(row!.hostname).toBe('ephemeral-a1b2c3');
    expect(row!.os).toBe('linux');
    expect(await capabilityRow(machineId)).not.toBeNull();
    expect(await rowsForUser(userId)).toHaveLength(1);
  });

  test('projects fleet.image and fleet.createdAt for the registered row', async () => {
    const { sessionId, userId } = await createTestSession('reg-ephemeral-projection');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-ephemeral-projection');
    const machineId = 'reg-ephemeral-projection-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);
    const fleetCreatedAt = now() - 120_000;

    await registerWithCredential(credential, machineId, { fleetCreatedAt });

    const { machines } = await t.query(api.machines.getUserMachines, { sessionId });
    const machine = machines.find((row) => row.machineId === machineId);
    expect(machine?.type).toBe('ephemeral');
    if (machine?.type !== 'ephemeral') throw new Error('expected an ephemeral machine');
    expect(machine.fleet.image).toBe(FLEET_IMAGE);
    expect(machine.fleet.createdAt).toBe(fleetCreatedAt);
  });

  test('a repeat registration patches one row and keeps the type and alias', async () => {
    const { sessionId, userId } = await createTestSession('reg-ephemeral-repeat');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-ephemeral-repeat');
    const machineId = 'reg-ephemeral-repeat-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);

    await registerWithCredential(credential, machineId);
    await t.mutation(api.machines.setMachineAlias, {
      sessionId,
      machineId,
      alias: 'repeat machine',
    });
    await registerWithCredential(credential, machineId, { hostname: 'ephemeral-restarted' });

    const rows = await rowsForUser(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe('ephemeral');
    expect(rows[0]!.alias).toBe('repeat machine');
    expect(rows[0]!.hostname).toBe('ephemeral-restarted');

    const capabilities = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_machineCapabilities')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .collect()
    );
    expect(capabilities).toHaveLength(1);
  });

  test('refuses a registered row and changes nothing', async () => {
    const { userId } = await createTestSession('reg-ephemeral-registered');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-ephemeral-registered');
    const machineId = 'reg-ephemeral-registered-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);

    await registerAsSession(cliSessionId, machineId, 'registered-host');
    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'MACHINE_TYPE_CONFLICT' },
    });

    const row = await machineRow(machineId);
    expect(row!.type).toBeUndefined();
    expect(row!.hostname).toBe('registered-host');
    expect(row!.fleetImage).toBeUndefined();
  });

  test('a host session cannot register an ephemeral row', async () => {
    const { userId } = await createTestSession('reg-session-on-ephemeral');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-session-on-ephemeral');
    const machineId = 'reg-session-on-ephemeral-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);
    await registerWithCredential(credential, machineId);

    await expect(registerAsSession(cliSessionId, machineId, 'host-session')).rejects.toMatchObject({
      data: { code: 'MACHINE_TYPE_CONFLICT' },
    });
    expect((await machineRow(machineId))!.hostname).toBe('ephemeral-a1b2c3');
  });

  test('upgrades a slice 2 mirror row in place and keeps the alias', async () => {
    const { sessionId, userId } = await createTestSession('reg-ephemeral-upgrade');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-ephemeral-upgrade');
    const machineId = 'reg-ephemeral-upgrade-machine';

    await insertSlice2Row(userId, machineId, now() - 300_000);
    await t.mutation(api.machines.setMachineAlias, {
      sessionId,
      machineId,
      alias: 'slice two machine',
    });
    const before = await machineRow(machineId);
    const { credential } = await mintCredential(cliSessionId, machineId);

    await registerWithCredential(credential, machineId);

    const after = await machineRow(machineId);
    expect(after!._id).toBe(before!._id);
    expect(after!.type).toBe('ephemeral');
    expect(after!.alias).toBe('slice two machine');
    expect(await rowsForUser(userId)).toHaveLength(1);
    expect(await capabilityRow(machineId)).not.toBeNull();

    await t.mutation(api.machines.markDaemonOnline, {
      sessionId: credential as SessionId,
      machineId,
    });
    expect((await machineStatus(machineId))!.status).toBe('online');

    const connectivity = await t.query(api.machines.listMachineConnectivity, { sessionId });
    expect(connectivity.machines).toContainEqual({ machineId, connected: true });
  });

  test("refuses another user's row and changes nothing", async () => {
    const { userId: ownerId } = await createTestSession('reg-owner');
    const { userId: otherId } = await createTestSession('reg-other');
    const machineId = 'reg-other-users-machine';

    // Mint first: the mint refuses an id another user already owns, so the row
    // must appear after the mint to exercise the register guard.
    const { cliSessionId } = await createCliSessionFor(otherId, 'reg-other');
    const { credential } = await mintCredential(cliSessionId, machineId);
    await registerAsSession('reg-owner' as SessionId, machineId, 'owner-host');

    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'NOT_AUTHORIZED_MACHINE' },
    });
    expect((await machineRow(machineId))!.hostname).toBe('owner-host');
    expect(await rowsForUser(ownerId)).toHaveLength(1);
  });

  test('refuses a new row while a purging tombstone exists', async () => {
    const { userId } = await createTestSession('reg-ephemeral-tombstone');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-ephemeral-tombstone');
    const machineId = 'reg-ephemeral-tombstone-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);
    const timestamp = now();

    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineDeletions', {
        machineId,
        userId,
        initiatedBy: 'system',
        status: 'purging',
        requestedAt: timestamp,
        updatedAt: timestamp,
        batchCount: 0,
        restartCount: 0,
        deletedRowCount: 0,
        detachedWorkspaceCount: 0,
      })
    );

    await expect(registerWithCredential(credential, machineId)).rejects.toMatchObject({
      data: { code: 'MACHINE_DELETION_IN_PROGRESS' },
    });
    expect(await machineRow(machineId)).toBeNull();
  });

  test('refuses fleet fields from a session and writes nothing', async () => {
    const { sessionId } = await createTestSession('reg-fleet-session');
    const machineId = 'reg-fleet-session-machine';

    await expect(
      t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'host-a',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
        fleetImage: FLEET_IMAGE,
      })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    expect(await machineRow(machineId)).toBeNull();
  });

  test('refuses an oversized fleet image from a credential', async () => {
    const { userId } = await createTestSession('reg-fleet-image');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-fleet-image');
    const machineId = 'reg-fleet-image-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);

    await expect(
      registerWithCredential(credential, machineId, { fleetImage: 'i'.repeat(513) })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    expect(await machineRow(machineId)).toBeNull();
  });

  test('refuses a fleet creation time more than five minutes ahead', async () => {
    const { userId } = await createTestSession('reg-fleet-clock');
    const { cliSessionId } = await createCliSessionFor(userId, 'reg-fleet-clock');
    const machineId = 'reg-fleet-clock-machine';
    const { credential } = await mintCredential(cliSessionId, machineId);

    await expect(
      registerWithCredential(credential, machineId, { fleetCreatedAt: now() + 6 * 60_000 })
    ).rejects.toMatchObject({ data: { code: 'VALIDATION_ERROR' } });
    expect(await machineRow(machineId)).toBeNull();
  });
});
