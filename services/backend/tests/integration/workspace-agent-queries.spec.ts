/** Workspace-scoped agent query integration tests. */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { registerWorkspace as registerWorkspaceUseCase } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

async function registerWorkspace(
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string
): Promise<Id<'chatroom_workspaces'>> {
  return t.mutation(api.workspaces.registerWorkspace, {
    sessionId: sessionId as any,
    chatroomId,
    machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'test',
  });
}

/** Seed an additional workspace when the chatroom already has its one active workspace. */
async function seedAdditionalWorkspace(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string
): Promise<Id<'chatroom_workspaces'>> {
  return t.run((ctx) =>
    registerWorkspaceUseCase(ctx, {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'test-host',
      registeredBy: 'test',
    })
  );
}

describe('workspace-scoped agent queries', () => {
  test('uses the persisted primary workspace without liveness filtering', async () => {
    const { sessionId } = await createTestSession('test-wsq-active-workspace');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const machineId = 'machine-wsq-active-workspace';
    await registerMachineWithDaemon(sessionId as any, machineId);

    const oldWorkspaceId = await registerWorkspace(
      sessionId,
      chatroomId,
      machineId,
      '/workspace/old'
    );
    const newestWorkspaceId = await seedAdditionalWorkspace(
      chatroomId,
      machineId,
      '/workspace/new'
    );
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_workspaces', newestWorkspaceId, {
        registeredAt: 9_999_999_999_999,
      });
    });
    await t.mutation(api.machines.markDaemonOffline, {
      sessionId: sessionId as any,
      machineId,
    });

    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId: sessionId as any,
      chatroomId,
      workspaceId: oldWorkspaceId,
    });

    const primary = await t.query(api.workspaces.getPrimaryWorkspaceForChatroom, {
      sessionId: sessionId as any,
      chatroomId,
    });
    expect(primary?._id).toBe(oldWorkspaceId);
    expect(primary?.workingDir).toBe('/workspace/old');

    const result = await t.query(api.workspaces.getPrimaryWorkspaceForChatroom, {
      sessionId: sessionId as any,
      chatroomId,
    });

    expect(result?._id).toBe(oldWorkspaceId);
    expect(result?.workingDir).toBe('/workspace/old');
  });

  test('lists and reads config independently from the status projection', async () => {
    const { sessionId } = await createTestSession('test-wsq-agent-data');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const machineId = 'machine-wsq-agent-data';
    await registerMachineWithDaemon(sessionId as any, machineId);
    const workspaceId = await registerWorkspace(
      sessionId,
      chatroomId,
      machineId,
      '/test/workspace'
    );
    await setupRemoteAgentConfig(sessionId as any, chatroomId, machineId, 'builder');

    const agents = await t.query(api.agentWorkspaces.listConfiguredAgentsForWorkspace, {
      sessionId: sessionId as any,
      workspaceId,
    });
    expect(agents).toEqual([{ role: 'builder', type: 'remote', teamId: 'duo' }]);

    const config = await t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
      sessionId: sessionId as any,
      workspaceId,
      role: 'BUILDER',
    });
    expect(config).toMatchObject({
      role: 'builder',
      machineId,
      workingDir: '/test/workspace',
    });

    const status = await t.query(api.agentWorkspaces.getAgentStatusForWorkspaceRole, {
      sessionId: sessionId as any,
      workspaceId,
      role: 'builder',
    });
    expect(status?.role).toBe('builder');
    expect(['offline', 'starting', 'waiting', 'working', 'stopping', 'error']).toContain(
      status?.status
    );
  });

  test('does not return a role status from another workspace machine', async () => {
    const { sessionId } = await createTestSession('test-wsq-status-scope');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const machineA = 'machine-wsq-status-a';
    const machineB = 'machine-wsq-status-b';
    await registerMachineWithDaemon(sessionId as any, machineA);
    await registerMachineWithDaemon(sessionId as any, machineB);
    const workspaceA = await registerWorkspace(sessionId, chatroomId, machineA, '/workspace/a');
    const workspaceB = await seedAdditionalWorkspace(chatroomId, machineB, '/workspace/b');
    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId: sessionId as any,
      chatroomId,
      workspaceId: workspaceA,
    });
    await setupRemoteAgentConfig(sessionId as any, chatroomId, machineA, 'builder', {
      workingDir: '/workspace/a',
    });

    const statusForOtherWorkspace = await t.query(
      api.agentWorkspaces.getAgentStatusForWorkspaceRole,
      {
        sessionId: sessionId as any,
        workspaceId: workspaceB,
        role: 'builder',
      }
    );
    expect(statusForOtherWorkspace?.status).toBe('offline');

    const statusForConfiguredWorkspace = await t.query(
      api.agentWorkspaces.getAgentStatusForWorkspaceRole,
      {
        sessionId: sessionId as any,
        workspaceId: workspaceA,
        role: 'builder',
      }
    );
    expect(statusForConfiguredWorkspace?.role).toBe('builder');
  });

  test('never substitutes a snapshot scoped to another workspace by path', async () => {
    const { sessionId } = await createTestSession('test-wsq-strict-snapshot');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const machineId = 'machine-wsq-strict-snapshot';
    await registerMachineWithDaemon(sessionId as any, machineId);
    const workspaceA = await registerWorkspace(sessionId, chatroomId, machineId, '/workspace/a');
    const workspaceB = await seedAdditionalWorkspace(chatroomId, machineId, '/workspace/b');

    await t.mutation(api.agents.saveConfig, {
      sessionId: sessionId as any,
      chatroomId,
      workspaceId: workspaceA,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'model-a',
      workingDir: '/workspace/a',
    });
    // Make A's scoped snapshot share B's path. It still belongs to A by id, so
    // B must never substitute it by path.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'builder'))
        .first();
      if (row)
        await ctx.db.patch('chatroom_agentLastSentLaunchRequests', row._id, {
          workingDir: '/workspace/b',
        });
    });

    const configB = await t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
      sessionId: sessionId as any,
      workspaceId: workspaceB,
      role: 'builder',
    });
    expect(configB).toBeNull();
    const configA = await t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
      sessionId: sessionId as any,
      workspaceId: workspaceA,
      role: 'builder',
    });
    expect(configA).toMatchObject({ model: 'model-a' });

    // A legacy unscoped snapshot is usable only when its machine and path
    // identify the requested workspace and the row has no workspace id.
    const ownerId = await t.run(
      async (ctx) => (await ctx.db.get('chatroom_rooms', chatroomId))!.ownerId
    );
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
        requestKey: `${chatroomId}:duo@1:builder`,
        requestId: 'legacy-request-b',
        commandId: 'legacy-command-b',
        chatroomId,
        teamStructureId: 'duo@1',
        role: 'builder',
        agentType: 'remote',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'legacy-model-b',
        workingDir: '/workspace/b',
        reason: 'user.config',
        wantResume: false,
        requestedBy: ownerId,
        requestedAt: Date.now(),
      });
    });

    const legacyForB = await t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
      sessionId: sessionId as any,
      workspaceId: workspaceB,
      role: 'builder',
    });
    expect(legacyForB).toMatchObject({ model: 'legacy-model-b', workingDir: '/workspace/b' });
    // The scoped row still wins for its own workspace; the legacy row is not used.
    const stillScopedForA = await t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
      sessionId: sessionId as any,
      workspaceId: workspaceA,
      role: 'builder',
    });
    expect(stillScopedForA).toMatchObject({ model: 'model-a' });
  });

  test('keeps the last configuration separate for the same role in different workspaces', async () => {
    const { sessionId } = await createTestSession('test-wsq-config-isolation');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const machineId = 'machine-wsq-config-isolation';
    await registerMachineWithDaemon(sessionId as any, machineId);
    const workspaceA = await registerWorkspace(sessionId, chatroomId, machineId, '/workspace/a');
    const workspaceB = await seedAdditionalWorkspace(chatroomId, machineId, '/workspace/b');

    await t.mutation(api.agents.saveConfig, {
      sessionId: sessionId as any,
      chatroomId,
      workspaceId: workspaceA,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'model-a',
      workingDir: '/workspace/a',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId: sessionId as any,
      chatroomId,
      workspaceId: workspaceB,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'model-b',
      workingDir: '/workspace/b',
    });

    const [configA, configB] = await Promise.all([
      t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
        sessionId: sessionId as any,
        workspaceId: workspaceA,
        role: 'builder',
      }),
      t.query(api.agentWorkspaces.getAgentConfigForWorkspaceRole, {
        sessionId: sessionId as any,
        workspaceId: workspaceB,
        role: 'builder',
      }),
    ]);

    expect(configA).toMatchObject({ model: 'model-a', workingDir: '/workspace/a' });
    expect(configB).toMatchObject({ model: 'model-b', workingDir: '/workspace/b' });
  });
});
