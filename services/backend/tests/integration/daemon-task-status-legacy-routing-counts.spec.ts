/**
 * internal.daemon.taskStatus:getLegacyRoutingCounts — end-to-end
 *
 * The zero-legacy-rows check counts remote launch requests for active team
 * structures whose (chatroomId, role) has no placement, plus pending
 * `chatroomWorkspaceTaskInbox` rows.
 */

import { beforeEach, describe, expect, test } from 'vitest';

import { internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import {
  WorkspaceTaskInboxEventStatus,
  WorkspaceTaskInboxEventType,
} from '../../src/domain/entities/chatroom-workspace-task-inbox';
import { recordRolePlacement } from '../../src/domain/usecase/agent/record-role-placement';
import { t } from '../../test.setup';
import { createDuoTeamChatroom, createTestSession } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

async function seed(id: string) {
  const { sessionId, userId } = await createTestSession(`legacy-counts-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  return { sessionId, userId, chatroomId };
}

function launchRequestFields(args: {
  chatroomId: Id<'chatroom_rooms'>;
  userId: Id<'users'>;
  role: string;
  machineId: string;
  teamStructureId?: string;
  agentType?: 'remote' | 'custom';
  requestedAt?: number;
}) {
  const role = args.role;
  const teamStructureId = args.teamStructureId ?? 'duo@1';
  return {
    requestKey: `${args.chatroomId}:${teamStructureId}:${role}`,
    requestId: crypto.randomUUID(),
    commandId: crypto.randomUUID(),
    chatroomId: args.chatroomId,
    teamStructureId,
    role,
    agentType: args.agentType ?? ('remote' as const),
    machineId: args.machineId,
    agentHarness: 'opencode-sdk' as const,
    model: TEST_MODEL_OPENCODE,
    workingDir: '/test/workspace',
    reason: 'user.start',
    wantResume: false,
    requestedBy: args.userId,
    requestedAt: args.requestedAt ?? 100,
  };
}

async function seedInboxRow(args: {
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
  taskId: Id<'chatroom_tasks'>;
  role: string;
  status: WorkspaceTaskInboxEventStatus;
  createdAt: number;
}) {
  await t.run(async (ctx) => {
    await ctx.db.insert('chatroomWorkspaceTaskInbox', {
      machineId: args.machineId,
      chatroomId: args.chatroomId,
      taskId: args.taskId,
      role: args.role,
      eventType: WorkspaceTaskInboxEventType.TaskAssigned,
      status: args.status,
      task: {
        taskId: args.taskId,
        chatroomId: args.chatroomId,
        status: 'pending',
        assignedTo: args.role,
        createdAt: args.createdAt,
        updatedAt: args.createdAt,
      },
      createdAt: args.createdAt,
      ...(args.status === WorkspaceTaskInboxEventStatus.Processed
        ? { processedAt: args.createdAt + 1 }
        : {}),
    });
  });
}

async function clearRoutingTables(): Promise<void> {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query('chatroom_agentLastSentLaunchRequests').collect()) {
      await ctx.db.delete('chatroom_agentLastSentLaunchRequests', row._id);
    }
    for (const row of await ctx.db.query('chatroom_agentRolePlacements').collect()) {
      await ctx.db.delete('chatroom_agentRolePlacements', row._id);
    }
    for (const row of await ctx.db.query('chatroomWorkspaceTaskInbox').collect()) {
      await ctx.db.delete('chatroomWorkspaceTaskInbox', row._id);
    }
  });
}

describe('internal.daemon.taskStatus:getLegacyRoutingCounts', () => {
  beforeEach(clearRoutingTables);

  test('reports zero for an empty deployment', async () => {
    const result = await t.query(internal.daemon.taskStatus.getLegacyRoutingCounts, {});

    expect(result).toEqual({ legacyOnlyLaunchRequests: 0, pendingTaskInboxRows: 0 });
  });

  test('counts only remote active-structure launch requests without a placement and pending inbox rows', async () => {
    const { userId, chatroomId } = await seed('counts');
    const machineId = 'legacy-counts-machine';

    const taskResult = await t.run(async (ctx) => {
      // Counts: active structure, remote, no placement.
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({ chatroomId, userId, role: 'planner', machineId })
      );
      // Ignored: a placement already routes builder.
      await recordRolePlacement(ctx, {
        chatroomId,
        role: 'builder',
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/workspace',
        now: 50,
      });
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({ chatroomId, userId, role: 'builder', machineId })
      );
      // Ignored: stale team structure.
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'planner',
          machineId,
          teamStructureId: 'duo@old',
          requestedAt: 60,
        })
      );
      // Ignored: non-remote snapshot.
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({
          chatroomId,
          userId,
          role: 'reviewer',
          machineId,
          agentType: 'custom',
        })
      );

      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'body',
        status: 'pending',
        assignedTo: 'planner',
        createdAt: 100,
        updatedAt: 100,
        queuePosition: 0,
      });
    });
    const taskId = taskResult;
    await seedInboxRow({
      machineId,
      chatroomId,
      taskId,
      role: 'planner',
      status: WorkspaceTaskInboxEventStatus.Pending,
      createdAt: 100,
    });
    await seedInboxRow({
      machineId,
      chatroomId,
      taskId,
      role: 'planner',
      status: WorkspaceTaskInboxEventStatus.Processed,
      createdAt: 200,
    });

    const result = await t.query(internal.daemon.taskStatus.getLegacyRoutingCounts, {});

    expect(result).toEqual({ legacyOnlyLaunchRequests: 1, pendingTaskInboxRows: 1 });
  });

  test('reports zero legacy-only rows for active structures once placements exist', async () => {
    const { userId, chatroomId } = await seed('converted');
    const machineId = 'legacy-counts-converted-machine';

    await t.run(async (ctx) => {
      await ctx.db.insert(
        'chatroom_agentLastSentLaunchRequests',
        launchRequestFields({ chatroomId, userId, role: 'planner', machineId })
      );
      await recordRolePlacement(ctx, {
        chatroomId,
        role: 'planner',
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/test/workspace',
        now: 100,
      });
    });

    const result = await t.query(internal.daemon.taskStatus.getLegacyRoutingCounts, {});

    expect(result).toEqual({ legacyOnlyLaunchRequests: 0, pendingTaskInboxRows: 0 });
  });
});
