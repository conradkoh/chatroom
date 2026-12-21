/**
 * Public-function proof for the apply-to-machine plan and apply.
 *
 * Drives `applyToMachine.getApplyToMachinePlan` and `applyToMachine.applyToMachine`
 * only. Chatrooms, workspaces and snapshots are seeded through public mutations
 * where the production flow can produce them; `t.run` seeds the rows production
 * cannot create directly (custom-agent snapshots, incomplete snapshots, status
 * rows, pending team-switch stops, tasks, and other-machine/other-user rows).
 */

import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { AgentHarness } from '../src/domain/entities/agent';
import { getTeamStructure } from '../src/domain/entities/team-presets';
import { APPLY_TO_MACHINE_BUDGET } from '../src/domain/usecase/agent/agent-operation-limits';
import { TEAM_STOP_PENDING_MESSAGE } from '../src/domain/usecase/agent/apply-agent-config';
import { APPLY_TO_MACHINE_MESSAGES } from '../src/domain/usecase/agent/apply-to-machine';
import {
  applyToMachineSourceDigest,
  decodeApplyToMachineToken,
  encodeApplyToMachineToken,
} from '../src/domain/usecase/agent/apply-to-machine-token';

type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;
type StatusValue = 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';

interface Actor {
  sessionId: SessionId;
  userId: Id<'users'>;
  machineId: string;
}

interface RoomSeed {
  chatroomId: ChatroomId;
  workspaceId: WorkspaceId;
  workingDir: string;
}

const HARNESS_MODELS = {
  'opencode-sdk': ['openai/gpt-4', 'anthropic/claude'],
  'codex-sdk': [] as string[],
};

const ROLE_DEFAULT_MODEL = 'openai/gpt-4';

const TRIO_ROLES = getTeamStructure({ teamId: 'trio@1' }).roles.map(({ role }) => role);

// ─── Helpers ────────────────────────────────────────────────────────────────

async function expectConvexErrorCode(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(ConvexError);
  expect((error as ConvexError).data).toMatchObject({ code });
}

async function registerMachine(actor: Actor, machineId: string): Promise<void> {
  await t.mutation(api.machines.register, {
    sessionId: actor.sessionId,
    machineId,
    hostname: `${machineId}-host`,
    os: 'linux',
    availableHarnesses: ['opencode-sdk', 'codex-sdk'],
    availableModels: HARNESS_MODELS,
  });
}

async function seedActor(tag: string): Promise<Actor> {
  const sessionId = `apply-session-${tag}` as SessionId;
  const machineId = `apply-machine-${tag}`;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  const actor: Actor = { sessionId, userId: login.userId as Id<'users'>, machineId };
  await registerMachine(actor, machineId);
  return actor;
}

async function seedRoom(
  actor: Actor,
  args: {
    tag: string;
    teamStructureId?: string;
    workingDir?: string;
    machineId?: string;
    name?: string;
  }
): Promise<RoomSeed> {
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: actor.sessionId,
    teamStructureId: args.teamStructureId ?? 'trio@1',
  });
  if (args.name) {
    await t.mutation(api.chatrooms.rename, {
      sessionId: actor.sessionId,
      chatroomId,
      name: args.name,
    });
  }
  const workingDir = args.workingDir ?? `/repo/${args.tag}`;
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: actor.sessionId,
    chatroomId,
    machineId: args.machineId ?? actor.machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'coordinator',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId: actor.sessionId,
    chatroomId,
    workspaceId,
  });
  return { chatroomId, workspaceId, workingDir };
}

async function saveRole(
  actor: Actor,
  room: RoomSeed,
  role: string,
  model = ROLE_DEFAULT_MODEL
): Promise<void> {
  await t.mutation(api.agents.saveConfig, {
    sessionId: actor.sessionId,
    chatroomId: room.chatroomId,
    workspaceId: room.workspaceId,
    role,
    machineId: actor.machineId,
    agentHarness: 'opencode-sdk',
    model,
    workingDir: room.workingDir,
  });
}

/** Inserts a snapshot production cannot create directly (custom, incomplete, unavailable). */
async function insertSnapshot(
  actor: Actor,
  room: RoomSeed,
  args: {
    role: string;
    teamStructureId?: string;
    agentType?: 'remote' | 'custom';
    agentHarness?: AgentHarness;
    model?: string;
    workingDir?: string;
    requestId?: string;
  }
): Promise<void> {
  const teamStructureId = args.teamStructureId ?? 'trio@1';
  await t.run((ctx) =>
    ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
      requestKey: `${room.chatroomId}:${teamStructureId}:${room.workspaceId}:${args.role.toLowerCase()}`,
      requestId: args.requestId ?? `snapshot-${room.chatroomId}-${args.role}`,
      commandId: `command-${room.chatroomId}-${args.role}`,
      chatroomId: room.chatroomId,
      teamStructureId,
      role: args.role,
      agentType: args.agentType ?? 'remote',
      machineId: actor.machineId,
      workspaceId: room.workspaceId,
      agentHarness: args.agentHarness ?? 'opencode-sdk',
      model: args.model ?? ROLE_DEFAULT_MODEL,
      workingDir: args.workingDir ?? room.workingDir,
      reason: 'user.config',
      wantResume: false,
      requestedBy: actor.userId,
      requestedAt: Date.now(),
    })
  );
}

async function seedStatus(
  actor: Actor,
  room: RoomSeed,
  role: string,
  status: StatusValue,
  options: { observedPid?: number; workspaceId?: WorkspaceId } = {}
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: room.chatroomId,
      workspaceId: options.workspaceId ?? room.workspaceId,
      role,
      roleKind: 'persistent',
      status,
      machineId: actor.machineId,
      workingDir: room.workingDir,
      projectedAt: Date.now(),
      ...(status === 'offline' ? {} : { observedPid: options.observedPid ?? 4242 }),
    })
  );
}

async function seedPendingTeamSwitchStop(actor: Actor, chatroomId: ChatroomId): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machineCommandInbox', {
      machineId: actor.machineId,
      command: { type: 'agent.stop', chatroomId },
      createdAt: Date.now(),
      deadline: Date.now() + 60_000,
      attemptCount: 0,
      status: 'pending',
      teamSwitchChatroomId: chatroomId,
    })
  );
}

async function seedPresetSelection(
  actor: Actor,
  chatroomId: ChatroomId,
  teamId = 'trio'
): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    const presetId = await ctx.db.insert('chatroom_agentModelPresets', {
      userId: actor.userId,
      machineId: actor.machineId,
      teamId,
      name: 'Existing preset',
      nameKey: 'existing preset',
      entries: [{ role: 'coordinator', agentHarness: 'opencode-sdk', model: ROLE_DEFAULT_MODEL }],
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert('chatroom_agentModelPresetSelections', {
      chatroomId,
      userId: actor.userId,
      presetId,
      updatedAt: now,
    });
  });
}

async function planFor(actor: Actor, source: RoomSeed) {
  return t.query(api.applyToMachine.getApplyToMachinePlan, {
    sessionId: actor.sessionId,
    chatroomId: source.chatroomId,
    workspaceId: source.workspaceId,
  });
}

async function applyFor(actor: Actor, source: RoomSeed, token: string) {
  return t.mutation(api.applyToMachine.applyToMachine, {
    sessionId: actor.sessionId,
    chatroomId: source.chatroomId,
    workspaceId: source.workspaceId,
    token,
  });
}

async function readSnapshot(room: RoomSeed, role: string, teamStructureId = 'trio@1') {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) =>
        q.eq(
          'requestKey',
          `${room.chatroomId}:${teamStructureId}:${room.workspaceId}:${role.toLowerCase()}`
        )
      )
      .first()
  );
}

async function readChatroomSnapshots(chatroomId: ChatroomId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function readActiveTeam(chatroomId: ChatroomId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function readInboxCommands(machineId: string) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

async function readTeamSwitchStops(chatroomId: ChatroomId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_team_switch_chatroom_machine', (q) => q.eq('teamSwitchChatroomId', chatroomId))
      .collect()
  );
}

async function readPresetSelections(chatroomId: ChatroomId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentModelPresetSelections')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

function targetById<T extends { chatroomId: string }>(targets: readonly T[], id: string): T {
  const found = targets.find((target) => target.chatroomId === id);
  if (!found) throw new Error(`missing target ${id}`);
  return found;
}

function emptyPlanCounts() {
  return {
    teamSwitched: 0,
    agentSettingsUpdated: 0,
    alreadyMatching: 0,
    skipped: 0,
    runningAgentsToStop: 0,
    runningAgentsToRestart: 0,
  };
}

async function setLastActivity(entries: readonly [ChatroomId, number][]): Promise<void> {
  await t.run(async (ctx) => {
    for (const [chatroomId, lastActivityAt] of entries) {
      await ctx.db.patch('chatroom_rooms', chatroomId, { lastActivityAt });
    }
  });
}

async function readLaunchCommands(machineId: string, chatroomId: ChatroomId) {
  const rows = await readInboxCommands(machineId);
  return rows.filter(
    (row) =>
      (row.command.type === 'agent.restart' || row.command.type === 'agent.requestStart') &&
      'chatroomId' in row.command &&
      row.command.chatroomId === chatroomId
  );
}

/** Inserts eligible rooms and their active workspaces directly, for budget tests. */
async function seedRoomsBulk(actor: Actor, tagPrefix: string, count: number): Promise<RoomSeed[]> {
  const rooms: RoomSeed[] = [];
  const now = Date.now();
  for (let index = 0; index < count; index += 1) {
    const workingDir = `/repo/${tagPrefix}-${index}`;
    const ids = await t.run(async (ctx) => {
      const chatroomId = await ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: actor.userId,
        type: 'main',
      });
      const workspaceId = await ctx.db.insert('chatroom_workspaces', {
        chatroomId,
        machineId: actor.machineId,
        workingDir,
        hostname: 'test-host',
        registeredAt: now,
        registeredBy: 'coordinator',
      });
      return { chatroomId, workspaceId };
    });
    rooms.push({ chatroomId: ids.chatroomId, workspaceId: ids.workspaceId, workingDir });
  }
  return rooms;
}

// ─── Plan: enumeration and source ───────────────────────────────────────────

describe('apply to machine plan: enumeration and source', () => {
  test('includes only owned active main chatrooms on the source machine, in last-activity order', async () => {
    const actor = await seedActor('enum');
    const source = await seedRoom(actor, { tag: 'enum-source' });
    await saveRole(actor, source, 'coordinator');

    const older = await seedRoom(actor, { tag: 'enum-older', name: 'Older room' });
    const newer = await seedRoom(actor, { tag: 'enum-newer' });
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_rooms', older.chatroomId, { lastActivityAt: 1_000 });
      await ctx.db.patch('chatroom_rooms', newer.chatroomId, { lastActivityAt: 2_000 });
    });

    const completed = await seedRoom(actor, { tag: 'enum-completed', teamStructureId: 'duo@1' });
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', completed.chatroomId, { status: 'completed' })
    );
    const ephemeral = await seedRoom(actor, { tag: 'enum-ephemeral', teamStructureId: 'duo@1' });
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', ephemeral.chatroomId, { type: 'ephemeral' })
    );
    const noWorkspace = await t.mutation(api.chatrooms.create, {
      sessionId: actor.sessionId,
      teamStructureId: 'duo@1',
    });

    const otherMachineId = 'apply-machine-enum-other';
    await registerMachine(actor, otherMachineId);
    const otherMachine = await seedRoom(actor, {
      tag: 'enum-other-machine',
      teamStructureId: 'duo@1',
      machineId: otherMachineId,
    });

    const other = await seedActor('enum-other-user');
    const otherUserChatroom = await t.mutation(api.chatrooms.create, {
      sessionId: other.sessionId,
      teamStructureId: 'duo@1',
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: otherUserChatroom,
        machineId: actor.machineId,
        workingDir: '/repo/other-user',
        hostname: 'test-host',
        registeredAt: Date.now(),
        registeredBy: 'coordinator',
      })
    );

    const plan = await planFor(actor, source);
    expect(plan.unavailable).toBeNull();
    expect(plan.targets.map((target) => target.chatroomId)).toEqual([
      newer.chatroomId,
      older.chatroomId,
    ]);
    expect(plan.targets.map((target) => target.displayName)).toEqual(['Trio', 'Older room']);

    const applied = await applyFor(actor, source, plan.token);
    expect(applied.outcome).toBe('complete');
    if (applied.outcome !== 'complete') throw new Error('expected complete');
    expect(applied.targets.map((target) => target.chatroomId)).toEqual([
      newer.chatroomId,
      older.chatroomId,
    ]);

    // Excluded chatrooms never change: team stays duo@1 and no trio snapshot is written.
    for (const excluded of [completed, ephemeral, otherMachine]) {
      expect((await readActiveTeam(excluded.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(excluded, 'coordinator')).toBeNull();
    }
    expect((await readActiveTeam(noWorkspace))?.teamStructureId).toBe('duo@1');
    expect((await readActiveTeam(otherUserChatroom))?.teamStructureId).toBe('duo@1');
  });

  test('source carries team, workspace label, and saved-settings flag, and excludes user and unconfigured roles', async () => {
    const actor = await seedActor('source');
    const source = await seedRoom(actor, { tag: 'source-room' });
    await saveRole(actor, source, 'coordinator');
    await insertSnapshot(actor, source, { role: 'user', model: 'openai/gpt-4' });

    const target = await seedRoom(actor, { tag: 'source-target', teamStructureId: 'duo@1' });

    const plan = await planFor(actor, source);
    expect(plan.source).toEqual({
      teamStructureId: 'trio@1',
      teamName: 'Trio',
      workspaceLabel: `${actor.machineId}-host`,
      hasSavedSettings: true,
    });
    expect(plan.targets).toHaveLength(1);
    expect(plan.targets[0]?.kind).toBe('team_switch');

    const applied = await applyFor(actor, source, plan.token);
    expect(applied).toMatchObject({ outcome: 'complete' });

    // Only the configured remote role is copied in the source team's snapshot.
    expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect(await readSnapshot(target, 'user')).toBeNull();
    expect(await readSnapshot(target, 'specifier')).toBeNull();
    expect(await readSnapshot(target, 'builder')).toBeNull();
  });

  test('a source with no saved settings reports hasSavedSettings false and still copies the team', async () => {
    const actor = await seedActor('nosettings');
    const source = await seedRoom(actor, { tag: 'nosettings-source' });
    const sameTeam = await seedRoom(actor, { tag: 'nosettings-same' });
    const otherTeam = await seedRoom(actor, {
      tag: 'nosettings-switch',
      teamStructureId: 'duo@1',
    });

    const plan = await planFor(actor, source);
    expect(plan.source.hasSavedSettings).toBe(false);
    expect(targetById(plan.targets, sameTeam.chatroomId).kind).toBe('unchanged');
    expect(targetById(plan.targets, otherTeam.chatroomId).kind).toBe('team_switch');
    expect(plan.counts).toEqual({
      teamSwitched: 1,
      agentSettingsUpdated: 0,
      alreadyMatching: 1,
      skipped: 0,
      runningAgentsToStop: 0,
      runningAgentsToRestart: 0,
    });

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');
    expect(targetById(applied.targets, otherTeam.chatroomId).outcome).toBe('team_switched');
    expect((await readActiveTeam(otherTeam.chatroomId))?.teamStructureId).toBe('trio@1');
    expect(await readSnapshot(otherTeam, 'coordinator')).toBeNull();
    expect(targetById(applied.targets, sameTeam.chatroomId).outcome).toBe('unchanged');
  });

  test('returns unavailable results for no team, no active workspace, and an unowned machine', async () => {
    const actor = await seedActor('unavailable');
    const source = await seedRoom(actor, { tag: 'unavailable-room' });
    const otherRoom = await seedRoom(actor, { tag: 'unavailable-foreign-workspace' });

    // no_team: remove the active team assignment
    await t.run(async (ctx) => {
      const active = await ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', source.chatroomId))
        .first();
      if (active) await ctx.db.delete('chatroom_activeTeamStructures', active._id);
    });
    expect(await planFor(actor, source)).toEqual({
      source: { teamStructureId: '', teamName: '', workspaceLabel: '', hasSavedSettings: false },
      targets: [],
      counts: emptyPlanCounts(),
      token: '',
      unavailable: { code: 'no_team', message: APPLY_TO_MACHINE_MESSAGES.noTeam },
    });
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: actor.sessionId,
      chatroomId: source.chatroomId,
      teamStructureId: 'trio@1',
    });

    // no_workspace: workspace belongs to another chatroom
    expect(
      await t.query(api.applyToMachine.getApplyToMachinePlan, {
        sessionId: actor.sessionId,
        chatroomId: source.chatroomId,
        workspaceId: otherRoom.workspaceId,
      })
    ).toEqual({
      source: { teamStructureId: '', teamName: '', workspaceLabel: '', hasSavedSettings: false },
      targets: [],
      counts: emptyPlanCounts(),
      token: '',
      unavailable: { code: 'no_workspace', message: APPLY_TO_MACHINE_MESSAGES.noWorkspace },
    });

    // no_workspace: workspace is no longer active
    await t.run((ctx) =>
      ctx.db.patch('chatroom_workspaces', source.workspaceId, { removedAt: Date.now() })
    );
    expect(await planFor(actor, source)).toEqual({
      source: { teamStructureId: '', teamName: '', workspaceLabel: '', hasSavedSettings: false },
      targets: [],
      counts: emptyPlanCounts(),
      token: '',
      unavailable: { code: 'no_workspace', message: APPLY_TO_MACHINE_MESSAGES.noWorkspace },
    });

    // machine_not_owned: the source workspace's machine belongs to another user
    const other = await seedActor('unavailable-other');
    const foreignWorkspaceId = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: source.chatroomId,
        machineId: other.machineId,
        workingDir: '/repo/foreign-machine',
        hostname: 'foreign-host',
        registeredAt: Date.now(),
        registeredBy: 'coordinator',
      })
    );
    expect(
      await t.query(api.applyToMachine.getApplyToMachinePlan, {
        sessionId: actor.sessionId,
        chatroomId: source.chatroomId,
        workspaceId: foreignWorkspaceId,
      })
    ).toEqual({
      source: { teamStructureId: '', teamName: '', workspaceLabel: '', hasSavedSettings: false },
      targets: [],
      counts: emptyPlanCounts(),
      token: '',
      unavailable: {
        code: 'machine_not_owned',
        message: APPLY_TO_MACHINE_MESSAGES.machineNotOwned,
      },
    });
  });

  test('a source with no other targets returns an empty plan with a valid empty-target token', async () => {
    const actor = await seedActor('empty');
    const source = await seedRoom(actor, { tag: 'empty-source' });

    const plan = await planFor(actor, source);
    expect(plan.unavailable).toBeNull();
    expect(plan.targets).toEqual([]);
    expect(plan.counts).toEqual(emptyPlanCounts());
    const decoded = decodeApplyToMachineToken(plan.token);
    expect(decoded?.targets).toEqual([]);
    expect(await applyFor(actor, source, plan.token)).toEqual({
      outcome: 'complete',
      targets: [],
    });
  });
});

// ─── Plan: kinds and counts ─────────────────────────────────────────────────

describe('apply to machine plan: kinds and counts', () => {
  test('classifies team_switch, update, unchanged, and skipped targets and counts them', async () => {
    const actor = await seedActor('kinds');
    const source = await seedRoom(actor, { tag: 'kinds-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder');

    const switchTarget = await seedRoom(actor, {
      tag: 'kinds-switch',
      teamStructureId: 'duo@1',
    });
    const updateTarget = await seedRoom(actor, { tag: 'kinds-update' });
    await saveRole(actor, updateTarget, 'coordinator', 'anthropic/claude');
    await saveRole(actor, updateTarget, 'builder');

    const unchangedTarget = await seedRoom(actor, { tag: 'kinds-unchanged' });
    await saveRole(actor, unchangedTarget, 'coordinator');
    await saveRole(actor, unchangedTarget, 'builder');

    const skippedTarget = await seedRoom(actor, {
      tag: 'kinds-skipped',
      teamStructureId: 'duo@1',
    });
    await seedPendingTeamSwitchStop(actor, skippedTarget.chatroomId);

    await setLastActivity([
      [switchTarget.chatroomId, 4_000],
      [updateTarget.chatroomId, 3_000],
      [unchangedTarget.chatroomId, 2_000],
      [skippedTarget.chatroomId, 1_000],
    ]);

    const plan = await planFor(actor, source);
    expect(plan.unavailable).toBeNull();
    expect(plan.targets.map((target) => [target.chatroomId, target.kind])).toEqual([
      [switchTarget.chatroomId, 'team_switch'],
      [updateTarget.chatroomId, 'update'],
      [unchangedTarget.chatroomId, 'unchanged'],
      [skippedTarget.chatroomId, 'skipped'],
    ]);
    expect(targetById(plan.targets, skippedTarget.chatroomId).reason).toBe(
      TEAM_STOP_PENDING_MESSAGE
    );
    expect(targetById(plan.targets, unchangedTarget.chatroomId).reason).toBeUndefined();
    expect(plan.counts).toEqual({
      teamSwitched: 1,
      agentSettingsUpdated: 1,
      alreadyMatching: 1,
      skipped: 1,
      runningAgentsToStop: 0,
      runningAgentsToRestart: 0,
    });
  });

  test('same-team target with a custom or unusable copied snapshot is an update', async () => {
    const actor = await seedActor('kinds-update');
    const source = await seedRoom(actor, { tag: 'kinds-update-source' });
    await saveRole(actor, source, 'coordinator');

    const customTarget = await seedRoom(actor, { tag: 'kinds-update-custom' });
    await insertSnapshot(actor, customTarget, { role: 'coordinator', agentType: 'custom' });

    const unusableTarget = await seedRoom(actor, { tag: 'kinds-update-unusable' });
    await insertSnapshot(actor, unusableTarget, {
      role: 'coordinator',
      agentHarness: 'claude-sdk',
      model: 'claude-3',
    });

    const plan = await planFor(actor, source);
    expect(targetById(plan.targets, customTarget.chatroomId).kind).toBe('update');
    expect(targetById(plan.targets, unusableTarget.chatroomId).kind).toBe('update');
    expect(plan.counts.agentSettingsUpdated).toBe(2);
  });
});

// ─── Plan: running counts ───────────────────────────────────────────────────

describe('apply to machine plan: running counts', () => {
  test('counts live switch slots for team_switch targets and restartable running roles for update targets', async () => {
    const actor = await seedActor('running');
    const source = await seedRoom(actor, { tag: 'running-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder');
    await saveRole(actor, source, 'specifier');

    const switchTarget = await seedRoom(actor, {
      tag: 'running-switch',
      teamStructureId: 'duo@1',
    });
    await seedStatus(actor, switchTarget, 'coordinator', 'waiting');
    await seedStatus(actor, switchTarget, 'coordinator', 'working');
    await seedStatus(actor, switchTarget, 'reviewer', 'working');
    await seedStatus(actor, switchTarget, 'builder', 'offline');

    const runningUpdate = await seedRoom(actor, { tag: 'running-update' });
    await saveRole(actor, runningUpdate, 'coordinator', 'anthropic/claude');
    await seedStatus(actor, runningUpdate, 'coordinator', 'waiting');
    await saveRole(actor, runningUpdate, 'builder', 'anthropic/claude');
    await saveRole(actor, runningUpdate, 'specifier');

    const blockedUpdate = await seedRoom(actor, { tag: 'running-blocked' });
    await insertSnapshot(actor, blockedUpdate, { role: 'coordinator', model: '' });
    await seedStatus(actor, blockedUpdate, 'coordinator', 'working');

    const plan = await planFor(actor, source);
    expect(targetById(plan.targets, switchTarget.chatroomId).kind).toBe('team_switch');
    expect(targetById(plan.targets, runningUpdate.chatroomId).kind).toBe('update');
    expect(targetById(plan.targets, blockedUpdate.chatroomId).kind).toBe('update');
    expect(plan.counts.runningAgentsToStop).toBe(2);
    expect(plan.counts.runningAgentsToRestart).toBe(1);
  });
});

// ─── Apply: team-switch target ──────────────────────────────────────────────

describe('apply to machine: team-switch target', () => {
  test('switches the team, clears the preset selection, reroutes tasks, saves snapshots, and starts nothing', async () => {
    const actor = await seedActor('switch');
    const source = await seedRoom(actor, { tag: 'switch-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder');

    const target = await seedRoom(actor, {
      tag: 'switch-target',
      teamStructureId: 'duo@1',
    });
    await seedPresetSelection(actor, target.chatroomId);
    const now = Date.now();
    const taskId = await t.run((ctx) =>
      ctx.db.insert('chatroom_tasks', {
        chatroomId: target.chatroomId,
        createdBy: 'user',
        content: 'in-flight planner task',
        status: 'in_progress',
        assignedTo: 'planner',
        queuePosition: 0,
        createdAt: now,
        updatedAt: now,
      })
    );

    const plan = await planFor(actor, source);
    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const result = targetById(applied.targets, target.chatroomId);
    expect(result.outcome).toBe('team_switched');
    expect(result.failedRoles).toBeUndefined();

    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');

    const stops = await readTeamSwitchStops(target.chatroomId);
    expect(stops).toHaveLength(1);
    expect(stops[0]?.command).toMatchObject({ type: 'agent.stop', chatroomId: target.chatroomId });
    expect(stops[0]?.machineId).toBe(actor.machineId);

    expect(await readPresetSelections(target.chatroomId)).toEqual([]);

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.assignedTo).toBe('coordinator');

    for (const role of ['coordinator', 'builder']) {
      const snapshot = await readSnapshot(target, role);
      expect(snapshot).toMatchObject({
        teamStructureId: 'trio@1',
        workspaceId: target.workspaceId,
        agentHarness: 'opencode-sdk',
        model: ROLE_DEFAULT_MODEL,
      });
    }

    expect(await readLaunchCommands(actor.machineId, target.chatroomId)).toEqual([]);
  });

  test('a team-switch target still switches and reports failed roles', async () => {
    const actor = await seedActor('switch-failed');
    const source = await seedRoom(actor, { tag: 'switch-failed-source' });
    await insertSnapshot(actor, source, { role: 'coordinator' });
    await insertSnapshot(actor, source, {
      role: 'specifier',
      agentHarness: 'claude-sdk',
      model: 'claude-3',
    });

    const target = await seedRoom(actor, {
      tag: 'switch-failed-target',
      teamStructureId: 'duo@1',
    });
    await insertSnapshot(actor, target, { role: 'coordinator', agentType: 'custom' });

    const plan = await planFor(actor, source);
    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const result = targetById(applied.targets, target.chatroomId);
    expect(result.outcome).toBe('team_switched');
    expect(result.failedRoles).toEqual([
      { role: 'coordinator', reason: 'This role runs a custom agent and cannot be reconfigured' },
      { role: 'specifier', reason: "Agent harness 'claude-sdk' is not available on this machine" },
    ]);
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
    expect((await readSnapshot(target, 'coordinator'))?.agentType).toBe('custom');
    expect(await readSnapshot(target, 'specifier')).toBeNull();
  });
});

// ─── Apply: same-team targets ───────────────────────────────────────────────

describe('apply to machine: same-team targets', () => {
  test('saves a changed stopped role, leaves a matching target unchanged, and restarts nothing', async () => {
    const actor = await seedActor('sameteam-save');
    const source = await seedRoom(actor, { tag: 'sameteam-save-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder');

    const stoppedTarget = await seedRoom(actor, { tag: 'sameteam-save-stopped' });
    await saveRole(actor, stoppedTarget, 'coordinator');
    await saveRole(actor, stoppedTarget, 'builder', 'anthropic/claude');

    const matchingTarget = await seedRoom(actor, { tag: 'sameteam-save-matching' });
    await saveRole(actor, matchingTarget, 'coordinator');
    await saveRole(actor, matchingTarget, 'builder');
    const matchingSnapshotBefore = await readSnapshot(matchingTarget, 'builder');

    const plan = await planFor(actor, source);
    expect(targetById(plan.targets, stoppedTarget.chatroomId).kind).toBe('update');
    expect(targetById(plan.targets, matchingTarget.chatroomId).kind).toBe('unchanged');
    expect(plan.counts).toMatchObject({
      agentSettingsUpdated: 1,
      alreadyMatching: 1,
      runningAgentsToRestart: 0,
    });

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    expect(targetById(applied.targets, stoppedTarget.chatroomId).outcome).toBe('updated');
    expect((await readSnapshot(stoppedTarget, 'builder'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect((await readSnapshot(stoppedTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);

    expect(targetById(applied.targets, matchingTarget.chatroomId).outcome).toBe('unchanged');
    expect((await readSnapshot(matchingTarget, 'builder'))?.requestId).toBe(
      matchingSnapshotBefore?.requestId
    );

    expect(await readLaunchCommands(actor.machineId, stoppedTarget.chatroomId)).toEqual([]);
    expect(await readLaunchCommands(actor.machineId, matchingTarget.chatroomId)).toEqual([]);
  });

  test('restarts a changed running role exactly once', async () => {
    const actor = await seedActor('sameteam-restart');
    const source = await seedRoom(actor, { tag: 'sameteam-restart-source' });
    await saveRole(actor, source, 'coordinator');

    const target = await seedRoom(actor, { tag: 'sameteam-restart-target' });
    await saveRole(actor, target, 'coordinator', 'anthropic/claude');
    await seedStatus(actor, target, 'coordinator', 'waiting');

    const plan = await planFor(actor, source);
    expect(targetById(plan.targets, target.chatroomId).kind).toBe('update');
    expect(plan.counts.runningAgentsToRestart).toBe(1);

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');
    expect(targetById(applied.targets, target.chatroomId).outcome).toBe('restarted');

    const commands = await readLaunchCommands(actor.machineId, target.chatroomId);
    expect(commands).toHaveLength(1);
    expect(commands[0]?.command).toMatchObject({
      type: 'agent.restart',
      chatroomId: target.chatroomId,
      role: 'coordinator',
      model: ROLE_DEFAULT_MODEL,
    });
    expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
  });

  test('reports failed with failedRoles when every copied role fails', async () => {
    const actor = await seedActor('sameteam-failed');
    const source = await seedRoom(actor, { tag: 'sameteam-failed-source' });
    await saveRole(actor, source, 'coordinator');

    const target = await seedRoom(actor, { tag: 'sameteam-failed-target' });
    await insertSnapshot(actor, target, {
      role: 'coordinator',
      agentType: 'custom',
      requestId: 'custom-request-id',
    });

    const plan = await planFor(actor, source);
    expect(targetById(plan.targets, target.chatroomId).kind).toBe('update');

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const result = targetById(applied.targets, target.chatroomId);
    expect(result.outcome).toBe('failed');
    expect(result.failedRoles).toEqual([
      {
        role: 'coordinator',
        reason: 'This role runs a custom agent and cannot be reconfigured',
      },
    ]);
    expect((await readSnapshot(target, 'coordinator'))?.requestId).toBe('custom-request-id');
    expect(await readLaunchCommands(actor.machineId, target.chatroomId)).toEqual([]);
  });

  test('blocks a running restart on an incomplete saved snapshot while a stopped role still saves', async () => {
    const actor = await seedActor('sameteam-incomplete');
    const source = await seedRoom(actor, { tag: 'sameteam-incomplete-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder', 'anthropic/claude');

    const target = await seedRoom(actor, { tag: 'sameteam-incomplete-target' });
    await insertSnapshot(actor, target, { role: 'coordinator', model: '' });
    await seedStatus(actor, target, 'coordinator', 'working');
    await saveRole(actor, target, 'builder');

    const plan = await planFor(actor, source);
    expect(targetById(plan.targets, target.chatroomId).kind).toBe('update');
    expect(plan.counts.runningAgentsToRestart).toBe(0);

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const result = targetById(applied.targets, target.chatroomId);
    expect(result.outcome).toBe('updated');
    expect(result.failedRoles).toEqual([
      { role: 'coordinator', reason: 'Saved launch configuration is incomplete' },
    ]);
    expect((await readSnapshot(target, 'coordinator'))?.model).toBe('');
    expect((await readSnapshot(target, 'builder'))?.model).toBe('anthropic/claude');
    expect(await readLaunchCommands(actor.machineId, target.chatroomId)).toEqual([]);
  });
});

// ─── Apply: per-role failures ───────────────────────────────────────────────

describe('apply to machine: per-role failures', () => {
  test('custom agent, unavailable harness, and unavailable model fail per role without aborting other roles or chatrooms', async () => {
    const actor = await seedActor('failures');
    const source = await seedRoom(actor, { tag: 'failures-source' });
    await insertSnapshot(actor, source, { role: 'coordinator' });
    await insertSnapshot(actor, source, {
      role: 'specifier',
      agentHarness: 'claude-sdk',
      model: 'claude-3',
    });
    await insertSnapshot(actor, source, { role: 'builder', model: 'missing-model' });
    await insertSnapshot(actor, source, { role: 'reviewer' });

    const customTarget = await seedRoom(actor, { tag: 'failures-custom' });
    await insertSnapshot(actor, customTarget, { role: 'coordinator', agentType: 'custom' });

    const plainTarget = await seedRoom(actor, { tag: 'failures-plain' });

    const plan = await planFor(actor, source);
    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const customResult = targetById(applied.targets, customTarget.chatroomId);
    expect(customResult.outcome).toBe('updated');
    expect(customResult.failedRoles).toEqual([
      { role: 'coordinator', reason: 'This role runs a custom agent and cannot be reconfigured' },
      { role: 'specifier', reason: "Agent harness 'claude-sdk' is not available on this machine" },
      {
        role: 'builder',
        reason: "Model 'missing-model' is not available for opencode-sdk on this machine",
      },
    ]);
    expect((await readSnapshot(customTarget, 'reviewer'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect(await readSnapshot(customTarget, 'specifier')).toBeNull();
    expect(await readSnapshot(customTarget, 'builder')).toBeNull();

    const plainResult = targetById(applied.targets, plainTarget.chatroomId);
    expect(plainResult.outcome).toBe('updated');
    expect(plainResult.failedRoles).toEqual([
      { role: 'specifier', reason: "Agent harness 'claude-sdk' is not available on this machine" },
      {
        role: 'builder',
        reason: "Model 'missing-model' is not available for opencode-sdk on this machine",
      },
    ]);
    expect((await readSnapshot(plainTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect((await readSnapshot(plainTarget, 'reviewer'))?.model).toBe(ROLE_DEFAULT_MODEL);
  });
});

// ─── Apply: stale source and stale target ───────────────────────────────────

describe('apply to machine: staleness', () => {
  test('a changed source team returns stale_source and writes nothing', async () => {
    const actor = await seedActor('stale-team');
    const source = await seedRoom(actor, { tag: 'stale-team-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, { tag: 'stale-team-target', teamStructureId: 'duo@1' });

    const plan = await planFor(actor, source);
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: actor.sessionId,
      chatroomId: source.chatroomId,
      teamStructureId: 'duo@1',
    });

    expect(await applyFor(actor, source, plan.token)).toEqual({ outcome: 'stale_source' });
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(target, 'coordinator')).toBeNull();
  });

  test('a removed source workspace returns stale_source and writes nothing', async () => {
    const actor = await seedActor('stale-workspace');
    const source = await seedRoom(actor, { tag: 'stale-workspace-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, {
      tag: 'stale-workspace-target',
      teamStructureId: 'duo@1',
    });

    const plan = await planFor(actor, source);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_workspaces', source.workspaceId, { removedAt: Date.now() })
    );

    expect(await applyFor(actor, source, plan.token)).toEqual({ outcome: 'stale_source' });
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(target, 'coordinator')).toBeNull();
  });

  test('a changed source snapshot returns stale_source and writes nothing', async () => {
    const actor = await seedActor('stale-snapshot');
    const source = await seedRoom(actor, { tag: 'stale-snapshot-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, {
      tag: 'stale-snapshot-target',
      teamStructureId: 'duo@1',
    });

    const plan = await planFor(actor, source);
    await saveRole(actor, source, 'coordinator', 'anthropic/claude');

    expect(await applyFor(actor, source, plan.token)).toEqual({ outcome: 'stale_source' });
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(target, 'coordinator')).toBeNull();
  });

  test('a target whose team changed is skipped while the other reviewed target applies', async () => {
    const actor = await seedActor('stale-target-team');
    const source = await seedRoom(actor, { tag: 'stale-target-team-source' });
    await saveRole(actor, source, 'coordinator');

    const staleTarget = await seedRoom(actor, {
      tag: 'stale-target-team-a',
      teamStructureId: 'duo@1',
    });
    const freshTarget = await seedRoom(actor, { tag: 'stale-target-team-b' });
    await saveRole(actor, freshTarget, 'coordinator', 'anthropic/claude');
    await setLastActivity([
      [staleTarget.chatroomId, 2_000],
      [freshTarget.chatroomId, 1_000],
    ]);

    const plan = await planFor(actor, source);
    expect(plan.targets.map((target) => target.chatroomId)).toEqual([
      staleTarget.chatroomId,
      freshTarget.chatroomId,
    ]);

    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: actor.sessionId,
      chatroomId: staleTarget.chatroomId,
      teamStructureId: 'solo@1',
    });

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const staleResult = targetById(applied.targets, staleTarget.chatroomId);
    expect(staleResult.outcome).toBe('skipped');
    expect(staleResult.reason).toBe(APPLY_TO_MACHINE_MESSAGES.staleTargetReason);
    expect((await readActiveTeam(staleTarget.chatroomId))?.teamStructureId).toBe('solo@1');
    expect(await readSnapshot(staleTarget, 'coordinator')).toBeNull();

    expect(targetById(applied.targets, freshTarget.chatroomId).outcome).toBe('updated');
    expect((await readSnapshot(freshTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
  });

  test('a target whose active workspace changed is skipped while the other reviewed target applies', async () => {
    const actor = await seedActor('stale-target-workspace');
    const source = await seedRoom(actor, { tag: 'stale-target-workspace-source' });
    await saveRole(actor, source, 'coordinator');

    const staleTarget = await seedRoom(actor, { tag: 'stale-target-workspace-a' });
    await saveRole(actor, staleTarget, 'coordinator', 'anthropic/claude');
    const freshTarget = await seedRoom(actor, { tag: 'stale-target-workspace-b' });
    await saveRole(actor, freshTarget, 'coordinator', 'anthropic/claude');
    await setLastActivity([
      [staleTarget.chatroomId, 2_000],
      [freshTarget.chatroomId, 1_000],
    ]);

    const plan = await planFor(actor, source);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_workspaces', staleTarget.workspaceId, { removedAt: Date.now() })
    );

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const staleResult = targetById(applied.targets, staleTarget.chatroomId);
    expect(staleResult.outcome).toBe('skipped');
    expect(staleResult.reason).toBe(APPLY_TO_MACHINE_MESSAGES.staleTargetReason);
    expect((await readSnapshot(staleTarget, 'coordinator'))?.model).toBe('anthropic/claude');

    expect(targetById(applied.targets, freshTarget.chatroomId).outcome).toBe('updated');
    expect((await readSnapshot(freshTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
  });
});

// ─── Apply: limits, token errors, and access ────────────────────────────────

describe('apply to machine: limits, token errors, and access', () => {
  test('more than 1000 scanned active workspaces throws AGENT_OPERATION_LIMIT from the plan', async () => {
    const actor = await seedActor('limit-scan');
    const source = await seedRoom(actor, { tag: 'limit-scan-source' });
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let index = 0; index < APPLY_TO_MACHINE_BUDGET.workspaceScan; index += 1) {
        await ctx.db.insert('chatroom_workspaces', {
          chatroomId: source.chatroomId,
          machineId: actor.machineId,
          workingDir: `/repo/limit-scan-${index}`,
          hostname: 'test-host',
          registeredAt: now,
          registeredBy: 'coordinator',
        });
      }
    });

    await expectConvexErrorCode(planFor(actor, source), 'AGENT_OPERATION_LIMIT');
  });

  test('more than 512 status rows across targets throws AGENT_OPERATION_LIMIT from the plan', async () => {
    const actor = await seedActor('limit-status');
    const source = await seedRoom(actor, { tag: 'limit-status-source' });
    const target = await seedRoom(actor, {
      tag: 'limit-status-target',
      teamStructureId: 'duo@1',
    });
    await t.run(async (ctx) => {
      for (let index = 0; index < APPLY_TO_MACHINE_BUDGET.statusRows + 1; index += 1) {
        await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
          chatroomId: target.chatroomId,
          workspaceId: target.workspaceId,
          role: 'coordinator',
          roleKind: 'persistent',
          status: 'offline',
          machineId: actor.machineId,
          workingDir: target.workingDir,
          projectedAt: Date.now(),
        });
      }
    });

    await expectConvexErrorCode(planFor(actor, source), 'AGENT_OPERATION_LIMIT');
  });

  test('more than 32 eligible targets throws AGENT_OPERATION_LIMIT from the plan and the apply', async () => {
    const actor = await seedActor('limit-targets');
    const source = await seedRoom(actor, { tag: 'limit-targets-source' });
    await seedRoomsBulk(actor, 'limit-targets-bulk', APPLY_TO_MACHINE_BUDGET.targets + 1);

    await expectConvexErrorCode(planFor(actor, source), 'AGENT_OPERATION_LIMIT');

    const token = encodeApplyToMachineToken({
      v: 1,
      source: 'a'.repeat(64),
      targets: Array.from({ length: APPLY_TO_MACHINE_BUDGET.targets + 1 }, (_, index) => ({
        chatroomId: `chatroom-${index}`,
        workspaceId: `workspace-${index}`,
        team: null,
      })),
    });
    await expectConvexErrorCode(applyFor(actor, source, token), 'AGENT_OPERATION_LIMIT');
  });

  test('the reported 25-target × 10-role shape returns a plan and applies every target', async () => {
    const actor = await seedActor('reported-shape');
    const source = await seedRoom(actor, { tag: 'reported-shape-source' });
    expect(TRIO_ROLES).toHaveLength(10);
    for (const role of TRIO_ROLES) await saveRole(actor, source, role);

    const targets: RoomSeed[] = [];
    for (let index = 0; index < 25; index += 1) {
      targets.push(await seedRoom(actor, { tag: `reported-shape-target-${index}` }));
    }

    const plan = await planFor(actor, source);
    expect(plan.unavailable).toBeNull();
    expect(plan.targets).toHaveLength(25);
    expect(plan.targets.every((target) => target.kind === 'update')).toBe(true);
    expect(plan.counts.agentSettingsUpdated).toBe(25);

    const applied = await applyFor(actor, source, plan.token);
    if (applied.outcome !== 'complete') throw new Error('expected complete');
    expect(applied.targets).toHaveLength(25);
    expect(applied.targets.every((target) => target.outcome === 'updated')).toBe(true);
    for (const target of targets) {
      for (const role of TRIO_ROLES) {
        expect((await readSnapshot(target, role))?.model).toBe(ROLE_DEFAULT_MODEL);
      }
    }
  });

  test('a target-entry product over the pair budget throws AGENT_OPERATION_LIMIT from the plan and the apply', async () => {
    const actor = await seedActor('limit-pairs');
    const source = await seedRoom(actor, { tag: 'limit-pairs-source' });
    const importedRoles = Array.from({ length: 11 }, (_, index) => `role-${index + 1}`);
    await t.run(async (ctx) => {
      const active = await ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', source.chatroomId))
        .first();
      if (!active) throw new Error('missing active team structure');
      await ctx.db.patch('chatroom_activeTeamStructures', active._id, {
        teamStructureId: 'imported@1',
      });
      await ctx.db.patch('chatroom_rooms', source.chatroomId, {
        teamRoles: importedRoles,
        teamEntryPoint: importedRoles[0],
      });
    });
    for (const role of importedRoles) await saveRole(actor, source, role);

    const rooms = await seedRoomsBulk(actor, 'limit-pairs-bulk', APPLY_TO_MACHINE_BUDGET.targets);

    await expectConvexErrorCode(planFor(actor, source), 'AGENT_OPERATION_LIMIT');

    const token = encodeApplyToMachineToken({
      v: 1,
      source: 'a'.repeat(64),
      targets: rooms.map((room) => ({
        chatroomId: room.chatroomId,
        workspaceId: room.workspaceId,
        team: null,
      })),
    });
    await expectConvexErrorCode(applyFor(actor, source, token), 'AGENT_OPERATION_LIMIT');
    expect(await readLaunchCommands(actor.machineId, rooms[0]!.chatroomId)).toEqual([]);
    for (const room of rooms) {
      expect(await readChatroomSnapshots(room.chatroomId)).toEqual([]);
      expect(await readActiveTeam(room.chatroomId)).toBeNull();
    }
  });

  test('a malformed token or an invalid id inside a valid token throws VALIDATION_ERROR', async () => {
    const actor = await seedActor('token-errors');
    const source = await seedRoom(actor, { tag: 'token-errors-source' });
    await saveRole(actor, source, 'coordinator');

    await expectConvexErrorCode(applyFor(actor, source, '!!!not-base64!!!'), 'VALIDATION_ERROR');

    const digest = await applyToMachineSourceDigest({
      chatroomId: source.chatroomId,
      workspaceId: source.workspaceId,
      machineId: actor.machineId,
      team: { teamStructureId: 'trio@1', updatedAt: 1 },
      entries: [],
    });
    const invalidIdToken = encodeApplyToMachineToken({
      v: 1,
      source: digest,
      targets: [
        {
          chatroomId: 'not-a-chatroom-id',
          workspaceId: 'not-a-workspace-id',
          team: null,
        },
      ],
    });
    await expectConvexErrorCode(applyFor(actor, source, invalidIdToken), 'VALIDATION_ERROR');
  });

  test("a token that names another user's chatroom skips it without revealing its name", async () => {
    const actor = await seedActor('foreign-target');
    const source = await seedRoom(actor, { tag: 'foreign-target-source' });
    await saveRole(actor, source, 'coordinator');

    const other = await seedActor('foreign-target-other');
    const otherUserChatroom = await t.mutation(api.chatrooms.create, {
      sessionId: other.sessionId,
      teamStructureId: 'duo@1',
    });
    await t.mutation(api.chatrooms.rename, {
      sessionId: other.sessionId,
      chatroomId: otherUserChatroom,
      name: 'Other user secret room',
    });
    const otherUserWorkspace = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: otherUserChatroom,
        machineId: actor.machineId,
        workingDir: '/repo/foreign-target-other',
        hostname: 'test-host',
        registeredAt: Date.now(),
        registeredBy: 'coordinator',
      })
    );

    const plan = await planFor(actor, source);
    expect(plan.targets).toEqual([]);
    const decoded = decodeApplyToMachineToken(plan.token);
    if (!decoded) throw new Error('expected a decodable plan token');

    const forgedToken = encodeApplyToMachineToken({
      v: 1,
      source: decoded.source,
      targets: [{ chatroomId: otherUserChatroom, workspaceId: otherUserWorkspace, team: null }],
    });

    const applied = await applyFor(actor, source, forgedToken);
    if (applied.outcome !== 'complete') throw new Error('expected complete');

    const foreignResult = targetById(applied.targets, otherUserChatroom);
    expect(foreignResult.outcome).toBe('skipped');
    expect(foreignResult.reason).toBe(APPLY_TO_MACHINE_MESSAGES.staleTargetReason);
    expect(foreignResult.displayName).toBe(otherUserChatroom);
    expect(foreignResult.displayName).not.toBe('Other user secret room');

    // The foreign chatroom is unchanged: team stays duo@1 and no trio snapshot is written.
    expect((await readActiveTeam(otherUserChatroom))?.teamStructureId).toBe('duo@1');
    const foreignRoom = {
      chatroomId: otherUserChatroom,
      workspaceId: otherUserWorkspace,
      workingDir: '/repo/foreign-target-other',
    };
    expect(await readSnapshot(foreignRoom, 'coordinator')).toBeNull();
  });

  test('a session that does not own the source chatroom gets ACCESS_DENIED', async () => {
    const actor = await seedActor('access-owner');
    const source = await seedRoom(actor, { tag: 'access-owner-source' });
    const intruder = await seedActor('access-intruder');

    await expectConvexErrorCode(planFor(intruder, source), 'ACCESS_DENIED');
    await expectConvexErrorCode(
      t.mutation(api.applyToMachine.applyToMachine, {
        sessionId: intruder.sessionId,
        chatroomId: source.chatroomId,
        workspaceId: source.workspaceId,
        token: 'any-token',
      }),
      'ACCESS_DENIED'
    );
  });
});
