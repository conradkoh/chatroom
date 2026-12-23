import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { recordLastSentLaunchRequest } from './record-last-sent-launch-request';
import { recordRolePlacement } from './record-role-placement';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import { AgentStartReasonCode } from '../../entities/agent';

let n = 0;

async function setup() {
  const sessionId = `lifecycle-fact-${++n}` as SessionId;
  const machineId = `lifecycle-fact-machine-${n}`;
  await t.mutation(api.auth.loginAnon, { sessionId });
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'test',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
  return { sessionId, machineId, chatroomId };
}
type Setup = Awaited<ReturnType<typeof setup>>;

// The status branch only projects for a role whose last-sent launch request is
// owned by the reporting machine; without one it returns `not_configured`.
async function recordLaunchRequestFor(s: Setup, role: string, machineId = s.machineId) {
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').first();
    await recordLastSentLaunchRequest(ctx, {
      requestId: `lifecycle-request-${role}`,
      commandId: `lifecycle-command-${role}`,
      chatroomId: s.chatroomId,
      teamStructureId: 'duo@1',
      role,
      agentType: 'remote',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'test',
      workingDir: '/tmp',
      reason: AgentStartReasonCode.USER_START,
      wantResume: false,
      requestedBy: user!._id,
      requestedAt: Date.now(),
    });
  });
}

// Seeds only the routing placement, with no launch-request snapshot.
async function recordPlacementFor(s: Setup, role: string, machineId = s.machineId) {
  await t.run(async (ctx) => {
    await recordRolePlacement(ctx, {
      chatroomId: s.chatroomId,
      role,
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'test',
      workingDir: '/tmp',
      now: 100,
    });
  });
}

function rowFor(chatroomId: Id<'chatroom_rooms'>, role: string) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
      .first()
  );
}

describe('projectAgentLifecycleFact status branch', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('an applied status fact is not skipped and stays silent', async () => {
    const s = await setup();
    await recordLaunchRequestFor(s, 'builder');

    const seeded = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'waiting' as const,
        revisionKey: 'status:200',
        emittedAt: 200,
      },
    });

    expect(seeded).toMatchObject({ success: true, skipped: false });
    expect(seeded.rejectionReason).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();

    const applied = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'error' as const,
        errorSource: 'runtime' as const,
        errorCode: 'daemon.status',
        errorMessage: 'boom',
        revisionKey: 'status:300',
        emittedAt: 300,
      },
    });

    expect(applied).toMatchObject({ success: true, skipped: false });
    expect(applied.rejectionReason).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect((await rowFor(s.chatroomId, 'builder'))?.status).toBe('error');
  });

  test('a stale error fact reports stale_event and warns', async () => {
    const s = await setup();
    await recordLaunchRequestFor(s, 'builder');

    await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'waiting' as const,
        revisionKey: 'status:200',
        emittedAt: 200,
      },
    });

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'error' as const,
        errorSource: 'runtime' as const,
        errorCode: 'daemon.status',
        errorMessage: 'boom',
        revisionKey: 'status:100',
        emittedAt: 100,
      },
    });

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'stale_event',
    });
    expect((await rowFor(s.chatroomId, 'builder'))?.status).toBe('waiting');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('a stale heartbeat-class fact reports stale_event without warning', async () => {
    const s = await setup();
    await recordLaunchRequestFor(s, 'builder');

    await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'waiting' as const,
        revisionKey: 'status:200',
        emittedAt: 200,
      },
    });

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'working' as const,
        revisionKey: 'status:100',
        emittedAt: 100,
      },
    });

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'stale_event',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test('a role without a launch request keeps reporting not_configured', async () => {
    const s = await setup();

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'planner',
        status: 'error' as const,
        errorSource: 'runtime' as const,
        errorCode: 'daemon.status',
        errorMessage: 'boom',
        revisionKey: 'status:100',
        emittedAt: 100,
      },
    });

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'not_configured',
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('projectAgentLifecycleFact exited branch', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Seeds a running builder: a status fact at emittedAt 200, then observedPid 4242
  // written directly on the row, the way a spawned fact would leave it.
  async function seedRunningBuilder(s: Setup, observedPid = 4242) {
    await recordLaunchRequestFor(s, 'builder');
    await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'status' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        status: 'waiting' as const,
        revisionKey: 'status:200',
        emittedAt: 200,
      },
    });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .first();
      await ctx.db.patch('chatroom_agentRoleStatusReadModel', row!._id, { observedPid });
    });
  }

  function exit(s: Setup, pid: number, emittedAt: number, stopReason?: string) {
    return t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'exited' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        pid,
        ...(stopReason ? { stopReason } : {}),
        revisionKey: `exit:${emittedAt}`,
        emittedAt,
      },
    });
  }

  test('pid 0 exit against a stale observedPid applies, marks offline, and clears observedPid', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);

    const result = await exit(s, 0, 300);

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(result.rejectionReason).toBeUndefined();
    const row = await rowFor(s.chatroomId, 'builder');
    expect(row?.status).toBe('offline');
    expect(row?.observedPid).toBeUndefined();
  });

  test('exit whose pid matches observedPid still applies', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);

    const result = await exit(s, 4242, 300);

    expect(result).toMatchObject({ success: true, skipped: false });
    const row = await rowFor(s.chatroomId, 'builder');
    expect(row?.status).toBe('offline');
    expect(row?.observedPid).toBeUndefined();
  });

  test('a non-zero pid exit applies: Convex keeps no pid guard', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);

    const result = await exit(s, 9999, 300);

    expect(result).toMatchObject({ success: true, skipped: false });
    const row = await rowFor(s.chatroomId, 'builder');
    expect(row?.status).toBe('offline');
    expect(row?.observedPid).toBeUndefined();
  });

  test('a stale exit is rejected by causal order', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);
    // Record a newer causal position on the row than the exit fact carries.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .first();
      await ctx.db.patch('chatroom_agentRoleStatusReadModel', row!._id, {
        lastLifecycleOrder: { journalId: 'journal-exit', sequence: 5 },
      });
    });

    const stale = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      outboxOrder: { journalId: 'journal-exit', sequence: 4 },
      fact: {
        kind: 'exited' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        pid: 4242,
        revisionKey: 'exit:400',
        emittedAt: 400,
      },
    });

    expect(stale).toMatchObject({ success: true, skipped: true, rejectionReason: 'stale_event' });
    const unchanged = await rowFor(s.chatroomId, 'builder');
    expect(unchanged?.status).toBe('waiting');
    expect(unchanged?.observedPid).toBe(4242);

    const later = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      outboxOrder: { journalId: 'journal-exit', sequence: 6 },
      fact: {
        kind: 'exited' as const,
        chatroomId: s.chatroomId,
        role: 'builder',
        pid: 4242,
        revisionKey: 'exit:500',
        emittedAt: 500,
      },
    });

    expect(later).toMatchObject({ success: true, skipped: false });
    const applied = await rowFor(s.chatroomId, 'builder');
    expect(applied?.status).toBe('offline');
    expect(applied?.observedPid).toBeUndefined();
  });

  test('an exit for a role without a launch request reports not_configured', async () => {
    const s = await setup();

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'exited' as const,
        chatroomId: s.chatroomId,
        role: 'planner',
        pid: 4242,
        revisionKey: 'exit:300',
        emittedAt: 300,
      },
    });

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'not_configured',
    });
  });

  function participantFor(chatroomId: Id<'chatroom_rooms'>) {
    return t.run((ctx) =>
      ctx.db
        .query('chatroom_participants')
        .withIndex('by_chatroom_and_role', (q) =>
          q.eq('chatroomId', chatroomId).eq('role', 'builder')
        )
        .unique()
    );
  }

  // The chatroom fixture has no participants, so seed the builder row the exit
  // path would patch.
  async function ensureBuilderParticipant(s: Setup) {
    await t.run(async (ctx) => {
      const existing = await ctx.db
        .query('chatroom_participants')
        .withIndex('by_chatroom_and_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .unique();
      if (existing) return;
      await ctx.db.insert('chatroom_participants', {
        chatroomId: s.chatroomId,
        role: 'builder',
        agentType: 'remote',
        lastSeenAt: Date.now(),
      });
    });
  }

  // Seeds a task the role is working on, the way a claimed task would sit.
  function seedInFlightTask(s: Setup, assignedTo: string, status: 'acknowledged' | 'in_progress') {
    const now = Date.now();
    return t.run((ctx) =>
      ctx.db.insert('chatroom_tasks', {
        chatroomId: s.chatroomId,
        createdBy: 'user',
        content: `${assignedTo} in-flight task`,
        status,
        assignedTo,
        acknowledgedAt: now,
        ...(status === 'in_progress' ? { startedAt: now } : {}),
        queuePosition: 0,
        createdAt: now,
        updatedAt: now,
      })
    );
  }

  function taskById(taskId: Id<'chatroom_tasks'>) {
    return t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
  }

  test('a stale pid 0 exit is dropped and does not touch the participant', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242); // row lastEventAt = 200
    await ensureBuilderParticipant(s);
    await t.run(async (ctx) => {
      const p = await ctx.db
        .query('chatroom_participants')
        .withIndex('by_chatroom_and_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .unique();
      await ctx.db.patch('chatroom_participants', p!._id, { lastSeenAction: 'sentinel' });
    });

    const result = await exit(s, 0, 100); // 100 < 200 → stale_event

    expect(result).toMatchObject({ success: true, skipped: true, rejectionReason: 'stale_event' });
    expect((await participantFor(s.chatroomId))?.lastSeenAction).toBe('sentinel');
    const row = await rowFor(s.chatroomId, 'builder');
    expect(row?.status).toBe('waiting');
    expect(row?.observedPid).toBe(4242);
  });

  test('a machine-mismatched pid 0 exit is dropped and does not touch the participant', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);
    await ensureBuilderParticipant(s);
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .first();
      await ctx.db.patch('chatroom_agentRoleStatusReadModel', row!._id, {
        machineId: 'other-machine',
      });
      const p = await ctx.db
        .query('chatroom_participants')
        .withIndex('by_chatroom_and_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .unique();
      await ctx.db.patch('chatroom_participants', p!._id, { lastSeenAction: 'sentinel' });
    });

    const result = await exit(s, 0, 300);

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'machine_mismatch',
    });
    expect((await participantFor(s.chatroomId))?.lastSeenAction).toBe('sentinel');
    expect((await rowFor(s.chatroomId, 'builder'))?.observedPid).toBe(4242);
  });

  test('a stale team_switch exit leaves the row and task unchanged', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242); // row lastEventAt = 200, observedPid = 4242
    const taskId = await seedInFlightTask(s, 'builder', 'in_progress');

    const result = await exit(s, 4242, 100, 'platform.team_switch'); // 100 < 200 → stale_event

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'stale_event',
    });
    // Team-switch reassignment is daemon-owned: the exit fact writes no task.
    const task = await taskById(taskId);
    expect(task?.status).toBe('in_progress');
    expect(task?.assignedTo).toBe('builder');
    const row = await rowFor(s.chatroomId, 'builder');
    expect(row?.status).toBe('waiting');
    expect(row?.observedPid).toBe(4242);
    expect(row?.lastEventAt).toBe(200);
  });

  test('a stale exit without platform.team_switch does not reassign in-flight tasks', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);
    const taskId = await seedInFlightTask(s, 'builder', 'in_progress');

    const byUser = await exit(s, 4242, 100, 'user.stop');
    const noReason = await exit(s, 4242, 100);

    expect(byUser).toMatchObject({ skipped: true, rejectionReason: 'stale_event' });
    expect(noReason).toMatchObject({ skipped: true, rejectionReason: 'stale_event' });
    const task = await taskById(taskId);
    expect(task?.status).toBe('in_progress');
    expect(task?.assignedTo).toBe('builder');
  });

  test('a machine_mismatch team_switch exit does not reassign in-flight tasks', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);
    const taskId = await seedInFlightTask(s, 'builder', 'in_progress');
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', s.chatroomId).eq('role', 'builder')
        )
        .first();
      await ctx.db.patch('chatroom_agentRoleStatusReadModel', row!._id, {
        machineId: 'other-machine',
      });
    });

    const result = await exit(s, 0, 300, 'platform.team_switch');

    expect(result).toMatchObject({ skipped: true, rejectionReason: 'machine_mismatch' });
    const task = await taskById(taskId);
    expect(task?.status).toBe('in_progress');
    expect(task?.assignedTo).toBe('builder');
  });

  test('a team_switch exit for a role without a launch request does not reassign', async () => {
    const s = await setup();
    const taskId = await seedInFlightTask(s, 'planner', 'in_progress');

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact: {
        kind: 'exited' as const,
        chatroomId: s.chatroomId,
        role: 'planner',
        pid: 4242,
        stopReason: 'platform.team_switch',
        revisionKey: 'exit:300',
        emittedAt: 300,
      },
    });

    expect(result).toMatchObject({ skipped: true, rejectionReason: 'not_configured' });
    expect((await taskById(taskId))?.status).toBe('in_progress');
  });

  test('an applied team_switch exit writes no task status (reassignment is daemon-owned)', async () => {
    const s = await setup();
    await seedRunningBuilder(s, 4242);
    const taskId = await seedInFlightTask(s, 'builder', 'acknowledged');

    const result = await exit(s, 4242, 300, 'platform.team_switch');

    expect(result).toMatchObject({ success: true, skipped: false });
    // The daemon applies the team_switch action and projects the new assignee.
    const task = await taskById(taskId);
    expect(task?.status).toBe('acknowledged');
    expect(task?.assignedTo).toBe('builder');
  });
});

describe('projectAgentLifecycleFact task_read branch', () => {
  type TaskStatus =
    | 'pending'
    | 'acknowledged'
    | 'in_progress'
    | 'completed'
    | 'closed'
    | 'backlog'
    | 'pending_user_review'
    | 'backlog_acknowledged';

  async function seedTask(
    s: Setup,
    overrides: {
      chatroomId?: Id<'chatroom_rooms'>;
      status?: TaskStatus;
      assignedTo?: string | undefined;
      updatedAt?: number;
    } = {}
  ) {
    const status = overrides.status ?? 'acknowledged';
    const updatedAt = overrides.updatedAt ?? 10_000;
    return t.run((ctx) =>
      ctx.db.insert('chatroom_tasks', {
        chatroomId: overrides.chatroomId ?? s.chatroomId,
        createdBy: 'user',
        content: 'task read intent',
        status,
        ...(overrides.assignedTo === undefined && 'assignedTo' in overrides
          ? {}
          : { assignedTo: overrides.assignedTo ?? 'builder' }),
        queuePosition: 0,
        createdAt: 9_000,
        updatedAt,
        ...(status === 'acknowledged' || status === 'in_progress'
          ? { acknowledgedAt: updatedAt }
          : {}),
        ...(status === 'in_progress' ? { startedAt: updatedAt } : {}),
        ...(status === 'completed' ? { completedAt: updatedAt } : {}),
      })
    );
  }

  function taskReadFact(
    s: Setup,
    taskId: Id<'chatroom_tasks'>,
    overrides: {
      chatroomId?: Id<'chatroom_rooms'>;
      role?: string;
      expectedStatus?: 'pending' | 'acknowledged';
      expectedUpdatedAt?: number;
      reason?: 'turn_progress' | 'discrepancy';
    } = {}
  ) {
    const expectedStatus = overrides.expectedStatus ?? 'acknowledged';
    const expectedUpdatedAt = overrides.expectedUpdatedAt ?? 10_000;
    return {
      kind: 'task_read' as const,
      chatroomId: overrides.chatroomId ?? s.chatroomId,
      role: overrides.role ?? 'builder',
      taskId,
      expectedStatus,
      expectedUpdatedAt,
      ...(overrides.reason === undefined ? {} : { reason: overrides.reason }),
      revisionKey: `task_read:${taskId}:${expectedStatus}:${expectedUpdatedAt}`,
      emittedAt: 11_000,
    };
  }

  function project(s: Setup, fact: ReturnType<typeof taskReadFact>) {
    return t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: s.sessionId,
      machineId: s.machineId,
      fact,
    });
  }

  function taskById(taskId: Id<'chatroom_tasks'>) {
    return t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
  }

  function headerByTaskId(taskId: Id<'chatroom_tasks'>) {
    return t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTaskHeaders')
        .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
        .first()
    );
  }

  function signalsForTask(taskId: Id<'chatroom_tasks'>) {
    return t.run((ctx) =>
      ctx.db
        .query('chatroom_timelineTaskStatusSignals')
        .collect()
        .then((rows) => rows.filter((row) => row.taskId === taskId))
    );
  }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('skips a placed role as daemon_owned without changing the task', async () => {
    const s = await setup();
    await recordLaunchRequestFor(s, 'builder');
    const taskId = await seedTask(s);

    const result = await project(s, taskReadFact(s, taskId, { reason: 'turn_progress' }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'daemon_owned',
    });
    const task = await taskById(taskId);
    expect(task?.status).toBe('acknowledged');
    expect(task?.updatedAt).toBe(10_000);
    expect(await signalsForTask(taskId)).toEqual([]);
  });

  test('skips a placed role from a placement with no launch request as daemon_owned', async () => {
    const s = await setup();
    await recordPlacementFor(s, 'builder');
    const taskId = await seedTask(s);

    const result = await project(s, taskReadFact(s, taskId, { reason: 'turn_progress' }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'daemon_owned',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });

  test('skips a placed role whose placement overrides a launch request on another machine', async () => {
    const s = await setup();
    await recordLaunchRequestFor(s, 'builder', 'other-machine');
    await recordPlacementFor(s, 'builder');
    const taskId = await seedTask(s);

    const result = await project(s, taskReadFact(s, taskId, { reason: 'turn_progress' }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'daemon_owned',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });

  test("transitions a custom role's acknowledged task at the expected revision to in_progress", async () => {
    const s = await setup();
    const taskId = await seedTask(s);

    const result = await project(s, taskReadFact(s, taskId, { reason: 'turn_progress' }));

    expect(result).toEqual({ success: true });
    const task = await taskById(taskId);
    expect(task?.status).toBe('in_progress');
    expect(task?.startedAt).toBeTypeOf('number');
    expect(task?.updatedAt).toBeGreaterThan(10_000);
    const header = await headerByTaskId(taskId);
    expect(header).toMatchObject({ status: 'in_progress', updatedAt: task?.updatedAt });
    const signals = await signalsForTask(taskId);
    expect(signals.map((row) => row.taskStatus)).toEqual(['in_progress']);
  });

  test('treats a repeated fact for a custom role as idempotent and does not transition twice', async () => {
    const s = await setup();
    const taskId = await seedTask(s);
    const fact = taskReadFact(s, taskId);

    expect(await project(s, fact)).toEqual({ success: true });
    const afterFirst = await taskById(taskId);
    const signalsAfterFirst = await signalsForTask(taskId);

    const repeated = await project(s, fact);

    expect(repeated).toEqual({ success: true });
    expect(repeated).not.toMatchObject({ skipped: true });
    const afterRepeated = await taskById(taskId);
    expect(afterRepeated?.status).toBe('in_progress');
    expect(afterRepeated?.startedAt).toBe(afterFirst?.startedAt);
    expect(afterRepeated?.updatedAt).toBe(afterFirst?.updatedAt);
    expect(await signalsForTask(taskId)).toHaveLength(signalsAfterFirst.length);
  });

  test('transitions a custom role pending task at the expected revision to in_progress', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { status: 'pending', updatedAt: 10_000 });

    const result = await project(
      s,
      taskReadFact(s, taskId, { expectedStatus: 'pending', expectedUpdatedAt: 10_000 })
    );

    expect(result).toEqual({ success: true });
    const task = await taskById(taskId);
    expect(task?.status).toBe('in_progress');
    expect(task?.acknowledgedAt).toBeTypeOf('number');
    expect(task?.startedAt).toBeTypeOf('number');
  });

  test('skips a stale updatedAt without changing the task', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { updatedAt: 20_000 });

    const result = await project(s, taskReadFact(s, taskId, { expectedUpdatedAt: 10_000 }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'stale_revision',
    });
    const task = await taskById(taskId);
    expect(task?.status).toBe('acknowledged');
    expect(task?.updatedAt).toBe(20_000);
    expect(await signalsForTask(taskId)).toEqual([]);
  });

  test('skips a stale status without changing the task', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { status: 'acknowledged', updatedAt: 10_000 });

    const result = await project(
      s,
      taskReadFact(s, taskId, { expectedStatus: 'pending', expectedUpdatedAt: 10_000 })
    );

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'stale_revision',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });

  test('skips a completed task as task_terminal', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { status: 'completed' });

    const result = await project(s, taskReadFact(s, taskId));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'task_terminal',
    });
    expect((await taskById(taskId))?.status).toBe('completed');
  });

  test('skips a legacy status as status_not_startable', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { status: 'closed' });

    const result = await project(s, taskReadFact(s, taskId));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'status_not_startable',
    });
    expect((await taskById(taskId))?.status).toBe('closed');
  });

  test('skips a task assigned to another role as assigned_elsewhere', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { assignedTo: 'planner' });

    const result = await project(s, taskReadFact(s, taskId, { role: 'builder' }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'assigned_elsewhere',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });

  test('accepts an unassigned task like readTask does', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { assignedTo: undefined });

    const result = await project(s, taskReadFact(s, taskId));

    expect(result).toEqual({ success: true });
    expect((await taskById(taskId))?.status).toBe('in_progress');
  });

  test('skips a task in another chatroom as chatroom_mismatch', async () => {
    const s = await setup();
    const taskId = await seedTask(s);
    const otherChatroomId = await t.mutation(api.chatrooms.create, {
      sessionId: s.sessionId,
      teamId: 'duo',
      teamName: 'Duo',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
    });

    const result = await project(s, taskReadFact(s, taskId, { chatroomId: otherChatroomId }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'chatroom_mismatch',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });

  test('skips a missing task as task_not_found', async () => {
    const s = await setup();
    const taskId = await seedTask(s);
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', taskId));

    const result = await project(s, taskReadFact(s, taskId));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'task_not_found',
    });
  });

  test('skips a role that is not in the active team', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { assignedTo: 'outsider' });

    const result = await project(s, taskReadFact(s, taskId, { role: 'outsider' }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'role_not_in_team',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });

  test('rejects the user role even for a task assigned to user', async () => {
    const s = await setup();
    const taskId = await seedTask(s, { assignedTo: 'user' });

    const result = await project(s, taskReadFact(s, taskId, { role: 'user' }));

    expect(result).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'role_not_in_team',
    });
    expect((await taskById(taskId))?.status).toBe('acknowledged');
  });
});
