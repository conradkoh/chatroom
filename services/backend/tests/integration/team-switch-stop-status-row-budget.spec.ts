/**
 * Marked team-switch stop completion status-row scope and budget.
 *
 * A completion fact that reports its stopped targets reads only those target
 * rows, so unrelated rows in the same room and machine cannot block it and do
 * not change. A legacy fact without targets keeps the room-scoped preflight:
 * a machine with many rows in other rooms completes, and a room that itself
 * exceeds the budget returns the typed limit error before any write.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { registerWorkspace as registerWorkspaceUseCase } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';

let counter = 0;
function unique(prefix: string): string {
  return `${prefix}-${++counter}-${Date.now()}`;
}

type StatusValue = 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';

async function seedStatusRow(input: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  status: StatusValue;
  observedPid?: number;
  workingDir?: string;
}) {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: input.chatroomId,
      role: input.role,
      roleKind: 'persistent',
      status: input.status,
      projectedAt: Date.now(),
      machineId: input.machineId,
      ...(input.observedPid !== undefined ? { observedPid: input.observedPid } : {}),
      ...(input.workingDir !== undefined ? { workingDir: input.workingDir } : {}),
    })
  );
}

async function seedOfflineStatusRows(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  count: number
) {
  await t.run(async (ctx) => {
    const projectedAt = Date.now();
    for (let index = 0; index < count; index += 1) {
      await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
        chatroomId,
        role: `filler-${index}`,
        roleKind: 'persistent',
        status: 'offline',
        projectedAt,
        machineId,
      });
    }
  });
}

/** Seeds `count` offline rows that all hold one role. */
async function seedOfflineStatusRowsForRole(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  role: string,
  count: number
) {
  await t.run(async (ctx) => {
    const projectedAt = Date.now();
    for (let index = 0; index < count; index += 1) {
      await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
        chatroomId,
        role,
        roleKind: 'persistent',
        status: 'offline',
        projectedAt,
        machineId,
      });
    }
  });
}

async function statusRowForRole(chatroomId: Id<'chatroom_rooms'>, role: string) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
      .first()
  );
}

async function setupSwitchedRoom(tag: string) {
  const { sessionId } = await createTestSession(unique(tag));
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  const machineId = unique(`${tag}-machine`);
  await registerMachineWithDaemon(sessionId, machineId);
  await t.run((ctx) =>
    registerWorkspaceUseCase(ctx, {
      chatroomId,
      machineId,
      workingDir: `/test/${tag}`,
      hostname: 'test-host',
      registeredBy: 'test',
    })
  );
  await seedStatusRow({
    chatroomId,
    role: 'builder',
    status: 'working',
    machineId,
    observedPid: 101,
  });
  return { sessionId, chatroomId, machineId };
}

/** Switches the team, then acknowledges the stream cursor that carried the marked stop. */
async function switchTeamAndAcknowledgeStop(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  teamStructureId = 'solo@1'
): Promise<Id<'chatroom_machineCommandInbox'>> {
  const result = await t.mutation(api.chatrooms.updateTeam, {
    sessionId,
    chatroomId,
    teamStructureId,
    confirmation: 'explicit',
  });
  if (result.outcome !== 'switched') throw new Error('expected switched');
  const [stopId] = result.commandIds;
  if (!stopId) throw new Error('expected a marked stop command');
  const head = await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId });
  await t.mutation(api.daemon.machineActionStream.acknowledge, {
    sessionId,
    machineId,
    streamId: head.streamId,
    appliedSeq: head.seq,
  });
  return stopId;
}

async function completeStop(
  sessionId: SessionId,
  machineId: string,
  chatroomId: Id<'chatroom_rooms'>,
  commandId: Id<'chatroom_machineCommandInbox'>,
  stoppedTargets?: { role: string; workingDir?: string }[]
) {
  return await t.mutation(api.machines.projectAgentLifecycleFact, {
    sessionId,
    machineId,
    fact: {
      kind: 'chatroom_shutdown_complete',
      chatroomId,
      commandId,
      stopProof: 'verified-targets',
      ...(stoppedTargets === undefined ? {} : { stoppedTargets }),
      revisionKey: `shutdown:${commandId}`,
      emittedAt: Date.now(),
    },
    outboxOrder: { journalId: 'journal-status-row-budget', sequence: 1 },
  });
}

describe('team switch stop completion with reported targets', () => {
  test('reconciles only the reported targets when the room holds more than 512 unrelated rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-targets');
    // `trio@1` retains `builder` and `reviewer`, so both rows survive the switch.
    const reviewerRow = await seedStatusRow({
      chatroomId,
      role: 'reviewer',
      status: 'working',
      machineId,
      observedPid: 202,
    });
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId, 'trio@1');
    await seedOfflineStatusRows(chatroomId, machineId, 600);

    const completed = await completeStop(sessionId, machineId, chatroomId, stopId, [
      { role: 'builder' },
    ]);

    expect(completed.skipped).toBeFalsy();
    expect(completed.reconciledRoleCount).toBe(1);
    const builder = await statusRowForRole(chatroomId, 'builder');
    expect(builder?.status).toBe('offline');
    expect(builder?.observedPid).toBeUndefined();
    const reviewer = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', reviewerRow)
    );
    // The switch writes no status row; an untargeted row keeps its projected status.
    expect(reviewer?.status).toBe('working');
    expect(reviewer?.observedPid).toBe(202);
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
  });

  test('matches a target directory and leaves the same role in another directory unchanged', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-targets-dir');
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);
    const inScope = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      observedPid: 303,
      workingDir: '/test/in-scope/',
    });
    const outOfScope = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      observedPid: 304,
      workingDir: '/test/other',
    });

    const completed = await completeStop(sessionId, machineId, chatroomId, stopId, [
      { role: 'builder', workingDir: '/test/in-scope' },
    ]);

    expect(completed.skipped).toBeFalsy();
    expect(completed.reconciledRoleCount).toBe(1);
    const matched = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', inScope));
    expect(matched?.status).toBe('offline');
    expect(matched?.observedPid).toBeUndefined();
    const untouched = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', outOfScope)
    );
    expect(untouched?.status).toBe('working');
    expect(untouched?.observedPid).toBe(304);
  });

  test('completes when a reported target has no status row', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-targets-empty');
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);

    const completed = await completeStop(sessionId, machineId, chatroomId, stopId, [
      { role: 'architect' },
    ]);

    expect(completed.skipped).toBeFalsy();
    expect(completed.reconciledRoleCount).toBe(0);
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
  });

  test('leaves a reported target row owned by another machine unchanged', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-targets-machine');
    // `trio@1` retains `builder`, so its seeded row survives the switch.
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId, 'trio@1');
    const foreignRow = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: 'other-machine',
      observedPid: 505,
    });

    const completed = await completeStop(sessionId, machineId, chatroomId, stopId, [
      { role: 'builder' },
    ]);

    expect(completed.skipped).toBeFalsy();
    // Only the `builder` row seeded on the marker machine matches.
    expect(completed.reconciledRoleCount).toBe(1);
    const foreign = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', foreignRow)
    );
    expect(foreign?.status).toBe('working');
    expect(foreign?.observedPid).toBe(505);
  });

  test('throws AGENT_OPERATION_LIMIT when the reported targets together hold 601 status rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-targets-sum');
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);
    // 301 `builder` rows (1 seeded by setup) plus 300 `reviewer` rows: each role
    // stays under the per-query limit, so only the accumulated budget catches it.
    await seedOfflineStatusRowsForRole(chatroomId, machineId, 'builder', 300);
    await seedOfflineStatusRowsForRole(chatroomId, machineId, 'reviewer', 300);

    await expect(
      completeStop(sessionId, machineId, chatroomId, stopId, [
        { role: 'builder' },
        { role: 'reviewer' },
      ])
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();
  });

  test('throws AGENT_OPERATION_LIMIT when one reported target role has 513 status rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-targets-513');
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);
    await seedOfflineStatusRowsForRole(chatroomId, machineId, 'builder', 513);

    await expect(
      completeStop(sessionId, machineId, chatroomId, stopId, [{ role: 'builder' }])
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();
  });
});

describe('team switch stop completion legacy room scope', () => {
  test.each([512, 513])(
    'completes a marked stop when the machine holds %i status rows in another room',
    async (machineRowsInOtherRoom) => {
      const { sessionId, chatroomId, machineId } = await setupSwitchedRoom(
        `tsb-other-${machineRowsInOtherRoom}`
      );
      const otherChatroomId = await t.mutation(api.chatrooms.create, {
        sessionId,
        teamStructureId: 'duo@1',
      });
      await seedOfflineStatusRows(otherChatroomId, machineId, machineRowsInOtherRoom);

      const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);
      const completed = await completeStop(sessionId, machineId, chatroomId, stopId);

      expect(completed.skipped).toBeFalsy();
      expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
    }
  );

  test('completes when the switched room itself has 512 status rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-room-512');
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);
    // 1 seeded `builder` row plus 511 filler rows: 512 rows in the switched room.
    await seedOfflineStatusRows(chatroomId, machineId, 511);

    const completed = await completeStop(sessionId, machineId, chatroomId, stopId);

    expect(completed.skipped).toBeFalsy();
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
  });

  test('throws AGENT_OPERATION_LIMIT when the switched room itself has 513 status rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-room-513');
    const stopId = await switchTeamAndAcknowledgeStop(sessionId, chatroomId, machineId);
    // 1 seeded `builder` row plus 512 filler rows: 513 rows in the switched room.
    await seedOfflineStatusRows(chatroomId, machineId, 512);

    await expect(completeStop(sessionId, machineId, chatroomId, stopId)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();
  });
});
