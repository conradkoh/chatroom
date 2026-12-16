/**
 * Migration: ephemeral machine fleet retirement (Phase 1)
 *
 * Deletes retired ephemeral machine credentials and ephemeral machine rows,
 * unsets the retired setup machine id and clears Docker capability fields. The
 * spec runs on the real schema from `../test.setup`, so every insert also proves
 * that Phase 1 accepts the legacy shapes.
 */

import { beforeAll, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createTestSession } from '../tests/helpers/machine-credentials';

let ownerId: Id<'users'>;
let cliSessionDocId: Id<'cliSessions'>;

beforeAll(async () => {
  const { sessionId, userId } = await createTestSession('migration-ephemeral-fleet');
  ownerId = userId;
  cliSessionDocId = await t.run((ctx) =>
    ctx.db.insert('cliSessions', {
      sessionId: `cli-${sessionId}`,
      userId,
      isActive: true,
      createdAt: 1,
    })
  );
});

function insertRoom(name: string) {
  return t.run((ctx) => ctx.db.insert('chatroom_rooms', { status: 'active', ownerId, name }));
}

describe('migration: purgeEphemeralMachineCredentials', () => {
  test('deletes every credential row and is idempotent', async () => {
    const firstId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCredentials', {
        machineId: 'retired-machine-a',
        userId: ownerId,
        tokenHash: 'hash-a',
        delegatingCliSessionId: cliSessionDocId,
        createdAt: 1,
        revokedAt: 2,
        revokedReason: 'machine-deleted',
      })
    );
    const secondId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCredentials', {
        machineId: 'retired-machine-b',
        userId: ownerId,
        tokenHash: 'hash-b',
        delegatingCliSessionId: cliSessionDocId,
        createdAt: 1,
      })
    );

    await t.mutation(internal.migrations.purgeEphemeralMachineCredentials, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    expect(await t.run((ctx) => ctx.db.get('chatroom_machineCredentials', firstId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get('chatroom_machineCredentials', secondId))).toBeNull();

    await t.mutation(internal.migrations.purgeEphemeralMachineCredentials, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.query('chatroom_machineCredentials').collect())).toEqual([]);
  });
});

describe('migration: purgeEphemeralFleetMachines', () => {
  test('deletes ephemeral rows and their scoped data while keeping registered machines', async () => {
    const ephemeralId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machines', {
        machineId: 'retired-fleet-machine',
        userId: ownerId,
        hostname: 'ephemeral-old',
        os: 'linux',
        registeredAt: 1,
        type: 'ephemeral',
        fleetState: 'running',
        fleetImage: 'ghcr.io/conradkoh/chatroom-ephemeral:1.173.0',
        fleetCreatedAt: 1,
        fleetSyncedAt: 2,
      })
    );
    const registeredId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machines', {
        machineId: 'registered-machine',
        userId: ownerId,
        hostname: 'registered-host',
        os: 'darwin',
        registeredAt: 1,
      })
    );
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCapabilities', {
        machineId: 'retired-fleet-machine',
        lastSeenAt: 1,
        updatedAt: 1,
      })
    );
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineStatus', {
        machineId: 'retired-fleet-machine',
        status: 'online',
        lastTransitionAt: 1,
      })
    );
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineProjectRoots', {
        machineId: 'retired-fleet-machine',
        userId: ownerId,
        path: '/Users/proof/project',
        addedAt: 1,
      })
    );

    vi.useFakeTimers();
    try {
      await t.mutation(internal.migrations.purgeEphemeralFleetMachines, {
        cursor: null,
        batchSize: 100,
        reset: true,
      });

      // The migration transaction removes authority and schedules the batch
      // purge; the machine-scoped project root leaves in the scheduled work.
      expect(await t.run((ctx) => ctx.db.get('chatroom_machines', ephemeralId))).toBeNull();
      expect(
        await t.run((ctx) =>
          ctx.db
            .query('chatroom_machineProjectRoots')
            .withIndex('by_machineId', (q) => q.eq('machineId', 'retired-fleet-machine'))
            .first()
        )
      ).not.toBeNull();

      await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    } finally {
      vi.useRealTimers();
    }

    expect(await t.run((ctx) => ctx.db.get('chatroom_machines', registeredId))).not.toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machineCapabilities')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'retired-fleet-machine'))
          .first()
      )
    ).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machineStatus')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'retired-fleet-machine'))
          .first()
      )
    ).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machineProjectRoots')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'retired-fleet-machine'))
          .first()
      )
    ).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_machineId', (q) => q.eq('machineId', 'retired-fleet-machine'))
          .first()
      )
    ).toBeNull();

    // A second pass leaves the registered machine unchanged.
    await t.mutation(internal.migrations.purgeEphemeralFleetMachines, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_machines', registeredId))).not.toBeNull();
  });
});

describe('migration: unsetEphemeralSetupMachineId', () => {
  test('unsets the retired machine id and keeps the setup row', async () => {
    const parentId = await insertRoom('setup-parent');
    const childId = await insertRoom('setup-child');
    const setupId = await t.run((ctx) =>
      ctx.db.insert('chatroom_ephemeralSetups', {
        chatroomId: childId,
        parentChatroomId: parentId,
        userId: ownerId,
        idempotencyKey: 'setup-legacy',
        sourceMachineId: 'source-machine',
        sourceWorkingDir: '/tmp/source',
        machineId: 'retired-child-machine',
        copyCompletedAt: 10,
        createdAt: 1,
        updatedAt: 1,
      })
    );

    await t.mutation(internal.migrations.unsetEphemeralSetupMachineId, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run((ctx) => ctx.db.get('chatroom_ephemeralSetups', setupId));
    expect(after).not.toBeNull();
    expect(after).not.toHaveProperty('machineId');
    expect(after).toMatchObject({
      chatroomId: childId,
      parentChatroomId: parentId,
      copyCompletedAt: 10,
    });

    await t.mutation(internal.migrations.unsetEphemeralSetupMachineId, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_ephemeralSetups', setupId))).toEqual(after);
  });
});

describe('migration: unsetMachineDockerAvailability', () => {
  test('unsets both Docker capability fields and keeps the capability row', async () => {
    const capabilityId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCapabilities', {
        machineId: 'docker-reporting-machine',
        lastSeenAt: 5,
        dockerAvailable: true,
        dockerCheckedAt: 6,
        updatedAt: 1,
      })
    );
    const controlId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCapabilities', {
        machineId: 'plain-machine',
        lastSeenAt: 5,
        updatedAt: 1,
      })
    );
    const controlBefore = await t.run((ctx) =>
      ctx.db.get('chatroom_machineCapabilities', controlId)
    );

    await t.mutation(internal.migrations.unsetMachineDockerAvailability, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run((ctx) => ctx.db.get('chatroom_machineCapabilities', capabilityId));
    expect(after).not.toBeNull();
    expect(after).not.toHaveProperty('dockerAvailable');
    expect(after).not.toHaveProperty('dockerCheckedAt');
    expect(after).toMatchObject({ machineId: 'docker-reporting-machine', lastSeenAt: 5 });
    expect(await t.run((ctx) => ctx.db.get('chatroom_machineCapabilities', controlId))).toEqual(
      controlBefore
    );

    await t.mutation(internal.migrations.unsetMachineDockerAvailability, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_machineCapabilities', capabilityId))).toEqual(
      after
    );
  });
});

describe('legacy stored literals remain readable', () => {
  test('the start-request get query returns a legacy six-step row', async () => {
    const { sessionId, userId } = await createTestSession('migration-legacy-read');
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_ephemeralStartRequests', {
        userId,
        idempotencyKey: 'legacy-row',
        status: 'failed',
        steps: [
          { id: 'claim-host', state: 'succeeded' },
          { id: 'prepare-image', state: 'failed' },
          { id: 'deliver-credentials', state: 'skipped' },
          { id: 'create-machine', state: 'skipped' },
          { id: 'open-channel', state: 'skipped' },
          { id: 'register-daemon', state: 'skipped' },
        ],
        attemptCount: 1,
        hostId: 'legacy-host',
        hostName: 'legacy-host',
        queueDeadline: 1,
        errorCategory: 'docker-unavailable',
        failedStep: 'prepare-image',
        errorMessage: 'legacy copy',
        createdAt: 1,
        updatedAt: 1,
      })
    );

    const view = await t.query(api.ephemeralStarts.get, { sessionId, requestId: legacyId });
    expect(view?.steps).toHaveLength(6);
    expect(view?.errorCategory).toBe('docker-unavailable');
  });
});
