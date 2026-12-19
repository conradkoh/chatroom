/**
 * P7 task delivery placement routing migrations.
 *
 * `convertRemainingLaunchRequests` creates the missing placement for a
 * legacy-only active row and is idempotent. `purgeTaskInboxEvents` deletes
 * every legacy task-inbox row while the table remains in the schema.
 */

import { beforeEach, describe, expect, test } from 'vitest';

import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  WorkspaceTaskInboxEventStatus,
  WorkspaceTaskInboxEventType,
} from '../src/domain/entities/chatroom-workspace-task-inbox';
import { recordRolePlacement } from '../src/domain/usecase/agent/record-role-placement';
import { t } from '../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../tests/helpers/integration';
import { TEST_MODEL_OPENCODE } from '../tests/helpers/test-models';

const WORKING_DIR = '/test/workspace';

async function seed(id: string) {
  const { sessionId, userId } = await createTestSession(`task-placement-mig-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `task-placement-mig-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, userId, chatroomId, machineId };
}

async function runConvert() {
  return await t.mutation(internal.migrations.convertRemainingLaunchRequests, {
    cursor: null,
    batchSize: 25,
    reset: true,
  });
}

async function runPurge() {
  return await t.mutation(internal.migrations.purgeTaskInboxEvents, {
    cursor: null,
    batchSize: 100,
    reset: true,
  });
}

function launchRequestFields(args: {
  chatroomId: Id<'chatroom_rooms'>;
  userId: Id<'users'>;
  role: string;
  machineId: string;
  teamStructureId?: string;
  agentType?: 'remote' | 'custom';
  requestedAt?: number;
  workspaceId?: Id<'chatroom_workspaces'>;
}) {
  const teamStructureId = args.teamStructureId ?? 'duo@1';
  const role = args.role;
  const scopedKey = args.workspaceId
    ? `${args.chatroomId}:${teamStructureId}:${args.workspaceId}:${role}`
    : `${args.chatroomId}:${teamStructureId}:${role}`;
  return {
    requestKey: scopedKey,
    requestId: crypto.randomUUID(),
    commandId: crypto.randomUUID(),
    chatroomId: args.chatroomId,
    teamStructureId,
    role,
    agentType: args.agentType ?? ('remote' as const),
    machineId: args.machineId,
    ...(args.workspaceId === undefined ? {} : { workspaceId: args.workspaceId }),
    agentHarness: 'opencode-sdk' as const,
    model: TEST_MODEL_OPENCODE,
    workingDir: WORKING_DIR,
    reason: 'user.start',
    wantResume: false,
    requestedBy: args.userId,
    requestedAt: args.requestedAt ?? 100,
  };
}

async function clearRoutingTables(): Promise<void> {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('chatroom_agentLastSentLaunchRequests').collect()) {
      await ctx.db.delete('chatroom_agentLastSentLaunchRequests', row._id);
    }
    for (const row of await ctx.db.query('chatroom_agentRolePlacements').collect()) {
      await ctx.db.delete('chatroom_agentRolePlacements', row._id);
    }
    for (const row of await ctx.db.query('chatroomWorkspaceAgentConfigInbox').collect()) {
      await ctx.db.delete('chatroomWorkspaceAgentConfigInbox', row._id);
    }
    for (const row of await ctx.db.query('chatroomWorkspaceTaskInbox').collect()) {
      await ctx.db.delete('chatroomWorkspaceTaskInbox', row._id);
    }
  });
}

async function placementsFor(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentRolePlacements')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

describe('migration: convertRemainingLaunchRequests', () => {
  beforeEach(clearRoutingTables);

  test('creates the missing placement from a legacy-only row and re-running writes nothing', async () => {
    const { userId, chatroomId, machineId } = await seed('convert');
    await t.run(async (ctx) => {
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'planner',
          machineId,
          requestedAt: 100,
        })
      );
    });

    const before = await t.query(internal.daemon.taskStatus.getLegacyRoutingCounts, {});
    expect(before.legacyOnlyLaunchRequests).toBe(1);

    await runConvert();

    const created = await placementsFor(chatroomId);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      chatroomId,
      role: 'planner',
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: WORKING_DIR,
      updatedAt: 100,
    });
    const after = await t.query(internal.daemon.taskStatus.getLegacyRoutingCounts, {});
    expect(after.legacyOnlyLaunchRequests).toBe(0);

    const firstSnapshot = await t.run(async (ctx) => ({
      placements: await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect(),
      configEvents: await ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'planner'))
        .collect(),
    }));

    await runConvert();

    const secondSnapshot = await t.run(async (ctx) => ({
      placements: await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect(),
      configEvents: await ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', 'planner'))
        .collect(),
    }));
    expect(secondSnapshot).toEqual(firstSnapshot);
  });

  test('skips custom, inactive-structure, and already-converted rows', async () => {
    const { userId, chatroomId, machineId } = await seed('skips');
    let builderPlacementId: Id<'chatroom_agentRolePlacements'> | undefined;
    await t.run(async (ctx) => {
      // Custom snapshot: never routable.
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'planner',
          machineId,
          agentType: 'custom',
        })
      );
      // Stale team structure.
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'reviewer',
          machineId,
          teamStructureId: 'duo@old',
        })
      );
      // Builder already has a placement.
      const placement = await recordRolePlacement(ctx, {
        chatroomId,
        role: 'builder',
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'existing-model',
        workingDir: '/existing',
        now: 50,
      });
      builderPlacementId = placement._id;
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'builder',
          machineId: 'other-machine',
          requestedAt: 100,
        })
      );
    });

    await runConvert();

    const placements = await placementsFor(chatroomId);
    expect(placements.map((row) => row.role)).toEqual(['builder']);
    expect(placements[0]).toMatchObject({
      _id: builderPlacementId,
      model: 'existing-model',
      workingDir: '/existing',
      updatedAt: 50,
    });
  });

  test('converts the request the removed legacy reader resolved when keys collide', async () => {
    const { sessionId, userId, chatroomId, machineId } = await seed('collision');
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: WORKING_DIR,
      hostname: 'test-host',
      registeredBy: 'user',
    });
    await t.run(async (ctx) => {
      // The legacy-key row wins over a newer workspace-scoped row, matching
      // getLastSentLaunchRequestForRole without a workspace.
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'planner',
          machineId: 'legacy-key-machine',
          requestedAt: 100,
        })
      );
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'planner',
          machineId: 'scoped-key-machine',
          workspaceId,
          requestedAt: 200,
        })
      );
    });

    await runConvert();

    const placements = await placementsFor(chatroomId);
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({
      chatroomId,
      role: 'planner',
      machineId: 'legacy-key-machine',
      updatedAt: 100,
    });
  });
});

describe('migration: purgeTaskInboxEvents', () => {
  beforeEach(clearRoutingTables);

  test('deletes every task-inbox row and is idempotent', async () => {
    const { chatroomId, machineId } = await seed('purge');
    const taskId = await t.run((ctx) =>
      ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'body',
        status: 'pending',
        assignedTo: 'planner',
        createdAt: 100,
        updatedAt: 100,
        queuePosition: 0,
      })
    );
    await t.run(async (ctx) => {
      for (const status of [
        WorkspaceTaskInboxEventStatus.Pending,
        WorkspaceTaskInboxEventStatus.Processed,
      ]) {
        await ctx.db.insert('chatroomWorkspaceTaskInbox', {
          machineId,
          chatroomId,
          taskId,
          role: 'planner',
          eventType: WorkspaceTaskInboxEventType.TaskAssigned,
          status,
          task: {
            taskId,
            chatroomId,
            status: 'pending',
            assignedTo: 'planner',
            createdAt: 100,
            updatedAt: 100,
          },
          createdAt: 100,
          ...(status === WorkspaceTaskInboxEventStatus.Processed ? { processedAt: 200 } : {}),
        });
      }
    });
    const countInboxRows = () =>
      t.run((ctx) =>
        ctx.db
          .query('chatroomWorkspaceTaskInbox')
          .collect()
          .then((rows) => rows.length)
      );
    expect(await countInboxRows()).toBe(2);

    await runPurge();
    expect(await countInboxRows()).toBe(0);

    await runPurge();
    expect(await countInboxRows()).toBe(0);
  });
});

describe('task placement routing migration registration', () => {
  test('registers both P7 migrations in the ordered run plan', async () => {
    const statuses = await t.query(api.migrations.getRunAllStatus, {});
    const names = statuses.map((status) => status.name);
    const indexOf = (suffix: string) => names.findIndex((name) => name.endsWith(suffix));
    const backfillIndex = indexOf('backfillActiveTaskHeaders');

    expect(backfillIndex).toBeGreaterThan(-1);
    const convertIndex = indexOf('convertRemainingLaunchRequests');
    const purgeIndex = indexOf('purgeTaskInboxEvents');
    expect(convertIndex).toBeGreaterThan(-1);
    expect(convertIndex).toBeLessThan(backfillIndex);
    expect(purgeIndex).toBeGreaterThan(-1);
    expect(purgeIndex).toBeLessThan(backfillIndex);
  });
});
