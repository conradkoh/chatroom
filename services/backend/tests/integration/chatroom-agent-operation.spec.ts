/** Chatroom-level agent lifecycle fan-out integration coverage. */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { enqueueMachineCommand } from '../../src/domain/usecase/machine/enqueue-machine-command';
import { getActiveTeamStructure } from '../../src/domain/usecase/team/active-team-structure';
import { registerWorkspace as registerWorkspaceUseCase } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  getCommandEvents,
  registerMachineWithDaemon,
} from '../helpers/integration';
import { getInboxCommandsForMachine } from '../helpers/machine-command-inbox';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;

const TRIO_PERMANENT_ROLES = ['coordinator', 'specifier', 'builder'] as const;

interface TrioSeed {
  sessionId: string;
  chatroomId: ChatroomId;
  machineId: string;
  workspaces: WorkspaceId[];
}

async function seedTrioWorkspaces(id: string, workingDirs: string[]): Promise<TrioSeed> {
  const { sessionId } = await createTestSession(id);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
  const machineId = `machine-${id}`;
  await registerMachineWithDaemon(sessionId, machineId);
  const workspaces: WorkspaceId[] = [];
  for (const workingDir of workingDirs) {
    workspaces.push(
      await t.run((ctx) =>
        registerWorkspaceUseCase(ctx, {
          chatroomId,
          machineId,
          workingDir,
          hostname: 'test-host',
          registeredBy: 'coordinator',
        })
      )
    );
  }
  return { sessionId, chatroomId, machineId, workspaces };
}

async function saveConfig(
  seed: TrioSeed,
  role: string,
  workspaceId: WorkspaceId,
  workingDir: string,
  model = TEST_MODEL_OPENCODE
): Promise<void> {
  await t.mutation(api.agents.saveConfig, {
    sessionId: seed.sessionId,
    chatroomId: seed.chatroomId,
    workspaceId,
    role,
    machineId: seed.machineId,
    agentHarness: 'opencode-sdk',
    model,
    workingDir,
  });
}

async function requestStart(
  seed: TrioSeed,
  expectedTeam?: { teamStructureId: string; updatedAt: number }
) {
  return t.mutation(api.agents.requestChatroomAgentOperation, {
    sessionId: seed.sessionId,
    chatroomId: seed.chatroomId,
    operation: 'start',
    ...(expectedTeam ? { expectedTeam } : {}),
  });
}

async function snapshots(seed: TrioSeed) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', seed.chatroomId))
      .collect()
  );
}

async function startCommandCount(seed: TrioSeed): Promise<number> {
  const rows = await getInboxCommandsForMachine(seed.machineId, 'agent.requestStart');
  return rows.length;
}

describe('agents.requestChatroomAgentOperation', () => {
  test('a pending restart counts as already starting for palette and empty preview', async () => {
    const seed = await seedTrioWorkspaces('bulk-pending-restart', ['/workspace/pending']);
    const workspaceId = seed.workspaces[0]!;
    await saveConfig(seed, 'builder', workspaceId, '/workspace/pending');

    const restartId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId: seed.machineId,
        command: {
          type: 'agent.restart',
          requestId: 'pending-restart',
          correlationId: 'pending-restart',
          chatroomId: seed.chatroomId,
          role: 'builder',
          agentHarness: 'opencode-sdk',
          model: TEST_MODEL_OPENCODE,
          workingDir: '/workspace/pending',
          wantResume: false,
        },
      })
    );

    // The preview already sees the slot as starting, so it offers nothing.
    const preview = await t.query(api.agents.getAgentFavoritePlan, {
      sessionId: seed.sessionId,
      chatroomId: seed.chatroomId,
      mode: 'start',
    });
    expect(preview.offers).toEqual([]);

    const withPreview = await requestStart(seed, preview.activeTeam ?? undefined);
    const builderWithPreview =
      withPreview.startReport?.outcome === 'complete'
        ? withPreview.startReport.permanent.find((slot) => slot.role === 'builder')
        : undefined;
    expect(builderWithPreview).toMatchObject({ outcome: 'requested', commandId: restartId });

    // Palette start carries no expected team; it must reach the same decision.
    const palette = await requestStart(seed);
    const builderPalette =
      palette.startReport?.outcome === 'complete'
        ? palette.startReport.permanent.find((slot) => slot.role === 'builder')
        : undefined;
    expect(builderPalette).toMatchObject({ outcome: 'requested', commandId: restartId });

    expect(await startCommandCount(seed)).toBe(0);
    expect(await getInboxCommandsForMachine(seed.machineId, 'agent.restart')).toHaveLength(1);
  });

  test('an oversized live inbox returns the typed limit with zero writes', async () => {
    const seed = await seedTrioWorkspaces('bulk-oversize', ['/workspace/oversize']);
    const workspaceId = seed.workspaces[0]!;
    await saveConfig(seed, 'builder', workspaceId, '/workspace/oversize');

    await t.run(async (ctx) => {
      const now = Date.now();
      for (let index = 0; index < 513; index += 1) {
        await ctx.db.insert('chatroom_machineCommandInbox', {
          machineId: seed.machineId,
          command: { type: 'daemon.gitRefresh', workingDir: `/other/${index}` },
          createdAt: now + index,
          deadline: now + 60_000,
          attemptCount: 0,
          status: 'pending',
        });
      }
    });

    await expect(requestStart(seed)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });
    expect(await startCommandCount(seed)).toBe(0);
    // The saved configuration was not rewritten either.
    const rows = await snapshots(seed);
    expect(rows.filter((row) => row.role === 'builder')).toHaveLength(1);
  });

  test('does not start or restart the reserved user role', async () => {
    const { sessionId } = await createTestSession('chatroom-agent-operation-user-role');
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'custom-user-role-test',
    });
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', chatroomId, {
        teamRoles: ['user'],
        teamEntryPoint: 'user',
      })
    );
    const machineId = 'machine-chatroom-agent-operation-user-role';
    await registerMachineWithDaemon(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/workspace/user-role',
      hostname: 'test-host',
      registeredBy: 'user',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'user',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'test-model',
      workingDir: '/workspace/user-role',
    });

    for (const operation of ['start', 'restart'] as const) {
      const result = await t.mutation(api.agents.requestChatroomAgentOperation, {
        sessionId,
        chatroomId,
        operation,
      });

      expect(result.requested).toEqual([]);
      expect(result.failed).toEqual([]);
      expect(result.skipped).toEqual([]);
    }
    // Registering the workspace enqueues a daemon.gitRefresh; only agent commands matter here.
    const agentCommands = (await getCommandEvents(sessionId, machineId)).filter(
      (event) => event.type !== 'daemon.gitRefresh'
    );
    expect(agentCommands).toEqual([]);
  });

  test('starts and restarts a configured ephemeral-tagged role through the generic path', async () => {
    const { sessionId } = await createTestSession('chatroom-agent-operation-ephemeral');
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId,
      teamId: 'duo',
      teamName: 'Duo Team',
      teamRoles: ['planner', 'builder', 'architect'],
      teamEntryPoint: 'planner',
    });
    const machineId = 'machine-chatroom-agent-operation-ephemeral';
    await registerMachineWithDaemon(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/workspace/ephemeral',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'architect',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'test-model',
      workingDir: '/workspace/ephemeral',
    });

    const started = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'start',
    });
    expect(started.requested).toEqual(
      expect.arrayContaining([{ role: 'architect', workspaceId, machineId }])
    );
    expect(started.failed).toEqual([]);
    expect(
      (await getCommandEvents(sessionId, machineId)).some(
        (event) => event.type === 'agent.requestStart' && event.role === 'architect'
      )
    ).toBe(true);

    const restarted = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'restart',
    });
    expect(restarted.requested).toEqual(
      expect.arrayContaining([{ role: 'architect', workspaceId, machineId }])
    );
    expect(restarted.failed).toEqual([]);
    expect(
      (await getCommandEvents(sessionId, machineId)).some(
        (event) => event.type === 'agent.restart' && event.role === 'architect'
      )
    ).toBe(true);
  });

  test('start requests a never-run configured ephemeral role and skips unconfigured roles', async () => {
    const { sessionId } = await createTestSession('chatroom-agent-operation-never-run');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    const machineId = 'machine-chatroom-agent-operation-never-run';
    await registerMachineWithDaemon(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/workspace/never-run',
      hostname: 'test-host',
      registeredBy: 'builder',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'architect',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'test-model',
      workingDir: '/workspace/never-run',
    });

    const result = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'start',
    });

    expect(result.requested).toEqual([{ role: 'architect', workspaceId, machineId }]);
    expect(result.failed).toEqual([]);
    const unconfiguredRoles = [
      'planner',
      'builder',
      'triage',
      'uiux-engineer',
      'researcher',
      'reviewer',
      'game-asset-designer',
      'verifier',
    ];
    expect(result.skipped).toEqual(
      expect.arrayContaining(
        unconfiguredRoles.map((role) =>
          expect.objectContaining({
            role,
            reason: `No favourite is configured for ${role} in this team on this machine`,
          })
        )
      )
    );
    expect(result.skipped.map(({ role }) => role)).not.toContain('architect');
  });

  test('queues one workspace-scoped stop per active workspace', async () => {
    const { sessionId } = await createTestSession('chatroom-agent-operation');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    const machineId = 'machine-chatroom-agent-operation';
    await registerMachineWithDaemon(sessionId, machineId);

    for (const workingDir of ['/workspace/one', '/workspace/two']) {
      await t.run((ctx) =>
        registerWorkspaceUseCase(ctx, {
          chatroomId,
          machineId,
          workingDir,
          hostname: 'test-host',
          registeredBy: 'builder',
        })
      );
    }

    const result = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'stop',
    });

    expect(result.commandIds).toHaveLength(2);
    const queued = await t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId });
    expect(queued.map((row) => row.command)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'agent.stop', workingDir: '/workspace/one' }),
        expect.objectContaining({ type: 'agent.stop', workingDir: '/workspace/two' }),
      ])
    );
  });
  test('drops a stale foreign machine from the ordinary stop fan-out', async () => {
    const { sessionId } = await createTestSession('chatroom-agent-operation-foreign-stop');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    const machineId = 'machine-chatroom-agent-operation-foreign-stop';
    await registerMachineWithDaemon(sessionId, machineId);
    await t.run((ctx) =>
      registerWorkspaceUseCase(ctx, {
        chatroomId,
        machineId,
        workingDir: '/workspace/owned',
        hostname: 'test-host',
        registeredBy: 'builder',
      })
    );

    // Another owner's machine is referenced only by a stale projection row.
    const outsider = await createTestSession('chatroom-agent-operation-foreign-stop-outsider');
    const foreignMachine = 'machine-foreign-stop';
    await registerMachineWithDaemon(outsider.sessionId, foreignMachine);
    await t.run((ctx) =>
      ctx.db.insert('chatroom_agentRoleStatusReadModel', {
        chatroomId,
        role: 'builder',
        roleKind: 'persistent',
        status: 'offline',
        projectedAt: Date.now(),
        machineId: foreignMachine,
      })
    );

    const result = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'stop',
    });

    expect(result.commandIds).toHaveLength(1);
    expect(await getInboxCommandsForMachine(foreignMachine, 'agent.stop')).toEqual([]);
    expect(await getInboxCommandsForMachine(machineId, 'agent.stop')).toHaveLength(1);
  });
});

describe('agents.requestChatroomAgentOperation — startReport', () => {
  test('classifies every permanent workspace/role pair once, never lists optional roles', async () => {
    const seed = await seedTrioWorkspaces('start-report-every-pair', [
      '/workspace/one',
      '/workspace/two',
    ]);
    for (const workspaceId of seed.workspaces) {
      const workingDir = workspaceId === seed.workspaces[0] ? '/workspace/one' : '/workspace/two';
      for (const role of [...TRIO_PERMANENT_ROLES, 'architect']) {
        await saveConfig(seed, role, workspaceId, workingDir);
      }
    }

    const result = await requestStart(seed);
    if (result.startReport?.outcome !== 'complete') throw new Error('missing start report');
    expect(result.startReport.workspaceCount).toBe(2);
    expect(result.startReport.permanent).toHaveLength(6);

    const pairs = result.startReport.permanent.map(
      (slot) => `${slot.workspaceId}:${slot.role}` as const
    );
    expect(new Set(pairs).size).toBe(6);
    expect(result.startReport.permanent.map((slot) => slot.role)).not.toContain('architect');
    expect([...new Set(result.startReport.permanent.map((slot) => slot.role))].sort()).toEqual(
      [...TRIO_PERMANENT_ROLES].sort()
    );

    for (const slot of result.startReport.permanent) {
      expect(slot.outcome).toBe('requested');
      if (slot.outcome !== 'requested') continue;
      expect(slot.deduplicated).toBe(false);
      expect(result.commandIds).toContain(slot.commandId);
    }
    // Commands include the optional role; only the report is permanent-only.
    expect(result.commandIds).toHaveLength(8);

    // Same role in two workspaces keeps two independent, distinct labels.
    for (const role of TRIO_PERMANENT_ROLES) {
      const labels = result.startReport.permanent
        .filter((slot) => slot.role === role)
        .map((slot) => slot.workspaceLabel);
      expect(new Set(labels).size).toBe(2);
    }

    // Optional roles still start through the legacy arrays.
    expect(result.requested.filter((entry) => entry.role === 'architect')).toHaveLength(2);
  });

  test('starts the entry point first, then permanent roles, then ephemeral roles', async () => {
    const { sessionId } = await createTestSession('start-report-order');
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'trio-v2@1',
    });
    const machineId = 'machine-start-report-order';
    await registerMachineWithDaemon(sessionId, machineId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/workspace/order',
      hostname: 'test-host',
      registeredBy: 'coordinator',
    });
    // Saved in no particular order; the start-all sequence decides the issue order.
    for (const role of [
      'refine',
      'verifier',
      'product-manager',
      'coordinator',
      'architect',
      'prime',
    ]) {
      await t.mutation(api.agents.saveConfig, {
        sessionId,
        chatroomId,
        workspaceId,
        role,
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/workspace/order',
      });
    }

    const result = await t.mutation(api.agents.requestChatroomAgentOperation, {
      sessionId,
      chatroomId,
      operation: 'start',
    });

    expect(result.requested.map(({ role }) => role)).toEqual([
      'coordinator',
      'prime',
      'refine',
      'product-manager',
      'architect',
      'verifier',
    ]);
    expect(result.commandIds).toHaveLength(6);
  });

  test('reports an already-online slot without queueing, and deduplicates repeats onto the same command ids', async () => {
    const online = await seedTrioWorkspaces('start-report-online', ['/workspace/online']);
    await saveConfig(online, 'coordinator', online.workspaces[0], '/workspace/online');
    await saveConfig(online, 'builder', online.workspaces[0], '/workspace/online');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_agentRoleStatusReadModel', {
        chatroomId: online.chatroomId,
        workspaceId: online.workspaces[0],
        role: 'builder',
        roleKind: 'persistent',
        status: 'working',
        machineId: online.machineId,
        workingDir: '/workspace/online',
        projectedAt: Date.now(),
      })
    );

    const onlineResult = await requestStart(online);
    if (onlineResult.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(onlineResult.startReport.permanent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'builder', outcome: 'already_online' }),
        expect.objectContaining({
          role: 'specifier',
          outcome: 'not_requested',
          reason: expect.objectContaining({ code: 'no_favourite' }),
        }),
      ])
    );
    // Only coordinator queues; builder is online and specifier has no config.
    expect(onlineResult.commandIds).toHaveLength(1);

    const repeated = await seedTrioWorkspaces('start-report-dedup', ['/workspace/dedup']);
    for (const role of TRIO_PERMANENT_ROLES) {
      await saveConfig(repeated, role, repeated.workspaces[0], '/workspace/dedup');
    }
    const first = await requestStart(repeated);
    const second = await requestStart(repeated);
    if (first.startReport?.outcome !== 'complete' || second.startReport?.outcome !== 'complete') {
      throw new Error('missing report');
    }
    expect(first.startReport.permanent.every((slot) => slot.outcome === 'requested')).toBe(true);
    for (const slot of second.startReport.permanent) {
      expect(slot).toMatchObject({ outcome: 'requested', deduplicated: true });
    }
    expect(new Set(second.commandIds)).toEqual(new Set(first.commandIds));
    expect(await startCommandCount(repeated)).toBe(3);
  });

  test('starts from the saved configuration only and never rewrites snapshots or repeats the config event', async () => {
    const seed = await seedTrioWorkspaces('start-report-current-config', ['/workspace/current']);
    for (const role of TRIO_PERMANENT_ROLES) {
      await saveConfig(seed, role, seed.workspaces[0], '/workspace/current');
    }
    const before = await snapshots(seed);
    expect(before).toHaveLength(3);
    const beforeIds = new Map(before.map((row) => [row.role, [row._id, row.requestedAt]]));

    const first = await requestStart(seed);
    if (first.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(first.startReport.permanent.every((slot) => slot.outcome === 'requested')).toBe(true);

    const after = await snapshots(seed);
    expect(after).toHaveLength(3);
    for (const row of after) {
      expect([row._id, row.requestedAt]).toEqual(beforeIds.get(row.role));
    }

    const configEvents = async () =>
      t.run(async (ctx) => {
        const rows = await ctx.db
          .query('chatroomWorkspaceAgentConfigInbox')
          .withIndex('by_machine_chatroom_role', (q) => q.eq('machineId', seed.machineId))
          .collect();
        return rows.filter((row) => row.chatroomId === seed.chatroomId).length;
      });
    // A synced saved start publishes one event per role, then repeat adds none.
    expect(await configEvents()).toBe(3);
    await requestStart(seed);
    expect(await configEvents()).toBe(3);
    expect(await snapshots(seed)).toHaveLength(3);
  });

  test('returns stale_team with empty legacy arrays and no command when the assignment changed', async () => {
    const seed = await seedTrioWorkspaces('start-report-stale', ['/workspace/stale']);
    await saveConfig(seed, 'builder', seed.workspaces[0], '/workspace/stale');
    const token = await t.run(async (ctx) => {
      const active = await getActiveTeamStructure(ctx, seed.chatroomId);
      return { teamStructureId: active!.teamStructureId, updatedAt: active!.updatedAt };
    });
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seed.sessionId,
      chatroomId: seed.chatroomId,
      teamStructureId: 'solo@1',
    });
    const commandsBefore = await startCommandCount(seed);

    const result = await requestStart(seed, token);
    expect(result).toMatchObject({
      operation: 'start',
      requested: [],
      skipped: [],
      failed: [],
      commandIds: [],
      startReport: { outcome: 'stale_team' },
    });
    if (result.startReport?.outcome !== 'stale_team') throw new Error('missing stale report');
    expect(result.startReport.activeTeam).toMatchObject({ teamStructureId: 'solo@1' });
    expect(await startCommandCount(seed)).toBe(commandsBefore);
  });

  test('keeps the legacy startAllPermanent wrapper shape unchanged', async () => {
    const seed = await seedTrioWorkspaces('start-report-legacy-wrapper', ['/workspace/legacy']);
    await saveConfig(seed, 'builder', seed.workspaces[0], '/workspace/legacy');

    const result = await t.mutation(api.agents.startAllPermanent, {
      sessionId: seed.sessionId,
      chatroomId: seed.chatroomId,
    });
    expect(result).toHaveProperty('started');
    expect(result).toHaveProperty('skipped');
    expect(result).toHaveProperty('failed');
    expect(result).not.toHaveProperty('startReport');
    expect(result.started).toContain('builder');
  });

  test('rejects an oversize workspace x role fan-out before any start write', async () => {
    const workingDirs = Array.from({ length: 11 }, (_, index) => `/workspace/pair-${index}`);
    const seed = await seedTrioWorkspaces('start-report-pair-budget', workingDirs);

    await expect(requestStart(seed)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });
    expect(await startCommandCount(seed)).toBe(0);
    expect(await snapshots(seed)).toEqual([]);
  });

  test('bounds the room status read before writing', async () => {
    const seed = await seedTrioWorkspaces('start-report-status-budget', ['/workspace/status']);
    await t.run(async (ctx) => {
      for (let i = 0; i < 513; i++) {
        await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
          chatroomId: seed.chatroomId,
          role: `role-${i}`,
          roleKind: 'persistent',
          status: 'offline',
          projectedAt: Date.now(),
          machineId: seed.machineId,
        });
      }
    });

    await expect(requestStart(seed)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });
    expect(await startCommandCount(seed)).toBe(0);
  });

  test('a deduplicated start never cites an expired command', async () => {
    const seed = await seedTrioWorkspaces('start-report-expired-dedup', ['/workspace/expired']);
    await saveConfig(seed, 'builder', seed.workspaces[0], '/workspace/expired');

    const first = await requestStart(seed);
    if (first.startReport?.outcome !== 'complete') throw new Error('missing report');
    const firstBuilder = first.startReport.permanent.find((slot) => slot.role === 'builder');
    if (firstBuilder?.outcome !== 'requested') throw new Error('expected requested builder');

    // Expire the equivalent command before the cleanup job removes it.
    await t.run((ctx) =>
      ctx.db.patch('chatroom_machineCommandInbox', firstBuilder.commandId, {
        deadline: Date.now() - 1,
      })
    );

    const second = await requestStart(seed);
    if (second.startReport?.outcome !== 'complete') throw new Error('missing report');
    const secondBuilder = second.startReport.permanent.find((slot) => slot.role === 'builder');
    expect(secondBuilder).toMatchObject({ outcome: 'requested', deduplicated: false });
    if (secondBuilder?.outcome !== 'requested') throw new Error('expected requested builder');
    expect(secondBuilder.commandId).not.toBe(firstBuilder.commandId);
    expect(await startCommandCount(seed)).toBe(2);
  });

  test('keeps an incomplete sibling visible with its saved-configuration reason while others start', async () => {
    const seed = await seedTrioWorkspaces('start-report-partial', ['/workspace/partial']);
    await saveConfig(seed, 'coordinator', seed.workspaces[0], '/workspace/partial');
    await saveConfig(seed, 'builder', seed.workspaces[0], '/workspace/partial');
    await saveConfig(seed, 'specifier', seed.workspaces[0], '/workspace/partial');
    // Patch the specifier snapshot to be incomplete while keeping the row.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', seed.chatroomId).eq('role', 'specifier')
        )
        .first();
      if (row) await ctx.db.patch('chatroom_agentLastSentLaunchRequests', row._id, { model: '' });
    });

    const result = await requestStart(seed);
    if (result.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(result.startReport.permanent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'coordinator', outcome: 'requested' }),
        expect.objectContaining({ role: 'builder', outcome: 'requested' }),
        expect.objectContaining({
          role: 'specifier',
          outcome: 'not_requested',
          reason: expect.objectContaining({
            code: 'incomplete_saved_configuration',
            message: 'Saved launch configuration is incomplete',
          }),
        }),
      ])
    );
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'specifier',
          reason: 'Saved launch configuration is incomplete',
        }),
      ])
    );
  });
});
