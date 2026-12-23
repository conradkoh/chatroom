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

import { TRIO_TO_TRIO_V2_FAVOURITE_ROLE_MAP } from './trio-favourite-carryover';
import { updateTeam } from './update-team';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { buildMachineFavoriteScopeKey } from '../../../../convex/utils/machineFavoriteScopeKey';
import { t } from '../../../../test.setup';
import {
  createTestSession,
  registerMachineWithDaemon,
} from '../../../../tests/helpers/integration';
import {
  enqueueMachineCommand,
  TEAM_SWITCH_STOP_DEADLINE,
} from '../machine/enqueue-machine-command';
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

/** One Convex-owned pending start: the only activity signal a switch decides from. */
async function enqueuePendingStart(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string,
  role = 'builder'
) {
  await t.run((ctx) =>
    enqueueMachineCommand(ctx, {
      machineId,
      command: {
        type: 'agent.requestStart',
        requestId: unique('start-request'),
        chatroomId,
        role,
        agentHarness: 'opencode-sdk',
        model: 'start-model',
        workingDir,
        reason: 'user.start',
        wantResume: false,
      },
    })
  );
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

async function createTrioRoom(sessionId: SessionId) {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
}

type FavouriteEntry = { agentHarness: 'opencode-sdk' | 'codex-sdk'; model: string };

/** The Trio to Trio v2 role mapping, pinned independently of the implementation. */
const EXPECTED_ROLE_MAP = [
  { from: 'coordinator', to: 'coordinator' },
  { from: 'builder', to: 'prime' },
  { from: 'specifier', to: 'refine' },
  { from: 'architect', to: 'architect' },
  { from: 'prompt-engineer', to: 'prompt-engineer' },
  { from: 'product-manager', to: 'product-manager' },
  { from: 'researcher', to: 'researcher' },
  { from: 'triage', to: 'triage' },
  { from: 'reviewer', to: 'reviewer' },
  { from: 'uiux-engineer', to: 'uiux-engineer' },
] as const;

function trioFavorite(role: string, machine: string): FavouriteEntry[] {
  return [
    { agentHarness: 'opencode-sdk', model: `${machine}-${role}-top` },
    { agentHarness: 'codex-sdk', model: `${machine}-${role}-second` },
  ];
}

async function seedFavourite(input: {
  userId: Id<'users'>;
  machineId: string;
  teamRoleKey: string;
  favorites: FavouriteEntry[];
  updatedAt?: number;
}): Promise<Id<'chatroom_machineConfigFavorites'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_machineConfigFavorites', {
      userId: input.userId,
      machineId: input.machineId,
      teamRoleKey: input.teamRoleKey,
      favorites: input.favorites,
      updatedAt: input.updatedAt ?? Date.now(),
    })
  );
}

async function favouriteRows(userId: Id<'users'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineConfigFavorites')
      .withIndex('by_user_machine_teamRole', (q) => q.eq('userId', userId))
      .collect()
  );
}

/** The canonical Trio v2 target rows of one machine, keyed by scope key. */
async function trioV2FavouritesByKey(userId: Id<'users'>, machineId: string) {
  const rows = await favouriteRows(userId);
  const byKey = new Map<string, FavouriteEntry[]>();
  for (const row of rows) {
    if (row.machineId !== machineId) continue;
    if (!row.teamRoleKey.startsWith('team_trio-v2#role_')) continue;
    byKey.set(row.teamRoleKey, row.favorites);
  }
  return byKey;
}

async function trioMigrationAnsweredAt(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const room = await ctx.db.get('chatroom_rooms', chatroomId);
    return room?.trioMigrationAnsweredAt ?? null;
  });
}

async function trioV2TargetRows(userId: Id<'users'>) {
  return (await favouriteRows(userId)).filter((row) => row.teamRoleKey.startsWith('team_trio-v2#'));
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

  test('if-idle with a pending start requires confirmation and writes nothing', async () => {
    const { sessionId } = await createTestSession(unique('utu-guard'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineId = unique('machine');
    await registerMachineWithDaemon(sessionId, machineId);
    const workspaceId = await registerWorkspace(chatroomId, machineId, '/test/guard');
    // A status row alone is daemon-fed projection state: it never blocks a switch.
    await seedStatusRow({
      chatroomId,
      role: 'builder',
      status: 'working',
      machineId,
      workspaceId,
      observedPid: 123,
    });
    await enqueuePendingStart(chatroomId, machineId, '/test/guard');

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

  test('confirmed switch records one marked stop per machine, keeps status rows, and queues team-switch actions', async () => {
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
    // Legacy un-scoped departed row must stay untouched as well.
    await seedStatusRow({
      chatroomId,
      role: 'coordinator',
      status: 'waiting',
      machineId: machineB,
    });
    await enqueuePendingStart(chatroomId, machineA, '/test/a');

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
    // The switch writes no status row: the daemon stop completion projects the
    // stopped targets offline.
    expect(rows).toHaveLength(5);
    expect(rows.find((row) => row.role === 'builder')?.status).toBe('working');
    expect(
      rows
        .filter((row) => row.role === 'solo')
        .map((row) => row.status)
        .sort()
    ).toEqual(['waiting', 'working']);

    const teamSwitchCommands = await t.run(async (ctx) => {
      const rows = await Promise.all(
        [machineA, machineB].map((machineId) =>
          ctx.db
            .query('chatroom_machineCommandInbox')
            .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
            .collect()
        )
      );
      return rows
        .flat()
        .filter(
          (row) => row.command.type === 'team_switch' && row.command.chatroomId === chatroomId
        );
    });
    expect(teamSwitchCommands).toHaveLength(2);
    expect(new Set(teamSwitchCommands.map((row) => row.machineId))).toEqual(
      new Set([machineA, machineB])
    );
    for (const command of teamSwitchCommands) {
      expect(command.command).toMatchObject({
        type: 'team_switch',
        chatroomId,
        entryPointRole: 'solo',
      });
      expect(typeof command.seq).toBe('number');
    }

    // The backend writes no task status: each daemon reassigns its own tasks
    // from the team_switch action and projects the new assignee.
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBe('builder');
  });

  test('a switch while a stop barrier is outstanding reuses it and queues a new team-switch action', async () => {
    const { sessionId } = await createTestSession(unique('utu-switch-barrier'));
    const chatroomId = await createRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineId = unique('machine');
    await registerMachineWithDaemon(sessionId, machineId);
    await registerWorkspace(chatroomId, machineId, '/test/a');

    const first = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'solo@1',
        confirmation: 'explicit',
      })
    );
    expect(first.outcome).toBe('switched');
    const second = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'duo@1',
        confirmation: 'explicit',
      })
    );
    expect(second.outcome).toBe('switched');
    if (first.outcome !== 'switched' || second.outcome !== 'switched') {
      throw new Error('expected switched');
    }
    expect(second.commandIds).toEqual(first.commandIds);

    const teamSwitchActions = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
        .order('asc')
        .collect();
      return rows
        .filter(
          (row) => row.command.type === 'team_switch' && row.command.chatroomId === chatroomId
        )
        .map((row) => row.command);
    });
    expect(teamSwitchActions).toEqual([
      { type: 'team_switch', chatroomId, entryPointRole: 'solo' },
      { type: 'team_switch', chatroomId, entryPointRole: 'planner' },
    ]);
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

  test('exports the ten-role Trio to Trio v2 favourite mapping', () => {
    expect(TRIO_TO_TRIO_V2_FAVOURITE_ROLE_MAP).toEqual(EXPECTED_ROLE_MAP);
  });

  test('copies every mapped Trio favourite in order on every owner machine and records the answer', async () => {
    const { sessionId } = await createTestSession(unique('utu-fav-map'));
    const chatroomId = await createTrioRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineA = unique('machine-a');
    const machineB = unique('machine-b');

    for (const { from } of EXPECTED_ROLE_MAP) {
      await seedFavourite({
        userId,
        machineId: machineA,
        teamRoleKey: buildMachineFavoriteScopeKey('trio', from),
        favorites: trioFavorite(from, machineA),
      });
    }
    // A source row outside the mapping must never grow a target row.
    await seedFavourite({
      userId,
      machineId: machineA,
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'unmapped'),
      favorites: [{ agentHarness: 'opencode-sdk', model: `${machineA}-unmapped` }],
    });
    // Machine B holds only one mapped Trio scope.
    await seedFavourite({
      userId,
      machineId: machineB,
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
      favorites: [{ agentHarness: 'opencode-sdk', model: `${machineB}-builder` }],
    });
    // A non-empty Trio v2 target stays unchanged; an empty one is filled in place.
    await seedFavourite({
      userId,
      machineId: machineA,
      teamRoleKey: buildMachineFavoriteScopeKey('trio-v2', 'coordinator'),
      favorites: [{ agentHarness: 'codex-sdk', model: 'existing-trio-v2' }],
    });
    const emptyPrimeRowId = await seedFavourite({
      userId,
      machineId: machineA,
      teamRoleKey: buildMachineFavoriteScopeKey('trio-v2', 'prime'),
      favorites: [],
    });

    const sourcesBefore = (await favouriteRows(userId)).filter((row) =>
      row.teamRoleKey.startsWith('team_trio#role_')
    );

    const result = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId,
        userId,
        teamStructureId: 'trio-v2@1',
        confirmation: 'if-idle',
      })
    );

    expect(result.outcome).toBe('switched');
    const active = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first()
    );
    expect(active?.teamStructureId).toBe('trio-v2@1');

    const targetA = await trioV2FavouritesByKey(userId, machineA);
    for (const { from, to } of EXPECTED_ROLE_MAP) {
      const expectedTarget =
        to === 'coordinator'
          ? [{ agentHarness: 'codex-sdk', model: 'existing-trio-v2' }]
          : trioFavorite(from, machineA);
      expect(targetA.get(buildMachineFavoriteScopeKey('trio-v2', to))).toEqual(expectedTarget);
    }
    expect(targetA.has(buildMachineFavoriteScopeKey('trio-v2', 'unmapped'))).toBe(false);

    const targetB = await trioV2FavouritesByKey(userId, machineB);
    expect(targetB.size).toBe(1);
    expect(targetB.get(buildMachineFavoriteScopeKey('trio-v2', 'prime'))).toEqual([
      { agentHarness: 'opencode-sdk', model: `${machineB}-builder` },
    ]);

    // The empty target row was patched in place, never duplicated.
    const primeRows = (await favouriteRows(userId)).filter(
      (row) =>
        row.machineId === machineA &&
        row.teamRoleKey === buildMachineFavoriteScopeKey('trio-v2', 'prime')
    );
    expect(primeRows.map((row) => row._id)).toEqual([emptyPrimeRowId]);

    // Source rows are unchanged.
    const sourcesAfter = (await favouriteRows(userId)).filter((row) =>
      row.teamRoleKey.startsWith('team_trio#role_')
    );
    expect(sourcesAfter).toEqual(sourcesBefore);

    expect(await trioMigrationAnsweredAt(chatroomId)).toEqual(expect.any(Number));
  });

  test('uses a legacy Trio source, prefers the canonical source, and repeats safely', async () => {
    const { sessionId } = await createTestSession(unique('utu-fav-legacy'));
    const chatroomId = await createTrioRoom(sessionId);
    const userId = await ownerOf(chatroomId);
    const machineId = unique('machine');

    // The canonical source wins over a newer legacy row for the same scope.
    const canonicalCoordinator: FavouriteEntry[] = [
      { agentHarness: 'opencode-sdk', model: 'canonical-coordinator' },
    ];
    await seedFavourite({
      userId,
      machineId,
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'coordinator'),
      favorites: canonicalCoordinator,
      updatedAt: 100,
    });
    await seedFavourite({
      userId,
      machineId,
      teamRoleKey: 'chatroom_old#team_trio#role_coordinator',
      favorites: [{ agentHarness: 'codex-sdk', model: 'legacy-coordinator' }],
      updatedAt: 500,
    });

    // A legacy-only scope maps to its Trio v2 target; the newest legacy row wins.
    await seedFavourite({
      userId,
      machineId,
      teamRoleKey: 'chatroom_old#team_trio#role_builder',
      favorites: [{ agentHarness: 'opencode-sdk', model: 'legacy-builder-old' }],
      updatedAt: 100,
    });
    await seedFavourite({
      userId,
      machineId,
      teamRoleKey: 'chatroom_new#team_trio#role_builder',
      favorites: [{ agentHarness: 'opencode-sdk', model: 'legacy-builder-new' }],
      updatedAt: 200,
    });
    await seedFavourite({
      userId,
      machineId,
      teamRoleKey: 'chatroom_old#team_trio#role_specifier',
      favorites: [{ agentHarness: 'opencode-sdk', model: 'legacy-specifier' }],
      updatedAt: 150,
    });

    const switchToTrioV2 = () =>
      t.run((ctx) =>
        updateTeam(ctx, {
          chatroomId,
          userId,
          teamStructureId: 'trio-v2@1',
          confirmation: 'if-idle',
        })
      );

    expect((await switchToTrioV2()).outcome).toBe('switched');
    const firstAnswer = await trioMigrationAnsweredAt(chatroomId);
    expect(firstAnswer).toEqual(expect.any(Number));
    const targets = await trioV2FavouritesByKey(userId, machineId);
    expect(targets.get(buildMachineFavoriteScopeKey('trio-v2', 'coordinator'))).toEqual(
      canonicalCoordinator
    );
    expect(targets.get(buildMachineFavoriteScopeKey('trio-v2', 'prime'))).toEqual([
      { agentHarness: 'opencode-sdk', model: 'legacy-builder-new' },
    ]);
    expect(targets.get(buildMachineFavoriteScopeKey('trio-v2', 'refine'))).toEqual([
      { agentHarness: 'opencode-sdk', model: 'legacy-specifier' },
    ]);

    // Every legacy source row keeps its content.
    const legacySources = (await favouriteRows(userId))
      .filter((row) => row.teamRoleKey.startsWith('chatroom_'))
      .sort((left, right) => left.teamRoleKey.localeCompare(right.teamRoleKey));
    expect(legacySources.map((row) => [row.teamRoleKey, row.favorites])).toEqual([
      [
        'chatroom_new#team_trio#role_builder',
        [{ agentHarness: 'opencode-sdk', model: 'legacy-builder-new' }],
      ],
      [
        'chatroom_old#team_trio#role_builder',
        [{ agentHarness: 'opencode-sdk', model: 'legacy-builder-old' }],
      ],
      [
        'chatroom_old#team_trio#role_coordinator',
        [{ agentHarness: 'codex-sdk', model: 'legacy-coordinator' }],
      ],
      [
        'chatroom_old#team_trio#role_specifier',
        [{ agentHarness: 'opencode-sdk', model: 'legacy-specifier' }],
      ],
    ]);

    // Returning to Trio and repeating the switch changes no row and adds none.
    expect(
      (
        await t.run((ctx) =>
          updateTeam(ctx, {
            chatroomId,
            userId,
            teamStructureId: 'trio@1',
            confirmation: 'if-idle',
          })
        )
      ).outcome
    ).toBe('switched');
    const beforeRepeat = await favouriteRows(userId);
    expect((await switchToTrioV2()).outcome).toBe('switched');
    expect(await favouriteRows(userId)).toEqual(beforeRepeat);
    // The answered record is written once and never moves on a repeat switch.
    expect(await trioMigrationAnsweredAt(chatroomId)).toBe(firstAnswer);
  });

  test('other transitions do not copy favourites or record an answer', async () => {
    const duoCase = await createTestSession(unique('utu-nocopy-duo'));
    const duoRoomId = await createRoom(duoCase.sessionId);
    const duoOwnerId = await ownerOf(duoRoomId);
    await seedFavourite({
      userId: duoOwnerId,
      machineId: unique('machine'),
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
      favorites: trioFavorite('builder', 'duo'),
    });

    const toTrioV2 = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId: duoRoomId,
        userId: duoOwnerId,
        teamStructureId: 'trio-v2@1',
        confirmation: 'if-idle',
      })
    );
    expect(toTrioV2.outcome).toBe('switched');
    expect(await trioV2TargetRows(duoOwnerId)).toEqual([]);
    expect(await trioMigrationAnsweredAt(duoRoomId)).toBeNull();

    const trioCase = await createTestSession(unique('utu-nocopy-trio'));
    const trioRoomId = await createTrioRoom(trioCase.sessionId);
    const trioOwnerId = await ownerOf(trioRoomId);
    await seedFavourite({
      userId: trioOwnerId,
      machineId: unique('machine'),
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
      favorites: trioFavorite('builder', 'solo'),
    });

    const toSolo = await t.run((ctx) =>
      updateTeam(ctx, {
        chatroomId: trioRoomId,
        userId: trioOwnerId,
        teamStructureId: 'solo@1',
        confirmation: 'if-idle',
      })
    );
    expect(toSolo.outcome).toBe('switched');
    expect(await trioV2TargetRows(trioOwnerId)).toEqual([]);
    expect(await trioMigrationAnsweredAt(trioRoomId)).toBeNull();
  });
});
