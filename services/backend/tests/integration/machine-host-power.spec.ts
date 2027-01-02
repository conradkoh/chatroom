/**
 * Machine Host Power Integration Tests
 *
 * Covers the owner-gated host battery and AC power contract: one row per
 * machine, change-only writes, input validation, read scoping and the
 * projection delete on machine deletion.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { BACKEND_ERROR_CODES } from '../../config/errorCodes';
import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';

function readHostPowerRow(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineHostPower')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

describe('machine host power', () => {
  test('reportHostPower stores one row and getMachineHostPower returns it', async () => {
    const { sessionId } = await createTestSession('host-power-store');
    const machineId = 'machine-host-power-store';
    await registerMachineWithDaemon(sessionId, machineId);

    const report = await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 82,
      onAcPower: true,
    });
    expect(report).toEqual({ success: true });

    const reading = await t.query(api.machines.getMachineHostPower, { sessionId, machineId });
    expect(reading).toEqual({ batteryPercent: 82, onAcPower: true });

    const rows = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_machineHostPower')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .collect()
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.batteryPercent).toBe(82);
    expect(rows[0]?.onAcPower).toBe(true);
  });

  test('reportHostPower throws NOT_AUTHORIZED_MACHINE for another user and for an unregistered machine', async () => {
    const { sessionId: ownerSession } = await createTestSession('host-power-owner');
    const { sessionId: otherSession } = await createTestSession('host-power-other');
    const machineId = 'machine-host-power-foreign';
    await registerMachineWithDaemon(ownerSession, machineId);

    await expect(
      t.mutation(api.machines.reportHostPower, {
        sessionId: otherSession,
        machineId,
        batteryPercent: 50,
        onAcPower: false,
      })
    ).rejects.toMatchObject({ data: { code: BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE } });

    await expect(
      t.mutation(api.machines.reportHostPower, {
        sessionId: ownerSession,
        machineId: 'machine-host-power-missing',
        batteryPercent: 50,
        onAcPower: false,
      })
    ).rejects.toMatchObject({ data: { code: BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE } });

    expect(await readHostPowerRow(machineId)).toBeNull();
  });

  test('reportHostPower throws VALIDATION_ERROR for a non-integer, negative or over-100 batteryPercent', async () => {
    const { sessionId } = await createTestSession('host-power-validation');
    const machineId = 'machine-host-power-validation';
    await registerMachineWithDaemon(sessionId, machineId);

    for (const batteryPercent of [82.5, -1, 101]) {
      await expect(
        t.mutation(api.machines.reportHostPower, {
          sessionId,
          machineId,
          batteryPercent,
          onAcPower: true,
        })
      ).rejects.toMatchObject({ data: { code: BACKEND_ERROR_CODES.VALIDATION_ERROR } });
    }

    expect(await readHostPowerRow(machineId)).toBeNull();
  });

  test('an equal report returns { success: true, noop: true } and keeps updatedAt unchanged', async () => {
    const { sessionId } = await createTestSession('host-power-noop');
    const machineId = 'machine-host-power-noop';
    await registerMachineWithDaemon(sessionId, machineId);

    await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 64,
      onAcPower: false,
    });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_machineHostPower')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      if (!row) throw new Error('host power row not found');
      await ctx.db.patch('chatroom_machineHostPower', row._id, { updatedAt: 1_000 });
    });

    const repeat = await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 64,
      onAcPower: false,
    });

    expect(repeat).toEqual({ success: true, noop: true });
    expect((await readHostPowerRow(machineId))?.updatedAt).toBe(1_000);
  });

  test('an AC change or a percentage change patches the row and updates updatedAt', async () => {
    const { sessionId } = await createTestSession('host-power-patch');
    const machineId = 'machine-host-power-patch';
    await registerMachineWithDaemon(sessionId, machineId);

    await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 64,
      onAcPower: false,
    });
    const firstRow = await readHostPowerRow(machineId);
    if (!firstRow) throw new Error('host power row not found');
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_machineHostPower', firstRow._id, { updatedAt: 1_000 });
    });

    await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 64,
      onAcPower: true,
    });
    const afterAcChange = await readHostPowerRow(machineId);
    expect(afterAcChange?._id).toBe(firstRow._id);
    expect(afterAcChange?.onAcPower).toBe(true);
    expect(afterAcChange?.updatedAt).toBeGreaterThan(1_000);

    await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 63,
      onAcPower: true,
    });
    const afterPercentChange = await readHostPowerRow(machineId);
    expect(afterPercentChange?._id).toBe(firstRow._id);
    expect(afterPercentChange?.batteryPercent).toBe(63);

    const rows = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_machineHostPower')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .collect()
    );
    expect(rows).toHaveLength(1);
  });

  test('getMachineHostPower returns null without a row and for another user', async () => {
    const { sessionId } = await createTestSession('host-power-null');
    const { sessionId: otherSession } = await createTestSession('host-power-null-other');
    const machineId = 'machine-host-power-null';
    await registerMachineWithDaemon(sessionId, machineId);

    expect(await t.query(api.machines.getMachineHostPower, { sessionId, machineId })).toBeNull();

    await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 45,
      onAcPower: true,
    });

    expect(await t.query(api.machines.getMachineHostPower, { sessionId, machineId })).toEqual({
      batteryPercent: 45,
      onAcPower: true,
    });
    expect(
      await t.query(api.machines.getMachineHostPower, { sessionId: otherSession, machineId })
    ).toBeNull();
    expect(
      await t.query(api.machines.getMachineHostPower, {
        sessionId: 'host-power-invalid-session' as SessionId,
        machineId,
      })
    ).toBeNull();
  });

  test('deleting the machine removes the chatroom_machineHostPower row', async () => {
    const { sessionId } = await createTestSession('host-power-delete');
    const machineId = 'machine-host-power-delete';
    await registerMachineWithDaemon(sessionId, machineId);
    await t.mutation(api.machines.reportHostPower, {
      sessionId,
      machineId,
      batteryPercent: 55,
      onAcPower: true,
    });
    expect(await readHostPowerRow(machineId)).not.toBeNull();

    await t.mutation(api.machines.markDaemonOffline, { sessionId, machineId });
    const result = await t.mutation(api.machines.deleteMachine, { sessionId, machineId });

    expect(result.status).toBe('deleted');
    expect(await readHostPowerRow(machineId)).toBeNull();
  });
});
