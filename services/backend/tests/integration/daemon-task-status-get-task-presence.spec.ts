/**
 * daemon/taskStatus:getTaskPresence — end-to-end
 *
 * The departure check reads one task row. A deleted task returns
 * `{ exists: false }`; a completed task keeps its row and returns
 * `{ exists: true }`.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';

async function setupMachine(id: string) {
  const { sessionId } = await createTestSession(id);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, chatroomId, machineId };
}

function seedTask(chatroomId: Id<'chatroom_rooms'>, status: 'pending' | 'completed') {
  return t.run(async (ctx) => {
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'body',
      status: 'pending',
      assignedTo: 'builder',
      createdAt: 100,
      updatedAt: 100,
      queuePosition: 0,
    });
    if (status === 'completed') {
      await ctx.db.patch('chatroom_tasks', taskId, { status: 'completed' });
    }
    return taskId;
  });
}

describe('daemon/taskStatus:getTaskPresence', () => {
  test('returns exists true for an active task', async () => {
    const { sessionId, chatroomId, machineId } = await setupMachine('presence-active');
    const taskId = await seedTask(chatroomId, 'pending');

    const result = await t.query(api.daemon.taskStatus.getTaskPresence, {
      sessionId,
      machineId,
      taskId,
    });

    expect(result).toEqual({ exists: true });
  });

  test('returns exists true for a completed task', async () => {
    const { sessionId, chatroomId, machineId } = await setupMachine('presence-completed');
    const taskId = await seedTask(chatroomId, 'completed');

    const result = await t.query(api.daemon.taskStatus.getTaskPresence, {
      sessionId,
      machineId,
      taskId,
    });

    expect(result).toEqual({ exists: true });
  });

  test('returns exists false for a deleted task', async () => {
    const { sessionId, chatroomId, machineId } = await setupMachine('presence-deleted');
    const taskId = await seedTask(chatroomId, 'pending');
    await t.run(async (ctx) => {
      await ctx.db.delete('chatroom_tasks', taskId);
    });

    const result = await t.query(api.daemon.taskStatus.getTaskPresence, {
      sessionId,
      machineId,
      taskId,
    });

    expect(result).toEqual({ exists: false });
  });

  test('rejects a machine owned by another user', async () => {
    const { chatroomId, machineId } = await setupMachine('presence-auth');
    const taskId = await seedTask(chatroomId, 'pending');
    const { sessionId: otherSession } = await createTestSession('presence-auth-other');

    await expect(
      t.query(api.daemon.taskStatus.getTaskPresence, {
        sessionId: otherSession as SessionId,
        machineId,
        taskId,
      })
    ).rejects.toThrow();
  });
});
