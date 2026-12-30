/**
 * Public-API regression for favourite-backed agent start.
 *
 * Drives `agents.getAgentFavoritePlan` -> `agents.applyTopAgentFavorites` ->
 * `agents.requestChatroomAgentOperation` (start) -> repeat, seeding realistic
 * snapshots and ranking favourites through the public favourites mutation.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { buildMachineFavoriteScopeKey } from '../../convex/utils/machineFavoriteScopeKey';
import { projectAgentRoleStatusReadModel } from '../../src/domain/usecase/agent/project-agent-role-status-read-model';
import { enqueueMachineCommand } from '../../src/domain/usecase/machine/enqueue-machine-command';
import { registerWorkspace as registerWorkspaceUseCase } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;

const TRIO_ROLES = ['coordinator', 'specifier', 'builder'] as const;

interface Seeded {
  sessionId: string;
  chatroomId: ChatroomId;
  workspaceId: WorkspaceId;
  machineId: string;
  userId: Id<'users'>;
}

async function login(id: string) {
  const { sessionId } = await createTestSession(id);
  return sessionId;
}

async function seedTrio(id: string, options?: { withWorkspace?: boolean }): Promise<Seeded> {
  const sessionId = await login(id);
  const machineId = `machine-${id}`;
  await registerMachineWithDaemon(sessionId as never, machineId);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: sessionId as never,
    teamStructureId: 'trio@1',
  });
  let workspaceId = 'missing' as WorkspaceId;
  if (options?.withWorkspace !== false) {
    workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: sessionId as never,
      chatroomId,
      machineId,
      workingDir: '/repo/trio',
      hostname: 'test-host',
      registeredBy: 'coordinator',
    });
  }
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  return {
    sessionId,
    chatroomId,
    workspaceId,
    machineId,
    userId: room!.ownerId,
  };
}

async function setFavouriteForTeam(
  seeded: Seeded,
  teamId: string,
  role: string,
  model: string,
  agentHarness: 'opencode-sdk' | 'codex-sdk' = 'opencode-sdk'
): Promise<void> {
  await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
    sessionId: seeded.sessionId as never,
    machineId: seeded.machineId,
    teamRoleKey: buildMachineFavoriteScopeKey(teamId, role),
    favorites: [{ agentHarness, model }],
  });
}

async function setFavourite(
  seeded: Seeded,
  role: string,
  model: string,
  agentHarness: 'opencode-sdk' | 'codex-sdk' = 'opencode-sdk'
): Promise<void> {
  await setFavouriteForTeam(seeded, 'trio', role, model, agentHarness);
}

async function setAllTrioFavourites(seeded: Seeded, model = TEST_MODEL_OPENCODE) {
  for (const role of TRIO_ROLES) await setFavourite(seeded, role, model);
}

async function plan(seeded: Seeded, mode: 'start' = 'start') {
  return t.query(api.agents.getAgentFavoritePlan, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    mode,
  });
}

async function applyPlan(seeded: Seeded, workspaceId: WorkspaceId = seeded.workspaceId) {
  return t.query(api.agents.getAgentFavoritePlan, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    mode: 'apply',
    workspaceId,
  });
}

async function enqueueLiveStart(
  seeded: Seeded,
  role = 'builder',
  workingDir = '/repo/trio'
): Promise<Id<'chatroom_machineCommandInbox'>> {
  return t.run((ctx) =>
    enqueueMachineCommand(ctx, {
      machineId: seeded.machineId,
      command: {
        type: 'agent.requestStart',
        requestId: `live-${role}-${Date.now()}`,
        chatroomId: seeded.chatroomId,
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

async function switchTeam(seeded: Seeded, teamStructureId: string) {
  return t.mutation(api.chatrooms.updateTeam, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    teamStructureId,
    confirmation: 'explicit',
  });
}

async function seedStatusRow(
  seeded: Seeded,
  role: string,
  status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error',
  observedPid?: number
) {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: seeded.chatroomId,
      workspaceId: seeded.workspaceId,
      role,
      roleKind: 'persistent',
      status,
      machineId: seeded.machineId,
      workingDir: '/repo/trio',
      projectedAt: Date.now(),
      ...(observedPid === undefined ? {} : { observedPid }),
    })
  );
}

async function queuedStartCount(seeded: Seeded): Promise<number> {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', seeded.machineId))
      .collect();
    return rows.filter((row) => row.command.type === 'agent.requestStart').length;
  });
}

async function clearStartCommands(seeded: Seeded): Promise<void> {
  await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', seeded.machineId))
      .collect();
    for (const row of rows) {
      if (row.command.type === 'agent.requestStart') {
        await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      }
    }
  });
}

async function saveSnapshot(
  seeded: Seeded,
  role: string,
  workspaceId: WorkspaceId = seeded.workspaceId,
  model = TEST_MODEL_OPENCODE,
  workingDir = '/repo/trio'
): Promise<void> {
  await t.mutation(api.agents.saveConfig, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    workspaceId,
    role,
    machineId: seeded.machineId,
    agentHarness: 'opencode-sdk',
    model,
    workingDir,
  });
}

async function snapshotFor(seeded: Seeded, role: string, workspaceId = seeded.workspaceId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) =>
        q.eq('requestKey', `${seeded.chatroomId}:trio@1:${workspaceId}:${role.toLowerCase()}`)
      )
      .first()
  );
}

async function patchSnapshot(
  seeded: Seeded,
  role: string,
  fields: Record<string, unknown>
): Promise<void> {
  const row = await snapshotFor(seeded, role);
  if (!row) throw new Error(`No snapshot for ${role}`);
  await t.run((ctx) =>
    ctx.db.patch('chatroom_agentLastSentLaunchRequests', row._id, fields as never)
  );
}

async function snapshotCount(seeded: Seeded): Promise<number> {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
      .collect();
    return rows.filter((row) => row.teamStructureId === 'trio@1').length;
  });
}

async function configEventCount(seeded: Seeded, role: string): Promise<number> {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_chatroom_role', (q) =>
        q
          .eq('machineId', seeded.machineId)
          .eq('chatroomId', seeded.chatroomId)
          .eq('role', role.toLowerCase())
      )
      .collect();
    return rows.length;
  });
}

async function configEventCountForDir(
  seeded: Seeded,
  role: string,
  workingDir: string
): Promise<number> {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_chatroom_role', (q) =>
        q
          .eq('machineId', seeded.machineId)
          .eq('chatroomId', seeded.chatroomId)
          .eq('role', role.toLowerCase())
      )
      .collect();
    return rows.filter((row) => row.workingDir.replace(/[/\\]+$/, '') === workingDir).length;
  });
}

async function favouriteRows(seeded: Seeded) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_machineConfigFavorites')
      .withIndex('by_user_machine_teamRole', (q) =>
        q.eq('userId', seeded.userId).eq('machineId', seeded.machineId)
      )
      .collect()
  );
}

async function applyReviewed(
  seeded: Seeded,
  offers: Awaited<ReturnType<typeof plan>>['offers'],
  mode: 'start' | 'apply' = 'start',
  workspaceId: WorkspaceId = seeded.workspaceId
) {
  return t.mutation(api.agents.applyTopAgentFavorites, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    mode,
    ...(mode === 'apply' ? { workspaceId } : {}),
    expectedTeam: (await plan(seeded)).activeTeam!,
    reviewed: offers.map((offer) => ({
      role: offer.role,
      workspaceId: offer.workspaceId,
      favourite: { agentHarness: offer.favourite.agentHarness, model: offer.favourite.model },
      expectedRequestId: offer.expectedRequestId,
    })),
  });
}

async function start(seeded: Seeded) {
  const current = await plan(seeded);
  return t.mutation(api.agents.requestChatroomAgentOperation, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    operation: 'start',
    expectedTeam: current.activeTeam!,
  });
}

/**
 * Replaces a preserved-preset room with an imported/custom assignment whose
 * roles exist only on the room row, exactly like a legacy imported document.
 */
async function switchToCustomTeam(
  seeded: Seeded,
  teamStructureId: string,
  roles: readonly string[],
  entryPoint: string
): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.patch('chatroom_rooms', seeded.chatroomId, {
      teamRoles: [...roles],
      teamEntryPoint: entryPoint,
    });
    const active = await ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
      .first();
    if (!active) throw new Error('missing active team structure');
    await ctx.db.patch('chatroom_activeTeamStructures', active._id, { teamStructureId });
  });
}

/** Claims and completes every marked stop the switch queued for this room. */
let completionSequence = 0;
async function completeMarkedStops(seeded: Seeded): Promise<void> {
  const marked = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_team_switch_chatroom_machine', (q) =>
        q.eq('teamSwitchChatroomId', seeded.chatroomId)
      )
      .collect()
  );
  for (const row of marked) {
    const head = await t.query(api.daemon.machineActionStream.getHead, {
      sessionId: seeded.sessionId as never,
      machineId: row.machineId,
    });
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId: seeded.sessionId as never,
      machineId: row.machineId,
      streamId: head.streamId,
      appliedSeq: head.seq,
    });
    await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.sessionId as never,
      machineId: row.machineId,
      outboxOrder: { journalId: 'fav-test-journal', sequence: ++completionSequence },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId: seeded.chatroomId,
        commandId: row._id,
        stopProof: 'verified-targets',
        stoppedTargets: [],
        revisionKey: `shutdown:${row._id}`,
        emittedAt: Date.now(),
      },
    });
  }
}

async function queuedStartCommands(seeded: Seeded) {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', seeded.machineId))
      .collect();
    return rows
      .map((row) => row.command)
      .filter(
        (command) =>
          command.type === 'agent.requestStart' && command.chatroomId === seeded.chatroomId
      );
  });
}

async function snapshotForTeam(
  seeded: Seeded,
  teamStructureId: string,
  role: string,
  workspaceId: WorkspaceId = seeded.workspaceId
) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) =>
        q.eq(
          'requestKey',
          `${seeded.chatroomId}:${teamStructureId}:${workspaceId}:${role.toLowerCase()}`
        )
      )
      .first()
  );
}

describe('agent favourite start — public API', () => {
  test('an imported custom team resolves its persisted roles for plan, save and authorization', async () => {
    const seeded = await seedTrio('fav-custom-team');
    await switchToCustomTeam(seeded, 'custom-team@1', ['lead', 'builder'], 'lead');
    await setFavouriteForTeam(seeded, 'custom-team@1', 'lead', TEST_MODEL_OPENCODE);

    // The plan must be computed from the room's persisted roles, never an empty set.
    const preview = await plan(seeded);
    expect(preview.offers.map((offer) => offer.role)).toEqual(['lead']);
    expect(preview.offers[0]).toMatchObject({
      kind: 'configure',
      favourite: { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
    });

    const applied = await applyReviewed(seeded, preview.offers);
    expect(applied).toMatchObject({ outcome: 'complete', appliedCount: 1 });
    const saved = await snapshotForTeam(seeded, 'custom-team@1', 'lead');
    expect(saved?.model).toBe(TEST_MODEL_OPENCODE);
    if (!saved) throw new Error('missing saved snapshot');

    // Authorization reads the same membership: the custom role is launchable.
    const authorization = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId: seeded.sessionId as never,
      machineId: seeded.machineId,
      chatroomId: seeded.chatroomId,
      role: 'lead',
      configuration: {
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/repo/trio',
      },
    });
    expect(authorization).toEqual({
      allowed: true,
      binding: {
        snapshotId: saved._id,
        requestId: saved.requestId,
        workspaceId: seeded.workspaceId,
      },
    });

    // Lifecycle observations for the custom role are accepted and visible.
    const observed = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.sessionId as never,
      machineId: seeded.machineId,
      fact: {
        kind: 'status',
        chatroomId: seeded.chatroomId,
        role: 'lead',
        status: 'working',
        revisionKey: 'custom-lead-working',
        emittedAt: Date.now(),
      },
    });
    expect(observed.success).toBe(true);
    const view = await t.query(api.agents.getViewStatus, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
    });
    expect(view?.teamRoles).toEqual(['lead', 'builder']);
    expect(view?.agents.map((role) => role.role)).toContain('lead');
  });

  test('apply-mode confirmation never configures the reserved user role', async () => {
    const seeded = await seedTrio('fav-user-role');
    await switchToCustomTeam(seeded, 'custom-user@1', ['user', 'lead', 'builder'], 'lead');
    await setFavouriteForTeam(seeded, 'custom-user@1', 'user', TEST_MODEL_OPENCODE);

    // Preview excludes the human role even though it is persisted on the room.
    const preview = await plan(seeded);
    expect(preview.offers.map((offer) => offer.role)).not.toContain('user');

    // A reviewed slot for `user` cannot write configuration.
    const applied = await t.mutation(api.agents.applyTopAgentFavorites, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      mode: 'apply',
      workspaceId: seeded.workspaceId,
      expectedTeam: preview.activeTeam!,
      reviewed: [
        {
          role: 'user',
          workspaceId: seeded.workspaceId,
          favourite: { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
          expectedRequestId: null,
        },
      ],
    });
    expect(applied).not.toMatchObject({ outcome: 'complete', appliedCount: 1 });
    expect(await snapshotForTeam(seeded, 'custom-user@1', 'user')).toBeNull();
  });

  test('repairs an incomplete saved snapshot and requests a start for it', async () => {
    const seeded = await seedTrio('fav-incomplete-live');
    await setFavourite(seeded, 'builder', TEST_MODEL_OPENCODE);
    await setFavourite(seeded, 'coordinator', TEST_MODEL_OPENCODE);
    await saveSnapshot(seeded, 'builder');
    await patchSnapshot(seeded, 'builder', { model: '' });
    await saveSnapshot(seeded, 'coordinator', seeded.workspaceId, 'old-model');
    await seedStatusRow(seeded, 'builder', 'working', 4321);

    const preview = await applyPlan(seeded);
    const offers = preview.offers.filter(
      (offer) => offer.role === 'builder' || offer.role === 'coordinator'
    );
    expect(offers.map((offer) => offer.role)).toEqual(['coordinator', 'builder']);

    const applied = await applyReviewed(seeded, offers, 'apply');
    expect(applied.outcome).toBe('complete');
    if (applied.outcome !== 'complete') throw new Error('expected complete');
    expect(applied.slots.find((slot) => slot.role === 'builder')).toMatchObject({
      outcome: 'requested',
    });
    expect(applied.slots.find((slot) => slot.role === 'coordinator')).toMatchObject({
      outcome: 'requested',
    });
    expect(applied.appliedCount).toBe(2);
    expect(await queuedStartCount(seeded)).toBe(2);

    // The unusable snapshot is repaired; the projection does not block the save.
    expect((await snapshotFor(seeded, 'builder'))?.model).toBe(TEST_MODEL_OPENCODE);
    expect((await snapshotFor(seeded, 'coordinator'))?.model).toBe(TEST_MODEL_OPENCODE);
  });

  test('apply preview and confirm share the pair limit with a typed error and no writes', async () => {
    const seeded = await seedTrio('fav-apply-oversize');
    const manyRoles = Array.from({ length: 129 }, (_, index) => `role-${index}`);
    await switchToCustomTeam(seeded, 'custom-many@1', manyRoles, 'role-0');

    await expect(
      t.query(api.agents.getAgentFavoritePlan, {
        sessionId: seeded.sessionId as never,
        chatroomId: seeded.chatroomId,
        mode: 'apply',
        workspaceId: seeded.workspaceId,
      })
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });

    const reviewed = manyRoles.map((role) => ({
      role,
      workspaceId: seeded.workspaceId,
      favourite: { agentHarness: 'opencode-sdk' as const, model: TEST_MODEL_OPENCODE },
      expectedRequestId: null,
    }));
    await expect(
      t.mutation(api.agents.applyTopAgentFavorites, {
        sessionId: seeded.sessionId as never,
        chatroomId: seeded.chatroomId,
        mode: 'apply',
        workspaceId: seeded.workspaceId,
        expectedTeam: { teamStructureId: 'custom-many@1', updatedAt: 0 },
        reviewed,
      })
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });
    expect(await snapshotCount(seeded)).toBe(0);
  });

  test('rejects invalid mode/workspace combinations at the endpoint boundary', async () => {
    const seeded = await seedTrio('fav-endpoint-combo');

    await expect(
      t.query(api.agents.getAgentFavoritePlan, {
        sessionId: seeded.sessionId as never,
        chatroomId: seeded.chatroomId,
        mode: 'start',
        workspaceId: seeded.workspaceId,
      })
    ).rejects.toThrow('Start mode does not accept a workspace');

    await expect(
      t.query(api.agents.getAgentFavoritePlan, {
        sessionId: seeded.sessionId as never,
        chatroomId: seeded.chatroomId,
        mode: 'apply',
      })
    ).rejects.toThrow('Apply mode requires a workspace');

    await expect(
      t.query(api.agents.getAgentFavoritePlan, {
        sessionId: seeded.sessionId as never,
        chatroomId: seeded.chatroomId,
        mode: 'wake' as never,
      })
    ).rejects.toThrow(/Expected one of literal, literal, got .*wake/);
  });

  test('repeat start publishes no config event across two workspaces on one machine', async () => {
    const seeded = await seedTrio('fav-two-workspaces');
    await t.run((ctx) =>
      registerWorkspaceUseCase(ctx, {
        chatroomId: seeded.chatroomId,
        machineId: seeded.machineId,
        workingDir: '/repo/trio-b',
        hostname: 'test-host',
        registeredBy: 'coordinator',
      })
    );
    await setAllTrioFavourites(seeded);

    const preview = await plan(seeded);
    expect(preview.offers).toHaveLength(TRIO_ROLES.length * 2);
    const applied = await applyReviewed(seeded, preview.offers);
    expect(applied).toMatchObject({ outcome: 'complete', appliedCount: 6 });

    // The favourite saves published one event per workspace slot.
    for (const role of TRIO_ROLES) {
      expect(await configEventCountForDir(seeded, role, '/repo/trio')).toBe(1);
      expect(await configEventCountForDir(seeded, role, '/repo/trio-b')).toBe(1);
    }

    const first = await start(seeded);
    expect(first.startReport).toMatchObject({ outcome: 'complete', workspaceCount: 2 });
    const repeat = await start(seeded);
    expect(repeat.startReport).toMatchObject({ outcome: 'complete', workspaceCount: 2 });

    // Neither the first reconfigured start nor the repeat may append events:
    // each slot compares against its own most recent published configuration.
    for (const role of TRIO_ROLES) {
      expect(await configEventCountForDir(seeded, role, '/repo/trio')).toBe(1);
      expect(await configEventCountForDir(seeded, role, '/repo/trio-b')).toBe(1);
    }
  });

  test('fresh repeat start publishes no config event behind 128 sibling directory edits', async () => {
    const seeded = await seedTrio('fav-history-boundary');
    await t.run((ctx) =>
      registerWorkspaceUseCase(ctx, {
        chatroomId: seeded.chatroomId,
        machineId: seeded.machineId,
        workingDir: '/repo/trio-b',
        hostname: 'test-host',
        registeredBy: 'coordinator',
      })
    );
    await setAllTrioFavourites(seeded);

    const preview = await plan(seeded);
    await applyReviewed(seeded, preview.offers);
    expect(await configEventCountForDir(seeded, 'builder', '/repo/trio')).toBe(1);

    // 128 newer events for the same role in the sibling directory. The bounded
    // room/role history scan can no longer reach this slot's original event.
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let index = 0; index < 128; index += 1) {
        await ctx.db.insert('chatroomWorkspaceAgentConfigInbox', {
          machineId: seeded.machineId,
          chatroomId: seeded.chatroomId,
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'opencode-sdk',
          model: `sibling-model-${index}`,
          workingDir: '/repo/trio-b',
          status: 'processed',
          createdAt: now + index,
        });
      }
    });

    // No launch row is left to satisfy command dedup, so a repeat start really
    // re-enters the config publish path.
    await clearStartCommands(seeded);
    const repeat = await start(seeded);
    expect(repeat.startReport?.outcome).toBe('complete');

    expect(await configEventCountForDir(seeded, 'builder', '/repo/trio')).toBe(1);
    expect(await queuedStartCount(seeded)).toBeGreaterThan(0);
  });

  test('a legacy event without a slot key still suppresses a repeat config publish', async () => {
    const seeded = await seedTrio('fav-legacy-event');
    await setAllTrioFavourites(seeded);
    const preview = await plan(seeded);
    await applyReviewed(seeded, preview.offers);

    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_machine_chatroom_role', (q) =>
          q
            .eq('machineId', seeded.machineId)
            .eq('chatroomId', seeded.chatroomId)
            .eq('role', 'builder')
        )
        .order('desc')
        .first();
      if (!row) throw new Error('expected a config event');
      await ctx.db.patch('chatroomWorkspaceAgentConfigInbox', row._id, {
        slotKey: undefined,
      });
    });

    await clearStartCommands(seeded);
    const repeat = await start(seeded);
    expect(repeat.startReport?.outcome).toBe('complete');

    // The fallback legacy read recognises the same effective configuration.
    expect(await configEventCountForDir(seeded, 'builder', '/repo/trio')).toBe(1);
  });

  test('configures every permanent role from its top favourite, then starts and repeats without writes', async () => {
    const seeded = await seedTrio('fav-start-happy');
    await setAllTrioFavourites(seeded);

    const preview = await plan(seeded);
    expect(preview.activeTeam).toEqual({
      teamStructureId: 'trio@1',
      updatedAt: expect.any(Number),
    });
    expect(preview.offers).toEqual(
      expect.arrayContaining(
        TRIO_ROLES.map((role) =>
          expect.objectContaining({
            role,
            kind: 'configure',
            previous: null,
            reason: expect.objectContaining({ code: 'no_saved_configuration' }),
          })
        )
      )
    );
    expect(preview.offers).toHaveLength(3);

    const applied = await applyReviewed(seeded, preview.offers);
    expect(applied).toMatchObject({ outcome: 'complete', appliedCount: 3 });
    expect(await snapshotCount(seeded)).toBe(3);
    for (const role of TRIO_ROLES) expect(await configEventCount(seeded, role)).toBe(1);
    const before = await Promise.all(TRIO_ROLES.map((role) => snapshotFor(seeded, role)));

    // Immediate repeat: no offers, no writes, no events.
    expect((await plan(seeded)).offers).toEqual([]);
    expect(await snapshotCount(seeded)).toBe(3);

    const started = await start(seeded);
    expect(started.startReport).toMatchObject({
      outcome: 'complete',
      workspaceCount: 1,
    });
    if (started.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(started.startReport.permanent).toHaveLength(3);
    for (const slot of started.startReport.permanent) {
      expect(slot.outcome).toBe('requested');
      if (slot.outcome === 'requested') expect(slot.deduplicated).toBe(false);
    }
    expect(started.commandIds).toHaveLength(3);
    expect(new Set(started.commandIds).size).toBe(3);

    // Starting never rewrites snapshots.
    const after = await Promise.all(TRIO_ROLES.map((role) => snapshotFor(seeded, role)));
    expect(after.map((row) => [row?._id, row?.requestedAt])).toEqual(
      before.map((row) => [row?._id, row?.requestedAt])
    );
    // The favourite save already published the config event; start adds none.
    for (const role of TRIO_ROLES) expect(await configEventCount(seeded, role)).toBe(1);

    const queued = await t.query(api.daemon.machineCommandInbox.list, {
      sessionId: seeded.sessionId as never,
      machineId: seeded.machineId,
    });
    const starts = queued.filter((row) => row.command.type === 'agent.requestStart');
    expect(starts).toHaveLength(3);
    for (const row of starts) {
      if (row.command.type !== 'agent.requestStart') continue;
      expect(row.command).toMatchObject({
        model: TEST_MODEL_OPENCODE,
        agentHarness: 'opencode-sdk',
        workingDir: '/repo/trio',
      });
    }

    // Second start dedups onto the same queued commands.
    const repeated = await start(seeded);
    expect(repeated.startReport?.outcome).toBe('complete');
    if (repeated.startReport?.outcome !== 'complete') throw new Error('missing report');
    for (const slot of repeated.startReport.permanent) {
      expect(slot.outcome).toBe('requested');
      if (slot.outcome === 'requested') expect(slot.deduplicated).toBe(true);
    }
    expect(await snapshotCount(seeded)).toBe(3);
    const queuedAgain = await t.query(api.daemon.machineCommandInbox.list, {
      sessionId: seeded.sessionId as never,
      machineId: seeded.machineId,
    });
    expect(queuedAgain.filter((row) => row.command.type === 'agent.requestStart')).toHaveLength(3);
    expect((await plan(seeded)).offers).toEqual([]);
  });

  test('offers a change for a valid different saved configuration and keeps it unchanged when applied again', async () => {
    const seeded = await seedTrio('fav-start-change');
    await setAllTrioFavourites(seeded, TEST_MODEL_OPENCODE);
    await saveSnapshot(seeded, 'builder', seeded.workspaceId, 'older-model');

    const preview = await plan(seeded);
    const builder = preview.offers.find((offer) => offer.role === 'builder');
    expect(builder).toMatchObject({
      kind: 'change',
      previous: { agentHarness: 'opencode-sdk', model: 'older-model' },
      favourite: { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
    });

    const applied = await applyReviewed(seeded, preview.offers);
    expect(applied).toMatchObject({ outcome: 'complete', appliedCount: 3 });

    // Applying the same reviewed pair again is unchanged and writes nothing.
    const repeatPlan = await plan(seeded);
    expect(repeatPlan.offers).toEqual([]);
  });

  test('repairs every unusable saved configuration with its own reason', async () => {
    const cases: { name: string; patch: Record<string, unknown>; code: string }[] = [
      { name: 'incomplete', patch: { model: '' }, code: 'incomplete_saved_configuration' },
      {
        name: 'unregistered',
        patch: { machineId: 'ghost-machine' },
        code: 'saved_machine_unregistered',
      },
      {
        name: 'mismatch',
        patch: { workingDir: '/repo/elsewhere' },
        code: 'saved_workspace_mismatch',
      },
      {
        name: 'uninstalled',
        patch: { agentHarness: 'codex-sdk' },
        code: 'saved_harness_unavailable',
      },
    ];

    for (const testCase of cases) {
      const seeded = await seedTrio(`fav-start-repair-${testCase.name}`);
      await setAllTrioFavourites(seeded);
      await saveSnapshot(seeded, 'builder');
      await patchSnapshot(seeded, 'builder', testCase.patch);

      const offer = (await plan(seeded)).offers.find((candidate) => candidate.role === 'builder');
      expect(offer, testCase.name).toMatchObject({
        kind: 'configure',
        reason: expect.objectContaining({ code: testCase.code }),
      });

      const applied = await applyReviewed(seeded, [offer!]);
      expect(applied, testCase.name).toMatchObject({ outcome: 'complete', appliedCount: 1 });
      const repaired = await snapshotFor(seeded, 'builder');
      expect(repaired, testCase.name).toMatchObject({
        machineId: seeded.machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/repo/trio',
      });
    }
  });

  test('repairs an unowned saved machine and protects a custom-agent snapshot', async () => {
    const seeded = await seedTrio('fav-start-ownership');
    await setAllTrioFavourites(seeded);
    await saveSnapshot(seeded, 'builder');
    await saveSnapshot(seeded, 'specifier');

    const otherSession = await login('fav-start-ownership-other');
    await t.mutation(api.machines.register, {
      sessionId: otherSession as never,
      machineId: 'other-machine',
      hostname: 'other-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: { 'opencode-sdk': [TEST_MODEL_OPENCODE] },
    });
    await patchSnapshot(seeded, 'builder', { machineId: 'other-machine' });
    await patchSnapshot(seeded, 'specifier', { agentType: 'custom' });

    const preview = await plan(seeded);
    expect(preview.offers.find((offer) => offer.role === 'builder')).toMatchObject({
      kind: 'configure',
      reason: expect.objectContaining({ code: 'saved_machine_not_owned' }),
    });
    expect(preview.offers.find((offer) => offer.role === 'specifier')).toMatchObject({
      kind: 'configure',
      reason: expect.objectContaining({ code: 'custom_agent' }),
    });

    // Confirmation refuses to rewrite the protected custom snapshot.
    const specifier = preview.offers.find((offer) => offer.role === 'specifier')!;
    const applied = await applyReviewed(seeded, [specifier]);
    expect(applied).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [
        expect.objectContaining({
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'custom_agent' }),
        }),
      ],
    });
    expect((await snapshotFor(seeded, 'specifier'))?.agentType).toBe('custom');
  });

  test('never falls through to a second favourite: missing or unusable top stops offers', async () => {
    const seeded = await seedTrio('fav-start-top-only');
    await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
      sessionId: seeded.sessionId as never,
      machineId: seeded.machineId,
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
      favorites: [
        { agentHarness: 'codex-sdk', model: 'not-installed' },
        { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
      ],
    });

    expect((await plan(seeded)).offers).toEqual([]);
    const report = await start(seeded);
    if (report.startReport?.outcome !== 'complete') throw new Error('missing report');
    const builder = report.startReport.permanent.find((slot) => slot.role === 'builder');
    expect(builder).toMatchObject({
      outcome: 'not_requested',
      reason: expect.objectContaining({ code: 'favourite_harness_unavailable' }),
    });
  });

  test('reports no favourite and unsupported favourite models as actionable reasons', async () => {
    const seeded = await seedTrio('fav-start-reasons');
    await setFavourite(seeded, 'builder', 'unsupported/model');

    const report = await start(seeded);
    if (report.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(report.startReport.permanent.find((slot) => slot.role === 'builder')).toMatchObject({
      outcome: 'not_requested',
      reason: expect.objectContaining({ code: 'favourite_model_unavailable' }),
    });
    expect(report.startReport.permanent.find((slot) => slot.role === 'coordinator')).toMatchObject({
      outcome: 'not_requested',
      reason: expect.objectContaining({ code: 'no_favourite' }),
    });
    expect((await plan(seeded)).offers).toEqual([]);
  });

  test('isolates workspaces with overlapping roles and labels them distinctly', async () => {
    const seeded = await seedTrio('fav-start-workspaces');
    await setAllTrioFavourites(seeded);
    const second = await t.run((ctx) =>
      registerWorkspaceUseCase(ctx, {
        chatroomId: seeded.chatroomId,
        machineId: seeded.machineId,
        workingDir: '/repo/second',
        hostname: 'test-host',
        registeredBy: 'coordinator',
      })
    );
    await saveSnapshot(seeded, 'builder', second, 'second-model', '/repo/second');

    const preview = await plan(seeded);
    expect(preview.workspaceCount).toBe(2);
    const builderOffers = preview.offers.filter((offer) => offer.role === 'builder');
    expect(builderOffers).toHaveLength(2);
    expect(builderOffers[0].workspaceLabel).not.toBe(builderOffers[1].workspaceLabel);
    // The second workspace has a valid snapshot: only the first offers configure.
    expect(builderOffers.find((offer) => offer.workspaceId === seeded.workspaceId)).toMatchObject({
      kind: 'configure',
    });
    expect(builderOffers.find((offer) => offer.workspaceId === second)).toMatchObject({
      kind: 'change',
    });
  });

  test('reads a matching legacy unscoped snapshot and offers a change', async () => {
    const seeded = await seedTrio('fav-start-legacy');
    await setFavourite(seeded, 'builder', TEST_MODEL_OPENCODE);
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
        requestKey: `${seeded.chatroomId}:trio@1:builder`,
        requestId: 'legacy-request',
        commandId: 'legacy-command',
        chatroomId: seeded.chatroomId,
        teamStructureId: 'trio@1',
        role: 'builder',
        agentType: 'remote',
        machineId: seeded.machineId,
        agentHarness: 'opencode-sdk',
        model: 'legacy-model',
        workingDir: '/repo/trio',
        reason: 'user.config',
        wantResume: false,
        requestedBy: seeded.userId,
        requestedAt: Date.now(),
      });
    });

    const offer = (await plan(seeded)).offers.find((candidate) => candidate.role === 'builder');
    expect(offer).toMatchObject({
      kind: 'change',
      previous: { agentHarness: 'opencode-sdk', model: 'legacy-model' },
      favourite: { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
    });
    const applied = await applyReviewed(seeded, [offer!]);
    expect(applied).toMatchObject({ outcome: 'complete', appliedCount: 1 });
    expect((await snapshotFor(seeded, 'builder'))?.model).toBe(TEST_MODEL_OPENCODE);
  });

  test('does not substitute a snapshot scoped to a different workspace', async () => {
    const seeded = await seedTrio('fav-start-foreign');
    await setAllTrioFavourites(seeded);
    await saveSnapshot(seeded, 'builder', seeded.workspaceId);
    const second = await t.run((ctx) =>
      registerWorkspaceUseCase(ctx, {
        chatroomId: seeded.chatroomId,
        machineId: seeded.machineId,
        workingDir: '/repo/second',
        hostname: 'test-host',
        registeredBy: 'coordinator',
      })
    );

    const offer = (await plan(seeded)).offers.find(
      (candidate) => candidate.role === 'builder' && candidate.workspaceId === second
    );
    expect(offer).toMatchObject({
      kind: 'configure',
      previous: null,
      reason: expect.objectContaining({ code: 'no_saved_configuration' }),
    });
  });

  test('optional roles get no start-all offer and never appear in startReport', async () => {
    const seeded = await seedTrio('fav-start-optional');
    await setAllTrioFavourites(seeded);
    await setFavourite(seeded, 'architect', TEST_MODEL_OPENCODE);

    const preview = await plan(seeded);
    expect(preview.offers.map((offer) => offer.role)).not.toContain('architect');
    await applyReviewed(seeded, preview.offers);

    const report = await start(seeded);
    if (report.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(report.startReport.permanent.map((slot) => slot.role)).not.toContain('architect');
    expect(report.startReport.permanent).toHaveLength(3);
  });

  test('applies an optional role offer when its valid configuration differs', async () => {
    const seeded = await seedTrio('fav-start-optional-change');
    await setAllTrioFavourites(seeded);
    await saveSnapshot(seeded, 'architect', seeded.workspaceId, 'older-model');
    await setFavourite(seeded, 'architect', TEST_MODEL_OPENCODE);

    const offer = (await plan(seeded)).offers.find((candidate) => candidate.role === 'architect');
    expect(offer).toMatchObject({ kind: 'change' });
    const applied = await applyReviewed(seeded, [offer!]);
    expect(applied).toMatchObject({ outcome: 'complete', appliedCount: 1 });
    expect((await snapshotFor(seeded, 'architect'))?.model).toBe(TEST_MODEL_OPENCODE);
  });

  test('returns stale_team when the assignment changed after the plan', async () => {
    const seeded = await seedTrio('fav-start-stale');
    await setAllTrioFavourites(seeded);
    const preview = await plan(seeded);
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'solo@1',
    });

    const applied = await t.mutation(api.agents.applyTopAgentFavorites, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      mode: 'start',
      expectedTeam: preview.activeTeam!,
      reviewed: preview.offers.map((offer) => ({
        role: offer.role,
        workspaceId: offer.workspaceId,
        favourite: offer.favourite,
        expectedRequestId: offer.expectedRequestId,
      })),
    });
    expect(applied.outcome).toBe('stale_team');
    expect(await snapshotCount(seeded)).toBe(0);
  });

  test('rejects a reviewed favourite that changed and a changed snapshot', async () => {
    const seeded = await seedTrio('fav-start-conflicts');
    await setAllTrioFavourites(seeded);
    const preview = await plan(seeded);
    const builder = preview.offers.find((offer) => offer.role === 'builder')!;

    await setFavourite(seeded, 'builder', 'anthropic/claude');
    const changedFavourite = await applyReviewed(seeded, [builder]);
    expect(changedFavourite).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [
        expect.objectContaining({
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'favourite_changed' }),
        }),
      ],
    });

    await setAllTrioFavourites(seeded);
    const fresh = await plan(seeded);
    const builderOffer = fresh.offers.find((offer) => offer.role === 'builder')!;
    await saveSnapshot(seeded, 'builder', seeded.workspaceId, 'drifted-model');
    const changedSnapshot = await applyReviewed(seeded, [builderOffer]);
    expect(changedSnapshot).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [
        expect.objectContaining({
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'configuration_changed' }),
        }),
      ],
    });
  });

  test('an equivalent valid configuration is unchanged even when the snapshot id differs', async () => {
    const seeded = await seedTrio('fav-start-unchanged');
    await setAllTrioFavourites(seeded);
    const preview = await plan(seeded);
    const builder = preview.offers.find((offer) => offer.role === 'builder')!;

    // A rewrite with an identical effective config must still be "unchanged".
    await saveSnapshot(seeded, 'builder');
    const applied = await applyReviewed(seeded, [builder]);
    expect(applied).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [expect.objectContaining({ outcome: 'unchanged' })],
    });
    expect(await snapshotCount(seeded)).toBe(1);
  });

  test('applying and starting do not change the favourite rows', async () => {
    const seeded = await seedTrio('fav-start-retention');
    await setAllTrioFavourites(seeded);
    const before = await favouriteRows(seeded);
    const preview = await plan(seeded);
    await applyReviewed(seeded, preview.offers);
    await start(seeded);
    const after = await favouriteRows(seeded);
    expect(after).toEqual(before);
  });

  test('trio -> solo -> trio reactivates the trio snapshots and keeps another room intact', async () => {
    const seeded = await seedTrio('fav-round-trip');
    const TRIO_MODEL = 'trio/model';
    const SOLO_MODEL = 'solo/model';
    const OTHER_MODEL = 'other/model';

    for (const role of TRIO_ROLES) {
      await setFavourite(seeded, role, TRIO_MODEL);
      await saveSnapshot(seeded, role, seeded.workspaceId, TRIO_MODEL, '/repo/trio');
    }

    // A second room on the same machine keeps its own duo favourites and
    // snapshots; the round trip must not rewrite either.
    const otherChatroomId = await t.mutation(api.chatrooms.create, {
      sessionId: seeded.sessionId as never,
      teamStructureId: 'duo@1',
    });
    const otherWorkspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: seeded.sessionId as never,
      chatroomId: otherChatroomId,
      machineId: seeded.machineId,
      workingDir: '/repo/other',
      hostname: 'test-host',
      registeredBy: 'planner',
    });
    const otherRoom: Seeded = {
      ...seeded,
      chatroomId: otherChatroomId,
      workspaceId: otherWorkspaceId,
    };
    for (const role of ['planner', 'builder']) {
      await setFavouriteForTeam(otherRoom, 'duo', role, OTHER_MODEL);
      await saveSnapshot(otherRoom, role, otherWorkspaceId, OTHER_MODEL, '/repo/other');
    }
    const favouritesBefore = await favouriteRows(seeded);
    const otherSnapshotsBefore = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', otherChatroomId))
        .collect()
    );

    // trio -> solo, saving a distinct solo snapshot.
    await switchTeam(seeded, 'solo@1');
    await completeMarkedStops(seeded);
    await t.mutation(api.agents.saveConfig, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      workspaceId: seeded.workspaceId,
      role: 'solo',
      machineId: seeded.machineId,
      agentHarness: 'opencode-sdk',
      model: SOLO_MODEL,
      workingDir: '/repo/trio',
    });

    // solo -> trio: both per-team snapshots stay distinct.
    await switchTeam(seeded, 'trio@1');
    await completeMarkedStops(seeded);
    expect((await snapshotForTeam(seeded, 'trio@1', 'builder'))?.model).toBe(TRIO_MODEL);
    expect((await snapshotForTeam(seeded, 'solo@1', 'solo'))?.model).toBe(SOLO_MODEL);

    // Reactivation requests exactly the trio roles with the trio configuration,
    // never the solo team's saved configuration.
    const report = await start(seeded);
    expect(report.startReport).toMatchObject({ outcome: 'complete' });
    const commands = await queuedStartCommands(seeded);
    expect(
      commands.map((command) => (command.type === 'agent.requestStart' ? command.role : '')).sort()
    ).toEqual([...TRIO_ROLES].sort());
    for (const command of commands) {
      if (command.type !== 'agent.requestStart') continue;
      expect(command.agentHarness).toBe('opencode-sdk');
      expect(command.model).toBe(TRIO_MODEL);
    }

    // The other room's favourites and snapshots are untouched.
    expect(await favouriteRows(seeded)).toEqual(favouritesBefore);
    const otherSnapshotsAfter = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', otherChatroomId))
        .collect()
    );
    expect(otherSnapshotsAfter).toEqual(otherSnapshotsBefore);
  });

  test('requests an already-waiting permanent role from the projection-blind plan', async () => {
    const seeded = await seedTrio('fav-start-online');
    await setAllTrioFavourites(seeded);
    await t.run((ctx) =>
      projectAgentRoleStatusReadModel(ctx, {
        chatroomId: seeded.chatroomId,
        workspaceId: seeded.workspaceId,
        role: 'builder',
        event: { status: 'waiting' },
        observedPid: 4242,
        observedAt: Date.now(),
        sourceMachineId: seeded.machineId,
        sourceEventAt: Date.now(),
        sourceRevisionKey: 'fav-start-online',
        skipLaunchRequestLookup: true,
      })
    );

    const preview = await plan(seeded);
    expect(preview.offers.map((offer) => offer.role)).toContain('builder');
    const saved = await applyReviewed(seeded, preview.offers);
    expect(saved.outcome).toBe('complete');

    const report = await start(seeded);
    if (report.startReport?.outcome !== 'complete') throw new Error('missing report');
    expect(report.startReport.permanent.find((slot) => slot.role === 'builder')).toMatchObject({
      outcome: 'requested',
    });
    expect(await queuedStartCount(seeded)).toBe(3);
  });

  test('returns an empty start plan for a room without an assignment', async () => {
    const seeded = await seedTrio('fav-start-unassigned', { withWorkspace: false });
    await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', seeded.chatroomId))
        .first()
        .then(async (row) => {
          if (row) await ctx.db.delete('chatroom_activeTeamStructures', row._id);
        })
    );
    const preview = await plan(seeded);
    expect(preview).toEqual({ activeTeam: null, workspaceCount: 0, offers: [] });
  });

  test('apply fails every changed role while the room-wide team stop is pending', async () => {
    const seeded = await seedTrio('fav-apply-stop-pending');
    await setAllTrioFavourites(seeded);
    await saveSnapshot(seeded, 'builder', seeded.workspaceId, 'older-model');
    await saveSnapshot(seeded, 'specifier', seeded.workspaceId, 'older-model');
    await seedStatusRow(seeded, 'builder', 'working', 900);

    // A real switch leaves the shared `builder` row stopping and keeps the
    // room-wide marked stop outstanding when the switch returns to trio.
    await switchTeam(seeded, 'duo@1');
    await switchTeam(seeded, 'trio@1');

    const preview = await applyPlan(seeded);
    const builder = preview.offers.find((offer) => offer.role === 'builder');
    const specifier = preview.offers.find((offer) => offer.role === 'specifier');
    expect(builder).toMatchObject({ kind: 'candidate' });
    expect(specifier).toMatchObject({ kind: 'candidate' });

    const applied = await applyReviewed(seeded, [builder!, specifier!], 'apply');
    expect(applied).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: expect.arrayContaining([
        expect.objectContaining({
          role: 'builder',
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'team_stop_pending' }),
        }),
        expect.objectContaining({
          role: 'specifier',
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'team_stop_pending' }),
        }),
      ]),
    });
    // Every changed slot keeps its old snapshot while the barrier is pending.
    expect((await snapshotFor(seeded, 'builder'))?.model).toBe('older-model');
    expect((await snapshotFor(seeded, 'specifier'))?.model).toBe('older-model');
  });

  test('apply preview lists an invalid top favourite and apply returns its validator reason', async () => {
    const seeded = await seedTrio('fav-apply-invalid-top');
    await setFavourite(seeded, 'builder', 'uninstalled-model', 'codex-sdk');

    const applyPreview = await applyPlan(seeded);
    const builder = applyPreview.offers.find((offer) => offer.role === 'builder');
    expect(builder).toMatchObject({
      kind: 'candidate',
      favourite: { agentHarness: 'codex-sdk', model: 'uninstalled-model' },
    });
    expect((await plan(seeded)).offers.map((offer) => offer.role)).not.toContain('builder');

    const applied = await applyReviewed(seeded, [builder!], 'apply');
    expect(applied).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [
        expect.objectContaining({
          role: 'builder',
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'favourite_harness_unavailable' }),
        }),
      ],
    });
    expect(await snapshotCount(seeded)).toBe(0);
  });

  test('apply preview surfaces an inactive workspace instead of throwing', async () => {
    const seeded = await seedTrio('fav-apply-inactive');
    const removed = await t.run((ctx) =>
      registerWorkspaceUseCase(ctx, {
        chatroomId: seeded.chatroomId,
        machineId: seeded.machineId,
        workingDir: '/repo/removed',
        hostname: 'test-host',
        registeredBy: 'coordinator',
      })
    );
    await t.run((ctx) => ctx.db.patch('chatroom_workspaces', removed, { removedAt: Date.now() }));

    const result = await applyPlan(seeded, removed);
    expect(result.offers).toEqual([]);
    expect(result.unavailable).toMatchObject({ code: 'inactive_workspace' });
  });

  test('start confirmation refuses an unconfigured optional role that preview never offers', async () => {
    const seeded = await seedTrio('fav-confirm-optional');
    await setFavourite(seeded, 'architect', TEST_MODEL_OPENCODE);

    const preview = await plan(seeded);
    expect(preview.offers.map((offer) => offer.role)).not.toContain('architect');

    const applied = await applyReviewed(seeded, [
      {
        role: 'architect',
        workspaceId: seeded.workspaceId,
        workspaceLabel: 'laptop:/repo',
        kind: 'configure',
        favourite: { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
        previous: null,
        expectedRequestId: null,
      },
    ]);
    expect(applied).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [
        expect.objectContaining({
          role: 'architect',
          outcome: 'failed',
          reason: {
            code: 'no_saved_configuration',
            message: 'Optional roles are not configured by start-all',
          },
        }),
      ],
    });
    expect(await snapshotCount(seeded)).toBe(0);
  });

  test('a live queued start hides the offer and confirmation refuses the slot', async () => {
    const seeded = await seedTrio('fav-confirm-live-start');
    await setAllTrioFavourites(seeded);
    const preview = await plan(seeded);
    const builder = preview.offers.find((offer) => offer.role === 'builder');
    expect(builder).toBeDefined();

    // The slot becomes starting between preview and confirm.
    const commandId = await enqueueLiveStart(seeded);
    expect((await plan(seeded)).offers.map((offer) => offer.role)).not.toContain('builder');

    const applied = await applyReviewed(seeded, [builder!]);
    expect(applied).toMatchObject({
      outcome: 'complete',
      appliedCount: 0,
      slots: [
        expect.objectContaining({
          role: 'builder',
          outcome: 'failed',
          reason: expect.objectContaining({ code: 'start_pending' }),
        }),
      ],
    });
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', commandId))
    ).not.toBeNull();
    expect(await snapshotFor(seeded, 'builder')).toBeNull();
  });

  test('an oversize room returns the typed pair-budget error with zero writes', async () => {
    const seeded = await seedTrio('fav-pair-budget');
    // Trio has 10 static roles, so 13 workspaces is 130 pairs.
    for (let i = 1; i < 13; i++) {
      await t.run((ctx) =>
        registerWorkspaceUseCase(ctx, {
          chatroomId: seeded.chatroomId,
          machineId: seeded.machineId,
          workingDir: `/repo/pair-${i}`,
          hostname: 'test-host',
          registeredBy: 'coordinator',
        })
      );
    }

    await expect(plan(seeded)).rejects.toMatchObject({
      data: { code: 'AGENT_OPERATION_LIMIT' },
    });
    await expect(
      t.mutation(api.agents.requestChatroomAgentOperation, {
        sessionId: seeded.sessionId as never,
        chatroomId: seeded.chatroomId,
        operation: 'start',
      })
    ).rejects.toMatchObject({ data: { code: 'AGENT_OPERATION_LIMIT' } });
    expect(await snapshotCount(seeded)).toBe(0);
    expect(await queuedStartCount(seeded)).toBe(0);
  });

  test('a Trio to Trio v2 switch offers the migrated top favourites for coordinator, prime, and refine', async () => {
    const seeded = await seedTrio('fav-trio-migration');
    await setFavourite(seeded, 'coordinator', TEST_MODEL_OPENCODE);
    await setFavourite(seeded, 'builder', TEST_MODEL_OPENCODE);
    await setFavourite(seeded, 'specifier', TEST_MODEL_OPENCODE);
    // An ephemeral favourite migrates too, but an optional role gets no start-all offer.
    await setFavourite(seeded, 'architect', TEST_MODEL_OPENCODE);

    const before = await plan(seeded);
    expect(before.offers.map((offer) => offer.role).sort()).toEqual([
      'builder',
      'coordinator',
      'specifier',
    ]);

    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'trio-v2@1',
      confirmation: 'if-idle',
    });
    expect(switched).toMatchObject({ outcome: 'switched' });

    const preview = await plan(seeded);
    expect(preview.offers.map((offer) => offer.role).sort()).toEqual([
      'coordinator',
      'prime',
      'refine',
    ]);
    for (const offer of preview.offers) {
      expect(offer).toMatchObject({
        kind: 'configure',
        favourite: { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
      });
    }
  });
});
