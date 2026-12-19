/**
 * Triage evidence: "task stays pending and is never injected".
 *
 * These tests record the observable backend state at each failure point of the
 * message-send → task-inbox → daemon path. They assert current behaviour so the
 * report can cite a deterministic run, not a hypothesis.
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

describe('triage: pending task fan-out and redelivery', () => {
  test('a user message with no launch request writes no inbox event and redeliverTask skips', async () => {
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

    // No row in chatroom_agentLastSentLaunchRequests exists yet, so
    // writeWorkspaceTaskInboxEvent has zero targets and inserts nothing.
    const pendingEvents = await t.query(api.chatroomWorkspaceTaskInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pendingEvents).toEqual([]);

    // The daemon's status feed is built from the same launch requests.
    const activeStatuses = await t.query(api.daemon.taskStatus.listActive, {
      sessionId,
      machineId,
    });
    expect(activeStatuses).toEqual([]);

    // Redelivery writes nothing and reports skipped.
    const redelivered = await t.mutation(api.tasks.redeliverTask, {
      sessionId,
      taskId: task!._id,
    });
    expect(redelivered).toMatchObject({
      eventIds: [],
      skipped: true,
      reason: 'no_target',
    });

    const afterRedeliver = await t.query(api.chatroomWorkspaceTaskInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(afterRedeliver).toEqual([]);
  });

  test('with a launch request a pending inbox event exists, yet redeliverTask still skips', async () => {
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

    const pendingEvents = await t.query(api.chatroomWorkspaceTaskInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pendingEvents).toHaveLength(1);
    expect(pendingEvents[0]).toMatchObject({ taskId: task!._id, role, status: 'pending' });

    // The status feed now rehydrates the daemon's local read model.
    const activeStatuses = await t.query(api.daemon.taskStatus.listActive, {
      sessionId,
      machineId,
    });
    expect(activeStatuses.map((row) => row.taskId)).toEqual([task!._id]);

    // Redelivery is a no-op while any pending event exists, even when nothing
    // on the machine consumes it.
    const redelivered = await t.mutation(api.tasks.redeliverTask, {
      sessionId,
      taskId: task!._id,
    });
    expect(redelivered).toMatchObject({
      eventIds: [],
      skipped: true,
      reason: 'already_pending',
    });
  });

  test('a pending event addressed to another machineId is invisible to this daemon', async () => {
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

    // Simulate a stale placement: the routing target moved, so the machine
    // identity of the already-written event no longer matches. The placement
    // wins over the legacy launch request.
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

    const pendingEvents = await t.query(api.chatroomWorkspaceTaskInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pendingEvents).toHaveLength(1);
    expect(pendingEvents[0]?.machineId).toBe(machineId);

    // The event is addressed to the live machine here (it was written before
    // the placement went stale). Rewriting the placement then makes the
    // authoritative task lookup reject the delivery.
    const result = await t.query(api.machines.getAssignedTaskForAction, {
      sessionId,
      machineId,
      taskId: pendingEvents[0]!.taskId as Id<'chatroom_tasks'>,
      role,
    });
    expect(result).toBeNull();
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
    ).resolves.toHaveLength(1);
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
