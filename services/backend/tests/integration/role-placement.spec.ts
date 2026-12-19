/**
 * One placement record per (chatroomId, role), dual-written from the launch
 * request funnel. Routing readers read placements only.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import {
  resolveRolePlacement,
  listRolePlacementsForMachine,
} from '../../src/domain/usecase/agent/get-role-placement';
import { upsertLastSentLaunchRequest } from '../../src/domain/usecase/agent/record-last-sent-launch-request';
import { recordRolePlacement } from '../../src/domain/usecase/agent/record-role-placement';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

const WORKING_DIR = '/test/workspace';

async function seed(id: string, options?: { builderEntry?: boolean }) {
  const { sessionId, userId } = await createTestSession(`role-placement-${id}`);
  const chatroomId = options?.builderEntry
    ? await createBuilderEntryDuoChatroom(sessionId)
    : await createDuoTeamChatroom(sessionId);
  const machineId = `role-placement-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, userId, chatroomId, machineId };
}

async function registerWorkspace(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir = WORKING_DIR
): Promise<Id<'chatroom_workspaces'>> {
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'user',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId,
    chatroomId,
    workspaceId,
  });
  return workspaceId;
}

async function placementsFor(chatroomId: Id<'chatroom_rooms'>) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentRolePlacements')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function deletePlacements(chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await t.run(async (ctx) => {
    for (const row of await ctx.db
      .query('chatroom_agentRolePlacements')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect())
      await ctx.db.delete('chatroom_agentRolePlacements', row._id);
  });
}

async function seedLegacyLaunchRequest(args: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  userId: Id<'users'>;
  roleAsStored?: string;
}): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert('chatroom_agentLastSentLaunchRequests', {
      requestKey: `${args.chatroomId}:duo@1:${args.role.trim().toLowerCase()}`,
      requestId: crypto.randomUUID(),
      commandId: crypto.randomUUID(),
      chatroomId: args.chatroomId,
      teamStructureId: 'duo@1',
      role: args.roleAsStored ?? args.role,
      agentType: 'remote',
      machineId: args.machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
      reason: 'user.start',
      wantResume: false,
      requestedBy: args.userId,
      requestedAt: Date.now(),
    });
  });
}

async function pendingTask(chatroomId: Id<'chatroom_rooms'>) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', chatroomId).eq('status', 'pending')
      )
      .first()
  );
}

async function deleteMachineCommands(machineId: string): Promise<void> {
  await t.run(async (ctx) => {
    const rows = await ctx.db.query('chatroom_machineCommandInbox').collect();
    for (const row of rows) {
      if (row.machineId === machineId) await ctx.db.delete('chatroom_machineCommandInbox', row._id);
    }
  });
}

describe('role placements — dual-write', () => {
  test('saveConfig writes one placement per (chatroomId, role) and upserts in place', async () => {
    const { sessionId, chatroomId, machineId } = await seed('save-config');
    const workspaceId = await registerWorkspace(sessionId, chatroomId, machineId);

    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });
    const first = await placementsFor(chatroomId);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      chatroomId,
      role: 'builder',
      machineId,
      workspaceId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });

    // Saving the same role again updates the single row; it never inserts a second.
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'anthropic/claude-opus-4',
      workingDir: WORKING_DIR,
    });
    const updated = await placementsFor(chatroomId);
    expect(updated).toHaveLength(1);
    expect(updated[0]?._id).toBe(first[0]?._id);
    expect(updated[0]).toMatchObject({ model: 'anthropic/claude-opus-4' });
    expect(updated[0]!.updatedAt).toBeGreaterThanOrEqual(first[0]!.updatedAt);

    // A second role gets its own row.
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'planner',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });
    const both = await placementsFor(chatroomId);
    expect(both.map((row) => row.role).sort()).toEqual(['builder', 'planner']);
  });

  test('manual start, restart, and saved-config start each write the placement', async () => {
    const { sessionId, chatroomId, machineId } = await seed('write-paths', {
      builderEntry: true,
    });
    const workspaceId = await registerWorkspace(sessionId, chatroomId, machineId);

    // Manual start.
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'builder',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: WORKING_DIR,
    });
    expect(await placementsFor(chatroomId)).toHaveLength(1);
    expect((await placementsFor(chatroomId))[0]).toMatchObject({
      chatroomId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });
    expect((await placementsFor(chatroomId))[0]?.workspaceId).toBeUndefined();

    // Restart writes the placement when it is missing.
    await deletePlacements(chatroomId);
    await t.mutation(api.agents.requestRestart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'builder',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: WORKING_DIR,
    });
    const afterRestart = await placementsFor(chatroomId);
    expect(afterRestart).toHaveLength(1);
    expect(afterRestart[0]).toMatchObject({
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });

    // Saved-config start writes the placement from the saved configuration.
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });
    await deletePlacements(chatroomId);
    // Drop earlier queued commands so the saved-config start reaches startAgent.
    await deleteMachineCommands(machineId);
    const started = await t.mutation(api.agents.startFromCurrentConfig, {
      sessionId,
      chatroomId,
      role: 'builder',
    });
    expect(started.status).toBe('started');
    const afterSavedStart = await placementsFor(chatroomId);
    expect(afterSavedStart).toHaveLength(1);
    expect(afterSavedStart[0]).toMatchObject({
      chatroomId,
      role: 'builder',
      machineId,
      workspaceId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
    });
  });

  test('workspace switch updates the single placement row to the target machine and directory', async () => {
    const { sessionId, chatroomId, machineId } = await seed('workspace-switch');
    const workspaceA = await registerWorkspace(sessionId, chatroomId, machineId, '/work/a');
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId: workspaceA,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/work/a',
    });
    const [before] = await placementsFor(chatroomId);
    expect(before).toMatchObject({ machineId, workingDir: '/work/a' });

    const targetMachineId = 'role-placement-switch-target-machine';
    await registerMachineWithDaemon(sessionId, targetMachineId);
    await t.mutation(api.workspaces.switchWorkspace, {
      sessionId,
      chatroomId,
      machineId: targetMachineId,
      workingDir: '/work/b',
    });

    const after = await placementsFor(chatroomId);
    expect(after).toHaveLength(1);
    expect(after[0]?._id).toBe(before?._id);
    expect(after[0]).toMatchObject({
      chatroomId,
      role: 'builder',
      machineId: targetMachineId,
      workingDir: '/work/b',
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
    });
  });

  test('recordRolePlacement normalizes the role, upserts and suppresses no-op writes', async () => {
    const { chatroomId, machineId } = await seed('writer');

    const result = await t.run(async (ctx) => {
      const first = await recordRolePlacement(ctx, {
        chatroomId,
        role: ' Builder ',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'model-1',
        workingDir: '/work',
        now: 100,
      });
      const second = await recordRolePlacement(ctx, {
        chatroomId,
        role: 'builder',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'model-1',
        workingDir: '/work',
        now: 200,
      });
      const third = await recordRolePlacement(ctx, {
        chatroomId,
        role: 'builder',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'model-2',
        workingDir: '/work',
        now: 300,
      });
      const otherRole = await recordRolePlacement(ctx, {
        chatroomId,
        role: 'planner',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'model-1',
        workingDir: '/work',
        now: 150,
      });
      const listings = await listRolePlacementsForMachine(ctx, { machineId });
      return { first, second, third, otherRole, listings };
    });

    expect(result.first).toMatchObject({
      chatroomId,
      role: 'builder',
      machineId,
      agentHarness: 'opencode-sdk',
      model: 'model-1',
      workingDir: '/work',
      updatedAt: 100,
    });
    expect(result.second._id).toBe(result.first._id);
    expect(result.second.updatedAt).toBe(100);
    expect(result.second.model).toBe('model-1');
    expect(result.third._id).toBe(result.first._id);
    expect(result.third.updatedAt).toBe(300);
    expect(result.third.model).toBe('model-2');
    expect(result.otherRole._id).not.toBe(result.first._id);
    expect(result.listings.map((row) => row.role).sort()).toEqual(['builder', 'planner']);

    // The placement write owns the config inbox publish: one unchanged, one changed.
    const configEvents = await t.run((ctx) =>
      ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_machine_chatroom_role', (q) =>
          q.eq('machineId', machineId).eq('chatroomId', chatroomId).eq('role', 'builder')
        )
        .collect()
    );
    expect(configEvents).toHaveLength(2);
  });

  test('a custom launch request writes the snapshot but no placement', async () => {
    const { chatroomId, machineId, userId } = await seed('custom-agent-type');
    await t.run((ctx) =>
      upsertLastSentLaunchRequest(ctx, {
        requestId: crypto.randomUUID(),
        commandId: crypto.randomUUID(),
        chatroomId,
        teamStructureId: 'duo@1',
        role: 'planner',
        agentType: 'custom',
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: WORKING_DIR,
        reason: 'user.start',
        wantResume: false,
        requestedBy: userId,
        requestedAt: 100,
      })
    );

    const snapshots = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ role: 'planner', agentType: 'custom' });
    expect(await placementsFor(chatroomId)).toEqual([]);
    // No placement exists, so the custom snapshot stays non-routable.
    await expect(
      t.run((ctx) => resolveRolePlacement(ctx, { chatroomId, role: 'planner' }))
    ).resolves.toBeNull();
  });

  test('an unchanged start writes no placement row and leaves the feed output unchanged', async () => {
    const { sessionId, chatroomId, machineId } = await seed('unchanged-start');
    await registerWorkspace(sessionId, chatroomId, machineId);
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'planner',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: WORKING_DIR,
    });
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'start working',
      type: 'message',
    });

    const before = (await placementsFor(chatroomId))[0]!;
    const feedBefore = await t.query(api.daemon.taskStatus.listActive, {
      sessionId,
      machineId,
    });
    expect(feedBefore).toHaveLength(1);

    // Drop the pending start command so the second request reaches the write funnel.
    await deleteMachineCommands(machineId);
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role: 'planner',
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: WORKING_DIR,
    });

    const after = (await placementsFor(chatroomId))[0]!;
    expect(after).toEqual(before);
    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })
    ).resolves.toEqual(feedBefore);
  });
});

describe('role placements — routing', () => {
  test('a legacy-only launch request resolves no routing target and writes no placement', async () => {
    const { sessionId, userId, chatroomId, machineId } = await seed('legacy-fallback');
    const otherMachineId = 'role-placement-legacy-other-machine';
    await registerMachineWithDaemon(sessionId, otherMachineId);
    const role = 'planner';
    await seedLegacyLaunchRequest({ chatroomId, role, machineId, userId });

    // The P7 removal: routing readers never read the legacy launch request.
    const routingView = await t.run((ctx) => resolveRolePlacement(ctx, { chatroomId, role }));
    expect(routingView).toBeNull();
    expect(await placementsFor(chatroomId)).toEqual([]);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'start working',
      type: 'message',
    });
    const task = await pendingTask(chatroomId);
    expect(task?.assignedTo).toBe(role);

    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);

    // The status feed and action lookup have no target without a placement.
    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })
    ).resolves.toEqual([]);
    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId: otherMachineId })
    ).resolves.toEqual([]);
    await expect(
      t.query(api.machines.getAssignedTaskForAction, {
        sessionId,
        machineId,
        taskId: task!._id,
        role,
      })
    ).resolves.toBeNull();
    await expect(
      t.query(api.machines.getAssignedTaskForAction, {
        sessionId,
        machineId: otherMachineId,
        taskId: task!._id,
        role,
      })
    ).resolves.toBeNull();
    await expect(
      t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
        sessionId,
        machineId,
        taskId: task!._id,
        reason: 'injection_not_confirmed',
      })
    ).resolves.toEqual({ recorded: false });

    // No read path wrote a placement.
    expect(await placementsFor(chatroomId)).toEqual([]);
  });

  test('the placement wins for fan-out, listActive and action lookup on the placement machine', async () => {
    const { sessionId, chatroomId, machineId } = await seed('placement-wins');
    const otherMachineId = 'role-placement-wins-other-machine';
    await registerMachineWithDaemon(sessionId, otherMachineId);
    const role = 'planner';

    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role,
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: WORKING_DIR,
    });
    // Point the legacy launch request at another machine: the placement wins.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
      if (!row) throw new Error('launch request missing');
      await ctx.db.patch('chatroom_agentLastSentLaunchRequests', row._id, {
        machineId: otherMachineId,
      });
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'start working',
      type: 'message',
    });
    const task = await pendingTask(chatroomId);
    expect(task?.assignedTo).toBe(role);

    // One feed target: the placement machine. No inbox event is written.
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, {
        sessionId,
        machineId: otherMachineId,
      })
    ).resolves.toEqual([]);

    // listActive returns the task for the placement machine and nothing elsewhere.
    const active = await t.query(api.daemon.taskStatus.listActive, { sessionId, machineId });
    expect(active.map((row) => row.taskId)).toEqual([task!._id]);
    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId: otherMachineId })
    ).resolves.toEqual([]);

    // Optional chatroomId and role filters scope the feed.
    await expect(
      t.query(api.daemon.taskStatus.listActive, {
        sessionId,
        machineId,
        chatroomId,
        role,
      })
    ).resolves.toHaveLength(1);
    await expect(
      t.query(api.daemon.taskStatus.listActive, {
        sessionId,
        machineId,
        chatroomId,
        role: 'builder',
      })
    ).resolves.toEqual([]);

    // The action lookup serves the placement machine only.
    const action = await t.query(api.machines.getAssignedTaskForAction, {
      sessionId,
      machineId,
      taskId: task!._id,
      role,
    });
    expect(action).toMatchObject({ taskId: task!._id, chatroomId, assignedTo: role });
    await expect(
      t.query(api.machines.getAssignedTaskForAction, {
        sessionId,
        machineId: otherMachineId,
        taskId: task!._id,
        role,
      })
    ).resolves.toBeNull();

    // Delivery failure follows the placement machine, not the other machine.
    await expect(
      t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
        sessionId,
        machineId: otherMachineId,
        taskId: task!._id,
        reason: 'injection_not_confirmed',
      })
    ).resolves.toEqual({ recorded: false });
    await expect(
      t.mutation(api.daemon.taskStatus.recordDeliveryFailure, {
        sessionId,
        machineId,
        taskId: task!._id,
        reason: 'injection_not_confirmed',
      })
    ).resolves.toEqual({ recorded: true });

    const placements = await placementsFor(chatroomId);
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({ machineId, role });
  });

  test('allMigrationReferences contains no backfillRolePlacements', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../convex/migrations.ts', import.meta.url)),
      'utf8'
    );
    expect(source).not.toContain('backfillRolePlacements');
  });
});
