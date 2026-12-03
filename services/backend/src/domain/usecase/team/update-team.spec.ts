/**
 * Team switch use case.
 *
 * The old contract said a switch changed only task routing. These tests pin the
 * replacement contract: a real switch records a durable marked stop per
 * registered owner machine, activates the new team with a monotonic token,
 * prunes departed projections, marks retained live rows as stopping, and
 * reroutes in-flight tasks without nudging the daemon.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { updateTeam } from './update-team';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import {
  createTestSession,
  registerMachineWithDaemon,
} from '../../../../tests/helpers/integration';
import { TEAM_SWITCH_STOP_DEADLINE } from '../machine/enqueue-machine-command';
import { registerWorkspace as registerWorkspaceUseCase } from '../workspace/register-workspace';

let counter = 0;
function unique(prefix: string): string {
  return `${prefix}-${++counter}-${Date.now()}`;
}

async function createRoom(sessionId: SessionId) {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
}

async function ownerOf(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const room = await ctx.db.get('chatroom_rooms', chatroomId);
    return room!.ownerId;
  });
}

async function registerWorkspace(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string
): Promise<Id<'chatroom_workspaces'>> {
  // The public mutation caps a room at one active workspace; the switch test
  // needs several, so register through the (deliberately uncapped) use case.
  return await t.run((ctx) =>
    registerWorkspaceUseCase(ctx, {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'test-host',
      registeredBy: 'test',
    })
  );
}

async function markedCommands(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_team_switch_chatroom_machine', (q) => q.eq('teamSwitchChatroomId', chatroomId))
      .collect()
  );
}

async function seedStatusRow(input: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';
  machineId?: string;
  workspaceId?: Id<'chatroom_workspaces'>;
  observedPid?: number;
}) {
  await t.run(async (ctx) => {
    await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: input.chatroomId,
      role: input.role,
      roleKind: 'persistent',
      status: input.status,
      projectedAt: Date.now(),
      ...(input.machineId ? { machineId: input.machineId } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.observedPid !== undefined ? { observedPid: input.observedPid } : {}),
    });
  });
}

async function createAssignedTask(sessionId: SessionId, chatroomId: Id<'chatroom_rooms'>) {
  const { taskId } = await t.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    content: 'In-flight work',
    createdBy: 'user',
  });
  await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
  return taskId;
}

describe('updateTeam use case', () => {
  test('same target is a no-op and writes nothing', async () => {
    const { sessionId } = await createTestSession(unique('utu-noop'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const before = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );

    const result = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'duo@1',
        confirmation: 'if-idle',
      })
    );

    expect(result.outcome).toBe('unchanged');
    const after = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(await markedCommands(chatroomId)).toEqual([]);
  });

  test('if-idle with a running agent requires confirmation and writes nothing', async () => {
    const { sessionId } = await createTestSession(unique('utu-guard'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineId = unique('machine');
    await registerMachineWithDaemon(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/guard');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 123,
    });

    const result = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'solo@1',
        confirmation: 'if-idle',
      })
    );

    expect(result.outcome).toBe('confirmation_required');
    expect(result.hadRunningOrStarting).toBe(true);
    expect(result.activeAgentCount).toBeGreaterThanOrEqual(1);
    expect(result.activeTeam?.teamStructureId).toBe('duo@1');

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('duo@1');
    expect(await markedCommands(chatroomId)).toEqual([]);
    const row = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(row?.status).toBe('working');
  });

  test('confirmed switch records one marked stop per machine, prunes departed roles and reroutes tasks', async () => {
    const { sessionId } = await createTestSession(unique('utu-switch'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');
    await registerMachineWithDaemon(sessionId, machineA);
    await registerMachineWithDaemon(sessionId, machineB);
    const workspaceA = await registerWorkspace(chatroomId, machineA, '/test/a');
    const workspaceB = await registerWorkspace(chatroomId, machineB, '/test/b');

    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: machineA,
      workspaceId: workspaceA,
      observedPid: 111,
    });
    await seedStatusRow({
      chatroomId,
      role: 'solo',
      status: 'waiting',
      machineId: machineA,
      workspaceId: workspaceA,
      observedPid: 222,
    });
    await seedStatusRow({
      chatroomId,
      role: 'coordinator',
      status: 'working',
      machineId: machineB,
      workspaceId: workspaceB,
      observedPid: 333,
    });
    await seedStatusRow({
      chatroomId,
      role: 'solo',
      status: 'working',
      machineId: machineB,
      workspaceId: workspaceB,
      observedPid: 444,
    });
    // Legacy un-scoped departed row must be pruned too.
    await seedStatusRow({
      chatroomId,
      role: 'coordinator',
      status: 'waiting',
      machineId: machineB,
    });

    const taskId = await createAssignedTask(sessionId, chatroomId);
    const before = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );

    const result = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'solo@1',
        confirmation: 'confirmed',
        expectedTeam: { teamStructureId: 'duo@1', updatedAt: before!.updatedAt },
      })
    );

    expect(result.outcome).toBe('switched');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    expect(result.commandIds).toHaveLength(2);
    expect(result.activeTeam.teamStructureId).toBe('solo@1');
    expect(result.activeTeam.updatedAt).toBeGreaterThan(before!.updatedAt);
    expect(result.unavailableMachineCount).toBe(0);
    expect(result.reassignedTaskCount).toBe(1);
    expect(result.hadRunningOrStarting).toBe(true);

    const commands = await markedCommands(chatroomId);
    expect(commands).toHaveLength(2);
    for (const command of commands) {
      expect(command.teamSwitchChatroomId).toBe(chatroomId);
      expect(command.deadline).toBe(TEAM_SWITCH_STOP_DEADLINE);
      expect(command.command).toMatchObject({
        type: 'agent.stop',
        chatroomId,
      });
      if (command.command.type === 'agent.stop') {
        expect(command.command.role).toBeUndefined();
        expect(command.command.workingDir).toBeUndefined();
      }
    }
    expect(new Set(commands.map((command) => command.machineId))).toEqual(
      new Set([machineA, machineB])
    );

    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(rows.some((row) => row.role === 'builder')).toBe(false);
    expect(rows.some((row) => row.role === 'coordinator')).toBe(false);
    const soloRows = rows.filter((row) => row.role === 'solo');
    expect(soloRows).toHaveLength(2);
    for (const row of soloRows) {
      expect(row.status).toBe('stopping');
      expect(row.activeWork).toBeUndefined();
      expect(row.observedPid).toBeDefined();
    }

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBe('solo');
  });

  test('a stale confirmed token conflicts before any write', async () => {
    const { sessionId } = await createTestSession(unique('utu-conflict'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const before = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );

    const result = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'solo@1',
        confirmation: 'confirmed',
        expectedTeam: { teamStructureId: 'duo@1', updatedAt: before!.updatedAt - 1 },
      })
    );

    expect(result.outcome).toBe('conflict');
    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('duo@1');
    expect(active?.updatedAt).toBe(before!.updatedAt);
    expect(await markedCommands(chatroomId)).toEqual([]);
  });

  test('A to B to A rejects the old A token and reuses the switch barrier', async () => {
    const { sessionId } = await createTestSession(unique('utu-aba'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineId = unique('machine');
    await registerMachineWithDaemon(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/aba');

    const duoToken = await t.run(async (ctx) => {
      const active = await ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
      return { teamStructureId: active!.teamStructureId, updatedAt: active!.updatedAt };
    });

    const toSolo = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'solo@1',
        confirmation: 'confirmed',
        expectedTeam: duoToken,
      })
    );
    expect(toSolo.outcome).toBe('switched');
    if (toSolo.outcome !== 'switched') throw new Error('expected switched');

    // Stale A token cannot confirm an A -> B -> A round trip.
    const stale = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'duo@1',
        confirmation: 'confirmed',
        expectedTeam: duoToken,
      })
    );
    expect(stale.outcome).toBe('conflict');

    const back = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'duo@1',
        confirmation: 'confirmed',
        expectedTeam: toSolo.activeTeam,
      })
    );
    expect(back.outcome).toBe('switched');
    if (back.outcome !== 'switched') throw new Error('expected switched');
    expect(back.activeTeam.updatedAt).toBeGreaterThan(toSolo.activeTeam.updatedAt);
    // The outstanding barrier is reused, not duplicated.
    const marked = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_team_switch_chatroom_machine', (q) =>
          q.eq('teamSwitchChatroomId', chatroomId)
        )
        .collect()
    );
    expect(marked).toHaveLength(1);

    // A confirmed target that is already active returns unchanged, even with a
    // stale token.
    const same = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'duo@1',
        confirmation: 'confirmed',
        expectedTeam: { teamStructureId: 'duo@1', updatedAt: 1 },
      })
    );
    expect(same.outcome).toBe('unchanged');
  });
});
