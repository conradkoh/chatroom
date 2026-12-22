/**
 * Marked team-switch stop completion status-row budget.
 *
 * The completion reconciles one room, so its status-row preflight must read
 * only that room's rows. A machine with many status rows in other rooms must
 * not block the completion. A room that itself exceeds the budget still
 * returns the typed limit error before any write.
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

async function seedStatusRow(input: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';
  observedPid?: number;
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
    })
  );
}

async function seedFillerStatusRows(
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

async function switchTeamAndClaimStop(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string
): Promise<Id<'chatroom_machineCommandInbox'>> {
  const result = await t.mutation(api.chatrooms.updateTeam, {
    sessionId,
    chatroomId,
    teamStructureId: 'solo@1',
    confirmation: 'explicit',
  });
  if (result.outcome !== 'switched') throw new Error('expected switched');
  const [stopId] = result.commandIds;
  if (!stopId) throw new Error('expected a marked stop command');
  await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
  return stopId;
}

async function completeStop(
  sessionId: SessionId,
  machineId: string,
  chatroomId: Id<'chatroom_rooms'>,
  commandId: Id<'chatroom_machineCommandInbox'>
) {
  return await t.mutation(api.machines.projectAgentLifecycleFact, {
    sessionId,
    machineId,
    fact: {
      kind: 'chatroom_shutdown_complete',
      chatroomId,
      commandId,
      stopProof: 'verified-targets',
      revisionKey: `shutdown:${commandId}`,
      emittedAt: Date.now(),
    },
    outboxOrder: { journalId: 'journal-status-row-budget', sequence: 1 },
  });
}

describe('team switch stop completion status-row budget', () => {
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
      await seedFillerStatusRows(otherChatroomId, machineId, machineRowsInOtherRoom);

      const stopId = await switchTeamAndClaimStop(sessionId, chatroomId, machineId);
      const completed = await completeStop(sessionId, machineId, chatroomId, stopId);

      expect(completed.skipped).toBeFalsy();
      expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
    }
  );

  test('completes when the switched room itself has 512 status rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-room-512');
    const stopId = await switchTeamAndClaimStop(sessionId, chatroomId, machineId);
    await seedFillerStatusRows(chatroomId, machineId, 512);

    const completed = await completeStop(sessionId, machineId, chatroomId, stopId);

    expect(completed.skipped).toBeFalsy();
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
  });

  test('throws AGENT_OPERATION_LIMIT when the switched room itself has 513 status rows', async () => {
    const { sessionId, chatroomId, machineId } = await setupSwitchedRoom('tsb-room-513');
    const stopId = await switchTeamAndClaimStop(sessionId, chatroomId, machineId);
    await seedFillerStatusRows(chatroomId, machineId, 513);

    await expect(completeStop(sessionId, machineId, chatroomId, stopId)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();
  });
});
