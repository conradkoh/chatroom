/**
 * Task read ownership on the backend.
 *
 * A role with a machine placement is daemon-owned: the backend returns the
 * task view without a status transition, and the daemon applies the start
 * transition locally. A custom role without a placement keeps the direct
 * `readTask` transition.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  joinParticipant,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

async function seedTask(
  chatroomId: Id<'chatroom_rooms'>,
  assignedTo: string,
  status: 'pending' | 'acknowledged' = 'acknowledged'
): Promise<Id<'chatroom_tasks'>> {
  return t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'Task to read',
      status,
      assignedTo,
      createdAt: 9_000,
      updatedAt: 10_000,
      queuePosition: 0,
    })
  );
}

async function statusOf(taskId: Id<'chatroom_tasks'>) {
  return (await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.status;
}

describe('task read by role placement', () => {
  test('a placed role reads the view without a backend status transition', async () => {
    const { sessionId } = await createTestSession('task-read-placed-view');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    const machineId = 'task-read-placed-view-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    const taskId = await seedTask(chatroomId, 'planner');

    const view = await t.query(api.tasks.getTaskReadView, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId,
    });

    expect(view).toMatchObject({
      taskId,
      status: 'acknowledged',
      content: 'Task to read',
    });
    expect(await statusOf(taskId)).toBe('acknowledged');
  });

  test('readTask retires the transition for a placed role', async () => {
    const { sessionId } = await createTestSession('task-read-placed');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    const machineId = 'task-read-placed-machine';
    await registerMachineWithDaemon(sessionId, machineId);
    await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'planner');
    const taskId = await seedTask(chatroomId, 'planner');

    const result = await t.mutation(api.tasks.readTask, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId,
    });

    expect(result).toMatchObject({ taskId, status: 'acknowledged', content: 'Task to read' });
    expect(await statusOf(taskId)).toBe('acknowledged');
  });

  test('readTask keeps the in_progress transition for a custom role', async () => {
    const { sessionId } = await createTestSession('task-read-custom');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    const taskId = await seedTask(chatroomId, 'planner');

    const result = await t.mutation(api.tasks.readTask, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId,
    });

    expect(result).toMatchObject({ taskId, status: 'in_progress' });
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('in_progress');
    expect(task?.startedAt).toBeTypeOf('number');
  });

  test('readTask keeps the pending-to-in_progress transition for a custom role', async () => {
    const { sessionId } = await createTestSession('task-read-custom-pending');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    await joinParticipant(sessionId, chatroomId, 'planner');
    const taskId = await seedTask(chatroomId, 'planner', 'pending');

    const result = await t.mutation(api.tasks.readTask, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId,
    });

    expect(result).toMatchObject({ taskId, status: 'in_progress' });
    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('in_progress');
    expect(task?.acknowledgedAt).toBeTypeOf('number');
  });

  test('getTaskReadView refuses an assigned task for another role', async () => {
    const { sessionId } = await createTestSession('task-read-unplaced-mismatch');
    const chatroomId = await createDuoTeamChatroom(sessionId);
    const taskId = await seedTask(chatroomId, 'planner');

    await expect(
      t.query(api.tasks.getTaskReadView, {
        sessionId,
        chatroomId,
        role: 'builder',
        taskId,
      })
    ).rejects.toThrow('assigned to planner');
  });
});
