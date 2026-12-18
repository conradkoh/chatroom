/**
 * Triage evidence: "task stays pending and is never injected".
 *
 * P5 evidence: message-send creates the task and syncs the active-task header;
 * the placement-derived status feed is the only delivery source. No code writes
 * `chatroomWorkspaceTaskInbox`, and `redeliverTask` re-emits through the feed.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

async function seed(id: string): Promise<{
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
}> {
  const { sessionId } = await createTestSession(`triage-pending-${id}`);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
  });
  const machineId = `triage-machine-${id}`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, chatroomId, machineId };
}

/** The single pending task the user message created, with its role. */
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

describe('triage: pending task feed and redelivery', () => {
  test('a user message with no placement writes no inbox event and the feed stays empty', async () => {
    const { sessionId, chatroomId, machineId } = await seed('no-launch-request');

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'start working',
      type: 'message',
    });

    const task = await pendingTask(chatroomId);
    expect(task?.status).toBe('pending');
    expect(task?.assignedTo).toBeTruthy();

    const pendingEvents = await t.query(api.chatroomWorkspaceTaskInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pendingEvents).toEqual([]);

    // The placement-derived feed has no row without a placement.
    const activeStatuses = await t.query(api.daemon.taskStatus.listActive, {
      sessionId,
      machineId,
    });
    expect(activeStatuses).toEqual([]);

    // Redelivery bumps the header revision so a later placement sees it.
    const redelivered = await t.mutation(api.tasks.redeliverTask, {
      sessionId,
      taskId: task!._id,
    });
    expect(redelivered).toEqual({
      eventIds: [],
      taskId: task!._id,
      skipped: false,
    });

    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);
  });

  test('with a placement the feed serves the task and redeliverTask bumps the header revision', async () => {
    const { sessionId, chatroomId, machineId } = await seed('with-launch-request');
    const role = 'planner';

    // A manual start writes the launch request and dual-writes the placement.
    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role,
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: '/test/workspace',
    });

    const placements = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
        .collect()
    );
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({
      chatroomId,
      role,
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/workspace',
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

    // P5 writes no inbox event; the placement-derived feed is the only source.
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);

    const activeStatuses = await t.query(api.daemon.taskStatus.listActive, {
      sessionId,
      machineId,
    });
    expect(activeStatuses.map((row) => row.taskId)).toEqual([task!._id]);

    const redelivered = await t.mutation(api.tasks.redeliverTask, {
      sessionId,
      taskId: task!._id,
    });
    expect(redelivered).toEqual({ eventIds: [], taskId: task!._id, skipped: false });

    const refreshed = await pendingTask(chatroomId);
    expect(refreshed?.updatedAt).toBeGreaterThanOrEqual(task!.updatedAt);
    const after = await t.query(api.daemon.taskStatus.listActive, {
      sessionId,
      machineId,
    });
    expect(after.map((row) => row.taskId)).toEqual([task!._id]);
    expect(after[0]?.updatedAt).toBe(refreshed?.updatedAt);
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);
  });

  test('a stale placement makes the task invisible on the former machine feed', async () => {
    const { sessionId, chatroomId, machineId } = await seed('machine-mismatch');
    const role = 'planner';

    await t.mutation(api.agents.requestStart, {
      sessionId,
      chatroomId,
      machineId,
      role,
      model: TEST_MODEL_OPENCODE,
      agentHarness: 'opencode-sdk',
      workingDir: '/test/workspace',
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'start working',
      type: 'message',
    });

    const task = await pendingTask(chatroomId);
    const before = await t.query(api.daemon.taskStatus.listActive, { sessionId, machineId });
    expect(before.map((row) => row.taskId)).toEqual([task!._id]);

    // Simulate a stale placement: the routing target moved. The placement
    // wins over the legacy launch request on every read path.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
        .first();
      if (row)
        await ctx.db.patch('chatroom_agentRolePlacements', row._id, {
          machineId: 'retired-machine-id',
        });
    });

    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })
    ).resolves.toEqual([]);
    const result = await t.query(api.machines.getAssignedTaskForAction, {
      sessionId,
      machineId,
      taskId: task!._id as Id<'chatroom_tasks'>,
      role,
    });
    expect(result).toBeNull();
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);
  });

  test('a saved-config start writes the missing placement without republishing config', async () => {
    const { sessionId, chatroomId, machineId } = await seed('saved-config-placement');
    const role = 'planner';
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/test/workspace',
      hostname: 'test-host',
      registeredBy: 'user',
    });
    await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId,
      chatroomId,
      workspaceId,
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId,
      chatroomId,
      workspaceId,
      role,
      machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/workspace',
    });
    const configEventCount = async () =>
      t.run(
        async (ctx) =>
          (
            await ctx.db
              .query('chatroomWorkspaceAgentConfigInbox')
              .withIndex('by_machine_chatroom_role', (q) =>
                q.eq('machineId', machineId).eq('chatroomId', chatroomId).eq('role', role)
              )
              .collect()
          ).length
      );
    expect(await configEventCount()).toBe(1);

    // Drop the placement to simulate an unconverted chatroom with a saved config.
    await t.run(async (ctx) => {
      for (const row of await ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect())
        await ctx.db.delete('chatroom_agentRolePlacements', row._id);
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

    // The legacy fallback routes the pending task and writes no placement.
    await expect(
      t.query(api.chatroomWorkspaceTaskInbox.listPending, { sessionId, machineId })
    ).resolves.toEqual([]);
    await expect(
      t.query(api.daemon.taskStatus.listActive, { sessionId, machineId })
    ).resolves.toHaveLength(1);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_agentRolePlacements')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      )
    ).toEqual([]);

    const started = await t.mutation(api.agents.startFromCurrentConfig, {
      sessionId,
      chatroomId,
      role,
    });
    expect(started.status).toBe('started');

    const placements = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRolePlacements')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', chatroomId).eq('role', role))
        .collect()
    );
    expect(placements).toHaveLength(1);
    expect(placements[0]).toMatchObject({
      chatroomId,
      role,
      machineId,
      workspaceId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/test/workspace',
    });
    // The unchanged saved configuration publishes no second config event.
    expect(await configEventCount()).toBe(1);

    const active = await t.query(api.daemon.taskStatus.listActive, { sessionId, machineId });
    expect(active.map((row) => row.taskId)).toEqual([task!._id]);
  });
});
