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

import { api } from '../../convex/_generated/api';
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

/** Simulates the daemon acknowledging the machine action stream up to its head. */
async function acknowledgeStream(sessionId: SessionId, machineId: string) {
  const head = await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId });
  await t.mutation(api.daemon.machineActionStream.acknowledge, {
    sessionId,
    machineId,
    streamId: head.streamId,
    appliedSeq: head.seq,
  });
}

/** The exact launch snapshot for one room/structure/role/workspace key. */
async function exactSnapshot(
  chatroomId: Id<'chatroom_rooms'>,
  teamStructureId: string,
  role: string,
  workspaceId?: Id<'chatroom_workspaces'>
) {
  const key = workspaceId
    ? `${chatroomId}:${teamStructureId}:${workspaceId}:${role.trim().toLowerCase()}`
    : `${chatroomId}:${teamStructureId}:${role.trim().toLowerCase()}`;
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) => q.eq('requestKey', key))
      .first()
  );
}

async function exactStatusRow(
  chatroomId: Id<'chatroom_rooms'>,
  workspaceId: Id<'chatroom_workspaces'> | null,
  role: string
) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom_workspace_role', (q) =>
        q
          .eq('chatroomId', chatroomId)
          .eq('workspaceId', workspaceId ?? undefined)
          .eq('role', role.trim().toLowerCase())
      )
      .first()
  );
}

/** Full affected state, sorted so a no-write denial is comparable byte-for-byte. */
async function roomState(chatroomId: Id<'chatroom_rooms'>) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
  const metrics = await t.run(async (ctx) => {
    const all = await ctx.db.query('chatroom_agentRestartMetrics').collect();
    return all.filter((row) => row.chatroomId === chatroomId);
  });
  const sort = <T extends { role: string }>(values: T[]) =>
    [...values].sort((a, b) => a.role.localeCompare(b.role));
  return { rows: sort(rows), metrics: sort(metrics) };
}

/** Roles seeded in these fixtures; the stop reports each role it stopped. */
const STOPPED_TARGETS = [{ role: 'builder' }, { role: 'planner' }, { role: 'solo' }];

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
    stoppedTargets?: { role: string; workingDir?: string }[];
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
      stoppedTargets: options?.stoppedTargets ?? STOPPED_TARGETS,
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
    await registerWorkspace(chatroomId, machineB, '/test/b');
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
    // Not registered to this owner: no barrier. The switch writes no status row.
    await seedStatusRow({
      chatroomId,
      role: 'coordinator',
      status: 'working',
      machineId: foreignMachine,
      observedPid: 999,
    });
    // A launch snapshot makes the foreign machine a discovered stop target.
    await t.run(async (ctx) => {
      const room = await ctx.db.get('chatroom_rooms', chatroomId);
      await recordLastSentLaunchRequest(ctx, {
        requestId: unique('foreign-request'),
        commandId: unique('foreign-command'),
        chatroomId,
        teamStructureId: 'duo@1',
        role: 'coordinator',
        agentType: 'remote',
        machineId: foreignMachine,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/foreign',
        reason: 'user.start',
        wantResume: false,
        requestedBy: room!.ownerId,
        requestedAt: Date.now(),
      });
    });

    const result = await switchTeam(sessionId, chatroomId);
    expect(result.outcome).toBe('switched');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    expect(result.commandIds).toHaveLength(2);
    expect(result.unavailableMachineCount).toBe(1);

    const marked = await markedCommands(chatroomId);
    expect(new Set(marked.map((row) => row.machineId))).toEqual(new Set([machineA, machineB]));
    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    // The switch deletes and patches no status row; the daemon stop completion
    // projects the stopped targets offline.
    expect(rows.some((row) => row.machineId === foreignMachine)).toBe(true);
    expect(rows.find((row) => row.machineId === machineA)?.status).toBe('working');
  });

  test('keeps queued stream starts for the cursor and completes only on shutdown', async () => {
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

    const acknowledgedStart = await enqueueStart(chatroomId, machineId, '/test/inbox');
    await acknowledgeStream(sessionId, machineId);
    expect(await t.run((ctx) => ctx.db.get(acknowledgedStart))).toBeNull();
    const queuedStart = await enqueueStart(chatroomId, machineId, '/test/inbox');

    const result = await switchTeam(sessionId, chatroomId);
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const [stopId] = result.commandIds;

    // A numbered pre-switch start applies before the stop in stream order; it is
    // not deleted, so the stream stays contiguous.
    expect(await t.run((ctx) => ctx.db.get(queuedStart))).not.toBeNull();
    const marked = await markedCommands(chatroomId);
    expect(marked).toHaveLength(1);
    expect(marked[0].deadline).toBe(Number.MAX_SAFE_INTEGER);
    expect(marked[0].seq).toEqual(expect.any(Number));

    // A claim never returns the numbered stop; only the unnumbered row stays.
    const claimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(claimed?.commandId).not.toBe(stopId);
    const rejected = await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(rejected.skipped).toBe(true);
    expect(rejected.rejectionReason).toBe('command_not_claimed');
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();

    // The cursor acknowledgement clears the ordinary start and retains the marked
    // stop until its completion fact deletes it.
    await acknowledgeStream(sessionId, machineId);
    expect(await t.run((ctx) => ctx.db.get(queuedStart))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();

    await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('solo@1');
    expect(active?.teamStopWatermarks?.some((mark) => mark.machineId === machineId)).toBe(true);
  });

  test('a fresh pending marked stop cannot be completed before the cursor acknowledgement', async () => {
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
    expect((await t.run((ctx) => ctx.db.get(stopId)))?.seq).toEqual(expect.any(Number));

    const rejected = await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(rejected.skipped).toBe(true);
    expect(rejected.rejectionReason).toBe('command_not_claimed');
    expect(await t.run((ctx) => ctx.db.get(stopId))).not.toBeNull();

    // The stream delivers the stop; the barrier accepts only after the daemon
    // acknowledges the cursor at or past the command position.
    await acknowledgeStream(sessionId, machineId);
    await completeStop(sessionId, machineId, chatroomId, stopId);
    expect(await t.run((ctx) => ctx.db.get(stopId))).toBeNull();
  });

  test('a legacy row without a machine id is reset by the stop completion and no longer refuses a start', async () => {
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
    const afterSwitch = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', legacyRow)
    );
    // Convex writes no status row on a switch: the row keeps its legacy shape.
    expect(afterSwitch?.status).toBe('working');
    expect(afterSwitch?.machineId).toBeUndefined();

    const [stopId] = result.commandIds;
    await acknowledgeStream(sessionId, machineId);
    await completeStop(sessionId, machineId, chatroomId, stopId);

    // The completion fact names the reporting machine; an unattributed legacy
    // row matches the reported target and is reset offline.
    const afterStop = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', legacyRow)
    );
    expect(afterStop?.status).toBe('offline');
    expect(afterStop?.observedPid).toBeUndefined();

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

  test('discovers stop machines from workspaces, launch snapshots, and participants only', async () => {
    const { sessionId, chatroomId } = await setup('tsw-discovery');
    const workspaceMachine = unique('machine-workspace');
    const participantMachine = unique('machine-participant');
    const snapshotMachine = unique('machine-snapshot');
    const statusOnlyMachine = unique('machine-status-only');
    for (const machineId of [
      workspaceMachine,
      participantMachine,
      snapshotMachine,
      statusOnlyMachine,
    ]) {
      await registerMachine(sessionId, machineId);
    }
    await registerWorkspace(chatroomId, workspaceMachine, '/test/discovery');
    await t.run(async (ctx) => {
      const room = await ctx.db.get('chatroom_rooms', chatroomId);
      await ctx.db.insert('chatroom_participants', {
        chatroomId,
        role: 'builder',
        agentType: 'remote',
        machineId: participantMachine,
        lastSeenAt: Date.now(),
      });
      await recordLastSentLaunchRequest(ctx, {
        requestId: unique('discovery-request'),
        commandId: unique('discovery-command'),
        chatroomId,
        teamStructureId: 'duo@1',
        role: 'planner',
        agentType: 'remote',
        machineId: snapshotMachine,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/discovery-snapshot',
        reason: 'user.start',
        wantResume: false,
        requestedBy: room!.ownerId,
        requestedAt: Date.now(),
      });
    });
    // A status row alone is a projection, not a stop target.
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: statusOnlyMachine,
      observedPid: 909,
    });

    const result = await switchTeam(sessionId, chatroomId);
    expect(result.outcome).toBe('switched');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    const marked = await markedCommands(chatroomId);
    expect(new Set(marked.map((row) => row.machineId))).toEqual(
      new Set([workspaceMachine, participantMachine, snapshotMachine])
    );
    expect(marked.some((row) => row.machineId === statusOnlyMachine)).toBe(false);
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
    await acknowledgeStream(sessionId, machineA);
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
    await acknowledgeStream(sessionId, machineB);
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
    const savedSnapshot = await exactSnapshot(chatroomId, 'solo@1', 'solo', workspaceA);
    if (!savedSnapshot) throw new Error('missing saved snapshot');
    expect(allowed).toEqual({
      allowed: true,
      binding: {
        snapshotId: savedSnapshot._id,
        requestId: savedSnapshot.requestId,
        workspaceId: workspaceA,
      },
    });
  });

  test('queues a team_switch action and writes no task status (reassignment is daemon-owned)', async () => {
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
    await switchTeam(sessionId, chatroomId);

    // The daemon applies the team_switch action and projects the new assignee.
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('acknowledged');
    expect(task?.assignedTo).toBe('builder');

    const teamSwitchCommands = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
        .collect();
      return rows.filter((row) => row.command.type === 'team_switch');
    });
    expect(teamSwitchCommands).toHaveLength(1);
    expect(teamSwitchCommands[0]?.command).toMatchObject({
      type: 'team_switch',
      chatroomId,
      entryPointRole: 'solo',
    });
  });

  test('a large active task set no longer limits the switch (reassignment is daemon-owned)', async () => {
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
    ).resolves.toMatchObject({ outcome: 'switched' });

    // The backend reads no active task rows: the daemon owns reassignment.
    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('solo@1');
  });

  test('a concurrent start and confirmed switch keeps the start ahead of the stop in stream order', async () => {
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
    const marked = await markedCommands(chatroomId);
    expect(marked).not.toHaveLength(0);
    const stopSeq = Math.min(...marked.map((row) => row.seq ?? Number.POSITIVE_INFINITY));
    // A pre-switch start stays numbered ahead of the stop, so the daemon applies
    // it before the stop that supersedes it. The stream never loses a position.
    for (const row of pendingStarts) {
      if (row.seq === undefined) throw new Error('expected a numbered pre-switch start');
      expect(row.seq).toBeLessThan(stopSeq);
    }
  });

  test('a confirmed switch carrying a pre-competition token conflicts without writes', async () => {
    const { sessionId, chatroomId } = await setup('tsw-confirmed-race');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/confirmed-race');
    // A pending start is the only Convex-owned busy signal.
    await enqueueStart(chatroomId, machineId, '/test/confirmed-race');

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
    // Start then switch: the queued start stays ahead of the stop in stream order.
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
    const markedFirst = await markedCommands(first.chatroomId);
    expect(markedFirst).not.toHaveLength(0);
    const firstStopSeq = Math.min(...markedFirst.map((row) => row.seq ?? Number.POSITIVE_INFINITY));
    for (const row of afterSwitch) {
      if (row.seq === undefined) throw new Error('expected a numbered pre-switch start');
      expect(row.seq).toBeLessThan(firstStopSeq);
    }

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

    await acknowledgeStream(sessionId, machineId);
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
    await acknowledgeStream(sessionId, machineId);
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

  test('a switch succeeds when the room holds more than 512 status rows', async () => {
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

    // The switch reads no status row, so 513 rows cannot block or fail it.
    const result = await switchTeam(sessionId, chatroomId);
    expect(result.outcome).toBe('switched');
    if (result.outcome !== 'switched') throw new Error('expected switched');
    expect(result.commandIds).toHaveLength(1);

    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('solo@1');
    expect(await markedCommands(chatroomId)).toHaveLength(1);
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
    await acknowledgeStream(sessionId, machineId);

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
    await acknowledgeStream(sessionId, machineId);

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
    // The switch writes no status row, so a proof-less completion leaves the
    // retained row in its daemon-projected status.
    expect(
      (await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', retained)))?.status
    ).toBe('working');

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
    const stopA = first.commandIds.find((id) => String(id).length > 0);
    if (!stopA) throw new Error('expected command');
    expect((await t.run((ctx) => ctx.db.get(stopA)))?.seq).toEqual(expect.any(Number));
    await acknowledgeStream(sessionId, machineA);
    await completeStop(sessionId, machineA, chatroomId, stopA, 500, {
      order: { journalId: 'journal-test', sequence: 1 },
    });

    const markB = (await markedCommands(chatroomId)).find((row) => row.machineId === machineB);
    expect(markB).toBeDefined();

    // Switch again. Machine A completes with a lower wall value but a later order.
    const second = await switchTeam(sessionId, chatroomId, 'duo@1');
    if (second.outcome !== 'switched') throw new Error('expected switched');
    const markerA = (await markedCommands(chatroomId)).find((row) => row.machineId === machineA);
    if (!markerA) throw new Error('expected machine A marker');
    await acknowledgeStream(sessionId, machineA);
    await completeStop(sessionId, machineA, chatroomId, markerA._id, 100, {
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

type StartEntryPoint = 'requestStart' | 'startFromCurrentConfig' | 'bulk';

async function setupSwitchedRoom(tag: string) {
  const { sessionId, chatroomId } = await setup(tag);
  const machineId = unique('machine');
  await registerMachine(sessionId, machineId);
  const workingDir = `/test/${unique(tag)}`;
  const workspaceId = await registerWorkspace(chatroomId, machineId, workingDir);
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId,
    chatroomId,
    workspaceId,
  });
  // A live role retained across duo -> trio, with a known causal cursor.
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
  const stopId = switched.commandIds[0];
  const stopRow = await t.run((ctx) => ctx.db.get(stopId));
  expect(stopRow?.command.type).toBe('agent.stop');
  expect(stopRow?.seq).toEqual(expect.any(Number));
  await acknowledgeStream(sessionId, machineId);
  await completeStop(sessionId, machineId, chatroomId, stopId, 200, {
    order: { journalId: 'journal-test', sequence: 5 },
  });
  expect(await markedCommands(chatroomId)).toHaveLength(0);

  return { sessionId, chatroomId, machineId, workspaceId, workingDir, retained };
}

async function invokeStartEndpoint(
  entry: StartEntryPoint,
  room: Awaited<ReturnType<typeof setupSwitchedRoom>>
) {
  const { sessionId, chatroomId, machineId, workspaceId, workingDir } = room;
  if (entry === 'requestStart') {
    await t.mutation(api.agents.requestStart, {
      sessionId,
      machineId,
      chatroomId,
      workspaceId,
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir,
    });
  } else {
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir,
    });
    if (entry === 'startFromCurrentConfig') {
      await t.mutation(api.agents.startFromCurrentConfig, {
        sessionId,
        chatroomId,
        role: 'builder',
      });
    } else {
      await t.mutation(api.agents.requestChatroomAgentOperation, {
        sessionId,
        chatroomId,
        operation: 'start',
      });
    }
  }
  // The start arrives on the machine action stream, not on a claim.
  const rows = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId).gt('seq', 0))
      .order('asc')
      .collect()
  );
  const start = rows.find((row) => row.command.type === 'agent.requestStart');
  if (!start || start.command.type !== 'agent.requestStart')
    throw new Error('missing start command');
  const command = start.command;
  await acknowledgeStream(sessionId, machineId);
  return {
    commandId: start._id,
    machineId,
    deadline: start.deadline,
    timestamp: start.createdAt,
    ...command,
  };
}

async function authorizeFromCommand(
  room: Awaited<ReturnType<typeof setupSwitchedRoom>>,
  command: { role: string; agentHarness: 'opencode-sdk'; model: string; workingDir: string }
) {
  const intent = {
    agentHarness: command.agentHarness,
    model: command.model,
    workingDir: command.workingDir,
  };
  const authorization = await t.mutation(api.machines.authorizeAgentStart, {
    sessionId: room.sessionId,
    machineId: room.machineId,
    chatroomId: room.chatroomId,
    role: command.role,
    configuration: intent,
  });
  if (!authorization.allowed) throw new Error(`authorization denied: ${authorization.reason}`);
  return { intent, binding: authorization.binding };
}

describe('current spawn projection after a verified switch', () => {
  test.each(['requestStart', 'startFromCurrentConfig', 'bulk'] as const)(
    'projects the exact workspace and PID after a verified switch (%s)',
    async (entry) => {
      const room = await setupSwitchedRoom(`spawn-${entry}`);
      const command = await invokeStartEndpoint(entry, room);
      const { intent, binding } = await authorizeFromCommand(room, command);

      const snapshot = await exactSnapshot(room.chatroomId, 'trio@1', 'builder', room.workspaceId);
      if (!snapshot) throw new Error('missing exact snapshot');
      expect(binding).toEqual({
        snapshotId: snapshot._id,
        requestId: snapshot.requestId,
        workspaceId: room.workspaceId,
      });

      const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId: room.sessionId,
        machineId: room.machineId,
        outboxOrder: { journalId: 'journal-test', sequence: 6 },
        fact: {
          kind: 'spawned',
          chatroomId: room.chatroomId,
          role: 'builder',
          pid: 4123,
          configuration: { ...intent, binding },
          revisionKey: 'spawn-6',
          emittedAt: 190,
        },
      });
      expect(result.success).toBe(true);
      expect(result.skipped).toBeFalsy();

      const row = await exactStatusRow(room.chatroomId, room.workspaceId, 'builder');
      expect(row?.status).toBe('starting');
      expect(row?.observedPid).toBe(4123);
      expect(row?.revisionKey).toBe('spawn-6');
      expect(row?.observedAt).toBe(190);
      // A later journal sequence wins over the reversed wall clock.
      expect(row?.lastEventAt).toBe(300);
      expect(row?.lastLifecycleOrder).toEqual({ journalId: 'journal-test', sequence: 6 });

      const view = await t.query(api.agentWorkspaces.getAgentStatusForWorkspaceRole, {
        sessionId: room.sessionId,
        workspaceId: room.workspaceId,
        role: 'builder',
      });
      expect(view).toMatchObject({
        workspaceId: room.workspaceId,
        role: 'builder',
        status: 'starting',
      });
    }
  );

  test('a pending same-machine marker drops the fact without any write', async () => {
    const { sessionId, chatroomId } = await setup('spawn-pending-marker');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/pending-marker');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 710,
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/pending-marker',
    });
    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/pending-marker',
    };
    const authorized = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    if (!authorized.allowed) throw new Error('expected pre-switch authorization');

    const switched = await switchTeam(sessionId, chatroomId, 'trio@1');
    if (switched.outcome !== 'switched') throw new Error('expected switched');
    const before = await roomState(chatroomId);

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 1 },
      fact: {
        kind: 'spawned',
        chatroomId,
        role: 'builder',
        pid: 711,
        configuration: { ...intent, binding: authorized.binding },
        revisionKey: 'pending-marker',
        emittedAt: 400,
      },
    });
    expect(result.skipped).toBe(true);
    expect(result.rejectionReason).toBe('team_switch');
    expect(await roomState(chatroomId)).toEqual(before);
  });

  test('same-journal at/below floor and a different journal never revive', async () => {
    const room = await setupSwitchedRoom('spawn-floor');
    await t.mutation(api.agents.saveConfig, {
      sessionId: room.sessionId,
      chatroomId: room.chatroomId,
      workspaceId: room.workspaceId,
      role: 'builder',
      machineId: room.machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: room.workingDir,
    });
    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir: room.workingDir,
    };
    const authorized = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId: room.sessionId,
      machineId: room.machineId,
      chatroomId: room.chatroomId,
      role: 'builder',
      configuration: intent,
    });
    if (!authorized.allowed) throw new Error('expected authorization');
    const before = await roomState(room.chatroomId);

    for (const [order, revisionKey] of [
      [{ journalId: 'journal-test', sequence: 5 }, 'floor-equal'],
      [{ journalId: 'journal-test', sequence: 4 }, 'floor-below'],
      [{ journalId: 'other-journal', sequence: 6 }, 'other-journal'],
    ] as const) {
      const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId: room.sessionId,
        machineId: room.machineId,
        outboxOrder: order,
        fact: {
          kind: 'spawned',
          chatroomId: room.chatroomId,
          role: 'builder',
          pid: 712,
          configuration: { ...intent, binding: authorized.binding },
          revisionKey,
          emittedAt: 400,
        },
      });
      expect(result.skipped).toBe(true);
      expect(result.rejectionReason).toBe('team_switch');
    }
    expect(await roomState(room.chatroomId)).toEqual(before);
  });

  test('an exact duplicate succeeds without writes or a metric increment', async () => {
    const room = await setupSwitchedRoom('spawn-duplicate');
    const command = await invokeStartEndpoint('requestStart', room);
    const { intent, binding } = await authorizeFromCommand(room, command);
    const fact = {
      kind: 'spawned' as const,
      chatroomId: room.chatroomId,
      role: 'builder',
      pid: 4123,
      configuration: { ...intent, binding },
      revisionKey: 'spawn-6',
      emittedAt: 190,
    };
    const order = { journalId: 'journal-test', sequence: 6 };
    const first = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: room.sessionId,
      machineId: room.machineId,
      outboxOrder: order,
      fact,
    });
    expect(first.success).toBe(true);
    expect(first.skipped).toBeFalsy();
    const afterFirst = await roomState(room.chatroomId);

    const replay = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: room.sessionId,
      machineId: room.machineId,
      outboxOrder: order,
      fact,
    });
    expect(replay.success).toBe(true);
    expect(replay.skipped).toBeFalsy();
    expect(await roomState(room.chatroomId)).toEqual(afterFirst);

    // A different PID at the row's own cursor is stale above the switch floor:
    // it passes the room floor but must not overwrite or count.
    const stale = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: room.sessionId,
      machineId: room.machineId,
      outboxOrder: order,
      fact: { ...fact, pid: 4125, revisionKey: 'spawn-6-stale' },
    });
    expect(stale.skipped).toBe(true);
    expect(stale.rejectionReason).toBe('stale_event');
    expect(await roomState(room.chatroomId)).toEqual(afterFirst);
  });

  test('a workspace removed after authorization is configuration_changed', async () => {
    const room = await setupSwitchedRoom('spawn-removed');
    const command = await invokeStartEndpoint('requestStart', room);
    const { intent, binding } = await authorizeFromCommand(room, command);
    await t.mutation(api.workspaces.removeWorkspace, {
      sessionId: room.sessionId,
      workspaceId: room.workspaceId,
    });
    const before = await roomState(room.chatroomId);
    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: room.sessionId,
      machineId: room.machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 6 },
      fact: {
        kind: 'spawned',
        chatroomId: room.chatroomId,
        role: 'builder',
        pid: 4124,
        configuration: { ...intent, binding },
        revisionKey: 'spawn-removed',
        emittedAt: 190,
      },
    });
    expect(result.skipped).toBe(true);
    expect(result.rejectionReason).toBe('configuration_changed');
    expect(await roomState(room.chatroomId)).toEqual(before);
  });

  test('a departed role is role_not_in_team even with a valid binding', async () => {
    const { sessionId, chatroomId } = await setup('spawn-departed');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/departed');
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/departed',
    });
    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/departed',
    };
    const authorized = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    if (!authorized.allowed) throw new Error('expected authorization');

    const switched = await switchTeam(sessionId, chatroomId, 'solo@1');
    if (switched.outcome !== 'switched') throw new Error('expected switched');
    const stopId = switched.commandIds[0];
    await acknowledgeStream(sessionId, machineId);
    await completeStop(sessionId, machineId, chatroomId, stopId, 200, {
      order: { journalId: 'journal-test', sequence: 5 },
    });
    const before = await roomState(chatroomId);

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 6 },
      fact: {
        kind: 'spawned',
        chatroomId,
        role: 'builder',
        pid: 713,
        configuration: { ...intent, binding: authorized.binding },
        revisionKey: 'departed',
        emittedAt: 400,
      },
    });
    expect(result.skipped).toBe(true);
    expect(result.rejectionReason).toBe('role_not_in_team');
    expect(await roomState(chatroomId)).toEqual(before);
  });

  test('a foreign owner machine is not_configured for admission and projection', async () => {
    const { sessionId, chatroomId } = await setup('spawn-foreign');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/foreign');
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/foreign',
    });
    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/foreign',
    };
    const authorized = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    if (!authorized.allowed) throw new Error('expected authorization');

    const outsider = await createTestSession(unique('spawn-foreign-owner'));
    const foreignMachine = unique('foreign-machine');
    await registerMachine(outsider.sessionId, foreignMachine);

    const admission = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId: outsider.sessionId,
      machineId: foreignMachine,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    expect(admission).toEqual({ allowed: false, reason: 'not_configured' });

    const before = await roomState(chatroomId);
    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: outsider.sessionId,
      machineId: foreignMachine,
      fact: {
        kind: 'spawned',
        chatroomId,
        role: 'builder',
        pid: 714,
        configuration: { ...intent, binding: authorized.binding },
        revisionKey: 'foreign',
        emittedAt: 400,
      },
    });
    expect(result.skipped).toBe(true);
    expect(result.rejectionReason).toBe('not_configured');
    expect(await roomState(chatroomId)).toEqual(before);
  });
});

describe('workspace binding and compatibility controls', () => {
  test('a second machine marker refuses admission and an otherwise valid fact', async () => {
    const { sessionId, chatroomId } = await setup('spawn-other-machine');
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');
    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    const workspaceA = await registerWorkspace(chatroomId, machineA, '/test/other-a');
    const workspaceB = await registerWorkspace(chatroomId, machineB, '/test/other-b');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId: machineA,
      workspaceId: workspaceA,
      observedPid: 801,
    });
    await seedStatusRow({
      chatroomId,
      role: 'planner',
      status: 'working',
      machineId: machineB,
      workspaceId: workspaceB,
      observedPid: 802,
    });

    // First switch: both machines confirm, so no barrier remains.
    const first = await switchTeam(sessionId, chatroomId, 'trio@1');
    if (first.outcome !== 'switched') throw new Error('expected switched');
    for (const machine of [machineA, machineB]) {
      const marker = (await markedCommands(chatroomId)).find((row) => row.machineId === machine);
      if (!marker) throw new Error('missing marker');
      await acknowledgeStream(sessionId, machine);
      await completeStop(sessionId, machine, chatroomId, marker._id, 100, {
        order: { journalId: 'journal-test', sequence: 1 },
      });
    }

    // Capture a real destination binding while the room is idle.
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspaceA,
      role: 'builder',
      machineId: machineA,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/other-a',
    });
    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/other-a',
    };
    const authorized = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId: machineA,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    if (!authorized.allowed) throw new Error('expected authorization');

    // Second switch back to duo; only machine A confirms.
    const second = await switchTeam(sessionId, chatroomId, 'duo@1');
    if (second.outcome !== 'switched') throw new Error('expected switched');
    const markerA = (await markedCommands(chatroomId)).find((row) => row.machineId === machineA);
    if (!markerA) throw new Error('missing machine A marker');
    await acknowledgeStream(sessionId, machineA);
    await completeStop(sessionId, machineA, chatroomId, markerA._id, 100, {
      order: { journalId: 'journal-test', sequence: 2 },
    });
    const markedAfterA = await markedCommands(chatroomId);
    expect(markedAfterA.some((row) => row.machineId === machineA)).toBe(false);
    expect(markedAfterA.some((row) => row.machineId === machineB)).toBe(true);

    const admission = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId,
      machineId: machineA,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    expect(admission).toEqual({ allowed: false, reason: 'stopped' });

    const before = await roomState(chatroomId);
    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId: machineA,
      outboxOrder: { journalId: 'journal-test', sequence: 3 },
      fact: {
        kind: 'spawned',
        chatroomId,
        role: 'builder',
        pid: 803,
        configuration: { ...intent, binding: authorized.binding },
        revisionKey: 'other-machine',
        emittedAt: 300,
      },
    });
    expect(result.skipped).toBe(true);
    expect(result.rejectionReason).toBe('stopped');
    expect(await roomState(chatroomId)).toEqual(before);
  });

  test('binds the authorized workspace and a same-values save supersedes the version', async () => {
    const { sessionId, chatroomId } = await setup('spawn-two-workspaces');
    const machineId = unique('machine');
    await registerMachine(sessionId, machineId);
    const workspaceA = await registerWorkspace(chatroomId, machineId, '/test/two-a');
    const workspaceB = await registerWorkspace(chatroomId, machineId, '/test/two-b');
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'offline',
      machineId,
      workspaceId: workspaceA,
    });
    const rowB = await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'offline',
      machineId,
      workspaceId: workspaceB,
    });

    const saveA = () =>
      t.mutation(api.agents.saveConfig, {
        sessionId,
        chatroomId,
        workspaceId: workspaceA,
        role: 'builder',
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/two-a',
      });
    await saveA();
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspaceB,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/two-b',
    });
    const snapshotA = await exactSnapshot(chatroomId, 'duo@1', 'builder', workspaceA);
    const snapshotB = await exactSnapshot(chatroomId, 'duo@1', 'builder', workspaceB);
    if (!snapshotA || !snapshotB) throw new Error('missing snapshots');
    // B is the strictly newer snapshot for the same machine/role.
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', snapshotB._id, {
        requestedAt: Math.max(snapshotB.requestedAt, snapshotA.requestedAt + 1),
      })
    );
    const snapshotBNewer = await t.run((ctx) =>
      ctx.db.get('chatroom_agentLastSentLaunchRequests', snapshotB._id)
    );
    if (!snapshotBNewer) throw new Error('missing snapshot B');
    expect(snapshotBNewer.requestedAt).toBeGreaterThan(snapshotA.requestedAt);

    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/two-a',
    };
    const authorizeA = async () => {
      const authorization = await t.mutation(api.machines.authorizeAgentStart, {
        sessionId,
        machineId,
        chatroomId,
        role: 'builder',
        configuration: intent,
      });
      if (!authorization.allowed) throw new Error('expected authorization');
      return authorization.binding;
    };

    const bindingA = await authorizeA();
    expect(bindingA).toEqual({
      snapshotId: snapshotA._id,
      requestId: snapshotA.requestId,
      workspaceId: workspaceA,
    });

    const firstFact = {
      kind: 'spawned' as const,
      chatroomId,
      role: 'builder',
      pid: 1001,
      configuration: { ...intent, binding: bindingA },
      revisionKey: 'two-a-1',
      emittedAt: 100,
    };
    const firstOrder = { journalId: 'journal-test', sequence: 1 };
    const rowBBefore = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', rowB));
    if (!rowBBefore) throw new Error('missing workspace B status row');
    const first = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: firstOrder,
      fact: firstFact,
    });
    expect(first.success).toBe(true);
    expect(first.skipped).toBeFalsy();

    const rowA = await exactStatusRow(chatroomId, workspaceA, 'builder');
    expect(rowA?.status).toBe('starting');
    expect(rowA?.observedPid).toBe(1001);
    expect(await exactStatusRow(chatroomId, workspaceB, 'builder')).toEqual(rowBBefore);
    const metricsAfterFirst = await roomState(chatroomId);
    expect(metricsAfterFirst.metrics).toHaveLength(1);
    expect(metricsAfterFirst.metrics[0].workingDir).toBe('/test/two-a');

    // Same values, new request version on the same snapshot document.
    await saveA();
    const snapshotA2 = await exactSnapshot(chatroomId, 'duo@1', 'builder', workspaceA);
    if (!snapshotA2) throw new Error('missing rewritten snapshot');
    expect(snapshotA2._id).toBe(snapshotA._id);
    expect(snapshotA2.requestId).not.toBe(snapshotA.requestId);

    const beforeReplay = await roomState(chatroomId);
    const replay = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: firstOrder,
      fact: firstFact,
    });
    expect(replay.skipped).toBe(true);
    expect(replay.rejectionReason).toBe('configuration_changed');
    expect(await roomState(chatroomId)).toEqual(beforeReplay);

    const reauthorized = await authorizeA();
    expect(reauthorized.snapshotId).toBe(snapshotA._id);
    expect(reauthorized.requestId).toBe(snapshotA2.requestId);
    const second = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 2 },
      fact: {
        kind: 'spawned',
        chatroomId,
        role: 'builder',
        pid: 1002,
        configuration: { ...intent, binding: reauthorized },
        revisionKey: 'two-a-2',
        emittedAt: 101,
      },
    });
    expect(second.success).toBe(true);
    expect(second.skipped).toBeFalsy();
    const updatedA = await exactStatusRow(chatroomId, workspaceA, 'builder');
    expect(updatedA?.status).toBe('starting');
    expect(updatedA?.observedPid).toBe(1002);
    expect(await exactStatusRow(chatroomId, workspaceB, 'builder')).toEqual(rowBBefore);
  });

  test('a config-less unswitched spawn projects while a post-switch legacy fact is stopped', async () => {
    // Compatibility success: no switch, no configuration, previous fallback applies.
    const open = await setup('legacy-unswitched');
    const openMachine = unique('machine');
    await registerMachine(open.sessionId, openMachine);
    const openWorkspace = await registerWorkspace(
      open.chatroomId,
      openMachine,
      '/test/legacy-open'
    );
    await t.mutation(api.agents.saveConfig, {
      sessionId: open.sessionId,
      chatroomId: open.chatroomId,
      workspaceId: openWorkspace,
      role: 'builder',
      machineId: openMachine,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/legacy-open',
    });
    const projected = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: open.sessionId,
      machineId: openMachine,
      fact: {
        kind: 'spawned',
        chatroomId: open.chatroomId,
        role: 'builder',
        pid: 5555,
        model: TEST_MODEL_OPENCODE,
        revisionKey: 'legacy-open',
        emittedAt: 1_000,
      },
    });
    expect(projected.success).toBe(true);
    expect(projected.skipped).toBeFalsy();
    const openRow = await exactStatusRow(open.chatroomId, openWorkspace, 'builder');
    expect(openRow?.status).toBe('starting');
    expect(openRow?.observedPid).toBe(5555);

    // Compatibility denial: a causally valid post-switch legacy fact stays stopped.
    const closed = await setupSwitchedRoom('legacy-post-switch');
    await t.mutation(api.agents.saveConfig, {
      sessionId: closed.sessionId,
      chatroomId: closed.chatroomId,
      workspaceId: closed.workspaceId,
      role: 'builder',
      machineId: closed.machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: closed.workingDir,
    });
    const before = await roomState(closed.chatroomId);
    const legacy = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: closed.sessionId,
      machineId: closed.machineId,
      outboxOrder: { journalId: 'journal-test', sequence: 6 },
      fact: {
        kind: 'spawned',
        chatroomId: closed.chatroomId,
        role: 'builder',
        pid: 5556,
        model: TEST_MODEL_OPENCODE,
        revisionKey: 'legacy-post-switch',
        emittedAt: 400,
      },
    });
    expect(legacy.skipped).toBe(true);
    expect(legacy.rejectionReason).toBe('stopped');
    expect(await roomState(closed.chatroomId)).toEqual(before);
  });
});
