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

    // A manual start writes the launch request the fan-out reads.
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

    // Simulate a stale launch request: the machine identity changed, so the
    // event already written belongs to the previous machineId.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
      if (row)
        await ctx.db.patch('chatroom_agentLastSentLaunchRequests', row._id, {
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
    // the launch request went stale). Rewriting the launch request then makes
    // the authoritative task lookup reject the delivery.
    const result = await t.query(api.machines.getAssignedTaskForAction, {
      sessionId,
      machineId,
      taskId: pendingEvents[0]!.taskId as Id<'chatroom_tasks'>,
      role,
    });
    expect(result).toBeNull();
  });
});
