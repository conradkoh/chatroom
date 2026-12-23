/**
 * Backend stop contract: `daemon.agentStop.stopRole`.
 *
 * The mutation is placement-aware: it cancels queued legacy start/restart
 * commands on the machine that routes the role and clears the delivery failure
 * record. It changes no task status: the daemon releases in-flight tasks
 * locally and projects `pending`. A stop from a machine the role is not routed
 * to is a no-op. The placement and all task statuses survive.
 */
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

async function seed(id: string) {
  const { sessionId } = await createTestSession(`stop-role-${id}`);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
  const machineId = `stop-role-machine-${id}`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, chatroomId, machineId };
}

async function seedTask(
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  status: 'pending' | 'acknowledged' | 'in_progress'
) {
  return t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: `Task for ${role}`,
      status,
      assignedTo: role,
      createdAt: 100,
      updatedAt: 100,
      queuePosition: 0,
      ...(status === 'acknowledged' ? { acknowledgedAt: 150 } : {}),
      ...(status === 'in_progress' ? { acknowledgedAt: 150, startedAt: 160 } : {}),
    })
  );
}

async function insertRoleCommand(args: {
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  type: 'agent.requestStart' | 'agent.restart';
  status?: 'pending' | 'processing';
}) {
  const status = args.status ?? 'pending';
  const base = {
    type: args.type,
    requestId: crypto.randomUUID(),
    chatroomId: args.chatroomId,
    role: args.role,
    agentHarness: 'opencode-sdk' as const,
    model: TEST_MODEL_OPENCODE,
    workingDir: '/test/workspace',
  };
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machineCommandInbox', {
      machineId: args.machineId,
      command:
        args.type === 'agent.requestStart'
          ? { ...base, type: 'agent.requestStart', reason: 'user.start', wantResume: false }
          : {
              ...base,
              type: 'agent.restart',
              correlationId: crypto.randomUUID(),
              wantResume: false,
            },
      createdAt: 100,
      deadline: Date.now() + 60_000,
      attemptCount: 0,
      status,
      ...(status === 'processing'
        ? { claimedBySessionId: 'daemon-session', leaseExpiresAt: Date.now() + 60_000 }
        : {}),
    })
  );
}

async function queuedCommands(machineId: string) {
  return t.run(async (ctx) => ({
    pending: await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', machineId).eq('status', 'pending')
      )
      .collect(),
    processing: await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', machineId).eq('status', 'processing')
      )
      .collect(),
  }));
}

describe('daemon.agentStop.stopRole', () => {
  test('cancels queued start and restart commands for the role on the machine', async () => {
    const { sessionId, chatroomId, machineId } = await seed('cancel-commands');
    await insertRoleCommand({
      machineId,
      chatroomId,
      role: 'planner',
      type: 'agent.requestStart',
    });
    await insertRoleCommand({
      machineId,
      chatroomId,
      role: 'planner',
      type: 'agent.restart',
      status: 'processing',
    });
    await insertRoleCommand({
      machineId,
      chatroomId,
      role: 'builder',
      type: 'agent.requestStart',
    });

    const result = await t.mutation(api.daemon.agentStop.stopRole, {
      sessionId,
      machineId,
      chatroomId,
      role: 'Planner',
    });
    expect(result).toEqual({ cancelledCommands: 2 });

    const commands = await queuedCommands(machineId);
    expect(commands.processing).toEqual([]);
    expect(commands.pending.map((row) => row.command.type)).toEqual(['agent.requestStart']);
    const remaining = commands.pending[0]?.command;
    expect(remaining && 'role' in remaining ? remaining.role : undefined).toBe('builder');
  });

  test('clears delivery failures, keeps every task status, and keeps the launch request', async () => {
    const { sessionId, chatroomId, machineId } = await seed('release-tasks');
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'planner',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: '/test/workspace',
    });
    await insertRoleCommand({
      machineId,
      chatroomId,
      role: 'planner',
      type: 'agent.restart',
    });
    const acknowledged = await seedTask(chatroomId, 'planner', 'acknowledged');
    const inProgress = await seedTask(chatroomId, 'planner', 'in_progress');
    const pending = await seedTask(chatroomId, 'planner', 'pending');
    const otherRole = await seedTask(chatroomId, 'builder', 'in_progress');

    await t.run(async (ctx) => {
      for (const taskId of [acknowledged, inProgress, pending, otherRole]) {
        await ctx.db.patch('chatroom_tasks', taskId, {
          deliveryFailure: { reason: 'redelivery_exhausted', occurredAt: 200 },
        });
        await ctx.db.insert('chatroom_taskDeliveryFailures', {
          taskId,
          reason: 'redelivery_exhausted',
        });
      }
    });

    const result = await t.mutation(api.daemon.agentStop.stopRole, {
      sessionId,
      machineId,
      chatroomId,
      role: 'planner',
    });
    // The stream-numbered requestStart stays for the action stream; only the
    // legacy unnumbered restart command is cancelled.
    expect(result).toEqual({ cancelledCommands: 1 });
    const remainingCommands = await queuedCommands(machineId);
    expect(remainingCommands.pending).toHaveLength(1);
    expect(remainingCommands.pending[0]?.seq).toEqual(expect.any(Number));

    const tasks = await t.run((ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    const byId = new Map(tasks.map((task) => [task._id, task]));
    // The daemon owns task status: stopRole changes no task status.
    expect(byId.get(acknowledged)).toMatchObject({ status: 'acknowledged', assignedTo: 'planner' });
    expect(byId.get(inProgress)).toMatchObject({ status: 'in_progress', assignedTo: 'planner' });
    expect(byId.get(pending)).toMatchObject({ status: 'pending', assignedTo: 'planner' });
    expect(byId.get(otherRole)).toMatchObject({ status: 'in_progress', assignedTo: 'builder' });

    // Active planner tasks have no delivery failure left; the builder task keeps its own.
    expect(byId.get(acknowledged)?.deliveryFailure).toBeUndefined();
    expect(byId.get(inProgress)?.deliveryFailure).toBeUndefined();
    expect(byId.get(pending)?.deliveryFailure).toBeUndefined();
    expect(byId.get(otherRole)?.deliveryFailure).toMatchObject({ reason: 'redelivery_exhausted' });

    const failures = await t.run((ctx) => ctx.db.query('chatroom_taskDeliveryFailures').collect());
    expect(failures.map((row) => row.taskId)).toEqual([otherRole]);

    // The launch request survives; the next start can still deliver the task.
    const launchRequest = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(launchRequest).toMatchObject({ chatroomId, role: 'planner', agentType: 'remote' });

    // The placement is the routing record and survives unchanged.
    const placement = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'planner'))
        .first()
    );
    expect(placement).toMatchObject({
      chatroomId,
      role: 'planner',
      machineId,
      workingDir: '/test/workspace',
    });
  });

  test('a stop from a machine the role is not routed to changes nothing', async () => {
    const { sessionId, chatroomId, machineId } = await seed('other-machine');
    const otherMachineId = `stop-role-machine-other-${chatroomId}`;
    await registerMachineWithDaemon(sessionId, otherMachineId);
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'planner',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: '/test/workspace',
    });
    await insertRoleCommand({
      machineId,
      chatroomId,
      role: 'planner',
      type: 'agent.restart',
    });
    await insertRoleCommand({
      machineId: otherMachineId,
      chatroomId,
      role: 'planner',
      type: 'agent.restart',
    });
    const inProgress = await seedTask(chatroomId, 'planner', 'in_progress');

    const result = await t.mutation(api.daemon.agentStop.stopRole, {
      sessionId,
      machineId: otherMachineId,
      chatroomId,
      role: 'planner',
    });
    expect(result).toEqual({ cancelledCommands: 0 });

    const machineCommands = await queuedCommands(machineId);
    const otherCommands = await queuedCommands(otherMachineId);
    // The routing machine keeps its queued start and restart commands.
    expect(machineCommands.pending).toHaveLength(2);
    expect(otherCommands.pending).toHaveLength(1);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', inProgress));
    expect(task).toMatchObject({ status: 'in_progress', assignedTo: 'planner' });
    const placement = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'planner'))
        .first()
    );
    expect(placement).toMatchObject({ machineId });
  });

  test('a role with no placement stops on the machine that calls', async () => {
    const { sessionId, chatroomId, machineId } = await seed('legacy-only');
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'planner',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: '/test/workspace',
    });
    // The role has no placement; the legacy launch request does not route it.
    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'planner'))
        .collect();
      for (const row of rows) await ctx.db.delete('chatroom_agentRolePlacements', row._id);
    });
    const inProgress = await seedTask(chatroomId, 'planner', 'in_progress');

    const result = await t.mutation(api.daemon.agentStop.stopRole, {
      sessionId,
      machineId,
      chatroomId,
      role: 'planner',
    });
    // A stream-numbered start is not cancelled: the stop supersedes it in
    // stream order on the daemon.
    expect(result).toEqual({ cancelledCommands: 0 });
    const remainingCommands = await queuedCommands(machineId);
    expect(remainingCommands.pending.map((row) => row.seq)).toEqual([expect.any(Number)]);
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', inProgress));
    expect(task).toMatchObject({ status: 'in_progress', assignedTo: 'planner' });
    const placements = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'planner'))
        .collect()
    );
    expect(placements).toEqual([]);
  });

  test('rejects a session that does not own the machine', async () => {
    const { chatroomId, machineId } = await seed('foreign-session');
    const { sessionId: foreignSession } = await createTestSession('stop-role-foreign');

    await expect(
      t.mutation(api.daemon.agentStop.stopRole, {
        sessionId: foreignSession,
        machineId,
        chatroomId,
        role: 'planner',
      })
    ).rejects.toThrow();
  });
});
