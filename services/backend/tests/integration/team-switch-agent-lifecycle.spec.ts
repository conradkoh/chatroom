/**
 * Team switch ↔ agent lifecycle integration coverage.
 *
 * Everything here runs through public Convex mutations/queries (with direct
 * row seeding only for daemon observations) so the switch transaction, the
 * inbox lifecycle, the projection gates and the task reroute are exercised as
 * one system.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api, internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { recordLastSentLaunchRequest } from '../../src/domain/usecase/agent/record-last-sent-launch-request';
import { enqueueMachineCommand } from '../../src/domain/usecase/machine/enqueue-machine-command';
import { registerWorkspace as registerWorkspaceUseCase } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

let counter = 0;
function unique(prefix: string): string {
  return `${prefix}-${++counter}-${Date.now()}`;
}

async function setup(tag: string) {
  const { sessionId } = await createTestSession(unique(tag));
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  return { sessionId, chatroomId };
}

async function registerMachine(sessionId: SessionId, machineId: string) {
  await registerMachineWithDaemon(sessionId, machineId);
}

async function registerWorkspace(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string
) {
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

async function seedStatusRow(input: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';
  machineId?: string;
  workspaceId?: Id<'chatroom_workspaces'>;
  observedPid?: number;
  lastSeenAt?: number;
  lastEventAt?: number;
  lastLifecycleOrder?: { journalId: string; sequence: number };
}) {
  return await t.run(async (ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: input.chatroomId,
      role: input.role,
      roleKind: 'persistent',
      status: input.status,
      projectedAt: Date.now(),
      ...(input.machineId ? { machineId: input.machineId } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.observedPid !== undefined ? { observedPid: input.observedPid } : {}),
      ...(input.lastSeenAt !== undefined ? { lastSeenAt: input.lastSeenAt } : {}),
      ...(input.lastEventAt !== undefined ? { lastEventAt: input.lastEventAt } : {}),
      ...(input.lastLifecycleOrder ? { lastLifecycleOrder: input.lastLifecycleOrder } : {}),
    })
  );
}

async function enqueueStart(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string,
  role = 'builder'
) {
  return await t.run((ctx) =>
    enqueueMachineCommand(ctx, {
      machineId,
      command: {
        type: 'agent.requestStart',
        requestId: unique('request'),
        chatroomId,
        role,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir,
        reason: 'user.start',
        wantResume: false,
      },
    })
  );
}

async function switchTeam(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  teamStructureId = 'solo@1'
) {
  return await t.mutation(api.chatrooms.updateTeam, {
    sessionId,
    chatroomId,
    teamStructureId,
    confirmation: 'explicit',
  });
}

async function switchIfIdle(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  teamStructureId = 'solo@1'
) {
  return await t.mutation(api.chatrooms.updateTeam, {
    sessionId,
    chatroomId,
    teamStructureId,
    confirmation: 'if-idle',
  });
}

async function seedIdleSnapshot(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  role: string,
  workingDir: string
) {
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  if (!room) throw new Error('missing room');
  await t.run((ctx) =>
    recordLastSentLaunchRequest(ctx, {
      requestId: unique('idle-request'),
      commandId: unique('idle-command'),
      chatroomId,
      teamStructureId: 'duo@1',
      role,
      agentType: 'remote',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir,
      reason: 'user.start',
      wantResume: false,
      requestedBy: room.ownerId,
      requestedAt: Date.now(),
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

async function completeStop(
  sessionId: SessionId,
  machineId: string,
  chatroomId: Id<'chatroom_rooms'>,
  commandId: Id<'chatroom_machineCommandInbox'>,
  emittedAt = Date.now(),
  options?: {
    proof?: boolean;
    /** `null` omits the position entirely; absent uses the default first slot. */
    order?: { journalId: string; sequence: number } | null | undefined;
  }
) {
  const order =
    options?.order === null
      ? undefined
      : (options?.order ?? { journalId: 'journal-test', sequence: 1 });
  return await t.mutation(api.machines.projectAgentLifecycleFact, {
    sessionId,
    machineId,
    fact: {
      kind: 'chatroom_shutdown_complete',
      chatroomId,
      commandId,
      ...(options?.proof === false ? {} : { stopProof: 'verified-targets' }),
      revisionKey: `shutdown:${commandId}`,
      emittedAt,
    },
    ...(order === undefined ? {} : { outboxOrder: order }),
  });
}

describe('team switch agent lifecycle', () => {
  test('queues one marked stop per registered machine and reports unavailable machines', async () => {
    const { sessionId, chatroomId } = await setup('tsw-registered');
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');
    const foreignMachine = unique('foreign');
    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    const workspaceA = await registerWorkspace(chatroomId, machineA, '/test/a');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: machineA,
      workspaceId: workspaceA,
      observedPid: 101,
    });
    await seedStatusRow({
      chatroomId,
      role: 'coordinator',
      status: 'waiting',
      machineId: machineB,
    });
    // Not registered to this owner: no barrier, stale projection cleared.
    await seedStatusRow({
      chatroomId,
      role: 'coordinator',
      status: 'working',
      machineId: foreignMachine,
      observedPid: 999,
    });

    const result = await switchTeam(sessionId, chatroomId);
    expect(result.outcome).toBe('switched');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    expect(result.commandIds).toHaveLength(2);
    expect(result.unavailableMachineCount).toBe(1);

    const marked = await markedCommands(chatroomId);
    expect(new Set(marked.map((row) => row.machineId))).toEqual(new Set([machineA, machineB]));
    const staleForeign = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(staleForeign.some((row) => row.machineId === foreignMachine)).toBe(false);
  });

  test('removes pre-switch pending starts, keeps processing ones, and completes only on shutdown', async () => {
    const { sessionId, chatroomId } = await setup('tsw-inbox');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/inbox');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 111,
    });

    const claimedStart = await enqueueStart(chatroomId, machineId, '/test/inbox');
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    const pendingStart = await enqueueStart(chatroomId, machineId, '/test/inbox');

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = result.commandIds;

    expect(await t.run((ctx) => ctx.db.get(pendingStart))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(claimedStart))).not.toBeNull();
    const marked = await markedCommands(chatroomId);
    expect(marked).toHaveLength(1);
    expect(marked[0].deadline).toBe(Number.MAX_SAFE_INTEGER);

    // Generic acknowledgement cannot simulate completion.
    const claimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(claimed?.commandId).toBe(stopId);
    expect(
      await t.mutation(api.daemon.machineCommandInbox.acknowledge, {
        sessionId,
        commandId: stopId,
      })
    ).toEqual({ deleted: false });
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();

    // Lease recovery keeps the same ID, and a reconnecting daemon still claims it.
    await t.run(async (ctx) => {
      await ctx.db.patch(stopId, { leaseExpiresAt: Date.now() - 1 });
    });
    await t.mutation(internal.machineCommandCleanup.recoverExpiredClaims, {});
    await registerMachineWithDaemon(sessionId, machineId);
    const reclaimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(reclaimed?.commandId).toBe(stopId);

    await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
    // Older processing launch rows are cleared by the final acknowledgement.
    expect(await t.run((ctx) => ctx.db.get(claimedStart))).toBeNull();
    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('solo@1');
    expect(active?.teamStopWatermarks?.some((mark) => mark.machineId === machineId)).toBe(true);
  });

  test('a fresh pending marked stop cannot be completed before any daemon claim', async () => {
    const { sessionId, chatroomId } = await setup('tsw-unclaimed');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/unclaimed');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      observedPid: 301,
    });

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = result.commandIds;
    expect((await t.run((ctx) => ctx.db.get(stopId)))?.attemptCount).toBe(0);

    const rejected = await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(rejected.skipped).toBe(true);
    expect(rejected.rejectionReason).toBe('command_not_claimed');
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();

    // Claim, let the finite lease expire, and requeue: the ID and attempt count
    // survive, so the retried command now carries a prior claim.
    const claimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(claimed?.commandId).toBe(stopId);
    await t.run(async (ctx) => {
      await ctx.db.patch(stopId, { leaseExpiresAt: Date.now() - 1 });
    });
    await t.mutation(internal.machineCommandCleanup.recoverExpiredClaims, {});
    const requeued = await t.run((ctx) => ctx.db.get(stopId));
    expect(requeued?.status).toBe('pending');
    expect(requeued?.attemptCount).toBe(1);

    await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
  });

  test('a legacy stopping row without a machine id recovers and no longer refuses a start', async () => {
    const { sessionId, chatroomId } = await setup('tsw-legacy-stopping');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/legacy-stop');
    const legacyRow = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      workspaceId,
      observedPid: 601,
    });

    // duo -> trio keeps `builder`, so the row is retained across the switch.
    const result = await switchTeam(sessionId, chatroomId, 'trio@1');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const stopping = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', legacyRow)
    );
    expect(stopping?.status).toBe('stopping');
    expect(stopping?.machineId).toBe(machineId);

    const [stopId] = result.commandIds;
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    await completeStop(sessionId, machineId, chatroomId, stopId);

    const offline = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', legacyRow)
    );
    expect(offline?.status).toBe('offline');
    expect(offline?.observedPid).toBeUndefined();

    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/legacy-stop',
    });
    const started = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'start',
    });
    if (started.startReport?.outcome !== 'complete') throw new Error('missing start report');
    const builder = started.startReport.permanent.find((slot) => slot.role === 'builder');
    expect(builder?.outcome).toBe('requested');
    expect(started.skipped.map((slot) => slot.reason)).not.toContain('Agent is stopping');
  });

  test('only the source team snapshot creates a barrier for an offline machine', async () => {
    const { sessionId, chatroomId } = await setup('tsw-source-snapshots');
    const machineId = unique('machine');
    const sourceGhost = unique('ghost-source');
    const olderGhost = unique('ghost-older');
    await registerMachine(sessionId, machineId);
    await registerMachine(sessionId, sourceGhost);
    await registerMachine(sessionId, olderGhost);
    await registerWorkspace(chatroomId, machineId, '/test/source');
    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    if (!room) throw new Error('missing room');

    await t.run(async (ctx) => {
      for (const [teamStructureId, ghost] of [
        ['duo@1', sourceGhost],
        ['trio@1', olderGhost],
      ] as const) {
        await recordLastSentLaunchRequest(ctx, {
          requestId: unique('ghost-request'),
          commandId: unique('ghost-command'),
          chatroomId,
          teamStructureId,
          role: 'builder',
          agentType: 'remote',
          machineId: ghost,
          agentHarness: 'opencode-sdk',
          model: TEST_MODEL_OPENCODE,
          workingDir: `/test/${ghost}`,
          reason: 'user.start',
          wantResume: false,
          requestedBy: room.ownerId,
          requestedAt: Date.now(),
        });
      }
    });

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    expect(result.unavailableMachineCount).toBe(0);
    const marked = await markedCommands(chatroomId);
    // The source team's offline machine keeps a durable barrier; the older
    // team's leftover snapshot is not a switch target.
    expect(new Set(marked.map((row) => row.machineId))).toEqual(new Set([machineId, sourceGhost]));
    expect(marked.some((row) => row.machineId === olderGhost)).toBe(false);
  });

  test('authorization stays refused while another machine still owes its stop', async () => {
    const { sessionId, chatroomId } = await setup('tsw-auth-barrier');
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');
    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    const workspaceA = await registerWorkspace(chatroomId, machineA, '/test/auth-a');
    await registerWorkspace(chatroomId, machineB, '/test/auth-b');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: machineA,
      workspaceId: workspaceA,
      observedPid: 311,
    });
    await seedStatusRow({
      chatroomId,
      role: 'planner',
      status: 'working',
      machineId: machineB,
      observedPid: 312,
    });

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const marked = await markedCommands(chatroomId);
    const stopA = marked.find((row) => row.machineId === machineA);
    const stopB = marked.find((row) => row.machineId === machineB);
    if (!stopA || !stopB) throw new Error('missing marked stops');

    // A confirms first. B's marker is still outstanding.
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId: machineA });
    await completeStop(sessionId, machineA, chatroomId, stopA._id);

    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspaceA,
      role: 'solo',
      machineId: machineA,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/auth-a',
    });

    const refused = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId: machineA,
      chatroomId,
      role: 'solo',
      configuration: {
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/auth-a',
      },
    });
    expect(refused).toEqual({ allowed: false, reason: 'stopped' });

    // Once B confirms, the room-wide barrier clears and A may launch.
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId: machineB });
    await completeStop(sessionId, machineB, chatroomId, stopB._id);
    const allowed = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId: machineA,
      chatroomId,
      role: 'solo',
      configuration: {
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/auth-a',
      },
    });
    expect(allowed).toEqual({ allowed: true });
  });

  test('reroutes in-flight tasks without emitting a daemon task nudge', async () => {
    const { sessionId, chatroomId } = await setup('tsw-tasks');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/tasks');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      observedPid: 200,
    });

    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'In-flight task',
      createdBy: 'user',
    });
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_tasks', taskId, {
        assignedTo: 'builder',
        status: 'acknowledged',
      });
    });
    const nudgesBefore = await t.run((ctx) =>
      ctx.db
        .query('chatroomWorkspaceTaskInbox')
        .withIndex('by_chatroom_taskId', (q) => q.eq('chatroomId', chatroomId).eq('taskId', taskId))
        .collect()
    );

    await switchTeam(sessionId, chatroomId);

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBe('solo');
    const nudgesAfter = await t.run((ctx) =>
      ctx.db
        .query('chatroomWorkspaceTaskInbox')
        .withIndex('by_chatroom_taskId', (q) => q.eq('chatroomId', chatroomId).eq('taskId', taskId))
        .collect()
    );
    expect(nudgesAfter.length).toBe(nudgesBefore.length);
  });

  test('an oversized active task set returns the typed limit with zero switch writes', async () => {
    const { sessionId, chatroomId } = await setup('tsw-task-limit');
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let index = 0; index < 257; index += 1) {
        await ctx.db.insert('chatroom_tasks', {
          chatroomId,
          createdBy: 'user',
          content: `task ${index}`,
          status: 'pending',
          createdAt: now + index,
          updatedAt: now + index,
          queuePosition: index,
        });
      }
    });

    await expect(
      t.mutation(api.chatrooms.updateTeam, {
        sessionId,
        chatroomId,
        teamStructureId: 'solo@1',
        confirmation: 'explicit',
      })
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });

    // No assignment change and no stop barrier.
    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('duo@1');
    expect(await markedCommands(chatroomId)).toHaveLength(0);
  });

  test('a concurrent start and confirmed switch never leaves a pre-switch start queued', async () => {
    const { sessionId, chatroomId } = await setup('tsw-concurrent');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/concurrent');
    await seedIdleSnapshot(chatroomId, machineId, 'planner', '/test/concurrent');
    await seedIdleSnapshot(chatroomId, machineId, 'builder', '/test/concurrent');

    const [startOutcome, switchOutcome] = await Promise.allSettled([
      t.mutation(api.agents.requestChatroomAgentOperation, {
        sessionId,
        chatroomId,
        operation: 'start',
      }),
      t.mutation(api.chatrooms.updateTeam, {
        sessionId,
        chatroomId,
        teamStructureId: 'solo@1',
        confirmation: 'explicit',
      }),
    ]);

    expect(switchOutcome.status).toBe('fulfilled');
    if (switchOutcome.status !== 'fulfilled') throw new Error('expected switch');
    expect(switchOutcome.value.outcome).toBe('switched');
    if (startOutcome.status === 'rejected') {
      expect(startOutcome.reason).toMatchObject({ data: { code: 'TEAM_SWITCH_IN_PROGRESS' } });
    }

    const pendingStarts = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', machineId))
        .collect();
      return rows.filter(
        (row) =>
          row.status === 'pending' &&
          row.command.type === 'agent.requestStart' &&
          row.command.chatroomId === chatroomId
      );
    });
    expect(pendingStarts).toHaveLength(0);
    expect(await markedCommands(chatroomId)).not.toHaveLength(0);
  });

  test('a confirmed switch carrying a pre-competition token conflicts without writes', async () => {
    const { sessionId, chatroomId } = await setup('tsw-confirmed-race');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/confirmed-race');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 777,
    });

    // The guarded confirmation token is captured while the room is still duo.
    const idle = await switchIfIdle(sessionId, chatroomId, 'solo@1');
    expect(idle.outcome).toBe('confirmation_required');
    if (idle.outcome !== 'confirmation_required') throw new Error('expected confirmation');
    const token = idle.activeTeam;

    // A competing switch commits first and moves the assignment token.
    const competing = await switchTeam(sessionId, chatroomId, 'trio@1');
    expect(competing.outcome).toBe('switched');
    if (competing.outcome !== 'switched') throw new Error('expected switched');

    // The stale confirmed call is a no-write conflict: the competing switch's
    // assignment and marker stay exactly as committed.
    const confirmed = await t.mutation(api.chatrooms.updateTeam, {
      sessionId,
      chatroomId,
      teamStructureId: 'solo@1',
      confirmation: 'confirmed',
      expectedTeam: token,
    });
    expect(confirmed.outcome).toBe('conflict');

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('trio@1');
    expect(active?.updatedAt).toBe(competing.activeTeam.updatedAt);
  });

  test('both deterministic start/switch orderings hold', async () => {
    // Start then switch: the queued start is removed by the switch.
    const first = await setup('tsw-order-start-first');
    const firstMachine = unique('machine');
    await registerMachine(first.sessionId, firstMachine);
    await registerWorkspace(first.chatroomId, firstMachine, '/test/order-a');
    await seedIdleSnapshot(first.chatroomId, firstMachine, 'planner', '/test/order-a');
    await seedIdleSnapshot(first.chatroomId, firstMachine, 'builder', '/test/order-a');

    await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId: first.sessionId,
      chatroomId: first.chatroomId,
      operation: 'start',
    });
    const queuedBefore = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', firstMachine))
        .collect();
      return rows.filter(
        (row) =>
          row.command.type === 'agent.requestStart' && row.command.chatroomId === first.chatroomId
      );
    });
    expect(queuedBefore.length).toBeGreaterThan(0);

    const switchedFirst = await switchTeam(first.sessionId, first.chatroomId);
    expect(switchedFirst.outcome).toBe('switched');
    const afterSwitch = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', firstMachine))
        .collect();
      return rows.filter(
        (row) =>
          row.status === 'pending' &&
          row.command.type === 'agent.requestStart' &&
          row.command.chatroomId === first.chatroomId
      );
    });
    expect(afterSwitch).toHaveLength(0);

    // Switch then start: the start is refused while the stop is outstanding.
    const second = await setup('tsw-order-switch-first');
    const secondMachine = unique('machine');
    await registerMachine(second.sessionId, secondMachine);
    await registerWorkspace(second.chatroomId, secondMachine, '/test/order-b');
    await seedIdleSnapshot(second.chatroomId, secondMachine, 'planner', '/test/order-b');
    await seedIdleSnapshot(second.chatroomId, secondMachine, 'builder', '/test/order-b');

    const switched = await switchTeam(second.sessionId, second.chatroomId);
    expect(switched.outcome).toBe('switched');
    const refused = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId: second.sessionId,
      chatroomId: second.chatroomId,
      operation: 'start',
    });
    expect(refused.commandIds).toEqual([]);
    if (refused.startReport?.outcome !== 'complete') throw new Error('missing start report');
    expect(refused.startReport.permanent.every((slot) => slot.outcome === 'not_requested')).toBe(
      true
    );
    for (const slot of refused.startReport.permanent) {
      if (slot.outcome !== 'not_requested') continue;
      expect(slot.reason.code).toBe('team_stop_pending');
    }
  });

  test('blocks start, restart authorization and claim during the stop, and admits after', async () => {
    const { sessionId, chatroomId } = await setup('tsw-gates');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/gates');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      observedPid: 300,
    });

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = result.commandIds;

    await expect(
      t.run((ctx) =>
        enqueueMachineCommand(ctx, {
          machineId,
          command: {
            type: 'agent.requestStart',
            requestId: unique('blocked'),
            chatroomId,
            role: 'solo',
            agentHarness: 'opencode-sdk',
            model: TEST_MODEL_OPENCODE,
            workingDir: '/test/gates',
            reason: 'user.start',
            wantResume: false,
          },
        })
      )
    ).rejects.toMatchObject({ data: { code: 'TEAM_SWITCH_IN_PROGRESS' } });

    const authorization = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId,
      chatroomId,
      role: 'solo',
    });
    expect(authorization).toEqual({ allowed: false, reason: 'stopped' });

    const { taskId } = await t.mutation(api.tasks.createTask, {
      sessionId,
      chatroomId,
      content: 'Queued while switching',
      createdBy: 'user',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'solo' }));
    await expect(
      t.mutation(api.tasks.claimTask, { sessionId, chatroomId, role: 'solo', taskId })
    ).rejects.toMatchObject({ data: { code: 'TEAM_SWITCH_IN_PROGRESS' } });

    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    await completeStop(sessionId, machineId, chatroomId, stopId);

    // After confirmation the same claim is admitted for the new entry point.
    const claimed = await t.mutation(api.tasks.claimTask, {
      sessionId,
      chatroomId,
      role: 'solo',
      taskId,
    });
    expect(claimed.taskId).toBe(taskId);
  });

  test('late and departed facts cannot revive a role below the floor', async () => {
    const { sessionId, chatroomId } = await setup('tsw-late');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/late');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 400,
    });
    const soloRow = await seedStatusRow({
      chatroomId,
      role: 'solo',
      status: 'waiting',
      machineId,
      workspaceId,
      observedPid: 401,
      lastSeenAt: 111,
    });

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = result.commandIds;
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    const floor = Date.now();
    await completeStop(sessionId, machineId, chatroomId, stopId, floor);

    // Departed role: membership wins over the floor.
    const departed = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      fact: {
        kind: 'exited',
        chatroomId,
        role: 'builder',
        pid: 400,
        revisionKey: 'late-builder',
        emittedAt: floor + 1,
      },
    });
    expect(departed.skipped).toBe(true);
    expect(departed.rejectionReason).toBe('role_not_in_team');

    // Active role, older than the floor: dropped before it can touch the row.
    const late = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      fact: {
        kind: 'activity',
        chatroomId,
        role: 'solo',
        action: 'get-next-task:started',
        revisionKey: 'late-solo',
        emittedAt: floor - 1,
      },
    });
    expect(late.success).toBe(true);
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', soloRow));
    expect(row?.status).toBe('offline');
    expect(row?.lastSeenAt).toBe(111);
  });

  test('a mismatched room fact cannot complete the marked stop', async () => {
    const { sessionId, chatroomId } = await setup('tsw-mismatch');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/mismatch');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      observedPid: 500,
    });
    const other = await setup('tsw-mismatch-other');

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = result.commandIds;

    const rejected = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId: other.chatroomId,
        commandId: stopId,
        revisionKey: 'wrong-room',
        emittedAt: Date.now(),
      },
    });
    expect(rejected.skipped).toBe(true);
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();
  });

  test('counts one running slot once and ignores idle snapshots or duplicate queue rows', async () => {
    const { sessionId, chatroomId } = await setup('tsw-count');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/count');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 700,
    });
    // Saved-but-idle snapshots are not agents and must not inflate the count.
    await seedIdleSnapshot(chatroomId, machineId, 'coordinator', '/test/count');
    await seedIdleSnapshot(chatroomId, machineId, 'specifier', '/test/count');
    await seedIdleSnapshot(chatroomId, machineId, 'planner', '/test/count');
    // A live queued start for the same role/machine/directory is the same slot.
    await enqueueStart(chatroomId, machineId, '/test/count');

    const result = await switchIfIdle(sessionId, chatroomId);
    expect(result.outcome).toBe('confirmation_required');
    if (result.outcome !== 'confirmation_required') throw new Error('expected confirmation');
    expect(result.activeAgentCount).toBe(1);
    expect(result.hadRunningOrStarting).toBe(true);
  });

  test('an expired queued start and idle snapshots alone need no confirmation', async () => {
    const { sessionId, chatroomId } = await setup('tsw-expired-count');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/expired-count');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'offline',
      machineId,
      workspaceId,
    });
    await seedIdleSnapshot(chatroomId, machineId, 'coordinator', '/test/expired-count');
    await seedIdleSnapshot(chatroomId, machineId, 'specifier', '/test/expired-count');
    const expiredStart = await enqueueStart(chatroomId, machineId, '/test/expired-count');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_machineCommandInbox', expiredStart, { deadline: Date.now() - 1 })
    );

    const result = await switchIfIdle(sessionId, chatroomId);
    expect(result.outcome).toBe('switched');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    expect(result.hadRunningOrStarting).toBe(false);
    expect(result.activeAgentCount).toBe(0);
  });

  test('fails the switch preflight when inbox rows exceed the command budget', async () => {
    const { sessionId, chatroomId } = await setup('tsw-command-budget');
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');
    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    await registerWorkspace(chatroomId, machineA, '/test/command-budget-a');
    await registerWorkspace(chatroomId, machineB, '/test/command-budget-b');

    const command = (role: string, workingDir: string) => ({
      type: 'agent.requestStart' as const,
      requestId: unique('budget-request'),
      chatroomId,
      role,
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir,
      reason: 'user.start' as const,
      wantResume: false,
    });
    await t.run(async (ctx) => {
      for (let i = 0; i < 257; i++) {
        await ctx.db.insert('chatroom_machineCommandInbox', {
          machineId: machineA,
          command: command('builder', '/test/command-budget-a'),
          createdAt: Date.now(),
          deadline: Date.now() + 60_000,
          attemptCount: 0,
          status: 'pending',
        });
      }
      for (let i = 0; i < 256; i++) {
        await ctx.db.insert('chatroom_machineCommandInbox', {
          machineId: machineB,
          command: command('builder', '/test/command-budget-b'),
          createdAt: Date.now(),
          deadline: Date.now() + 60_000,
          attemptCount: 1,
          status: 'processing',
          claimedBySessionId: sessionId,
          leaseExpiresAt: Date.now() + 60_000,
        });
      }
    });

    await expect(switchTeam(sessionId, chatroomId)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('duo@1');
    expect(await markedCommands(chatroomId)).toEqual([]);
  });

  test('a preflight limit failure rolls the whole switch back', async () => {
    const { sessionId, chatroomId } = await setup('tsw-rollback');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/rollback');

    await t.run(async (ctx) => {
      for (let i = 0; i < 513; i++) {
        await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
          chatroomId,
          role: `role-${i}`,
          roleKind: 'persistent',
          status: 'offline',
          projectedAt: Date.now(),
          machineId,
        });
      }
    });

    await expect(switchTeam(sessionId, chatroomId)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('duo@1');
    expect(await markedCommands(chatroomId)).toEqual([]);
    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(rows).toHaveLength(513);
  });
});

describe('verified marked completion and causal ordering', () => {
  test('an earlier-clock shutdown resets the retained row, deletes the marker and admits a new start', async () => {
    const { sessionId, chatroomId } = await setup('tsw-order');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/order');
    const retained = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 700,
      lastEventAt: 300,
      lastLifecycleOrder: { journalId: 'journal-test', sequence: 3 },
    });

    const switched = await switchTeam(sessionId, chatroomId, 'trio@1');
    if (switched.outcome !== 'switched') throw new Error('expected switched');
    const tokenBefore = switched.activeTeam?.updatedAt;
    const [stopId] = switched.commandIds;
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });

    // Shutdown wall time (200) is below the retained row's accepted status (300).
    await completeStop(sessionId, machineId, chatroomId, stopId, 200, {
      order: { journalId: 'journal-test', sequence: 5 },
    });

    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', retained));
    expect(row?.status).toBe('offline');
    expect(row?.observedPid).toBeUndefined();
    expect(row?.activeWork).toBeUndefined();
    // The wall maximum survives and the causal position advances.
    expect(row?.lastEventAt).toBe(300);
    expect(row?.lastLifecycleOrder).toEqual({ journalId: 'journal-test', sequence: 5 });

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    // Assignment token is unchanged by a stop acknowledgement.
    expect(active?.updatedAt).toBe(tokenBefore);
    expect(
      active?.teamStopWatermarks?.find((mark) => mark.machineId === machineId)?.outboxOrder
    ).toEqual({ journalId: 'journal-test', sequence: 5 });

    // A late pre-stop fact with a greater wall time but a lower sequence is rejected.
    const late = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 4 },
      fact: {
        kind: 'activity',
        chatroomId,
        role: 'builder',
        action: 'get-next-task:started',
        revisionKey: 'late-builder',
        emittedAt: 350,
      },
    });
    expect(late.skipped).toBe(true);
    expect(
      (await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', retained)))?.status
    ).toBe('offline');

    // A genuinely later fact with a smaller wall time and higher sequence is accepted.
    const later = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 6 },
      fact: {
        kind: 'activity',
        chatroomId,
        role: 'builder',
        action: 'get-next-task:started',
        revisionKey: 'later-builder',
        emittedAt: 190,
      },
    });
    expect(later.success).toBe(true);
    expect(later.skipped).toBeFalsy();
    const accepted = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', retained)
    );
    expect(accepted?.status).toBe('waiting');
    expect(accepted?.lastEventAt).toBe(300);
    expect(accepted?.lastLifecycleOrder).toEqual({ journalId: 'journal-test', sequence: 6 });

    // The barrier is gone, so a new launch is admitted.
    const start = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId,
        command: {
          type: 'agent.requestStart',
          requestId: unique('after-stop'),
          chatroomId,
          role: 'builder',
          agentHarness: 'opencode-sdk',
          model: TEST_MODEL_OPENCODE,
          workingDir: '/test/order',
          reason: 'user.start',
          wantResume: false,
        },
      })
    );
    expect(start).toBeTruthy();
  });

  test('unstamped and proof-less completions leave the marker and rows; completion repeats cleanly', async () => {
    const { sessionId, chatroomId } = await setup('tsw-proof');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/proof');
    const retained = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 800,
    });

    const switched = await switchTeam(sessionId, chatroomId, 'trio@1');
    if (switched.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = switched.commandIds;
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });

    const proofLess = await completeStop(sessionId, machineId, chatroomId, stopId, 100, {
      proof: false,
      order: { journalId: 'journal-test', sequence: 1 },
    });
    expect(proofLess.skipped).toBe(true);
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();

    const unstamped = await completeStop(sessionId, machineId, chatroomId, stopId, 100, {
      order: null,
    });
    expect(unstamped.skipped).toBe(true);
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();
    // The switch already moved the retained live row to `stopping`; a
    // proof-less completion must not reset it.
    expect(
      (await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', retained)))?.status
    ).toBe('stopping');

    await completeStop(sessionId, machineId, chatroomId, stopId, 100, {
      order: { journalId: 'journal-test', sequence: 1 },
    });
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();

    const repeated = await completeStop(sessionId, machineId, chatroomId, stopId, 100, {
      order: { journalId: 'journal-test', sequence: 2 },
    });
    expect(repeated.skipped).toBe(true);
    expect(repeated.rejectionReason).toBe('command_not_found');
  });

  test('a second switch keeps the wall maximum and leaves another machine marker intact', async () => {
    const { sessionId, chatroomId } = await setup('tsw-multi');
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');
    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    const workspaceA = await registerWorkspace(chatroomId, machineA, '/test/a');
    const workspaceB = await registerWorkspace(chatroomId, machineB, '/test/b');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: machineA,
      workspaceId: workspaceA,
      observedPid: 901,
    });
    await seedStatusRow({
      chatroomId,
      role: 'planner',
      status: 'working',
      machineId: machineB,
      workspaceId: workspaceB,
      observedPid: 902,
    });

    const first = await switchTeam(sessionId, chatroomId, 'trio@1');
    if (first.outcome !== 'switched') throw new Error('expected switched');
    // Complete only machine A.
    const claimedA = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId: machineA,
    });
    const stopA = first.commandIds.find((id) => String(id).length > 0);
    if (!stopA) throw new Error('expected command');
    expect(claimedA?.commandId).toBe(stopA);
    await completeStop(sessionId, machineA, chatroomId, stopA, 500, {
      order: { journalId: 'journal-test', sequence: 1 },
    });

    const markB = (await markedCommands(chatroomId)).find((row) => row.machineId === machineB);
    expect(markB).toBeDefined();

    // Switch again. Machine A completes with a lower wall value but a later order.
    const second = await switchTeam(sessionId, chatroomId, 'duo@1');
    if (second.outcome !== 'switched') throw new Error('expected switched');
    const claimedASecond = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId: machineA,
    });
    if (!claimedASecond) throw new Error('expected machine A marker');
    await completeStop(sessionId, machineA, chatroomId, claimedASecond.commandId, 100, {
      order: { journalId: 'journal-test', sequence: 2 },
    });

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    const floorA = active?.teamStopWatermarks?.find((mark) => mark.machineId === machineA);
    expect(floorA?.emittedAt).toBeGreaterThanOrEqual(500);
    expect(floorA?.outboxOrder).toEqual({ journalId: 'journal-test', sequence: 2 });
    // Machine B still owes its stop; its marker survived A's completion.
    expect((await markedCommands(chatroomId)).some((row) => row.machineId === machineB)).toBe(true);
  });
});
