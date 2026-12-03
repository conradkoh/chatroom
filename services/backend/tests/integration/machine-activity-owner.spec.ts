/**
 * Room-owner authorization for daemon activity writes.
 *
 * A machine may only report activity into a room it belongs to (same owner).
 * Both activity entry points must refuse a foreign machine for a legacy row
 * with no machine id and for a stale row that still names that machine.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';

async function seedStatusRow(input: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId?: string;
  lastSeenAt: number;
}) {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: input.chatroomId,
      role: input.role,
      roleKind: 'persistent',
      status: 'waiting',
      projectedAt: 1,
      lastSeenAt: input.lastSeenAt,
      ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
    })
  );
}

async function setup(id: string) {
  const owner = await createTestSession(`${id}-owner`);
  const outsider = await createTestSession(`${id}-outsider`);
  const chatroomId = await createDuoTeamChatroom(owner.sessionId);
  const foreignMachine = `machine-${id}-foreign`;
  await registerMachineWithDaemon(outsider.sessionId, foreignMachine);
  const legacyRow = await seedStatusRow({
    chatroomId,
    role: 'builder',
    lastSeenAt: 100,
  });
  const staleRow = await seedStatusRow({
    chatroomId,
    role: 'planner',
    machineId: foreignMachine,
    lastSeenAt: 200,
  });
  return {
    owner,
    outsider,
    chatroomId,
    foreignMachine,
    legacyRow,
    staleRow,
  };
}

async function rowLastSeen(
  rowId: Id<'chatroom_agentRoleStatusReadModel'>
): Promise<number | undefined> {
  return (await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', rowId)))?.lastSeenAt;
}

describe('daemon activity room-owner authorization', () => {
  test('a foreign machine heartbeat cannot touch a legacy or stale row', async () => {
    const seeded = await setup('activity-heartbeat');

    for (const role of ['builder', 'planner']) {
      const result = await t.mutation(api.machines.recordAgentActivityHeartbeat, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        fact: {
          kind: 'activity',
          chatroomId: seeded.chatroomId,
          role,
          action: 'get-next-task:started',
          revisionKey: `heartbeat-${role}`,
          emittedAt: Date.now(),
        },
      });
      expect(result).toMatchObject({ skipped: true, rejectionReason: 'machine_not_room_owner' });
    }

    expect(await rowLastSeen(seeded.legacyRow)).toBe(100);
    expect(await rowLastSeen(seeded.staleRow)).toBe(200);
  });

  test('a foreign machine lifecycle activity cannot touch a legacy or stale row', async () => {
    const seeded = await setup('activity-lifecycle');

    for (const role of ['builder', 'planner']) {
      const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        fact: {
          kind: 'activity',
          chatroomId: seeded.chatroomId,
          role,
          action: 'get-next-task:started',
          revisionKey: `lifecycle-${role}`,
          emittedAt: Date.now(),
        },
      });
      expect(result).toMatchObject({ skipped: true, rejectionReason: 'machine_not_room_owner' });
    }

    expect(await rowLastSeen(seeded.legacyRow)).toBe(100);
    expect(await rowLastSeen(seeded.staleRow)).toBe(200);
  });
});
