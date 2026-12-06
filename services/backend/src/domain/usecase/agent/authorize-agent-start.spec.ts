import { describe, expect, test } from 'vitest';

import { authorizeAgentStart } from './authorize-agent-start';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';
import { TEST_MODEL_OPENCODE } from '../../../../tests/helpers/test-models';
import { AgentStartReasonCode, DaemonStartReasonCode } from '../../entities/agent';

async function setup(id: string, teamRoles = ['planner', 'builder']) {
  await t.mutation(api.auth.loginAnon, { sessionId: id as any });
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: id as any,
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles,
    teamEntryPoint: 'planner',
  });
  const machineId = `authorize-${id}`;
  await t.mutation(api.machines.register, {
    sessionId: id as any,
    machineId,
    hostname: 'test',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  await t.mutation(api.machines.sendCommand, {
    sessionId: id as any,
    machineId,
    type: 'start-agent',
    payload: {
      chatroomId,
      role: 'builder',
      model: 'test-model',
      agentHarness: 'opencode-sdk',
      workingDir: '/workspace',
    },
  });
  return { chatroomId, machineId };
}

async function launchSnapshot(
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  workspaceId?: Id<'chatroom_workspaces'>
) {
  const key = workspaceId
    ? `${chatroomId}:duo@1:${workspaceId}:${role.trim().toLowerCase()}`
    : `${chatroomId}:duo@1:${role.trim().toLowerCase()}`;
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) => q.eq('requestKey', key))
      .first()
  );
}

interface TaskSessionSetup {
  sessionId: string;
  chatroomId: Awaited<ReturnType<typeof setup>>['chatroomId'];
  machineId: string;
  workspaceId: string;
}

/**
 * A room whose active assignment predates the task, a registered workspace and
 * a saved builder config. `live` seeds the daemon's projected worker.
 */
async function setupTaskSession(
  id: string,
  options: { live: boolean; switchToTrioFirst?: boolean }
): Promise<TaskSessionSetup> {
  await t.mutation(api.auth.loginAnon, { sessionId: id as any });
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: id as any,
    teamStructureId: 'duo@1',
  });
  if (options.switchToTrioFirst) {
    // No machine or workspace yet, so the switch records no stop barrier.
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: id as any,
      chatroomId,
      teamStructureId: 'trio@1',
      confirmation: 'explicit',
    });
  }
  const machineId = `authorize-task-${id}`;
  await t.mutation(api.machines.register, {
    sessionId: id as any,
    machineId,
    hostname: 'test',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: id as any,
    chatroomId,
    machineId,
    workingDir: '/workspace',
    hostname: 'test-host',
    registeredBy: 'planner',
  });
  await t.mutation(api.agents.saveConfig, {
    sessionId: id as any,
    chatroomId,
    workspaceId,
    role: 'builder',
    machineId,
    agentHarness: 'opencode-sdk',
    model: TEST_MODEL_OPENCODE,
    workingDir: '/workspace',
  });
  if (options.live) {
    await t.run((ctx) =>
      ctx.db.insert('chatroom_agentRoleStatusReadModel', {
        chatroomId,
        workspaceId,
        role: 'builder',
        roleKind: 'persistent',
        status: 'working',
        machineId,
        workingDir: '/workspace',
        observedPid: 2024,
        projectedAt: Date.now(),
      })
    );
  }
  return { sessionId: id, chatroomId, machineId, workspaceId };
}

async function authorizationForNewSessionTask(
  setup: TaskSessionSetup,
  reason: string = AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION
) {
  const task = await t.mutation(api.tasks.createTask, {
    sessionId: setup.sessionId as any,
    chatroomId: setup.chatroomId,
    content: 'Resume in a new session',
    createdBy: 'user',
  });
  // Make the assignment token newer than the task, the stale-task shape.
  await t.run(async (ctx) => {
    const active = await ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', setup.chatroomId))
      .first();
    if (!active) throw new Error('missing assignment');
    await ctx.db.patch('chatroom_activeTeamStructures', active._id, {
      updatedAt: Date.now() + 60_000,
    });
  });
  return t.run((ctx) =>
    authorizeAgentStart(ctx, {
      purpose: 'admission',
      chatroomId: setup.chatroomId,
      role: 'builder',
      machineId: setup.machineId,
      configuration: {
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/workspace',
      },
      reason,
      taskId: task.taskId,
    })
  );
}

describe('authorizeAgentStart', () => {
  test('allows a submitted launch and rejects a different machine', async () => {
    const { chatroomId, machineId } = await setup('authorize-cases');
    const snapshot = await launchSnapshot(chatroomId, 'builder');
    if (!snapshot) throw new Error('missing launch snapshot');
    expect(
      await t.run((ctx) =>
        authorizeAgentStart(ctx, {
          purpose: 'admission',
          chatroomId,
          role: 'builder',
          machineId,
        })
      )
    ).toEqual({ allowed: true, launchRequest: snapshot, workspaceId: null });
    expect(
      (
        await t.run((ctx) =>
          authorizeAgentStart(ctx, {
            purpose: 'admission',
            chatroomId,
            role: 'builder',
            machineId: 'wrong',
          })
        )
      ).reason
    ).toBe('not_configured');
  });

  test('allows configured ephemeral roles without a task and rejects mismatched machines', async () => {
    const { chatroomId, machineId } = await setup('authorize-ephemeral', [
      'planner',
      'builder',
      'architect',
    ]);
    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    const architectId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
        requestKey: `${chatroomId}:duo@1:architect`,
        requestId: 'architect-request',
        commandId: 'architect-command',
        teamStructureId: 'duo@1',
        chatroomId,
        role: 'architect',
        agentType: 'remote',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'test',
        workingDir: '/workspace',
        reason: AgentStartReasonCode.USER_START,
        wantResume: false,
        requestedBy: room!.ownerId,
        requestedAt: Date.now(),
      })
    );
    expect(architectId).toBeDefined();
    const snapshot = await t.run((ctx) =>
      ctx.db.get('chatroom_agentLastSentLaunchRequests', architectId)
    );
    expect(
      await t.run((ctx) =>
        authorizeAgentStart(ctx, {
          purpose: 'admission',
          chatroomId,
          role: 'architect',
          machineId,
        })
      )
    ).toEqual({ allowed: true, launchRequest: snapshot, workspaceId: null });
    expect(
      await t.run((ctx) =>
        authorizeAgentStart(ctx, {
          purpose: 'admission',
          chatroomId,
          role: 'architect',
          machineId: 'wrong',
        })
      )
    ).toEqual({ allowed: false, reason: 'not_configured' });
  });

  test('configured admission binds a matching unscoped snapshot to the active workspace', async () => {
    const { chatroomId, machineId } = await setup('authorize-unscoped-workspace');
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: 'authorize-unscoped-workspace' as any,
      chatroomId,
      machineId,
      workingDir: '/workspace',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    const snapshot = await launchSnapshot(chatroomId, 'builder');
    if (!snapshot) throw new Error('missing launch snapshot');
    expect(snapshot.workspaceId).toBeUndefined();

    const authorization = await t.run((ctx) =>
      authorizeAgentStart(ctx, {
        purpose: 'admission',
        chatroomId,
        role: 'builder',
        machineId,
        configuration: {
          agentHarness: 'opencode-sdk',
          model: 'test-model',
          workingDir: '/workspace',
        },
      })
    );
    expect(authorization).toEqual({
      allowed: true,
      launchRequest: snapshot,
      workspaceId,
    });
  });

  test('refuses a workspace-tagged snapshot under the unscoped key', async () => {
    const sessionId = 'authorize-unscoped-key-mismatch';
    const { chatroomId, machineId } = await setup(sessionId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: sessionId as any,
      chatroomId,
      machineId,
      workingDir: '/other-workspace',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    const snapshot = await launchSnapshot(chatroomId, 'builder');
    if (!snapshot) throw new Error('missing launch snapshot');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', snapshot._id, { workspaceId })
    );

    const configuration = {
      agentHarness: 'opencode-sdk' as const,
      model: 'test-model',
      workingDir: '/workspace',
    };
    const scope = { chatroomId, machineId, role: 'builder' };
    const admission = await t.run((ctx) =>
      authorizeAgentStart(ctx, { ...scope, purpose: 'admission', configuration })
    );
    expect(admission).toEqual({ allowed: false, reason: 'not_configured' });

    const replay = await t.run((ctx) =>
      authorizeAgentStart(ctx, {
        ...scope,
        purpose: 'current_spawn',
        configuration: {
          ...configuration,
          binding: {
            snapshotId: snapshot._id,
            requestId: snapshot.requestId,
            workspaceId: null,
          },
        },
      })
    );
    expect(replay).toEqual({ allowed: false, reason: 'configuration_changed' });
  });

  test.each([
    ['never switched', false],
    ['after a switch and explicit start', true],
  ])(
    'a stale task may replace an explicitly started worker (%s)',
    async (_label, switchToTrioFirst) => {
      const setup = await setupTaskSession(`authorize-replace-${switchToTrioFirst}`, {
        live: true,
        switchToTrioFirst,
      });
      await expect(authorizationForNewSessionTask(setup)).resolves.toMatchObject({
        allowed: true,
        workspaceId: setup.workspaceId,
      });
    }
  );

  test('a stale task after a stop is still refused', async () => {
    const setup = await setupTaskSession('authorize-stale-stop', { live: false });
    await expect(authorizationForNewSessionTask(setup)).resolves.toEqual({
      allowed: false,
      reason: 'stopped',
    });
  });

  // Pins the policy: `daemon.respawn` is not an autonomous wake reason, so the
  // stale-task refusal never runs for the cold-session replacement.
  test('a daemon respawn with a stale task is allowed', async () => {
    const setup = await setupTaskSession('authorize-stale-respawn', { live: false });
    await expect(
      authorizationForNewSessionTask(setup, DaemonStartReasonCode.RESPAWN)
    ).resolves.toMatchObject({ allowed: true });
  });
});
