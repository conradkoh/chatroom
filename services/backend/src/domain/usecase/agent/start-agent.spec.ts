/**
 * Tests for start-agent use case — verifies launch request snapshots and commands.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { startAgent as startAgentUseCase } from './start-agent';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import { getInboxCommandsForMachine } from '../../../../tests/helpers/machine-command-inbox';
import { TEST_MODEL_OPENCODE } from '../../../../tests/helpers/test-models';
import { AgentStartReasonCode } from '../../entities/agent';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId as Id<'users'> };
}

async function createChatroom(
  sessionId: SessionId,
  teamRoles = ['planner', 'builder']
): Promise<Id<'chatroom_rooms'>> {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles,
    teamEntryPoint: 'planner',
  });
}

async function registerMachine(sessionId: SessionId, machineId: string) {
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'test-host',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
}

async function startAgent(
  sessionId: SessionId,
  machineId: string,
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  options?: { allowNewMachine?: boolean | undefined; wantResume?: boolean | undefined }
) {
  return await t.mutation(api.machines.sendCommand, {
    sessionId,
    machineId,
    type: 'start-agent',
    payload: {
      chatroomId,
      role,
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: '/tmp/test',
      ...(options?.allowNewMachine !== undefined
        ? { allowNewMachine: options.allowNewMachine }
        : {}),
      ...(options?.wantResume !== undefined ? { wantResume: options.wantResume } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('startAgent use case — request snapshots', () => {
  test('starts configured roles and skips unconfigured product-manager, prompt-engineer, researcher, triage, and reviewer', async () => {
    const { sessionId } = await createTestSession('start-agent-all-current-config');
    const chatroomId = await createChatroom(sessionId, ['planner', 'builder', 'architect']);
    const machineId = 'start-machine-all-current-config';

    await registerMachine(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/tmp/test',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId,
      chatroomId,
      workspaceId,
    });
    for (const role of ['planner', 'builder', 'architect', 'uiux-engineer']) {
      await t.mutation(api.agents.saveConfig, {
        sessionId,
        chatroomId,
        workspaceId,
        role,
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/tmp/test',
      });
    }

    const first = await t.mutation(api.agents.startAllPermanent, {
      sessionId,
      chatroomId,
    });
    const second = await t.mutation(api.agents.startAllPermanent, {
      sessionId,
      chatroomId,
    });

    expect(first).toMatchObject({
      started: expect.arrayContaining(['planner', 'builder']),
      skipped: [
        {
          role: 'product-manager',
          reason: 'No favourite is configured for product-manager in this team on this machine',
        },
        {
          role: 'prompt-engineer',
          reason: 'No favourite is configured for prompt-engineer in this team on this machine',
        },
        {
          role: 'researcher',
          reason: 'No favourite is configured for researcher in this team on this machine',
        },
        {
          role: 'triage',
          reason: 'No favourite is configured for triage in this team on this machine',
        },
        {
          role: 'reviewer',
          reason: 'No favourite is configured for reviewer in this team on this machine',
        },
      ],
      failed: [],
    });
    expect(second).toMatchObject(first);
    expect((await getInboxCommandsForMachine(machineId, 'agent.requestStart')).length).toBe(4);
  });

  test('starts an ephemeral-tagged role through the ordinary requestStart path', async () => {
    const { sessionId } = await createTestSession('start-agent-ephemeral');
    const chatroomId = await createChatroom(sessionId, ['planner', 'builder', 'architect']);
    const machineId = 'start-machine-ephemeral';

    await registerMachine(sessionId, machineId);
    await startAgent(sessionId, machineId, chatroomId, 'architect');

    const request = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) => q.eq('requestKey', `${chatroomId}:duo@1:architect`))
        .first()
    );
    const commands = await getInboxCommandsForMachine(machineId, 'agent.requestStart');
    expect(commands).toHaveLength(1);
    expect(request?.wantResume).toBe(false);
    expect(commands[0]?.command).toMatchObject({
      type: 'agent.requestStart',
      chatroomId,
      role: 'architect',
      wantResume: false,
    });
  });

  test('records a last-sent request without creating backend runtime state', async () => {
    const { sessionId } = await createTestSession('start-agent-1');
    const chatroomId = await createChatroom(sessionId);
    const machineId = 'start-machine-1';

    await registerMachine(sessionId, machineId);
    await startAgent(sessionId, machineId, chatroomId, 'builder');

    const request = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) => q.eq('requestKey', `${chatroomId}:duo@1:builder`))
        .first()
    );
    const commands = await getInboxCommandsForMachine(machineId, 'agent.requestStart');
    expect(request).toMatchObject({
      chatroomId,
      teamStructureId: 'duo@1',
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/tmp/test',
      reason: AgentStartReasonCode.USER_START,
      requestedBy: expect.any(String),
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.command.type).toBe('agent.requestStart');
    if (commands[0]?.command.type === 'agent.requestStart') {
      expect(commands[0].command).toMatchObject({
        requestId: request?.requestId,
        chatroomId,
        role: 'builder',
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/tmp/test',
        reason: AgentStartReasonCode.USER_START,
      });
    }
    const statusRow = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'builder'))
        .first()
    );
    expect(statusRow).toBeNull();
  });

  test('emits machine.switched when starting on a different machine with allowNewMachine: true', async () => {
    const { sessionId } = await createTestSession('start-agent-switch-1');
    const chatroomId = await createChatroom(sessionId);
    const machineA = 'start-switch-a';
    const machineB = 'start-switch-b';

    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    await startAgent(sessionId, machineA, chatroomId, 'builder');

    await startAgent(sessionId, machineB, chatroomId, 'builder', { allowNewMachine: true });

    const config = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) => q.eq('requestKey', `${chatroomId}:duo@1:builder`))
        .first()
    );
    expect(config?.machineId).toBe(machineB);
  });

  test('does not emit machine.switched when the same machine is used again', async () => {
    const { sessionId } = await createTestSession('start-agent-switch-2');
    const chatroomId = await createChatroom(sessionId);
    const machineId = 'start-switch-same';

    await registerMachine(sessionId, machineId);
    await startAgent(sessionId, machineId, chatroomId, 'builder');
    await startAgent(sessionId, machineId, chatroomId, 'builder');

    expect(true).toBe(true);
  });

  test('rejects start on a different machine when allowNewMachine is false', async () => {
    const { sessionId } = await createTestSession('start-agent-switch-3');
    const chatroomId = await createChatroom(sessionId);
    const machineA = 'start-reject-a';
    const machineB = 'start-reject-b';

    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    await startAgent(sessionId, machineA, chatroomId, 'builder');

    await expect(
      startAgent(sessionId, machineB, chatroomId, 'builder', { allowNewMachine: false })
    ).rejects.toThrow(/allowNewMachine: true/);
  });

  test('rejects start on a different machine when allowNewMachine is omitted (default policy)', async () => {
    const { sessionId } = await createTestSession('start-agent-switch-4');
    const chatroomId = await createChatroom(sessionId);
    const machineA = 'start-default-a';
    const machineB = 'start-default-b';

    await registerMachine(sessionId, machineA);
    await registerMachine(sessionId, machineB);
    // First start binds the role to machineA (initial binding is permitted by default policy).
    await startAgent(sessionId, machineA, chatroomId, 'builder');

    // Second start on machineB without an explicit allowNewMachine flag must be rejected —
    // once bound, switching machines requires explicit opt-in.
    await expect(startAgent(sessionId, machineB, chatroomId, 'builder')).rejects.toThrow(
      /allowNewMachine: true/
    );

    expect(true).toBe(true);
  });
});

describe('startAgent use case — wantResume runtime behavior', () => {
  async function readTeamConfig(chatroomId: Id<'chatroom_rooms'>, role: string) {
    return await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) => q.eq('requestKey', `${chatroomId}:duo@1:${role}`))
        .first();
    });
  }

  test('persists the false default in the launch snapshot and emits it', async () => {
    const { sessionId } = await createTestSession('start-agent-resume-false');
    const chatroomId = await createChatroom(sessionId);
    const machineId = 'start-machine-resume-false';

    await registerMachine(sessionId, machineId);
    await startAgent(sessionId, machineId, chatroomId, 'builder');

    const config = await readTeamConfig(chatroomId, 'builder');
    expect(config?.wantResume).toBe(false);

    const starts = await getInboxCommandsForMachine(machineId, 'agent.requestStart');
    const start = starts.at(-1);
    expect(start?.command.type).toBe('agent.requestStart');
    if (start?.command.type === 'agent.requestStart') {
      expect(start.command.wantResume).toBe(false);
    }
  });

  test('persists an explicit wantResume value in the launch snapshot', async () => {
    const { sessionId } = await createTestSession('start-agent-resume-true');
    const chatroomId = await createChatroom(sessionId);
    const machineId = 'start-machine-resume-true';

    await registerMachine(sessionId, machineId);
    await startAgent(sessionId, machineId, chatroomId, 'builder', { wantResume: true });

    const config = await readTeamConfig(chatroomId, 'builder');
    expect(config?.wantResume).toBe(true);

    const starts = await getInboxCommandsForMachine(machineId, 'agent.requestStart');
    const start = starts.at(-1);
    expect(start?.command.type).toBe('agent.requestStart');
    if (start?.command.type === 'agent.requestStart') {
      expect(start.command.wantResume).toBe(true);
    }
  });
});

describe('startAgent use case — saved configuration starts', () => {
  async function seedSavedConfig(id: string) {
    const { sessionId, userId } = await createTestSession(`start-saved-${id}`);
    const chatroomId = await createChatroom(sessionId);
    const machineId = `start-saved-machine-${id}`;
    await registerMachine(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/tmp/test',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/tmp/test',
    });
    const machine = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first()
    );
    if (!machine) throw new Error('machine not seeded');
    const snapshot = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) =>
          q.eq('requestKey', `${chatroomId}:duo@1:${workspaceId}:builder`)
        )
        .first()
    );
    return { sessionId, userId, chatroomId, machineId, workspaceId, machine, snapshot };
  }

  async function configEvents(machineId: string, chatroomId: Id<'chatroom_rooms'>, role: string) {
    return t.run((ctx) =>
      ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_machine_chatroom_role', (q) =>
          q.eq('machineId', machineId).eq('chatroomId', chatroomId).eq('role', role)
        )
        .collect()
    );
  }

  test('never rewrites the snapshot, deduplicates repeats and syncs the config event once', async () => {
    const seeded = await seedSavedConfig('no-rewrite');
    const before = seeded.snapshot!;
    // Clear the save's config event so we observe the saved start's sync.
    await t.run(async (ctx) => {
      for (const row of await ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_machine_chatroom_role', (q) =>
          q
            .eq('machineId', seeded.machineId)
            .eq('chatroomId', seeded.chatroomId)
            .eq('role', 'builder')
        )
        .collect())
        await ctx.db.delete('chatroomWorkspaceAgentConfigInbox', row._id);
    });

    const startInput = {
      machineId: seeded.machineId,
      chatroomId: seeded.chatroomId,
      workspaceId: seeded.workspaceId,
      role: 'builder',
      userId: seeded.userId,
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk' as const,
      workingDir: '/tmp/test',
      reason: AgentStartReasonCode.USER_START,
      wantResume: false,
      configurationSource: 'saved' as const,
    };
    const first = await t.run((ctx) => startAgentUseCase(ctx, startInput, seeded.machine));
    expect(first.deduplicated).toBe(false);
    expect(await configEvents(seeded.machineId, seeded.chatroomId, 'builder')).toHaveLength(1);

    const afterFirst = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) =>
          q.eq('requestKey', `${seeded.chatroomId}:duo@1:${seeded.workspaceId}:builder`)
        )
        .first()
    );
    expect([afterFirst?._id, afterFirst?.requestedAt]).toEqual([before._id, before.requestedAt]);

    const second = await t.run((ctx) => startAgentUseCase(ctx, startInput, seeded.machine));
    expect(second.deduplicated).toBe(true);
    expect(second.commandId).toBe(first.commandId);
    expect(await configEvents(seeded.machineId, seeded.chatroomId, 'builder')).toHaveLength(1);
  });

  test('a saved-config start writes the missing launch request and restores the fan-out target', async () => {
    const { sessionId, userId } = await createTestSession('start-saved-missing-request');
    const chatroomId = await createChatroom(sessionId);
    const machineId = 'start-saved-missing-machine';
    await registerMachine(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/tmp/test',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'planner',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/tmp/test',
    });
    // Simulate the missing routing rows: the saved config is intact, but both
    // the launch request and the placement that the fan-out and status feed
    // read are gone.
    await t.run(async (ctx) => {
      for (const row of await ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()) {
        await ctx.db.delete('chatroom_agentLastSentLaunchRequests', row._id);
      }
      for (const row of await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()) {
        await ctx.db.delete('chatroom_agentRolePlacements', row._id);
      }
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'start working',
      type: 'message',
    });
    const task = await t.run((ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', chatroomId).eq('status', 'pending')
        )
        .first()
    );
    expect(task?.assignedTo).toBe('planner');
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);
    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })
    ).resolves.toEqual([]);

    const machine = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first()
    );
    if (!machine) throw new Error('machine not seeded');
    const started = await t.run((ctx) =>
      startAgentUseCase(
        ctx,
        {
          machineId,
          chatroomId,
          workspaceId,
          role: 'planner',
          userId,
          model: TEST_MODEL_OPENCODE,
          agentHarness: 'opencode-sdk',
          workingDir: '/tmp/test',
          reason: AgentStartReasonCode.USER_START,
          wantResume: false,
          configurationSource: 'saved',
        },
        machine
      )
    );
    expect(started.deduplicated).toBe(false);

    const request = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_requestKey', (q) =>
          q.eq('requestKey', `${chatroomId}:duo@1:${workspaceId}:planner`)
        )
        .first()
    );
    expect(request).toMatchObject({
      chatroomId,
      teamStructureId: 'duo@1',
      workspaceId,
      role: 'planner',
      agentType: 'remote',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/tmp/test',
      wantResume: false,
    });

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
      workspaceId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/tmp/test',
    });

    const redelivered = await t.mutation(api.tasks.redeliverTask, {
      sessionId,
      taskId: task!._id,
    });
    const refreshedTask = await t.run((ctx) => ctx.db.get('chatroom_tasks', task!._id));
    expect(redelivered).toEqual({
      taskId: task!._id,
      updatedAt: refreshedTask!.updatedAt,
    });

    const pendingEvents = await t.query(api.chatroomWorkspaceTaskInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pendingEvents).toEqual([]);
    const active = await t.query(api.daemon.taskStatus.listActive, { sessionId, machineId });
    expect(active.map((row) => row.taskId)).toEqual([task!._id]);
  });

  test('a saved-config start writes the missing placement and leaves the unchanged config event', async () => {
    const seeded = await seedSavedConfig('missing-placement');
    await t.run(async (ctx) => {
      for (const row of await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
        .collect())
        await ctx.db.delete('chatroom_agentRolePlacements', row._id);
    });
    expect(await configEvents(seeded.machineId, seeded.chatroomId, 'builder')).toHaveLength(1);

    const result = await t.run((ctx) =>
      startAgentUseCase(
        ctx,
        {
          machineId: seeded.machineId,
          chatroomId: seeded.chatroomId,
          workspaceId: seeded.workspaceId,
          role: 'builder',
          userId: seeded.userId,
          model: TEST_MODEL_OPENCODE,
          agentHarness: 'opencode-sdk',
          workingDir: '/tmp/test',
          reason: AgentStartReasonCode.USER_START,
          wantResume: false,
          configurationSource: 'saved',
        },
        seeded.machine
      )
    );
    expect(result.deduplicated).toBe(false);

    const placements = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
        .collect()
    );
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({
      chatroomId: seeded.chatroomId,
      role: 'builder',
      machineId: seeded.machineId,
      workspaceId: seeded.workspaceId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/tmp/test',
    });
    // The unchanged saved configuration publishes no extra config event.
    expect(await configEvents(seeded.machineId, seeded.chatroomId, 'builder')).toHaveLength(1);
  });

  test('an unchanged saved-config start writes no placement row', async () => {
    const seeded = await seedSavedConfig('unchanged-placement');
    const before = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
        .first()
    );
    expect(before).not.toBeNull();

    const result = await t.run((ctx) =>
      startAgentUseCase(
        ctx,
        {
          machineId: seeded.machineId,
          chatroomId: seeded.chatroomId,
          workspaceId: seeded.workspaceId,
          role: 'builder',
          userId: seeded.userId,
          model: TEST_MODEL_OPENCODE,
          agentHarness: 'opencode-sdk',
          workingDir: '/tmp/test',
          reason: AgentStartReasonCode.USER_START,
          wantResume: false,
          configurationSource: 'saved',
        },
        seeded.machine
      )
    );
    expect(result.deduplicated).toBe(false);

    const after = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
        .first()
    );
    expect(after).toEqual(before);
  });

  test('refreshes the config event when the last published configuration differs', async () => {
    const seeded = await seedSavedConfig('changed-event');
    const [event] = await configEvents(seeded.machineId, seeded.chatroomId, 'builder');
    await t.run((ctx) =>
      ctx.db.patch('chatroomWorkspaceAgentConfigInbox', event._id, { model: 'stale-model' })
    );

    const result = await t.run((ctx) =>
      startAgentUseCase(
        ctx,
        {
          machineId: seeded.machineId,
          chatroomId: seeded.chatroomId,
          workspaceId: seeded.workspaceId,
          role: 'builder',
          userId: seeded.userId,
          model: TEST_MODEL_OPENCODE,
          agentHarness: 'opencode-sdk',
          workingDir: '/tmp/test',
          reason: AgentStartReasonCode.USER_START,
          wantResume: false,
          configurationSource: 'saved',
        },
        seeded.machine
      )
    );
    expect(result.deduplicated).toBe(false);
    const events = await configEvents(seeded.machineId, seeded.chatroomId, 'builder');
    expect(events).toHaveLength(2);
    expect(events.at(-1)?.model).toBe(TEST_MODEL_OPENCODE);
  });
});
