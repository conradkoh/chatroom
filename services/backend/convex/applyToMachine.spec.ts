/**
 * Public-function proof for the apply-to-machine run API, worker, sweep, and reads.
 *
 * Drives `applyToMachine.start`, `cancel`, `dismiss`, `getCurrentRun`, `listTargets`
 * and the internal `runStep` and `sweep` only. Chatrooms, workspaces and snapshots
 * are seeded through public mutations where the production flow can produce them;
 * `t.run` seeds the rows production cannot create directly (custom-agent snapshots,
 * incomplete snapshots, status rows, pending team-switch stops, tasks, and
 * other-machine/other-user rows).
 */

import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { AgentHarness } from '../src/domain/entities/agent';
import {
  APPLY_TO_MACHINE_MAX_RESTARTS,
  APPLY_TO_MACHINE_RUN_STALE_AFTER_MS,
  APPLY_TO_MACHINE_TARGET_DELETE_BATCH,
  APPLY_TO_MACHINE_WORKER_POOL_SIZE,
} from '../src/domain/entities/apply-to-machine';
import { getTeamStructure } from '../src/domain/entities/team-presets';
import { TEAM_STOP_PENDING_MESSAGE } from '../src/domain/usecase/agent/apply-agent-config';
import { APPLY_TO_MACHINE_MESSAGES } from '../src/domain/usecase/agent/apply-to-machine';

type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;
type RunId = Id<'chatroom_applyToMachineRuns'>;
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
  machineId: string;
}

const T0 = 1_800_000_000_000;

const HARNESS_MODELS = {
  'opencode-sdk': ['openai/gpt-4', 'anthropic/claude'],
  'codex-sdk': [] as string[],
};

const ROLE_DEFAULT_MODEL = 'openai/gpt-4';

const TRIO_ROLES = getTeamStructure({ teamId: 'trio@1' }).roles.map(({ role }) => role);

// ─── Helpers ────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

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
  const machineId = args.machineId ?? actor.machineId;
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: actor.sessionId,
    chatroomId,
    machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'coordinator',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId: actor.sessionId,
    chatroomId,
    workspaceId,
  });
  return { chatroomId, workspaceId, workingDir, machineId };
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
    machineId: room.machineId,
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
      machineId: room.machineId,
      workspaceId: room.workspaceId,
      agentHarness: args.agentHarness ?? 'opencode-sdk',
      model: args.model ?? ROLE_DEFAULT_MODEL,
      workingDir: args.workingDir ?? room.workingDir,
      reason: 'user.config',
      wantResume: false,
      requestedBy: actor.userId,
      requestedAt: T0,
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
      machineId: room.machineId,
      workingDir: room.workingDir,
      projectedAt: T0,
      ...(status === 'offline' ? {} : { observedPid: options.observedPid ?? 4242 }),
    })
  );
}

async function seedPendingTeamSwitchStop(actor: Actor, chatroomId: ChatroomId): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machineCommandInbox', {
      machineId: actor.machineId,
      command: { type: 'agent.stop', chatroomId },
      createdAt: T0,
      deadline: T0 + 60_000,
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
    const presetId = await ctx.db.insert('chatroom_agentModelPresets', {
      userId: actor.userId,
      machineId: actor.machineId,
      teamId,
      name: 'Existing preset',
      nameKey: 'existing preset',
      entries: [{ role: 'coordinator', agentHarness: 'opencode-sdk', model: ROLE_DEFAULT_MODEL }],
      createdAt: T0,
      updatedAt: T0,
    });
    await ctx.db.insert('chatroom_agentModelPresetSelections', {
      chatroomId,
      userId: actor.userId,
      presetId,
      updatedAt: T0,
    });
  });
}

async function startFor(actor: Actor, source: RoomSeed) {
  return t.mutation(api.applyToMachine.start, {
    sessionId: actor.sessionId,
    chatroomId: source.chatroomId,
    workspaceId: source.workspaceId,
  });
}

async function startedRunId(actor: Actor, source: RoomSeed): Promise<RunId> {
  const result = await startFor(actor, source);
  if (result.outcome !== 'started') throw new Error(`expected started, got ${result.outcome}`);
  return result.runId;
}

async function cancelFor(actor: Actor, runId: RunId) {
  return t.mutation(api.applyToMachine.cancel, { sessionId: actor.sessionId, runId });
}

async function dismissFor(actor: Actor, runId: RunId) {
  return t.mutation(api.applyToMachine.dismiss, { sessionId: actor.sessionId, runId });
}

async function currentRunFor(actor: Actor, chatroomId: ChatroomId) {
  return t.query(api.applyToMachine.getCurrentRun, {
    sessionId: actor.sessionId,
    chatroomId,
  });
}

const DEFAULT_PAGE = { numItems: 100, cursor: null };

async function targetsFor(
  actor: Actor,
  runId: RunId,
  paginationOpts: { numItems: number; cursor: string | null } = DEFAULT_PAGE
) {
  return t.query(api.applyToMachine.listTargets, {
    sessionId: actor.sessionId,
    runId,
    paginationOpts,
  });
}

/** Runs every queued scheduled function, including the chain each step schedules. */
async function drain(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

/** Calls the discovery worker directly to advance one page without draining the chain. */
async function discoverOnce(runId: RunId): Promise<void> {
  await t.mutation(internal.applyToMachine.discoverStep, { runId });
}

/** Calls one lane step directly without draining the chain or its successors. */
async function runLaneOnce(runId: RunId, slot: number, token = 0): Promise<void> {
  await t.mutation(internal.applyToMachine.runLaneStep, { runId, slot, token });
}

/** Calls the completion barrier directly. */
async function settleOnce(runId: RunId): Promise<void> {
  await t.mutation(internal.applyToMachine.settleRun, { runId });
}

async function sweepOnce() {
  return t.mutation(internal.applyToMachine.sweep, {});
}

async function runRow(runId: RunId) {
  return t.run((ctx) => ctx.db.get('chatroom_applyToMachineRuns', runId));
}

async function lanesFor(runId: RunId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_applyToMachineRunLanes')
      .withIndex('by_run_slot', (q) => q.eq('runId', runId))
      .collect()
  );
}

async function laneFor(runId: RunId, slot: number) {
  const lanes = await lanesFor(runId);
  return lanes.find((lane) => lane.slot === slot) ?? null;
}

async function jobRows(runId: RunId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_applyToMachineJobs')
      .withIndex('by_run_createdAt', (q) => q.eq('runId', runId))
      .collect()
  );
}

async function setRunActivity(
  runId: RunId,
  args: { updatedAt: number; restartCount?: number }
): Promise<void> {
  await t.run((ctx) => ctx.db.patch('chatroom_applyToMachineRuns', runId, args));
}

async function setLaneActivity(
  runId: RunId,
  slot: number,
  args: { updatedAt: number; restartCount?: number; chainToken?: number }
): Promise<void> {
  const lane = await laneFor(runId, slot);
  if (!lane) throw new Error(`missing lane ${slot}`);
  await t.run((ctx) => ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, args));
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

/** Inserts eligible rooms and their active workspaces directly, for large-machine tests. */
async function seedRoomsBulk(actor: Actor, tagPrefix: string, count: number): Promise<RoomSeed[]> {
  const rooms: RoomSeed[] = [];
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
        registeredAt: T0,
        registeredBy: 'coordinator',
      });
      return { chatroomId, workspaceId };
    });
    rooms.push({
      chatroomId: ids.chatroomId,
      workspaceId: ids.workspaceId,
      workingDir,
      machineId: actor.machineId,
    });
  }
  return rooms;
}

/** Removes the run's active team assignment, to exercise the unavailable outcome. */
async function removeActiveTeam(chatroomId: ChatroomId): Promise<void> {
  await t.run(async (ctx) => {
    const active = await ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first();
    if (active) await ctx.db.delete('chatroom_activeTeamStructures', active._id);
  });
}

async function runsForUser(userId: Id<'users'>) {
  const runs = await t.run((ctx) => ctx.db.query('chatroom_applyToMachineRuns').collect());
  return runs.filter((run) => run.userId === userId);
}

// ─── 1. Start results and auth ───────────────────────────────────────────────

describe('apply to machine: start results and auth', () => {
  test('returns unavailable results for no team, no active workspace, and an unowned machine with no run row', async () => {
    const actor = await seedActor('start-unavailable');
    const source = await seedRoom(actor, { tag: 'start-unavailable-source' });
    const otherRoom = await seedRoom(actor, { tag: 'start-unavailable-foreign-workspace' });

    await removeActiveTeam(source.chatroomId);
    expect(await startFor(actor, source)).toEqual({
      outcome: 'unavailable',
      unavailable: { code: 'no_team', message: APPLY_TO_MACHINE_MESSAGES.noTeam },
    });
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: actor.sessionId,
      chatroomId: source.chatroomId,
      teamStructureId: 'trio@1',
    });

    expect(
      await t.mutation(api.applyToMachine.start, {
        sessionId: actor.sessionId,
        chatroomId: source.chatroomId,
        workspaceId: otherRoom.workspaceId,
      })
    ).toEqual({
      outcome: 'unavailable',
      unavailable: { code: 'no_workspace', message: APPLY_TO_MACHINE_MESSAGES.noWorkspace },
    });

    await t.run((ctx) =>
      ctx.db.patch('chatroom_workspaces', source.workspaceId, { removedAt: T0 })
    );
    expect(await startFor(actor, source)).toEqual({
      outcome: 'unavailable',
      unavailable: { code: 'no_workspace', message: APPLY_TO_MACHINE_MESSAGES.noWorkspace },
    });

    const other = await seedActor('start-unavailable-other');
    const foreignWorkspaceId = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: source.chatroomId,
        machineId: other.machineId,
        workingDir: '/repo/start-unavailable-foreign-machine',
        hostname: 'foreign-host',
        registeredAt: T0,
        registeredBy: 'coordinator',
      })
    );
    expect(
      await t.mutation(api.applyToMachine.start, {
        sessionId: actor.sessionId,
        chatroomId: source.chatroomId,
        workspaceId: foreignWorkspaceId,
      })
    ).toEqual({
      outcome: 'unavailable',
      unavailable: {
        code: 'machine_not_owned',
        message: APPLY_TO_MACHINE_MESSAGES.machineNotOwned,
      },
    });

    await drain();
    expect(await runsForUser(actor.userId)).toEqual([]);
  });

  test('a session that does not own the source chatroom gets ACCESS_DENIED', async () => {
    const owner = await seedActor('start-access-owner');
    const source = await seedRoom(owner, { tag: 'start-access-owner-source' });
    const intruder = await seedActor('start-access-intruder');

    await expectConvexErrorCode(startFor(intruder, source), 'ACCESS_DENIED');
    expect(await runsForUser(intruder.userId)).toEqual([]);
    await drain();
  });

  test('first start inserts a discovering run and schedules the step; repeated start returns existing', async () => {
    const actor = await seedActor('start-existing');
    const source = await seedRoom(actor, { tag: 'start-existing-source' });
    await saveRole(actor, source, 'coordinator');

    const first = await startFor(actor, source);
    expect(first.outcome).toBe('started');
    if (first.outcome !== 'started') throw new Error('expected started');

    const row = await runRow(first.runId);
    expect(row?.status).toBe('discovering');
    expect(row?.sourceTeamStructureId).toBe('trio@1');
    expect(row?.sourceTeamName).toBe('Trio');
    expect(row?.sourceWorkspaceLabel).toBe(`${actor.machineId}-host`);
    expect(row?.sourceHasSavedSettings).toBe(true);
    expect(row?.totalTargets).toBe(0);
    expect(row?.restartCount).toBe(0);

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view).toMatchObject({
      runId: first.runId,
      status: 'discovering',
      canCancel: true,
      counts: { total: 0, pending: 0, changed: 0, unchanged: 0, skipped: 0, failed: 0 },
      source: {
        teamStructureId: 'trio@1',
        teamName: 'Trio',
        workspaceLabel: `${actor.machineId}-host`,
        hasSavedSettings: true,
      },
    });

    expect(await startFor(actor, source)).toEqual({ outcome: 'existing', runId: first.runId });

    await drain();
    expect((await runRow(first.runId))?.status).toBe('complete');
    expect((await currentRunFor(actor, source.chatroomId))?.canCancel).toBe(false);
  });

  test('a concurrent start from another source chatroom on the same machine returns in_progress', async () => {
    const actor = await seedActor('start-in-progress');
    const source = await seedRoom(actor, { tag: 'start-in-progress-source' });
    const secondSource = await seedRoom(actor, { tag: 'start-in-progress-second' });
    await saveRole(actor, source, 'coordinator');

    const runId = await startedRunId(actor, source);
    expect(await startFor(actor, secondSource)).toEqual({ outcome: 'in_progress' });

    await drain();
    expect((await runRow(runId))?.status).toBe('complete');

    // After the first run is terminal, the second source can start its own run.
    const second = await startFor(actor, secondSource);
    expect(second.outcome).toBe('started');
    if (second.outcome !== 'started') throw new Error('expected started');
    expect(second.runId).not.toBe(runId);
    await drain();
    expect((await runRow(second.runId))?.status).toBe('complete');
  });

  test('a source on another machine can run while the first machine is active', async () => {
    const actor = await seedActor('start-two-machines');
    const sourceA = await seedRoom(actor, { tag: 'start-two-machines-a' });
    await saveRole(actor, sourceA, 'coordinator');
    const otherMachineId = 'apply-machine-start-two-machines-other';
    await registerMachine(actor, otherMachineId);
    const sourceB = await seedRoom(actor, {
      tag: 'start-two-machines-b',
      machineId: otherMachineId,
    });
    await saveRole(actor, sourceB, 'coordinator');

    const runA = await startedRunId(actor, sourceA);
    const runB = await startedRunId(actor, sourceB);
    expect(runB).not.toBe(runA);

    await drain();
    expect((await runRow(runA))?.status).toBe('complete');
    expect((await runRow(runB))?.status).toBe('complete');
  });
});

// ─── 2. Discovery ────────────────────────────────────────────────────────────

describe('apply to machine: discovery', () => {
  test('includes only owned active main chatrooms on the source machine and switches the eligible ones', async () => {
    const actor = await seedActor('enum');
    const source = await seedRoom(actor, { tag: 'enum-source' });
    await saveRole(actor, source, 'coordinator');

    const older = await seedRoom(actor, {
      tag: 'enum-older',
      teamStructureId: 'duo@1',
      name: 'Older room',
    });
    const newer = await seedRoom(actor, { tag: 'enum-newer', teamStructureId: 'duo@1' });
    await setLastActivity([
      [older.chatroomId, 1_000],
      [newer.chatroomId, 2_000],
    ]);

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
    const machineMismatchedPrimary = await seedRoom(actor, {
      tag: 'enum-mismatched-primary',
      teamStructureId: 'duo@1',
    });
    const foreignPrimaryWorkspace = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: machineMismatchedPrimary.chatroomId,
        machineId: otherMachineId,
        workingDir: '/repo/enum-mismatched-primary-other',
        hostname: 'other-host',
        registeredAt: T0 + 10,
        registeredBy: 'coordinator',
      })
    );
    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId: actor.sessionId,
      chatroomId: machineMismatchedPrimary.chatroomId,
      workspaceId: foreignPrimaryWorkspace,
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
        registeredAt: T0,
        registeredBy: 'coordinator',
      })
    );

    const runId = await startedRunId(actor, source);
    await drain();

    const page = await targetsFor(actor, runId);
    expect(page.page.map((job) => job.chatroomId).sort()).toEqual(
      [newer.chatroomId, older.chatroomId].sort()
    );
    expect(targetById(page.page, older.chatroomId).displayName).toBe('Older room');
    expect(targetById(page.page, newer.chatroomId).displayName).toBe('Duo');
    expect(page.page.every((job) => job.status === 'done')).toBe(true);
    expect(page.page.every((job) => job.outcome === 'team_switched')).toBe(true);

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });

    // Excluded chatrooms never change: team stays duo@1 and no trio snapshot is written.
    for (const excluded of [completed, ephemeral, otherMachine, machineMismatchedPrimary]) {
      expect((await readActiveTeam(excluded.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(excluded, 'coordinator')).toBeNull();
    }
    expect((await readActiveTeam(noWorkspace))?.teamStructureId).toBe('duo@1');
    expect((await readActiveTeam(otherUserChatroom))?.teamStructureId).toBe('duo@1');
  });

  test('inserts one job per chatroom even with multiple active workspaces on the machine', async () => {
    const actor = await seedActor('enum-multi-workspace');
    const source = await seedRoom(actor, { tag: 'enum-multi-workspace-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, {
      tag: 'enum-multi-workspace-target',
      teamStructureId: 'duo@1',
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId: target.chatroomId,
        machineId: actor.machineId,
        workingDir: '/repo/enum-multi-workspace-target-second',
        hostname: 'test-host',
        registeredAt: T0 + 5,
        registeredBy: 'coordinator',
      })
    );

    const runId = await startedRunId(actor, source);
    await drain();

    const jobs = await jobRows(runId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.chatroomId).toBe(target.chatroomId);
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
  });

  test('completes discovery with counters and makes no target writes before jobs run', async () => {
    const actor = await seedActor('discovery-counters');
    const source = await seedRoom(actor, { tag: 'discovery-counters-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, {
      tag: 'discovery-counters-target',
      teamStructureId: 'duo@1',
    });

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);

    const mid = await runRow(runId);
    expect(mid?.status).toBe('running');
    expect(mid?.totalTargets).toBe(1);
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 1,
      pending: 1,
      changed: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const jobs = await jobRows(runId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.status).toBe('pending');
    // No target writes until the job mutation runs.
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(target, 'coordinator')).toBeNull();

    await drain();
    const after = await currentRunFor(actor, source.chatroomId);
    expect(after?.status).toBe('complete');
    expect(after?.counts).toEqual({
      total: 1,
      pending: 0,
      changed: 1,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
  });

  test('more than 32 eligible targets complete without AGENT_OPERATION_LIMIT', async () => {
    const actor = await seedActor('discovery-40');
    const source = await seedRoom(actor, { tag: 'discovery-40-source' });
    await saveRole(actor, source, 'coordinator');
    const targets = await seedRoomsBulk(actor, 'discovery-40-target', 40);

    const runId = await startedRunId(actor, source);
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 40,
      pending: 0,
      changed: 40,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const jobs = await jobRows(runId);
    expect(jobs).toHaveLength(40);
    expect(jobs.every((job) => job.status === 'done' && job.outcome === 'team_switched')).toBe(
      true
    );
    expect(jobs.every((job) => job.slot >= 0 && job.slot < APPLY_TO_MACHINE_WORKER_POOL_SIZE)).toBe(
      true
    );
    for (const target of targets) {
      expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    }
  });

  test('more than 1000 active workspace rows on the machine page to completion without AGENT_OPERATION_LIMIT', async () => {
    const actor = await seedActor('discovery-1001');
    const source = await seedRoom(actor, { tag: 'discovery-1001-source' });
    await saveRole(actor, source, 'coordinator');
    const targets = await seedRoomsBulk(actor, 'discovery-1001-target', 2);
    await t.run(async (ctx) => {
      for (let index = 0; index < 1001; index += 1) {
        await ctx.db.insert('chatroom_workspaces', {
          chatroomId: source.chatroomId,
          machineId: actor.machineId,
          workingDir: `/repo/discovery-1001-extra-${index}`,
          hostname: 'test-host',
          registeredAt: T0,
          registeredBy: 'coordinator',
        });
      }
    });

    const runId = await startedRunId(actor, source);
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const jobs = await jobRows(runId);
    expect(jobs).toHaveLength(2);
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
    }
  });
});

// ─── 3. Target outcomes ──────────────────────────────────────────────────────

describe('apply to machine: target outcomes', () => {
  test('team-switch target switches the team, clears the preset selection, queues the team-switch action, saves snapshots, and starts nothing', async () => {
    const actor = await seedActor('switch');
    const source = await seedRoom(actor, { tag: 'switch-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder');

    const target = await seedRoom(actor, { tag: 'switch-target', teamStructureId: 'duo@1' });
    await seedPresetSelection(actor, target.chatroomId);
    const taskId = await t.run((ctx) =>
      ctx.db.insert('chatroom_tasks', {
        chatroomId: target.chatroomId,
        createdBy: 'user',
        content: 'in-flight planner task',
        status: 'in_progress',
        assignedTo: 'planner',
        queuePosition: 0,
        createdAt: T0,
        updatedAt: T0,
      })
    );

    const runId = await startedRunId(actor, source);
    await drain();

    const result = targetById((await targetsFor(actor, runId)).page, target.chatroomId);
    expect(result.outcome).toBe('team_switched');
    expect(result.failedRoles).toBeUndefined();

    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');

    const stops = await readTeamSwitchStops(target.chatroomId);
    expect(stops).toHaveLength(1);
    expect(stops[0]?.command).toMatchObject({ type: 'agent.stop', chatroomId: target.chatroomId });
    expect(stops[0]?.machineId).toBe(actor.machineId);

    expect(await readPresetSelections(target.chatroomId)).toEqual([]);

    // The daemon reassigns its in-flight tasks from the team_switch action.
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.assignedTo).toBe('planner');
    expect(task?.status).toBe('in_progress');

    const teamSwitchActions = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', actor.machineId))
        .collect();
      return rows.filter(
        (row) => row.command.type === 'team_switch' && row.command.chatroomId === target.chatroomId
      );
    });
    expect(teamSwitchActions).toHaveLength(1);
    expect(teamSwitchActions[0]?.command).toMatchObject({
      type: 'team_switch',
      chatroomId: target.chatroomId,
      entryPointRole: 'coordinator',
    });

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
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toMatchObject({
      total: 1,
      changed: 1,
      pending: 0,
    });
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

    const target = await seedRoom(actor, { tag: 'switch-failed-target', teamStructureId: 'duo@1' });
    await insertSnapshot(actor, target, { role: 'coordinator', agentType: 'custom' });

    const runId = await startedRunId(actor, source);
    await drain();

    const result = targetById((await targetsFor(actor, runId)).page, target.chatroomId);
    expect(result.outcome).toBe('team_switched');
    expect(result.failedRoles).toEqual([
      { role: 'coordinator', reason: 'This role runs a custom agent and cannot be reconfigured' },
      { role: 'specifier', reason: "Agent harness 'claude-sdk' is not available on this machine" },
    ]);
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
    expect((await readSnapshot(target, 'coordinator'))?.agentType).toBe('custom');
    expect(await readSnapshot(target, 'specifier')).toBeNull();
  });

  test('saves a changed role with one start request, leaves a matching target unchanged', async () => {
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

    const runId = await startedRunId(actor, source);
    await drain();

    const page = await targetsFor(actor, runId);
    expect(targetById(page.page, stoppedTarget.chatroomId).outcome).toBe('updated');
    expect((await readSnapshot(stoppedTarget, 'builder'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect((await readSnapshot(stoppedTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);

    expect(targetById(page.page, matchingTarget.chatroomId).outcome).toBe('unchanged');
    expect((await readSnapshot(matchingTarget, 'builder'))?.requestId).toBe(
      matchingSnapshotBefore?.requestId
    );

    const starts = await readLaunchCommands(actor.machineId, stoppedTarget.chatroomId);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.command).toMatchObject({
      type: 'agent.requestStart',
      chatroomId: stoppedTarget.chatroomId,
      role: 'builder',
      model: ROLE_DEFAULT_MODEL,
      reason: 'user.restart',
    });
    expect(await readLaunchCommands(actor.machineId, matchingTarget.chatroomId)).toEqual([]);
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 1,
      unchanged: 1,
      skipped: 0,
      failed: 0,
    });
  });

  test('requests a start for a changed running role exactly once and ignores the projection', async () => {
    const actor = await seedActor('sameteam-restart');
    const source = await seedRoom(actor, { tag: 'sameteam-restart-source' });
    await saveRole(actor, source, 'coordinator');

    const target = await seedRoom(actor, { tag: 'sameteam-restart-target' });
    await saveRole(actor, target, 'coordinator', 'anthropic/claude');
    await seedStatus(actor, target, 'coordinator', 'waiting');

    const runId = await startedRunId(actor, source);
    await drain();

    expect(targetById((await targetsFor(actor, runId)).page, target.chatroomId).outcome).toBe(
      'updated'
    );
    const commands = await readLaunchCommands(actor.machineId, target.chatroomId);
    expect(commands).toHaveLength(1);
    expect(commands[0]?.command).toMatchObject({
      type: 'agent.requestStart',
      chatroomId: target.chatroomId,
      role: 'coordinator',
      model: ROLE_DEFAULT_MODEL,
      reason: 'user.restart',
    });
    expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect((await currentRunFor(actor, source.chatroomId))?.counts.changed).toBe(1);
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

    const runId = await startedRunId(actor, source);
    await drain();

    const result = targetById((await targetsFor(actor, runId)).page, target.chatroomId);
    expect(result.outcome).toBe('failed');
    expect(result.failedRoles).toEqual([
      { role: 'coordinator', reason: 'This role runs a custom agent and cannot be reconfigured' },
    ]);
    expect((await readSnapshot(target, 'coordinator'))?.requestId).toBe('custom-request-id');
    expect(await readLaunchCommands(actor.machineId, target.chatroomId)).toEqual([]);
    expect((await currentRunFor(actor, source.chatroomId))?.counts.failed).toBe(1);
  });

  test('repairs an incomplete saved snapshot and requests a start for it', async () => {
    const actor = await seedActor('sameteam-incomplete');
    const source = await seedRoom(actor, { tag: 'sameteam-incomplete-source' });
    await saveRole(actor, source, 'coordinator');
    await saveRole(actor, source, 'builder', 'anthropic/claude');

    const target = await seedRoom(actor, { tag: 'sameteam-incomplete-target' });
    await insertSnapshot(actor, target, { role: 'coordinator', model: '' });
    await seedStatus(actor, target, 'coordinator', 'working');
    await saveRole(actor, target, 'builder');

    const runId = await startedRunId(actor, source);
    await drain();

    const result = targetById((await targetsFor(actor, runId)).page, target.chatroomId);
    expect(result.outcome).toBe('updated');
    expect(result.failedRoles).toBeUndefined();
    expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect((await readSnapshot(target, 'builder'))?.model).toBe('anthropic/claude');
    const commands = await readLaunchCommands(actor.machineId, target.chatroomId);
    expect(commands).toHaveLength(2);
    expect(commands.map((row) => row.command)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'agent.requestStart',
          role: 'coordinator',
          model: ROLE_DEFAULT_MODEL,
          reason: 'user.restart',
        }),
        expect.objectContaining({
          type: 'agent.requestStart',
          role: 'builder',
          model: 'anthropic/claude',
          reason: 'user.restart',
        }),
      ])
    );
  });

  test('custom agent, unavailable harness, and unavailable model fail per role without aborting other targets', async () => {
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

    const runId = await startedRunId(actor, source);
    await drain();

    const page = await targetsFor(actor, runId);
    const customResult = targetById(page.page, customTarget.chatroomId);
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

    const plainResult = targetById(page.page, plainTarget.chatroomId);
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

    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
  });

  test('a target with a pending team-switch stop is skipped with the stop message', async () => {
    const actor = await seedActor('switch-stop');
    const source = await seedRoom(actor, { tag: 'switch-stop-source' });
    await saveRole(actor, source, 'coordinator');
    const stopped = await seedRoom(actor, { tag: 'switch-stop-target', teamStructureId: 'duo@1' });
    await seedPendingTeamSwitchStop(actor, stopped.chatroomId);

    const runId = await startedRunId(actor, source);
    await drain();

    const result = targetById((await targetsFor(actor, runId)).page, stopped.chatroomId);
    expect(result.outcome).toBe('skipped');
    expect(result.reason).toBe(TEAM_STOP_PENDING_MESSAGE);
    expect((await readActiveTeam(stopped.chatroomId))?.teamStructureId).toBe('duo@1');
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 1,
      pending: 0,
      changed: 0,
      unchanged: 0,
      skipped: 1,
      failed: 0,
    });
  });
});

// ─── 4. Staleness ────────────────────────────────────────────────────────────

describe('apply to machine: staleness', () => {
  async function twoDuoTargetsWithOneJobProcessed(tag: string) {
    const actor = await seedActor(tag);
    const source = await seedRoom(actor, { tag: `${tag}-source` });
    await saveRole(actor, source, 'coordinator');
    const targetA = await seedRoom(actor, { tag: `${tag}-target-a`, teamStructureId: 'duo@1' });
    const targetB = await seedRoom(actor, { tag: `${tag}-target-b`, teamStructureId: 'duo@1' });
    const runId = await startedRunId(actor, source);
    await discoverOnce(runId); // discovery completes
    await runLaneOnce(runId, 0, 0); // one target job commits
    return { actor, source, targetA, targetB, runId };
  }

  async function expectStaleSourceAfterOneJob(args: {
    actor: Actor;
    source: RoomSeed;
    targetA: RoomSeed;
    targetB: RoomSeed;
    runId: RunId;
  }): Promise<void> {
    const { actor, runId } = args;
    await drain();
    const view = await currentRunFor(actor, args.source.chatroomId);
    expect(view?.status).toBe('stale_source');
    expect(view?.counts).toMatchObject({ total: 2, pending: 1, changed: 1 });
    const jobs = await jobRows(runId);
    const done = jobs.filter((job) => job.status === 'done');
    const pending = jobs.filter((job) => job.status === 'pending');
    expect(done).toHaveLength(1);
    expect(pending).toHaveLength(1);
    const staleJob = pending[0]!;
    const committedJob = done[0]!;
    const committedRoom =
      committedJob.chatroomId === args.targetA.chatroomId ? args.targetA : args.targetB;
    const staleRoom = staleJob.chatroomId === args.targetA.chatroomId ? args.targetA : args.targetB;
    expect((await readActiveTeam(committedRoom.chatroomId))?.teamStructureId).toBe('trio@1');
    expect((await readActiveTeam(staleRoom.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(staleRoom, 'coordinator')).toBeNull();
  }

  test('a changed source team mid-run marks stale_source and leaves the remaining job pending', async () => {
    const ctx = await twoDuoTargetsWithOneJobProcessed('stale-team');
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: ctx.actor.sessionId,
      chatroomId: ctx.source.chatroomId,
      teamStructureId: 'duo@1',
    });
    await expectStaleSourceAfterOneJob(ctx);
  });

  test('a removed source workspace mid-run marks stale_source and leaves the remaining job pending', async () => {
    const ctx = await twoDuoTargetsWithOneJobProcessed('stale-workspace');
    await t.run((ctxRun) =>
      ctxRun.db.patch('chatroom_workspaces', ctx.source.workspaceId, { removedAt: T0 })
    );
    await expectStaleSourceAfterOneJob(ctx);
  });

  test('a changed source snapshot mid-run marks stale_source and leaves the remaining job pending', async () => {
    const ctx = await twoDuoTargetsWithOneJobProcessed('stale-snapshot');
    await saveRole(ctx.actor, ctx.source, 'coordinator', 'anthropic/claude');
    await expectStaleSourceAfterOneJob(ctx);
  });

  test('a target whose team or active workspace changed after discovery is skipped while other jobs apply', async () => {
    const actor = await seedActor('stale-target');
    const source = await seedRoom(actor, { tag: 'stale-target-source' });
    await saveRole(actor, source, 'coordinator');

    const staleTeamTarget = await seedRoom(actor, {
      tag: 'stale-target-team',
      teamStructureId: 'duo@1',
    });
    const staleWorkspaceTarget = await seedRoom(actor, {
      tag: 'stale-target-workspace',
      teamStructureId: 'duo@1',
    });
    const freshTarget = await seedRoom(actor, {
      tag: 'stale-target-fresh',
      teamStructureId: 'duo@1',
    });

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId); // discovery captures every target's workspace and team

    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: actor.sessionId,
      chatroomId: staleTeamTarget.chatroomId,
      teamStructureId: 'solo@1',
    });
    await t.run((ctx) =>
      ctx.db.patch('chatroom_workspaces', staleWorkspaceTarget.workspaceId, { removedAt: T0 })
    );

    await drain();

    const page = await targetsFor(actor, runId);
    const staleTeam = targetById(page.page, staleTeamTarget.chatroomId);
    expect(staleTeam.outcome).toBe('skipped');
    expect(staleTeam.reason).toBe(APPLY_TO_MACHINE_MESSAGES.staleTargetReason);
    expect((await readActiveTeam(staleTeamTarget.chatroomId))?.teamStructureId).toBe('solo@1');
    expect(await readSnapshot(staleTeamTarget, 'coordinator')).toBeNull();

    const staleWorkspace = targetById(page.page, staleWorkspaceTarget.chatroomId);
    expect(staleWorkspace.outcome).toBe('skipped');
    expect(staleWorkspace.reason).toBe(APPLY_TO_MACHINE_MESSAGES.staleTargetReason);
    expect((await readActiveTeam(staleWorkspaceTarget.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(staleWorkspaceTarget, 'coordinator')).toBeNull();

    expect(targetById(page.page, freshTarget.chatroomId).outcome).toBe('team_switched');
    expect((await readActiveTeam(freshTarget.chatroomId))?.teamStructureId).toBe('trio@1');
    expect((await readSnapshot(freshTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 3,
      pending: 0,
      changed: 1,
      unchanged: 0,
      skipped: 2,
      failed: 0,
    });
  });
});

// ─── 5. Cancellation ─────────────────────────────────────────────────────────

describe('apply to machine: cancellation', () => {
  test('cancel before the first step marks the run cancelled and the drain writes nothing', async () => {
    const actor = await seedActor('cancel-early');
    const source = await seedRoom(actor, { tag: 'cancel-early-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, { tag: 'cancel-early-target', teamStructureId: 'duo@1' });

    const runId = await startedRunId(actor, source);
    expect(await cancelFor(actor, runId)).toEqual({ outcome: 'cancelled' });

    const row = await runRow(runId);
    expect(row?.status).toBe('cancelled');
    expect(row?.completedAt).toBe(T0);
    expect(row?.expiresAt).toBeGreaterThan(T0);

    await drain();
    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('cancelled');
    expect(view?.canCancel).toBe(false);
    expect(view?.completedAt).toBe(T0);
    // No job was discovered or executed after the cancel.
    expect(await jobRows(runId)).toEqual([]);
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(target, 'coordinator')).toBeNull();

    expect(await cancelFor(actor, runId)).toEqual({ outcome: 'already_terminal' });
  });

  test('cancel after one committed job stops the remaining job and keeps processed counts', async () => {
    const actor = await seedActor('cancel-mid');
    const source = await seedRoom(actor, { tag: 'cancel-mid-source' });
    await saveRole(actor, source, 'coordinator');
    const targetA = await seedRoom(actor, { tag: 'cancel-mid-target-a', teamStructureId: 'duo@1' });
    const targetB = await seedRoom(actor, { tag: 'cancel-mid-target-b', teamStructureId: 'duo@1' });

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId); // discovery completes
    await runLaneOnce(runId, 0, 0); // one job commits

    expect(await cancelFor(actor, runId)).toEqual({ outcome: 'cancelled' });
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('cancelled');
    expect(view?.counts).toEqual({
      total: 2,
      pending: 1,
      changed: 1,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const jobs = await jobRows(runId);
    expect(jobs.filter((job) => job.status === 'done')).toHaveLength(1);
    expect(jobs.filter((job) => job.status === 'pending')).toHaveLength(1);
    const pendingJob = jobs.find((job) => job.status === 'pending')!;
    const pendingRoom = pendingJob.chatroomId === targetA.chatroomId ? targetA : targetB;
    expect((await readActiveTeam(pendingRoom.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(pendingRoom, 'coordinator')).toBeNull();
  });

  test('cancel returns not_found for a foreign or missing run', async () => {
    const actor = await seedActor('cancel-not-found');
    const source = await seedRoom(actor, { tag: 'cancel-not-found-source' });
    const intruder = await seedActor('cancel-not-found-intruder');
    const runId = await startedRunId(actor, source);
    await drain();

    expect(await cancelFor(intruder, runId)).toEqual({ outcome: 'not_found' });

    const deletedRunId = await startedRunId(actor, source);
    await t.run((ctx) => ctx.db.delete('chatroom_applyToMachineRuns', deletedRunId));
    expect(await cancelFor(actor, deletedRunId)).toEqual({ outcome: 'not_found' });
    await drain();
  });
});

// ─── 6. Recovery sweep ───────────────────────────────────────────────────────

describe('apply to machine: recovery sweep', () => {
  test('restarts a stale active run below max restarts and it completes after the drain', async () => {
    const actor = await seedActor('sweep-restart');
    const source = await seedRoom(actor, { tag: 'sweep-restart-source' });
    await saveRole(actor, source, 'coordinator');
    const target = await seedRoom(actor, { tag: 'sweep-restart-target', teamStructureId: 'duo@1' });

    const runId = await startedRunId(actor, source);
    await setRunActivity(runId, {
      updatedAt: T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1,
      restartCount: 0,
    });

    await sweepOnce();
    const restarted = await runRow(runId);
    expect(restarted?.status).toBe('discovering');
    expect(restarted?.restartCount).toBe(1);
    expect(restarted?.updatedAt).toBe(T0);

    await drain();
    expect((await runRow(runId))?.status).toBe('complete');
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
  });

  test('a stale active lane at max restarts fails its head pending job and continues the lane', async () => {
    const actor = await seedActor('sweep-fail-job');
    const source = await seedRoom(actor, { tag: 'sweep-fail-job-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < APPLY_TO_MACHINE_WORKER_POOL_SIZE + 1; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `sweep-fail-job-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId); // discovery leaves nine pending jobs, two in slot 0
    const slotJobs = (await jobRows(runId)).filter((job) => job.slot === 0);
    expect(slotJobs).toHaveLength(2);
    await setLaneActivity(runId, 0, {
      updatedAt: T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1,
      restartCount: APPLY_TO_MACHINE_MAX_RESTARTS,
    });

    await sweepOnce();
    const afterSweepJobs = (await jobRows(runId)).filter((job) => job.slot === 0);
    const failedJob = afterSweepJobs.find((job) => job.status === 'done');
    expect(failedJob?.outcome).toBe('failed');
    expect(failedJob?.reason).toBe(APPLY_TO_MACHINE_MESSAGES.targetFailedReason);
    expect(afterSweepJobs.filter((job) => job.status === 'pending')).toHaveLength(1);

    const mid = await runRow(runId);
    expect(mid?.status).toBe('running');
    expect(mid?.restartCount).toBe(0);
    const lane = await laneFor(runId, 0);
    expect(lane?.processedTargets).toBe(1);
    expect(lane?.failedTargets).toBe(1);
    expect(lane?.restartCount).toBe(0);
    expect(lane?.chainToken).toBe(1);
    expect(lane?.status).toBe('active');
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 9,
      pending: 8,
      changed: 0,
      unchanged: 0,
      skipped: 0,
      failed: 1,
    });

    await drain();
    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 9,
      pending: 0,
      changed: 8,
      unchanged: 0,
      skipped: 0,
      failed: 1,
    });
    // The failed head job left its target unchanged; every other target applied.
    const failedTarget = targets.find((target) => target.chatroomId === failedJob?.chatroomId);
    if (!failedTarget) throw new Error('missing failed target');
    expect((await readActiveTeam(failedTarget.chatroomId))?.teamStructureId).toBe('duo@1');
    expect(await readSnapshot(failedTarget, 'coordinator')).toBeNull();
    for (const target of targets) {
      if (target.chatroomId === failedTarget.chatroomId) continue;
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
      expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    }
  });

  test('a discovering run at max restarts becomes failed', async () => {
    const actor = await seedActor('sweep-fail-discovering');
    const source = await seedRoom(actor, { tag: 'sweep-fail-discovering-source' });
    const target = await seedRoom(actor, {
      tag: 'sweep-fail-discovering-target',
      teamStructureId: 'duo@1',
    });

    const runId = await startedRunId(actor, source);
    await setRunActivity(runId, {
      updatedAt: T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1,
      restartCount: APPLY_TO_MACHINE_MAX_RESTARTS,
    });

    await sweepOnce();
    const failed = await runRow(runId);
    expect(failed?.status).toBe('failed');
    expect(failed?.completedAt).toBe(T0);
    expect(failed?.expiresAt).toBeGreaterThan(T0);

    await drain();
    expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
  });
});

// ─── 6b. Concurrent lane pool ────────────────────────────────────────────────

describe('apply to machine: concurrent lane pool', () => {
  test('creates one active lane per non-empty slot only', async () => {
    const actor = await seedActor('lane-non-empty');
    const source = await seedRoom(actor, { tag: 'lane-non-empty-source' });
    await saveRole(actor, source, 'coordinator');
    for (let index = 0; index < 3; index += 1) {
      await seedRoom(actor, {
        tag: `lane-non-empty-target-${index}`,
        teamStructureId: 'duo@1',
      });
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);

    const lanes = await lanesFor(runId);
    expect(lanes.map((lane) => lane.slot).sort((a, b) => a - b)).toEqual([0, 1, 2]);
    expect(lanes.every((lane) => lane.totalTargets === 1)).toBe(true);
    expect(lanes.every((lane) => lane.status === 'active')).toBe(true);
  });

  test('assigns jobs to slots modulo the pool size and matches lane totals to assigned jobs', async () => {
    const actor = await seedActor('lane-partition');
    const source = await seedRoom(actor, { tag: 'lane-partition-source' });
    await saveRole(actor, source, 'coordinator');
    const targetCount = APPLY_TO_MACHINE_WORKER_POOL_SIZE + 2;
    for (let index = 0; index < targetCount; index += 1) {
      await seedRoom(actor, {
        tag: `lane-partition-target-${index}`,
        teamStructureId: 'duo@1',
      });
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);

    const jobs = await jobRows(runId);
    expect(jobs).toHaveLength(targetCount);
    // Worked example for K = 8 with 10 targets: slots 0..7, then slots 0 and 1.
    expect(jobs.map((job) => job.slot).sort((a, b) => a - b)).toEqual([
      0, 0, 1, 1, 2, 3, 4, 5, 6, 7,
    ]);

    const lanes = await lanesFor(runId);
    expect(lanes).toHaveLength(APPLY_TO_MACHINE_WORKER_POOL_SIZE);
    const laneTotals = lanes
      .map((lane) => ({ slot: lane.slot, totalTargets: lane.totalTargets }))
      .sort((a, b) => a.slot - b.slot);
    expect(laneTotals).toEqual([
      { slot: 0, totalTargets: 2 },
      { slot: 1, totalTargets: 2 },
      { slot: 2, totalTargets: 1 },
      { slot: 3, totalTargets: 1 },
      { slot: 4, totalTargets: 1 },
      { slot: 5, totalTargets: 1 },
      { slot: 6, totalTargets: 1 },
      { slot: 7, totalTargets: 1 },
    ]);
    for (const lane of lanes) {
      expect(lane.status).toBe('active');
      expect(lane.processedTargets).toBe(0);
      expect(lane.changedTargets).toBe(0);
      expect(lane.unchangedTargets).toBe(0);
      expect(lane.skippedTargets).toBe(0);
      expect(lane.failedTargets).toBe(0);
      expect(lane.restartCount).toBe(0);
      expect(lane.chainToken).toBe(0);
    }
    const run = await runRow(runId);
    expect(run?.status).toBe('running');
    expect(run?.totalTargets).toBe(targetCount);
    expect(lanes.reduce((sum, lane) => sum + lane.totalTargets, 0)).toBe(run?.totalTargets);
    expect(await currentRunFor(actor, source.chatroomId)).toMatchObject({
      status: 'running',
      counts: {
        total: targetCount,
        pending: targetCount,
        changed: 0,
        unchanged: 0,
        skipped: 0,
        failed: 0,
      },
    });
  });

  test('executing two lane steps advances only those lanes and lane sums drive counts', async () => {
    const actor = await seedActor('lane-independence');
    const source = await seedRoom(actor, { tag: 'lane-independence-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 4; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-independence-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    await runLaneOnce(runId, 0, 0);
    await runLaneOnce(runId, 1, 0);

    const jobs = await jobRows(runId);
    const doneJobs = jobs.filter((job) => job.status === 'done');
    expect(doneJobs).toHaveLength(2);
    expect(doneJobs.every((job) => job.slot === 0 || job.slot === 1)).toBe(true);
    expect(jobs.filter((job) => job.status === 'pending')).toHaveLength(2);
    for (const doneJob of doneJobs) {
      const target = targets.find((candidate) => candidate.chatroomId === doneJob.chatroomId);
      if (!target) throw new Error('missing done target');
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
      expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    }

    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 4,
      pending: 2,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });

    for (const slot of [0, 1]) {
      const lane = await laneFor(runId, slot);
      expect(lane?.processedTargets).toBe(1);
      expect(lane?.changedTargets).toBe(1);
      expect(lane?.status).toBe('finished');
      expect(lane?.chainToken).toBe(1);
    }
    for (const slot of [2, 3]) {
      const lane = await laneFor(runId, slot);
      expect(lane?.processedTargets).toBe(0);
      expect(lane?.status).toBe('active');
    }
    const run = await runRow(runId);
    expect(run?.status).toBe('running');
    expect(run).not.toHaveProperty('pendingTargets');
    expect(run).not.toHaveProperty('changedTargets');
    expect(run).not.toHaveProperty('unchangedTargets');
    expect(run).not.toHaveProperty('skippedTargets');
    expect(run).not.toHaveProperty('failedTargets');

    const page = await targetsFor(actor, runId);
    expect(page.page.filter((job) => job.status === 'done')).toHaveLength(2);
    expect(page.page.filter((job) => job.status === 'pending')).toHaveLength(2);
    expect(page.page.filter((job) => job.outcome === 'team_switched')).toHaveLength(2);
  });

  test('settleRun completes only after every lane is finished and processed totals match', async () => {
    const actor = await seedActor('lane-settle');
    const source = await seedRoom(actor, { tag: 'lane-settle-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 4; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-settle-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    for (const slot of [0, 1, 2]) await runLaneOnce(runId, slot, 0);

    await settleOnce(runId);
    const mid = await runRow(runId);
    expect(mid?.status).toBe('running');
    expect(mid?.completedAt).toBeUndefined();

    await drain();
    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 4,
      pending: 0,
      changed: 4,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
      expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    }
    for (const lane of await lanesFor(runId)) {
      expect(lane.status).toBe('finished');
      expect(lane.processedTargets).toBe(1);
    }

    const completedRow = await runRow(runId);
    vi.setSystemTime(T0 + 5_000);
    await settleOnce(runId);
    const afterLateSettle = await runRow(runId);
    expect(afterLateSettle?.status).toBe('complete');
    expect(afterLateSettle?.completedAt).toBe(completedRow?.completedAt);
    expect(afterLateSettle?.updatedAt).toBe(completedRow?.updatedAt);
  });

  test('duplicate and stale lane tokens do not apply a target twice', async () => {
    const actor = await seedActor('lane-token');
    const source = await seedRoom(actor, { tag: 'lane-token-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < APPLY_TO_MACHINE_WORKER_POOL_SIZE + 1; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-token-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    expect((await laneFor(runId, 0))?.totalTargets).toBe(2);

    await runLaneOnce(runId, 0, 0);
    const firstPassJobs = (await jobRows(runId)).filter((job) => job.slot === 0);
    const firstJob = firstPassJobs.find((job) => job.status === 'done');
    if (!firstJob) throw new Error('expected a done slot-0 job');
    const firstTarget = targets.find((target) => target.chatroomId === firstJob.chatroomId);
    if (!firstTarget) throw new Error('missing first target');
    const firstSnapshot = await readSnapshot(firstTarget, 'coordinator');
    expect(firstSnapshot).not.toBeNull();

    // A duplicate call with the same token is a no-op: the lane advanced its token.
    await runLaneOnce(runId, 0, 0);
    const afterDuplicateJobs = (await jobRows(runId)).filter((job) => job.slot === 0);
    expect(afterDuplicateJobs.filter((job) => job.status === 'done')).toHaveLength(1);
    expect(afterDuplicateJobs.filter((job) => job.status === 'pending')).toHaveLength(1);
    const afterDuplicateSnapshot = await readSnapshot(firstTarget, 'coordinator');
    expect(afterDuplicateSnapshot?.requestId).toBe(firstSnapshot?.requestId);
    expect(afterDuplicateSnapshot?.requestedAt).toBe(firstSnapshot?.requestedAt);
    expect((await laneFor(runId, 0))?.chainToken).toBe(1);

    // A sweep restart bumps the lane token and fences the old scheduled calls.
    await setLaneActivity(runId, 0, {
      updatedAt: T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1,
      restartCount: 0,
    });
    await sweepOnce();
    const restarted = await laneFor(runId, 0);
    expect(restarted?.restartCount).toBe(1);
    expect(restarted?.chainToken).toBe(2);
    expect(restarted?.updatedAt).toBe(T0);
    expect(restarted?.processedTargets).toBe(1);

    await runLaneOnce(runId, 0, 0);
    await runLaneOnce(runId, 0, 1);
    const fencedJobs = (await jobRows(runId)).filter((job) => job.slot === 0);
    expect(fencedJobs.filter((job) => job.status === 'done')).toHaveLength(1);
    expect(fencedJobs.filter((job) => job.status === 'pending')).toHaveLength(1);
    expect((await laneFor(runId, 0))?.chainToken).toBe(2);
    expect((await laneFor(runId, 0))?.processedTargets).toBe(1);

    await drain();
    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: APPLY_TO_MACHINE_WORKER_POOL_SIZE + 1,
      pending: 0,
      changed: APPLY_TO_MACHINE_WORKER_POOL_SIZE + 1,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const doneJobs = (await jobRows(runId)).filter((job) => job.status === 'done');
    expect(doneJobs).toHaveLength(APPLY_TO_MACHINE_WORKER_POOL_SIZE + 1);
    const snapshots = [];
    for (const target of targets) {
      const snapshot = await readSnapshot(target, 'coordinator');
      expect(snapshot).not.toBeNull();
      snapshots.push(snapshot!);
    }
    expect(new Set(snapshots.map((snapshot) => snapshot.requestId)).size).toBe(snapshots.length);
    const finalFirstSnapshot = await readSnapshot(firstTarget, 'coordinator');
    expect(finalFirstSnapshot?.requestId).toBe(firstSnapshot?.requestId);
    expect(finalFirstSnapshot?.requestedAt).toBe(firstSnapshot?.requestedAt);
  });

  test('cancel after one committed lane job stops pending lanes and keeps the committed count', async () => {
    const actor = await seedActor('lane-cancel-mid');
    const source = await seedRoom(actor, { tag: 'lane-cancel-mid-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 4; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-cancel-mid-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    await runLaneOnce(runId, 0, 0);
    expect(await cancelFor(actor, runId)).toEqual({ outcome: 'cancelled' });
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('cancelled');
    expect(view?.counts).toEqual({
      total: 4,
      pending: 3,
      changed: 1,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const jobs = await jobRows(runId);
    const doneJobs = jobs.filter((job) => job.status === 'done');
    expect(doneJobs).toHaveLength(1);
    expect(jobs.filter((job) => job.status === 'pending')).toHaveLength(3);
    const committedTarget = targets.find((target) => target.chatroomId === doneJobs[0]!.chatroomId);
    if (!committedTarget) throw new Error('missing committed target');
    expect((await readActiveTeam(committedTarget.chatroomId))?.teamStructureId).toBe('trio@1');
    expect((await readSnapshot(committedTarget, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    for (const target of targets) {
      if (target.chatroomId === committedTarget.chatroomId) continue;
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(target, 'coordinator')).toBeNull();
    }
  });

  test('cancel immediately after discovery stops every lane before any target write', async () => {
    const actor = await seedActor('lane-cancel-start');
    const source = await seedRoom(actor, { tag: 'lane-cancel-start-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 3; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-cancel-start-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    expect(await cancelFor(actor, runId)).toEqual({ outcome: 'cancelled' });
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('cancelled');
    expect(view?.counts).toEqual({
      total: 3,
      pending: 3,
      changed: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    expect((await jobRows(runId)).every((job) => job.status === 'pending')).toBe(true);
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(target, 'coordinator')).toBeNull();
    }
  });

  test('a source change after discovery stops every lane before any target write', async () => {
    const actor = await seedActor('lane-stale-all');
    const source = await seedRoom(actor, { tag: 'lane-stale-all-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 4; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-stale-all-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    await saveRole(actor, source, 'coordinator', 'anthropic/claude');
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('stale_source');
    expect(view?.counts).toEqual({
      total: 4,
      pending: 4,
      changed: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    expect((await jobRows(runId)).every((job) => job.status === 'pending')).toBe(true);
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(target, 'coordinator')).toBeNull();
    }
  });

  test('a source change after one lane commits keeps that lane count and stops the rest', async () => {
    const actor = await seedActor('lane-stale-one');
    const source = await seedRoom(actor, { tag: 'lane-stale-one-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 4; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-stale-one-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    await runLaneOnce(runId, 0, 0);
    await saveRole(actor, source, 'coordinator', 'anthropic/claude');
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('stale_source');
    expect(view?.counts).toEqual({
      total: 4,
      pending: 3,
      changed: 1,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const jobs = await jobRows(runId);
    const doneJobs = jobs.filter((job) => job.status === 'done');
    expect(doneJobs).toHaveLength(1);
    expect(jobs.filter((job) => job.status === 'pending')).toHaveLength(3);
    const committedTarget = targets.find((target) => target.chatroomId === doneJobs[0]!.chatroomId);
    if (!committedTarget) throw new Error('missing committed target');
    expect((await readActiveTeam(committedTarget.chatroomId))?.teamStructureId).toBe('trio@1');
    for (const target of targets) {
      if (target.chatroomId === committedTarget.chatroomId) continue;
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(target, 'coordinator')).toBeNull();
    }
  });

  test('restarts a stale active lane below max restarts and drain completes every target', async () => {
    const actor = await seedActor('lane-sweep-restart');
    const source = await seedRoom(actor, { tag: 'lane-sweep-restart-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 2; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-sweep-restart-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    await setLaneActivity(runId, 0, {
      updatedAt: T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1,
      restartCount: 0,
    });

    const sweep = await sweepOnce();
    expect(sweep.restartedLanes).toBe(1);
    const lane = await laneFor(runId, 0);
    expect(lane?.restartCount).toBe(1);
    expect(lane?.chainToken).toBe(1);
    expect(lane?.updatedAt).toBe(T0);
    const laneOne = await laneFor(runId, 1);
    expect(laneOne?.restartCount).toBe(0);
    expect(laneOne?.chainToken).toBe(0);
    expect((await runRow(runId))?.status).toBe('running');

    await drain();
    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
    }
  });

  test('retires a stale active lane of a cancelled run without touching its counts', async () => {
    const actor = await seedActor('lane-sweep-terminal');
    const source = await seedRoom(actor, { tag: 'lane-sweep-terminal-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 2; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-sweep-terminal-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    await cancelFor(actor, runId);
    await setLaneActivity(runId, 0, {
      updatedAt: T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1,
      restartCount: 0,
    });

    const sweep = await sweepOnce();
    expect(sweep.restartedLanes).toBe(0);
    expect(sweep.failedJobs).toBe(0);
    const lane = await laneFor(runId, 0);
    expect(lane?.status).toBe('finished');
    expect(lane?.processedTargets).toBe(0);
    expect(lane?.changedTargets).toBe(0);
    expect(lane?.failedTargets).toBe(0);
    expect(lane?.chainToken).toBe(0);
    expect(lane?.restartCount).toBe(0);
    expect(lane?.updatedAt).toBe(T0);
    expect((await runRow(runId))?.status).toBe('cancelled');

    await drain();
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('duo@1');
      expect(await readSnapshot(target, 'coordinator')).toBeNull();
    }
  });

  test('keeps active lanes when the sweep restarts a stale discovering run', async () => {
    const actor = await seedActor('lane-sweep-discovering-lanes');
    const source = await seedRoom(actor, { tag: 'lane-sweep-discovering-lanes-source' });
    await saveRole(actor, source, 'coordinator');
    const targets: RoomSeed[] = [];
    for (let index = 0; index < 2; index += 1) {
      targets.push(
        await seedRoom(actor, {
          tag: `lane-sweep-discovering-lanes-target-${index}`,
          teamStructureId: 'duo@1',
        })
      );
    }

    const runId = await startedRunId(actor, source);
    await discoverOnce(runId);
    const staleAt = T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1;
    // A dead discovery chain that already created its lanes and jobs.
    await t.run((ctx) =>
      ctx.db.patch('chatroom_applyToMachineRuns', runId, {
        status: 'discovering',
        updatedAt: staleAt,
      })
    );
    for (const slot of [0, 1]) {
      await setLaneActivity(runId, slot, { updatedAt: staleAt, restartCount: 0, chainToken: 0 });
    }

    const sweep = await sweepOnce();
    expect(sweep.restartedRuns).toBe(1);
    expect(sweep.restartedLanes).toBe(0);
    const restarted = await runRow(runId);
    expect(restarted?.status).toBe('discovering');
    expect(restarted?.restartCount).toBe(1);
    for (const slot of [0, 1]) {
      const lane = await laneFor(runId, slot);
      expect(lane?.status).toBe('active');
      expect(lane?.restartCount).toBe(0);
      expect(lane?.chainToken).toBe(0);
      expect(lane?.updatedAt).toBe(T0);
    }

    await drain();
    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    for (const target of targets) {
      expect((await readActiveTeam(target.chatroomId))?.teamStructureId).toBe('trio@1');
      expect((await readSnapshot(target, 'coordinator'))?.model).toBe(ROLE_DEFAULT_MODEL);
    }
  });

  test('completes a stale running run whose lanes are all finished when settleRun was lost', async () => {
    const actor = await seedActor('lane-sweep-lost-settle');
    const source = await seedRoom(actor, { tag: 'lane-sweep-lost-settle-source' });
    const staleAt = T0 - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS - 1;

    const runId = await t.run(async (ctx) => {
      const runId = await ctx.db.insert('chatroom_applyToMachineRuns', {
        userId: actor.userId,
        sourceChatroomId: source.chatroomId,
        sourceWorkspaceId: source.workspaceId,
        machineId: actor.machineId,
        sourceTeamStructureId: 'trio@1',
        sourceTeamName: 'Trio',
        sourceWorkspaceLabel: 'host',
        sourceHasSavedSettings: false,
        sourceDigest: 'c'.repeat(64),
        status: 'running',
        totalTargets: 2,
        restartCount: 0,
        createdAt: staleAt,
        updatedAt: staleAt,
      });
      for (const slot of [0, 1]) {
        await ctx.db.insert('chatroom_applyToMachineRunLanes', {
          runId,
          slot,
          status: 'finished',
          totalTargets: 1,
          processedTargets: 1,
          changedTargets: 1,
          unchangedTargets: 0,
          skippedTargets: 0,
          failedTargets: 0,
          restartCount: 0,
          chainToken: 1,
          createdAt: staleAt,
          updatedAt: staleAt,
          finishedAt: staleAt,
        });
      }
      return runId;
    });

    const sweep = await sweepOnce();
    expect(sweep.restartedLanes).toBe(0);
    const run = await runRow(runId);
    expect(run?.status).toBe('complete');
    expect(run?.completedAt).toBe(T0);
    expect(run?.expiresAt).toBeGreaterThan(T0);
    expect((await currentRunFor(actor, source.chatroomId))?.counts).toEqual({
      total: 2,
      pending: 0,
      changed: 2,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
  });
});

// ─── 7. Retention cleanup ────────────────────────────────────────────────────

describe('apply to machine: retention cleanup', () => {
  test('deletes expired terminal runs with their jobs and lanes in bounded batches, leaving non-expired runs', async () => {
    const actor = await seedActor('retention');
    const source = await seedRoom(actor, { tag: 'retention-source' });
    const machineId = actor.machineId;
    const jobCount = APPLY_TO_MACHINE_TARGET_DELETE_BATCH + 1;

    const { expiredRunId, keptRunId } = await t.run(async (ctx) => {
      const expiredRunId = await ctx.db.insert('chatroom_applyToMachineRuns', {
        userId: actor.userId,
        sourceChatroomId: source.chatroomId,
        sourceWorkspaceId: source.workspaceId,
        machineId,
        sourceTeamStructureId: 'trio@1',
        sourceTeamName: 'Trio',
        sourceWorkspaceLabel: 'host',
        sourceHasSavedSettings: false,
        sourceDigest: 'a'.repeat(64),
        status: 'complete',
        totalTargets: jobCount,
        restartCount: 0,
        createdAt: T0 - 10_000,
        updatedAt: T0 - 10_000,
        completedAt: T0 - 10_000,
        expiresAt: T0 - 1,
      });
      await ctx.db.insert('chatroom_applyToMachineRunLanes', {
        runId: expiredRunId,
        slot: 0,
        status: 'finished',
        totalTargets: jobCount,
        processedTargets: jobCount,
        changedTargets: jobCount,
        unchangedTargets: 0,
        skippedTargets: 0,
        failedTargets: 0,
        restartCount: 0,
        chainToken: 1,
        createdAt: T0 - 10_000,
        updatedAt: T0 - 10_000,
        finishedAt: T0 - 10_000,
      });
      for (let index = 0; index < jobCount; index += 1) {
        await ctx.db.insert('chatroom_applyToMachineJobs', {
          runId: expiredRunId,
          slot: 0,
          chatroomId: source.chatroomId,
          workspaceId: source.workspaceId,
          team: null,
          displayName: `room-${index}`,
          status: 'done',
          outcome: 'team_switched',
          createdAt: T0 - 10_000 + index,
          updatedAt: T0 - 10_000,
          completedAt: T0 - 10_000,
        });
      }
      const keptRunId = await ctx.db.insert('chatroom_applyToMachineRuns', {
        userId: actor.userId,
        sourceChatroomId: source.chatroomId,
        sourceWorkspaceId: source.workspaceId,
        machineId,
        sourceTeamStructureId: 'trio@1',
        sourceTeamName: 'Trio',
        sourceWorkspaceLabel: 'host',
        sourceHasSavedSettings: false,
        sourceDigest: 'b'.repeat(64),
        status: 'complete',
        totalTargets: 0,
        restartCount: 0,
        createdAt: T0 - 10_000,
        updatedAt: T0 - 10_000,
        completedAt: T0 - 10_000,
        expiresAt: T0 + 100_000,
      });
      return { expiredRunId, keptRunId };
    });

    const first = await sweepOnce();
    expect(first.deletedJobs).toBe(APPLY_TO_MACHINE_TARGET_DELETE_BATCH);
    expect(first.deletedLanes).toBe(0);
    expect(first.deletedRuns).toBe(0);
    expect(first.hasMore).toBe(true);
    expect(await runRow(expiredRunId)).not.toBeNull();
    expect((await lanesFor(expiredRunId)).length).toBe(1);
    expect((await jobRows(expiredRunId)).length).toBe(1);

    // The sweep handler reschedules itself when more work remains.
    await drain();
    expect(await runRow(expiredRunId)).toBeNull();
    expect(await lanesFor(expiredRunId)).toEqual([]);
    expect(await jobRows(expiredRunId)).toEqual([]);
    expect(await runRow(keptRunId)).not.toBeNull();
  });
});

// ─── 8. Dismiss and reads ────────────────────────────────────────────────────

describe('apply to machine: dismiss and reads', () => {
  test('dismiss hides a terminal run, is idempotent, and a new run becomes current', async () => {
    const actor = await seedActor('dismiss');
    const source = await seedRoom(actor, { tag: 'dismiss-source' });
    await saveRole(actor, source, 'coordinator');
    await seedRoom(actor, { tag: 'dismiss-target', teamStructureId: 'duo@1' });

    const firstRunId = await startedRunId(actor, source);
    expect(await dismissFor(actor, firstRunId)).toEqual({ outcome: 'still_running' });

    await drain();
    expect((await currentRunFor(actor, source.chatroomId))?.runId).toBe(firstRunId);
    expect(await dismissFor(actor, firstRunId)).toEqual({ outcome: 'dismissed' });
    expect(await currentRunFor(actor, source.chatroomId)).toBeNull();
    expect(await dismissFor(actor, firstRunId)).toEqual({ outcome: 'dismissed' });

    const secondRunId = await startedRunId(actor, source);
    expect(secondRunId).not.toBe(firstRunId);
    await drain();
    expect((await currentRunFor(actor, source.chatroomId))?.runId).toBe(secondRunId);
  });

  test('getCurrentRun returns null for foreign chatrooms, absent runs, and unauthenticated sessions', async () => {
    const actor = await seedActor('reads-null');
    const source = await seedRoom(actor, { tag: 'reads-null-source' });
    await saveRole(actor, source, 'coordinator');
    const idleRoom = await seedRoom(actor, { tag: 'reads-null-idle' });
    const other = await seedActor('reads-null-other');
    const otherRoom = await seedRoom(other, { tag: 'reads-null-other-room' });

    await startedRunId(actor, source);
    await drain();

    expect((await currentRunFor(actor, source.chatroomId))?.status).toBe('complete');
    expect(await currentRunFor(actor, idleRoom.chatroomId)).toBeNull();
    expect(await currentRunFor(actor, otherRoom.chatroomId)).toBeNull();
    expect(await currentRunFor(other, source.chatroomId)).toBeNull();
    expect(
      await t.query(api.applyToMachine.getCurrentRun, {
        sessionId: 'reads-null-unauthenticated' as SessionId,
        chatroomId: source.chatroomId,
      })
    ).toBeNull();
  });

  test('listTargets paginates in creation order and returns an empty page for foreign, missing, or unauthenticated callers', async () => {
    const actor = await seedActor('list-targets');
    const source = await seedRoom(actor, { tag: 'list-targets-source' });
    await saveRole(actor, source, 'coordinator');
    await seedRoom(actor, { tag: 'list-targets-a', teamStructureId: 'duo@1', name: 'Alpha room' });
    await seedRoom(actor, { tag: 'list-targets-b', teamStructureId: 'duo@1', name: 'Beta room' });
    await seedRoom(actor, { tag: 'list-targets-c', teamStructureId: 'duo@1', name: 'Gamma room' });
    const other = await seedActor('list-targets-other');

    const runId = await startedRunId(actor, source);
    await drain();

    const jobOrder = (await jobRows(runId)).map((job) => job.chatroomId);
    const firstPage = await targetsFor(actor, runId, { numItems: 2, cursor: null });
    expect(firstPage.page).toHaveLength(2);
    expect(firstPage.isDone).toBe(false);
    expect(firstPage.page.map((job) => job.chatroomId)).toEqual(jobOrder.slice(0, 2));
    expect(firstPage.page[0]).toMatchObject({
      status: 'done',
      outcome: 'team_switched',
    });
    expect(firstPage.page.map((job) => job.displayName).sort()).toEqual(
      ['Alpha room', 'Beta room'].sort()
    );

    const secondPage = await targetsFor(actor, runId, {
      numItems: 2,
      cursor: firstPage.continueCursor,
    });
    expect(secondPage.page).toHaveLength(1);
    expect(secondPage.isDone).toBe(true);
    expect(secondPage.page.map((job) => job.chatroomId)).toEqual(jobOrder.slice(2));
    expect(secondPage.page[0]?.displayName).toBe('Gamma room');

    expect(await targetsFor(other, runId)).toEqual({
      page: [],
      isDone: true,
      continueCursor: '',
    });

    const deletedRunId = await startedRunId(actor, source);
    await t.run((ctx) => ctx.db.delete('chatroom_applyToMachineRuns', deletedRunId));
    expect(await targetsFor(actor, deletedRunId)).toEqual({
      page: [],
      isDone: true,
      continueCursor: '',
    });

    expect(
      await t.query(api.applyToMachine.listTargets, {
        sessionId: 'list-targets-unauthenticated' as SessionId,
        runId,
        paginationOpts: DEFAULT_PAGE,
      })
    ).toEqual({ page: [], isDone: true, continueCursor: '' });

    await drain();
  });

  test('dismiss returns not_found for a foreign or missing run', async () => {
    const actor = await seedActor('dismiss-not-found');
    const source = await seedRoom(actor, { tag: 'dismiss-not-found-source' });
    const intruder = await seedActor('dismiss-not-found-intruder');
    const runId = await startedRunId(actor, source);
    await drain();
    await cancelFor(actor, runId);

    expect(await dismissFor(intruder, runId)).toEqual({ outcome: 'not_found' });

    const deletedRunId = await startedRunId(actor, source);
    await t.run((ctx) => ctx.db.delete('chatroom_applyToMachineRuns', deletedRunId));
    expect(await dismissFor(actor, deletedRunId)).toEqual({ outcome: 'not_found' });
    await drain();
  });
});

// ─── 9. Reported machine shape ───────────────────────────────────────────────

describe('apply to machine: reported shape', () => {
  test('the 25-target × 10-role shape completes with every target job processed', async () => {
    const actor = await seedActor('reported-shape');
    const source = await seedRoom(actor, { tag: 'reported-shape-source' });
    expect(TRIO_ROLES).toHaveLength(10);
    for (const role of TRIO_ROLES) await saveRole(actor, source, role);

    const targets: RoomSeed[] = [];
    for (let index = 0; index < 25; index += 1) {
      targets.push(await seedRoom(actor, { tag: `reported-shape-target-${index}` }));
    }

    const runId = await startedRunId(actor, source);
    await drain();

    const view = await currentRunFor(actor, source.chatroomId);
    expect(view?.status).toBe('complete');
    expect(view?.counts).toEqual({
      total: 25,
      pending: 0,
      changed: 25,
      unchanged: 0,
      skipped: 0,
      failed: 0,
    });
    const page = await targetsFor(actor, runId);
    expect(page.page).toHaveLength(25);
    expect(page.page.every((job) => job.outcome === 'updated')).toBe(true);
    for (const target of targets) {
      for (const role of TRIO_ROLES) {
        expect((await readSnapshot(target, role))?.model).toBe(ROLE_DEFAULT_MODEL);
      }
    }
  });
});
