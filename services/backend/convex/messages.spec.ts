/**
 * Tests for _sendMessageHandler — verifies queued user message routing.
 */

import { getBuiltinRolesForTeam } from '@workspace/shared/domain/agent-role';
import {
  createTaskEnvelope,
  withTaskEnvelopeConversationMode,
  withTaskEnvelopeSessionPolicy,
  type TaskEnvelopeV1,
} from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { buildMachineFavoriteScopeKey } from './utils/machineFavoriteScopeKey';
import { recordRolePlacement } from '../src/domain/usecase/agent/record-role-placement';
import { registerWorkspace as registerWorkspaceUseCase } from '../src/domain/usecase/workspace/register-workspace';
import { getInboxCommandsForMachine } from '../tests/helpers/machine-command-inbox';
import { TEST_MODEL_OPENCODE } from '../tests/helpers/test-models';

/** The wake set Convex appends for a duo room: every team role in team order. */
const DUO_WAKE_ROLES = getBuiltinRolesForTeam('duo');

async function wakeCommands(machineId: string) {
  return getInboxCommandsForMachine(machineId, 'agent_wake');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId as Id<'users'> };
}

async function createChatroom(
  sessionId: SessionId,
  teamRoles: string[] = ['planner', 'builder']
): Promise<Id<'chatroom_rooms'>> {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles,
    teamEntryPoint: 'planner',
  });
}

async function joinParticipants(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  roles: string[]
): Promise<void> {
  for (const role of roles) {
    await t.mutation(api.participants.join, {
      sessionId,
      chatroomId,
      role,
      action: 'get-next-task:started',
    });
  }
}

async function seedActiveTask(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const taskId = await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'active task',
      status: 'in_progress',
      createdAt: now,
      updatedAt: now,
      queuePosition: 0,
    });
    await ctx.db.insert('chatroom_taskCounts', {
      chatroomId,
      pending: 0,
      acknowledged: 0,
      inProgress: 1,
      completed: 0,
      queueSize: 0,
      backlogCount: 0,
      pendingReviewCount: 0,
    });
    return taskId;
  });
}

/**
 * Simulates the owning daemon's completion: the task leaves the active set.
 * The backend handoff writes no task status, so a later handoff in the same
 * room sees only the sender's still-active tasks.
 */
async function completeTaskAsDaemon(taskId: Id<'chatroom_tasks'>): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.patch('chatroom_tasks', taskId, { status: 'completed' });
  });
}

type QueuedRowSeed = {
  content: string;
  queuePosition: number;
  extra?: Partial<Omit<Doc<'chatroom_messageQueue'>, '_id' | '_creationTime'>>;
};

async function seedQueuedMessages(
  chatroomId: Id<'chatroom_rooms'>,
  rows: QueuedRowSeed[]
): Promise<Id<'chatroom_messageQueue'>[]> {
  return await t.run(async (ctx) => {
    const ids: Id<'chatroom_messageQueue'>[] = [];
    for (const row of rows) {
      ids.push(
        await ctx.db.insert('chatroom_messageQueue', {
          chatroomId,
          senderRole: 'user',
          content: row.content,
          type: 'message' as const,
          queuePosition: row.queuePosition,
          ...row.extra,
        })
      );
    }
    return ids;
  });
}

async function seedQueuedMessagesByCount(
  chatroomId: Id<'chatroom_rooms'>,
  count: number
): Promise<Id<'chatroom_messageQueue'>[]> {
  return await t.run(async (ctx) => {
    const ids: Id<'chatroom_messageQueue'>[] = [];
    for (let i = 0; i < count; i++) {
      const id = await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        targetRole: 'builder',
        content: `queued ${i}`,
        type: 'message',
        queuePosition: i,
      });
      ids.push(id as Id<'chatroom_messageQueue'>);
    }
    return ids;
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('listQueued — bounded fetch', () => {
  test('respects limit cap when using .take()', async () => {
    const { sessionId } = await createTestSession('bounded-queued-1');
    const chatroomId = await createChatroom(sessionId);

    // Seed 1500 queued messages — more than the 1000 limit
    await seedQueuedMessagesByCount(chatroomId, 1500);

    const result = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });

    // Should be capped at 1000
    expect(result.length).toBeLessThanOrEqual(1000);
  });

  test('respects custom limit when provided', async () => {
    const { sessionId } = await createTestSession('bounded-queued-2');
    const chatroomId = await createChatroom(sessionId);

    // Seed 50 queued messages
    await seedQueuedMessagesByCount(chatroomId, 50);

    const result = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
      limit: 20,
    });

    // Should respect the custom limit of 20
    expect(result.length).toBe(20);
  });

  test('returns all queued messages when count is below limit', async () => {
    const { sessionId } = await createTestSession('bounded-queued-3');
    const chatroomId = await createChatroom(sessionId);

    // Seed 50 queued messages — well below the 1000 limit
    await seedQueuedMessagesByCount(chatroomId, 50);

    const result = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });

    // Should return all 50 messages
    expect(result.length).toBe(50);
  });
});

describe('sendMessage — duo entry-point routing', () => {
  test('a user message is linked to a task and routes to the duo entry point', async () => {
    const { sessionId } = await createTestSession('msg-user-entry-point');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'hello planner',
      type: 'message',
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(row).not.toBeNull();
    // The user message is linked to a task, so no message-level taskStatus is projected.
    expect(row!.taskId).toBeDefined();
    expect(row).not.toHaveProperty('taskStatus');
    // The user message routes to the duo entry point.
    expect(row!.targetRole).toBe('planner');
  });
});

async function registerPrimaryWorkspace(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string
): Promise<Id<'chatroom_workspaces'>> {
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'planner',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId,
    chatroomId,
    workspaceId,
  });
  return workspaceId;
}

async function saveRoleConfig(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  workspaceId: Id<'chatroom_workspaces'>,
  machineId: string,
  role: string,
  model: string = TEST_MODEL_OPENCODE
): Promise<void> {
  await t.mutation(api.agents.saveConfig, {
    sessionId,
    chatroomId,
    workspaceId,
    role,
    machineId,
    agentHarness: 'opencode-sdk',
    model,
    workingDir: '/tmp/test',
  });
}

describe('_sendMessageHandler — queued user message routing', () => {
  test('schedules one agent_wake action after a user message', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('msg-offline-agent-start');
      const chatroomId = await createChatroom(sessionId);
      const machineId = 'msg-offline-agent-machine';

      await t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'test-host',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
      });
      const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
        sessionId,
        chatroomId,
        machineId,
        workingDir: '/tmp/test',
        hostname: 'test-host',
        registeredBy: 'planner',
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
        role: 'planner',
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/tmp/test',
      });

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'wake the offline planner',
        type: 'message',
      });
      expect((await wakeCommands(machineId)).length).toBe(0);

      await t.finishAllScheduledFunctions(() => vi.runAllTimers());
      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]?.command).toEqual({
        type: 'agent_wake',
        chatroomId,
        workspaceId,
        workingDir: '/tmp/test',
        roles: [...DUO_WAKE_ROLES],
      });
      // The daemon decides wake or no-op from its applied configuration; Convex
      // enqueues no per-role start command.
      expect(await getInboxCommandsForMachine(machineId, 'agent.requestStart')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('appends the full configured team role set for a never-run room', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('msg-wake-never-run');
      const chatroomId = await createChatroom(sessionId);
      const machineId = 'msg-wake-never-run-machine';
      await t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'test-host',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
      });
      const workspaceId = await registerPrimaryWorkspace(
        sessionId,
        chatroomId,
        machineId,
        '/tmp/test'
      );
      await saveRoleConfig(sessionId, chatroomId, workspaceId, machineId, 'architect');
      await saveRoleConfig(sessionId, chatroomId, workspaceId, machineId, 'builder');

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'wake the team',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]?.command).toEqual({
        type: 'agent_wake',
        chatroomId,
        workspaceId,
        workingDir: '/tmp/test',
        roles: [...DUO_WAKE_ROLES],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('the wake action names every team role regardless of the projected status', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('msg-wake-running-skip');
      const chatroomId = await createChatroom(sessionId);
      const machineId = 'msg-wake-running-skip-machine';
      await t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'test-host',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
      });
      const workspaceId = await registerPrimaryWorkspace(
        sessionId,
        chatroomId,
        machineId,
        '/tmp/test'
      );
      for (const role of ['planner', 'builder', 'architect', 'triage']) {
        await saveRoleConfig(sessionId, chatroomId, workspaceId, machineId, role);
      }
      const statusRows: [string, 'waiting' | 'stopping' | 'error' | 'working'][] = [
        ['planner', 'waiting'],
        ['builder', 'stopping'],
        ['architect', 'error'],
        ['triage', 'working'],
      ];
      await t.run(async (ctx) => {
        for (const [role, status] of statusRows) {
          await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
            chatroomId,
            role,
            roleKind: role === 'planner' || role === 'builder' ? 'persistent' : 'ephemeral',
            status,
            machineId,
            workspaceId,
            projectedAt: Date.now(),
          });
        }
      });

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'check the team',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      // A projected status is not a wake filter: the daemon decides wake or no-op.
      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]?.command).toMatchObject({
        type: 'agent_wake',
        chatroomId,
        workspaceId,
        workingDir: '/tmp/test',
        roles: [...DUO_WAKE_ROLES],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('each user message appends one agent_wake action; the daemon no-ops a live slot', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('msg-wake-no-duplicate');
      const chatroomId = await createChatroom(sessionId);
      const machineId = 'msg-wake-no-duplicate-machine';
      await t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'test-host',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
      });
      const workspaceId = await registerPrimaryWorkspace(
        sessionId,
        chatroomId,
        machineId,
        '/tmp/test'
      );
      await saveRoleConfig(sessionId, chatroomId, workspaceId, machineId, 'architect');

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'first message',
        type: 'message',
      });
      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'second message',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      // One action per message, in stream order. The daemon's ensure start makes
      // a repeated wake for a live slot a no-op.
      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(2);
      expect(wakes.map((row) => row.seq).sort()).toEqual(
        [...wakes.map((row) => row.seq)].sort((a, b) => (a ?? 0) - (b ?? 0))
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('the wake action names the primary workspace only', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('msg-wake-other-workspace');
      const chatroomId = await createChatroom(sessionId);
      const machineId = 'msg-wake-other-workspace-machine';
      await t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'test-host',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
      });
      const primaryWorkspaceId = await registerPrimaryWorkspace(
        sessionId,
        chatroomId,
        machineId,
        '/tmp/test'
      );
      await t.run((ctx) =>
        registerWorkspaceUseCase(ctx, {
          chatroomId,
          machineId,
          workingDir: '/tmp/other',
          hostname: 'test-host',
          registeredBy: 'builder',
        })
      );
      await saveRoleConfig(sessionId, chatroomId, primaryWorkspaceId, machineId, 'architect');

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'wake the architect',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]?.command).toMatchObject({
        type: 'agent_wake',
        chatroomId,
        workspaceId: primaryWorkspaceId,
        workingDir: '/tmp/test',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('a user message wake keeps the saved launch models', async () => {
    vi.useFakeTimers();
    try {
      const savedModel = 'older-model';
      const { sessionId } = await createTestSession('msg-wake-keeps-saved-models');
      const chatroomId = await createChatroom(sessionId);
      const machineId = 'msg-wake-keeps-saved-models-machine';
      await t.mutation(api.machines.register, {
        sessionId,
        machineId,
        hostname: 'test-host',
        os: 'linux',
        availableHarnesses: ['opencode-sdk'],
      });
      const workspaceId = await registerPrimaryWorkspace(
        sessionId,
        chatroomId,
        machineId,
        '/tmp/test'
      );
      // The team's top favourite differs from the saved model, so a wake that
      // applied favourites would rewrite the saved launch snapshot.
      for (const role of ['planner', 'builder']) {
        await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
          sessionId,
          machineId,
          teamRoleKey: buildMachineFavoriteScopeKey('duo', role),
          favorites: [{ agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE }],
        });
        await saveRoleConfig(sessionId, chatroomId, workspaceId, machineId, role, savedModel);
      }

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'send with current',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]?.command).toMatchObject({
        type: 'agent_wake',
        chatroomId,
        workingDir: '/tmp/test',
      });
      // The wake never rewrites the saved configuration; the daemon starts from
      // its applied configuration stream.
      const launchModels = await t.run(async (ctx) => {
        const rows = await ctx.db
          .query('chatroom_agentLastSentLaunchRequests')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect();
        return rows.map((row) => row.model);
      });
      expect(launchModels).toEqual([savedModel, savedModel]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('first user message (no active tasks) → stored in chatroom_messages, task.sourceMessageId set', async () => {
    const { sessionId } = await createTestSession('msg-route-1');
    const chatroomId = await createChatroom(sessionId);

    // Send first user message (no active tasks)
    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'first message',
      type: 'message',
    });

    // Verify message is in chatroom_messages
    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message).toBeDefined();
    expect(message?.content).toBe('first message');

    // Verify task was created with sourceMessageId
    const task = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
    });
    expect(task).toBeDefined();
    expect(task?.status).toBe('pending');
    expect(task?.sourceMessageId).toBe(messageId);
  });

  test('second user message (active task exists) → stored in chatroom_messageQueue, no task created yet', async () => {
    const { sessionId } = await createTestSession('msg-route-2');
    const chatroomId = await createChatroom(sessionId);

    // Seed an active task
    await seedActiveTask(chatroomId);

    // Send second user message
    const returnedId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'second message',
      type: 'message',
    });

    // Verify message IS in chatroom_messageQueue
    const queuedMessage = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', returnedId as Id<'chatroom_messageQueue'>);
    });
    expect(queuedMessage).toBeDefined();
    expect(queuedMessage?.content).toBe('second message');

    // Verify message is NOT in chatroom_messages (should be queued)
    const messagesInRegularTable = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });
    const regularMessage = messagesInRegularTable.find((m) => m.content === 'second message');
    expect(regularMessage).toBeUndefined();

    // Verify NO task was created (tasks are created at promotion time now)
    const tasks = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });
    // Only the seeded in_progress task should exist — no new task (tasks created at promotion time)
    expect(tasks.length).toBe(1); // Just the seeded one
    expect(tasks[0]?.status).toBe('in_progress');
  });

  test('second user message → chatroom_messages does NOT contain the queued message', async () => {
    const { sessionId } = await createTestSession('msg-route-3');
    const chatroomId = await createChatroom(sessionId);

    // Seed an active task
    await seedActiveTask(chatroomId);

    // Send second user message
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued message',
      type: 'message',
    });

    // Verify chatroom_messages only contains the initial task message (if any)
    // and NOT the queued message
    const messagesInRegularTable = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });

    // Should not contain our queued message
    const queuedMessageInRegular = messagesInRegularTable.find(
      (m) => m.content === 'queued message'
    );
    expect(queuedMessageInRegular).toBeUndefined();
  });

  test('handoff message → always stored in chatroom_messages regardless of active tasks', async () => {
    const { sessionId } = await createTestSession('msg-route-4');
    const chatroomId = await createChatroom(sessionId);

    // Seed an active task
    await seedActiveTask(chatroomId);

    // Send handoff message (even with active task, should go to chatroom_messages)
    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'planner',
      content: 'handoff message',
      type: 'handoff',
    });

    // Verify message is in chatroom_messages
    const message = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>);
    });
    expect(message).toBeDefined();
    expect(message?.content).toBe('handoff message');

    // Verify it's NOT in the queue (check by querying the table)
    const queuedMessages = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });
    const foundInQueue = queuedMessages.find((m) => m.content === 'handoff message');
    expect(foundInQueue).toBeUndefined();
  });

  test('queued user message → only queue record created, no task yet', async () => {
    const { sessionId } = await createTestSession('msg-route-5');
    const chatroomId = await createChatroom(sessionId);

    // Seed an active task
    await seedActiveTask(chatroomId);

    // Send queued user message
    const returnedId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued message',
      type: 'message',
    });

    // Verify queue record was created
    const queueRecord = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', returnedId as Id<'chatroom_messageQueue'>);
    });
    expect(queueRecord).toBeDefined();
    expect(queueRecord?.content).toBe('queued message');

    // Verify NO new task was created (only the seeded one should exist)
    const tasks = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });
    // Should only have the seeded in_progress task
    expect(tasks.length).toBe(1);
    expect(tasks[0]?.status).toBe('in_progress');
  });
});

describe('enqueueMessageAtFront', () => {
  test('puts new message before existing queued messages when active task exists', async () => {
    const { sessionId } = await createTestSession('enqueue-front-order');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'existing',
      type: 'message',
    });
    await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'front',
    });
    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['front', 'existing']);
    expect(queued[0]!.queuePosition).toBeLessThan(queued[1]!.queuePosition);
  });

  test('reindexes when front queue item is at position 0', async () => {
    const { sessionId } = await createTestSession('enqueue-front-reindex');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'at-zero',
        type: 'message',
        queuePosition: 0,
      });
      await ctx.db.patch('chatroom_rooms', chatroomId, { nextQueuePosition: undefined });
    });
    await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'new-front',
    });
    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['new-front', 'at-zero']);
    expect(queued[0]!.queuePosition).toBe(0);
    expect(queued[1]!.queuePosition).toBe(1);
    const counter = await t.run(
      async (ctx) => (await ctx.db.get('chatroom_rooms', chatroomId))?.nextQueuePosition
    );
    expect(counter).toBe(2);
  });

  test('idle chatroom creates direct pending task, not a queue row', async () => {
    const { sessionId } = await createTestSession('enqueue-front-idle');
    const chatroomId = await createChatroom(sessionId);
    const messageId = await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'idle message',
    });
    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued).toHaveLength(0);
    const message = await t.run(async (ctx) =>
      ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>)
    );
    expect(message?.content).toBe('idle message');
  });
});

describe('reorderQueuedMessage', () => {
  test('rejects an unknown session with AUTH_FAILED', async () => {
    const { sessionId } = await createTestSession('reorder-auth-unknown');
    const chatroomId = await createChatroom(sessionId);
    const [movedId] = await seedQueuedMessages(chatroomId, [{ content: 'A', queuePosition: 0 }]);

    await expect(
      t.mutation(api.messages.reorderQueuedMessage, {
        sessionId: 'never-logged-in-session' as SessionId,
        chatroomId,
        movedId: movedId!,
        afterId: null,
      })
    ).rejects.toThrow(/AUTH_FAILED/);
  });

  test('rejects a non-owner session with ACCESS_DENIED', async () => {
    const { sessionId } = await createTestSession('reorder-auth-owner');
    const { sessionId: otherSession } = await createTestSession('reorder-auth-other');
    const chatroomId = await createChatroom(sessionId);
    const [movedId] = await seedQueuedMessages(chatroomId, [{ content: 'A', queuePosition: 0 }]);

    await expect(
      t.mutation(api.messages.reorderQueuedMessage, {
        sessionId: otherSession,
        chatroomId,
        movedId: movedId!,
        afterId: null,
      })
    ).rejects.toThrow(/ACCESS_DENIED/);
  });

  test('moves a row and preserves the multiset of queue positions', async () => {
    const { sessionId } = await createTestSession('reorder-move-down');
    const chatroomId = await createChatroom(sessionId);
    const [a, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
      { content: 'D', queuePosition: 3 },
    ]);

    const result = await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });
    expect(result).toBe('ok');

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['B', 'C', 'A', 'D']);
    expect(queued.map((m) => m.queuePosition).sort((x, y) => x - y)).toEqual([0, 1, 2, 3]);
  });

  test('afterId null moves a row to the front', async () => {
    const { sessionId } = await createTestSession('reorder-front');
    const chatroomId = await createChatroom(sessionId);
    const [, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);

    const result = await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: c!,
      afterId: null,
    });
    expect(result).toBe('ok');

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['C', 'A', 'B']);
  });

  test('repeating the same move is idempotent', async () => {
    const { sessionId } = await createTestSession('reorder-idempotent');
    const chatroomId = await createChatroom(sessionId);
    const [a, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    const args = { sessionId, chatroomId, movedId: a!, afterId: c! };

    expect(await t.mutation(api.messages.reorderQueuedMessage, args)).toBe('ok');
    const afterFirst = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(await t.mutation(api.messages.reorderQueuedMessage, args)).toBe('ok');
    const afterSecond = await t.query(api.messages.listQueued, { sessionId, chatroomId });

    expect(afterSecond.map((m) => m.content)).toEqual(['B', 'C', 'A']);
    expect(afterSecond.map((m) => m._id)).toEqual(afterFirst.map((m) => m._id));
    expect(afterSecond.map((m) => m.queuePosition)).toEqual(afterFirst.map((m) => m.queuePosition));
  });

  test('preserves queue row fields on the moved row and a shifted row', async () => {
    const { sessionId, userId } = await createTestSession('reorder-preserve');
    const chatroomId = await createChatroom(sessionId);
    const taskId = await seedActiveTask(chatroomId);
    const envelope = createTaskEnvelope({
      conversationMode: 'code',
      sessionPolicy: 'new',
    });
    const scheduledPromptId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'scheduled prompt',
        scheduleKind: 'once' as const,
        isRunnable: false,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
    });

    const [a, b, c] = await seedQueuedMessages(chatroomId, [
      {
        content: 'A',
        queuePosition: 0,
        extra: {
          attachedTaskIds: [taskId],
          taskEnvelope: envelope,
          scheduledPromptId,
          startInNewSession: true,
          sourcePlatform: 'telegram',
        },
      },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);

    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });

    const moved = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', a!));
    const shifted = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', b!));
    expect(moved).toMatchObject({
      content: 'A',
      attachedTaskIds: [taskId],
      taskEnvelope: envelope,
      scheduledPromptId,
      startInNewSession: true,
      sourcePlatform: 'telegram',
      queuePosition: 2,
    });
    expect(shifted).toMatchObject({ content: 'B', queuePosition: 0 });
    expect(shifted?.scheduledPromptId).toBeUndefined();
    expect(shifted?.attachedTaskIds).toBeUndefined();
  });

  test('returns stale when the moved row was deleted and leaves positions unchanged', async () => {
    const { sessionId } = await createTestSession('reorder-stale-moved');
    const chatroomId = await createChatroom(sessionId);
    const [a, b, c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    await t.run(async (ctx) => {
      await ctx.db.delete('chatroom_messageQueue', a!);
    });

    const result = await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: null,
    });
    expect(result).toBe('stale');

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m._id)).toEqual([b, c]);
    expect(queued.map((m) => m.queuePosition)).toEqual([1, 2]);
  });

  test('returns stale when the anchor row was deleted and leaves positions unchanged', async () => {
    const { sessionId } = await createTestSession('reorder-stale-anchor');
    const chatroomId = await createChatroom(sessionId);
    const [a, b, c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    await t.run(async (ctx) => {
      await ctx.db.delete('chatroom_messageQueue', c!);
    });

    const result = await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });
    expect(result).toBe('stale');

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m._id)).toEqual([a, b]);
    expect(queued.map((m) => m.queuePosition)).toEqual([0, 1]);
  });

  test('rejects moving a row after itself with INVALID_REORDER_TARGET', async () => {
    const { sessionId } = await createTestSession('reorder-self-anchor');
    const chatroomId = await createChatroom(sessionId);
    const [a] = await seedQueuedMessages(chatroomId, [{ content: 'A', queuePosition: 0 }]);

    await expect(
      t.mutation(api.messages.reorderQueuedMessage, {
        sessionId,
        chatroomId,
        movedId: a!,
        afterId: a!,
      })
    ).rejects.toThrow(/INVALID_REORDER_TARGET/);
  });

  test('rejects a moved row from another chatroom with QUEUE_ITEM_NOT_IN_CHATROOM', async () => {
    const { sessionId } = await createTestSession('reorder-foreign-moved');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);
    await seedQueuedMessages(chatroomId, [{ content: 'A', queuePosition: 0 }]);
    const [foreign] = await seedQueuedMessages(otherChatroomId, [
      { content: 'foreign', queuePosition: 0 },
    ]);

    await expect(
      t.mutation(api.messages.reorderQueuedMessage, {
        sessionId,
        chatroomId,
        movedId: foreign!,
        afterId: null,
      })
    ).rejects.toThrow(/QUEUE_ITEM_NOT_IN_CHATROOM/);
  });

  test('rejects an anchor row from another chatroom with QUEUE_ITEM_NOT_IN_CHATROOM', async () => {
    const { sessionId } = await createTestSession('reorder-foreign-anchor');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);
    const [a] = await seedQueuedMessages(chatroomId, [{ content: 'A', queuePosition: 0 }]);
    const [foreign] = await seedQueuedMessages(otherChatroomId, [
      { content: 'foreign', queuePosition: 0 },
    ]);

    await expect(
      t.mutation(api.messages.reorderQueuedMessage, {
        sessionId,
        chatroomId,
        movedId: a!,
        afterId: foreign!,
      })
    ).rejects.toThrow(/QUEUE_ITEM_NOT_IN_CHATROOM/);
  });

  test('rejects a queue larger than the reorder window with QUEUE_TOO_LARGE_TO_REORDER', async () => {
    const { sessionId } = await createTestSession('reorder-too-large');
    const chatroomId = await createChatroom(sessionId);
    const firstId = await t.run(async (ctx) => {
      let first: Id<'chatroom_messageQueue'> | null = null;
      for (let i = 0; i <= 1000; i++) {
        const id = await ctx.db.insert('chatroom_messageQueue', {
          chatroomId,
          senderRole: 'user',
          content: `queued ${i}`,
          type: 'message' as const,
          queuePosition: i,
        });
        if (first === null) first = id;
      }
      return first!;
    });

    await expect(
      t.mutation(api.messages.reorderQueuedMessage, {
        sessionId,
        chatroomId,
        movedId: firstId,
        afterId: null,
      })
    ).rejects.toThrow(/QUEUE_TOO_LARGE_TO_REORDER/);
  });

  test('leaves nextQueuePosition unchanged for unique positions', async () => {
    const { sessionId } = await createTestSession('reorder-counter-unique');
    const chatroomId = await createChatroom(sessionId);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_rooms', chatroomId, { nextQueuePosition: 10 });
    });
    const [a, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);

    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });

    const counter = await t.run(
      async (ctx) => (await ctx.db.get('chatroom_rooms', chatroomId))?.nextQueuePosition
    );
    expect(counter).toBe(10);
  });

  test('bumps nextQueuePosition above duplicate positions', async () => {
    const { sessionId } = await createTestSession('reorder-counter-duplicates');
    const chatroomId = await createChatroom(sessionId);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_rooms', chatroomId, { nextQueuePosition: 1 });
    });
    const [, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 0 },
      { content: 'C', queuePosition: 0 },
    ]);

    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: c!,
      afterId: null,
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['C', 'A', 'B']);
    expect(queued.map((m) => m.queuePosition)).toEqual([0, 1, 2]);
    const counter = await t.run(
      async (ctx) => (await ctx.db.get('chatroom_rooms', chatroomId))?.nextQueuePosition
    );
    expect(counter).toBeGreaterThan(Math.max(...queued.map((m) => m.queuePosition)));
  });

  test('does not touch lastActivityAt or materialized task counts', async () => {
    const { sessionId } = await createTestSession('reorder-no-side-effects');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);
    const [a, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    const before = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      const counts = await ctx.db
        .query('chatroom_taskCounts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
      return { lastActivityAt: chatroom?.lastActivityAt, counts };
    });

    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });

    const after = await t.run(async (ctx) => {
      const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
      const counts = await ctx.db
        .query('chatroom_taskCounts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .first();
      return { lastActivityAt: chatroom?.lastActivityAt, counts };
    });
    expect(after).toEqual(before);
  });

  test('a front enqueue after a reorder lands first and keeps the reordered relative order', async () => {
    const { sessionId } = await createTestSession('reorder-then-front-enqueue');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_rooms', chatroomId, { nextQueuePosition: 10 });
    });
    const [, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: c!,
      afterId: null,
    });

    await t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId,
      chatroomId,
      content: 'new front',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['new front', 'C', 'A', 'B']);
  });

  test('a normal enqueue after a reorder lands last', async () => {
    const { sessionId } = await createTestSession('reorder-then-normal-enqueue');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_rooms', chatroomId, { nextQueuePosition: 10 });
    });
    const [a, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'sent later',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['B', 'C', 'A', 'sent later']);
  });

  test('listQueued first row matches the by_chatroom_queue index head after a reorder', async () => {
    const { sessionId } = await createTestSession('reorder-index-cross-check');
    const chatroomId = await createChatroom(sessionId);
    const [a, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: a!,
      afterId: c!,
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    const firstByIndex = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom_queue', (q) => q.eq('chatroomId', chatroomId))
        .order('asc')
        .first();
    });
    expect(queued[0]?._id).toBe(firstByIndex?._id);
  });

  test('promotion invariant: the reordered first row becomes the next task', async () => {
    const { sessionId } = await createTestSession('reorder-promotion');
    const chatroomId = await createChatroom(sessionId);
    const activeTaskId = await seedActiveTask(chatroomId);
    // Planner-origin tasks do not auto-promote on force completion, so the
    // explicit promoteNextTask call below is what decides the next task.
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_tasks', activeTaskId, { createdBy: 'planner' });
    });
    const [, , c] = await seedQueuedMessages(chatroomId, [
      { content: 'A', queuePosition: 0 },
      { content: 'B', queuePosition: 1 },
      { content: 'C', queuePosition: 2 },
    ]);
    await t.mutation(api.messages.reorderQueuedMessage, {
      sessionId,
      chatroomId,
      movedId: c!,
      afterId: null,
    });

    const completion = await t.mutation(api.tasks.completeTaskById, {
      sessionId,
      taskId: activeTaskId,
      force: true,
    });
    expect(completion).toMatchObject({ success: true, taskId: activeTaskId, wasForced: true });

    const promoted = await t.mutation(api.tasks.promoteNextTask, { sessionId, chatroomId });
    expect(promoted.reason).toBe('success');
    const promotedTask = await t.run((ctx) =>
      ctx.db.get('chatroom_tasks', promoted.taskId as Id<'chatroom_tasks'>)
    );
    expect(promotedTask?.content).toBe('C');

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.map((m) => m.content)).toEqual(['A', 'B']);
  });
});

describe('listQueued query', () => {
  test('returns queued messages for a chatroom in creation order', async () => {
    const { sessionId } = await createTestSession('list-queued-1');
    const chatroomId = await createChatroom(sessionId);

    // Seed an active task to trigger queuing behavior
    await seedActiveTask(chatroomId);

    // Send two queued messages
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'first queued message',
      type: 'message',
    });

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'second queued message',
      type: 'message',
    });

    // Fetch queued messages
    const queuedMessages = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });

    expect(queuedMessages.length).toBe(2);
    expect(queuedMessages[0].content).toBe('first queued message');
    expect(queuedMessages[1].content).toBe('second queued message');
    expect(queuedMessages[0].isQueued).toBe(true);
    expect(queuedMessages[1].isQueued).toBe(true);
  });

  test('includes conversationMode in queued message output when set', async () => {
    const { sessionId } = await createTestSession('list-queued-conv-mode');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued with mode',
      type: 'message',
      conversationMode: 'chat',
    });

    const queuedMessages = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });

    expect(queuedMessages.length).toBe(1);
    expect(queuedMessages[0].conversationMode).toBe('chat');
  });

  test('returns empty array when no queued messages exist', async () => {
    const { sessionId } = await createTestSession('list-queued-2');
    const chatroomId = await createChatroom(sessionId);

    // No queued messages - chatroom is empty
    const queuedMessages = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });

    expect(queuedMessages).toEqual([]);
  });

  test('does not return messages from chatroom_messages table', async () => {
    const { sessionId } = await createTestSession('list-queued-3');
    const chatroomId = await createChatroom(sessionId);

    // Send a regular message (no active tasks, so it goes to chatroom_messages)
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'regular message',
      type: 'message',
    });

    // Fetch queued messages (should be empty)
    const queuedMessages = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });

    expect(queuedMessages).toEqual([]);
  });

  test('derives startInNewSession from the normalized queue envelope', async () => {
    const { sessionId } = await createTestSession('list-queued-marker-derive');
    const chatroomId = await createChatroom(sessionId);

    await t.run(async (ctx) => {
      // Envelope requests a new session; the legacy scalar is absent.
      await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'envelope new',
        type: 'message' as const,
        queuePosition: 0,
        taskEnvelope: createTaskEnvelope({ sessionPolicy: 'new' }),
      });
      // Legacy scalar says new, but the envelope wins and says continue.
      await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'envelope continue',
        type: 'message' as const,
        queuePosition: 1,
        startInNewSession: true,
        taskEnvelope: createTaskEnvelope({ sessionPolicy: 'continue' }),
      });
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });

    expect(queued.map((row) => row.content)).toEqual(['envelope new', 'envelope continue']);
    expect(queued.map((row) => row.startInNewSession)).toEqual([true, false]);
  });
});

describe('_handoffHandler — queued task promotion on handoff-to-user', () => {
  test('builder→planner handoff creates a pending target task and leaves the sender task untouched', async () => {
    const { sessionId } = await createTestSession('handoff-sender-waiting');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);

    const builderTaskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'planner',
        content: 'builder work',
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
        assignedTo: 'builder',
        startedAt: now,
        acknowledgedAt: now,
      });
    });

    await t.run(async (ctx) => {
      const participant = await ctx.db
        .query('chatroom_participants')
        .withIndex('by_chatroom_and_role', (q) =>
          q.eq('chatroomId', chatroomId).eq('role', 'builder')
        )
        .unique();
      if (participant) {
        await ctx.db.patch('chatroom_participants', participant._id, {
          lastStatus: 'task.inProgress',
        });
      }
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'work done',
      targetRole: 'planner',
    });

    expect(result.success).toBe(true);
    expect(result.newTaskId).toBeTruthy();
    // The daemon owns completion: the handoff writes no task status.
    expect((await t.run((ctx) => ctx.db.get('chatroom_tasks', builderTaskId)))?.status).toBe(
      'in_progress'
    );

    const plannerTask = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', result.newTaskId!));
    expect(plannerTask?.status).toBe('pending');
    expect(plannerTask?.assignedTo).toBe('planner');
  });

  test('when handing off to user and queued tasks exist, the sender task and the queue stay untouched', async () => {
    const { sessionId } = await createTestSession('handoff-promote-1');
    const chatroomId = await createChatroom(sessionId);

    // Create an in_progress task for the builder (the daemon completes it)
    const activeTaskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'task in progress',
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
        assignedTo: 'builder',
      });
    });

    // Send a user message while the builder is working (should be queued)
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued message',
      type: 'message',
    });

    // Verify the message was queued
    const queuedBefore = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queuedBefore.length).toBe(1);

    // Mark the active task as having a sourceMessageId (simulate classify)
    await t.run(async (ctx) => {
      const msg = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('content'), 'task in progress'))
        .first();
      if (msg) {
        await ctx.db.patch(activeTaskId, { sourceMessageId: msg._id });
      }
    });

    // Builder hands off to user. The daemon owns completion, so the sender task
    // stays active until the completion is projected and the handoff promotes
    // nothing; daemon-triggered promotion lands in PR 10.
    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'work complete',
      targetRole: 'user',
    });

    expect(result.success).toBe(true);
    expect(result.promotedTaskId).toBeNull();

    const queuedAfter = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queuedAfter.length).toBe(1);

    const senderTask = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', activeTaskId));
    expect(senderTask?.status).toBe('in_progress');
  });

  test('when handing off to user and no queued tasks, no promotion happens', async () => {
    const { sessionId } = await createTestSession('handoff-promote-2');
    const chatroomId = await createChatroom(sessionId);

    // Create an in_progress task for the builder (will be completed by handoff)
    const activeTaskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'task in progress',
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
        assignedTo: 'builder',
      });
    });

    // Mark the active task as having a sourceMessageId (simulate classify)
    await t.run(async (ctx) => {
      const msg = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('content'), 'task in progress'))
        .first();
      if (msg) {
        await ctx.db.patch(activeTaskId, { sourceMessageId: msg._id });
      }
    });

    // Builder hands off to user (no queued tasks to promote)
    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'work complete',
      targetRole: 'user',
    });

    // Verify no promotion happened
    expect(result.success).toBe(true);
    expect(result.promotedTaskId).toBeNull();
  });

  test('when handing off to planner with queued user message, does not promote queue', async () => {
    const { sessionId } = await createTestSession('handoff-promote-3');
    const chatroomId = await createChatroom(sessionId);

    // Create an in_progress task for the builder (will be completed by handoff)
    const activeTaskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'task in progress',
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
        assignedTo: 'builder',
      });
    });

    // Send a user message while the builder is working (should be queued)
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued message',
      type: 'message',
    });

    // Verify the message was queued
    const queuedBefore = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queuedBefore.length).toBe(1);

    // Mark the active task as having a sourceMessageId (simulate classify)
    await t.run(async (ctx) => {
      const msg = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('content'), 'task in progress'))
        .first();
      if (msg) {
        await ctx.db.patch(activeTaskId, { sourceMessageId: msg._id });
      }
    });

    // Builder hands off to reviewer (agent-to-agent handoff)
    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'ready for review',
      targetRole: 'planner',
    });

    expect(result.success).toBe(true);
    expect(result.promotedTaskId).toBeNull();
    expect(result.newTaskId).toBeTruthy();

    const queuedAfter = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queuedAfter.length).toBe(1);

    const handoffTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(handoffTask?.status).toBe('pending');
    expect(handoffTask?.assignedTo).toBe('planner');
  });

  test('handoff to user promotes the oldest queued message in an unplaced room', async () => {
    const { sessionId } = await createTestSession('handoff-promote-unplaced');
    const chatroomId = await createChatroom(sessionId);
    await seedQueuedMessages(chatroomId, [
      { content: 'second in order', queuePosition: 2 },
      { content: 'oldest queued message', queuePosition: 1 },
    ]);

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'work complete',
      targetRole: 'user',
    });

    expect(result.success).toBe(true);
    expect(result.promotedTaskId).toBeTruthy();
    const promotedTask = await t.run((ctx) => ctx.db.get('chatroom_tasks', result.promotedTaskId!));
    expect(promotedTask).toMatchObject({
      status: 'pending',
      content: 'oldest queued message',
    });

    const queuedAfter = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queuedAfter.map((row) => row.content)).toEqual(['second in order']);
  });

  test('handoff to user in a placed room leaves queue promotion to the daemon', async () => {
    const { sessionId } = await createTestSession('handoff-promote-placed');
    const chatroomId = await createChatroom(sessionId);
    await t.run((ctx) =>
      recordRolePlacement(ctx, {
        chatroomId,
        role: 'planner',
        machineId: 'handoff-promote-placed-machine',
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/workspace/test',
        now: 100,
      })
    );
    await seedQueuedMessages(chatroomId, [{ content: 'queued for placed room', queuePosition: 1 }]);

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'work complete',
      targetRole: 'user',
    });

    expect(result.success).toBe(true);
    expect(result.promotedTaskId).toBeNull();
    const pending = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(pending.filter((task) => task.status === 'pending')).toHaveLength(0);
    expect(
      (await t.query(api.messages.listQueued, { sessionId, chatroomId })).map((row) => row.content)
    ).toEqual(['queued for placed room']);
  });
});

describe('_handoffHandler — envelope propagation across agent handoffs', () => {
  async function seedTaskWithEnvelope(
    chatroomId: Id<'chatroom_rooms'>,
    opts: {
      assignedTo: string;
      createdBy: string;
      content: string;
      queuePosition: number;
      taskEnvelope?: TaskEnvelopeV1;
      conversationMode?: 'chat' | 'code';
      startInNewSession?: boolean;
    }
  ): Promise<Id<'chatroom_tasks'>> {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: opts.createdBy,
        content: opts.content,
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: opts.queuePosition,
        assignedTo: opts.assignedTo,
        startedAt: now,
        acknowledgedAt: now,
        ...(opts.taskEnvelope !== undefined ? { taskEnvelope: opts.taskEnvelope } : {}),
        ...(opts.conversationMode !== undefined ? { conversationMode: opts.conversationMode } : {}),
        ...(opts.startInNewSession !== undefined
          ? { startInNewSession: opts.startInNewSession }
          : {}),
      });
    });
  }

  test('agent handoff inherits and advances the exact sender task envelope', async () => {
    const { sessionId } = await createTestSession('handoff-envelope-basic');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);

    const sourceEnvelope = {
      version: 1 as const,
      conversationMode: 'code' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'team' as const, phase: 'entry' as const },
    };
    const builderTaskId = await seedTaskWithEnvelope(chatroomId, {
      assignedTo: 'builder',
      createdBy: 'planner',
      content: 'builder work',
      queuePosition: 0,
      taskEnvelope: sourceEnvelope,
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'handed to planner',
      targetRole: 'planner',
    });

    expect(result.success).toBe(true);

    const plannerTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    // Full copied + advanced envelope: team/entry -> team/implementation, session preserved.
    expect(plannerTask?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'new',
      handoffWorkflow: { preset: 'team', phase: 'implementation' },
    });
    // Temporary compatibility projections derived from the inherited envelope.
    expect(plannerTask?.conversationMode).toBe('code');
    expect(plannerTask?.startInNewSession).toBe(true);

    // The source task envelope is untouched.
    const sourceTask = await t.run(async (ctx) => ctx.db.get(builderTaskId));
    expect(sourceTask?.taskEnvelope).toEqual(sourceEnvelope);
  });

  test('sender-task selection is exact when multiple active tasks exist', async () => {
    const { sessionId } = await createTestSession('handoff-envelope-multi');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);

    const builderEnvelope = {
      version: 1 as const,
      conversationMode: 'code' as const,
      sessionPolicy: 'continue' as const,
      handoffWorkflow: { preset: 'team' as const, phase: 'entry' as const },
    };
    const unrelatedEnvelope = {
      version: 1 as const,
      conversationMode: 'chat' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'direct' as const, phase: 'entry' as const },
    };
    await seedTaskWithEnvelope(chatroomId, {
      assignedTo: 'builder',
      createdBy: 'planner',
      content: 'builder work',
      queuePosition: 0,
      taskEnvelope: builderEnvelope,
    });
    // Unrelated active task for a different role with a different envelope.
    await seedTaskWithEnvelope(chatroomId, {
      assignedTo: 'planner',
      createdBy: 'builder',
      content: 'unrelated planner work',
      queuePosition: 1,
      taskEnvelope: unrelatedEnvelope,
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'handed to planner',
      targetRole: 'planner',
    });
    expect(result.success).toBe(true);

    const plannerTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    // Inherited from the builder task (team/entry -> implementation), not the unrelated chat task.
    expect(plannerTask?.taskEnvelope?.handoffWorkflow).toEqual({
      preset: 'team',
      phase: 'implementation',
    });
    expect(plannerTask?.taskEnvelope?.conversationMode).toBe('code');
    expect(plannerTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(plannerTask?.startInNewSession).toBe(false);
  });

  test('legacy sender task without envelope is normalized and advanced on handoff', async () => {
    const { sessionId } = await createTestSession('handoff-envelope-legacy');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);

    const builderTaskId = await seedTaskWithEnvelope(chatroomId, {
      assignedTo: 'builder',
      createdBy: 'planner',
      content: 'builder work',
      queuePosition: 0,
      conversationMode: 'chat',
      startInNewSession: true,
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      content: 'handed to planner',
      targetRole: 'planner',
    });
    expect(result.success).toBe(true);

    const plannerTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    // chat + startInNewSession:true -> normalized envelope (direct/entry),
    // advanced one step to direct/delivery, session policy new preserved.
    expect(plannerTask?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'new',
      handoffWorkflow: { preset: 'direct', phase: 'delivery' },
    });
    expect(plannerTask?.conversationMode).toBe('chat');
    expect(plannerTask?.startInNewSession).toBe(true);

    const sourceTask = await t.run(async (ctx) => ctx.db.get(builderTaskId));
    expect(sourceTask?.taskEnvelope).toBeUndefined();
  });
});

describe('trio handoff graph and session policy', () => {
  function sessionPolicyEnvelope(sessionPolicy: 'continue' | 'new'): TaskEnvelopeV1 {
    return {
      version: 1,
      conversationMode: 'code',
      sessionPolicy,
      handoffWorkflow: { preset: 'team', phase: 'entry' },
    };
  }

  async function createTrioChatroom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'trio',
    });
    await joinParticipants(sessionId, chatroomId, ['coordinator', 'specifier', 'builder']);
    return chatroomId;
  }

  async function seedTrioTask(
    chatroomId: Id<'chatroom_rooms'>,
    opts: {
      assignedTo: string;
      createdBy: string;
      content: string;
      queuePosition: number;
      sessionPolicy: 'continue' | 'new';
    }
  ): Promise<Id<'chatroom_tasks'>> {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: opts.createdBy,
        content: opts.content,
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: opts.queuePosition,
        assignedTo: opts.assignedTo,
        startedAt: now,
        acknowledgedAt: now,
        taskEnvelope: sessionPolicyEnvelope(opts.sessionPolicy),
      });
    });
  }

  async function handoff(
    sessionId: SessionId,
    chatroomId: Id<'chatroom_rooms'>,
    senderRole: string,
    targetRole: string
  ) {
    return await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole,
      content: `${senderRole} to ${targetRole}`,
      targetRole,
    });
  }

  test('coordinator→specifier forces a new session even when the source continues', async () => {
    const { sessionId } = await createTestSession('trio-policy-coordinator-specifier');
    const chatroomId = await createTrioChatroom(sessionId);
    const sourceTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      content: 'coordination work',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const result = await handoff(sessionId, chatroomId, 'coordinator', 'specifier');
    expect(result.success).toBe(true);

    const targetTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(targetTask?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(targetTask?.startInNewSession).toBe(true);

    const sourceTask = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(sourceTask?.taskEnvelope).toEqual(sessionPolicyEnvelope('continue'));
  });

  test('specifier→builder forces a new session even when the source continues', async () => {
    const { sessionId } = await createTestSession('trio-policy-specifier-builder');
    const chatroomId = await createTrioChatroom(sessionId);
    const sourceTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'specifier',
      createdBy: 'coordinator',
      content: 'specifier brief',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const result = await handoff(sessionId, chatroomId, 'specifier', 'builder');
    expect(result.success).toBe(true);

    const targetTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(targetTask?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(targetTask?.startInNewSession).toBe(true);

    const sourceTask = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(sourceTask?.taskEnvelope).toEqual(sessionPolicyEnvelope('continue'));
  });

  test('builder→specifier continues the session even when the source is new', async () => {
    const { sessionId } = await createTestSession('trio-policy-builder-specifier');
    const chatroomId = await createTrioChatroom(sessionId);
    const sourceTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'builder',
      createdBy: 'specifier',
      content: 'build result',
      queuePosition: 0,
      sessionPolicy: 'new',
    });

    const result = await handoff(sessionId, chatroomId, 'builder', 'specifier');
    expect(result.success).toBe(true);

    const targetTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(targetTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(targetTask?.startInNewSession).toBe(false);

    const sourceTask = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(sourceTask?.taskEnvelope).toEqual(sessionPolicyEnvelope('new'));
  });

  test('specifier→coordinator continues the session even when the source is new', async () => {
    const { sessionId } = await createTestSession('trio-policy-specifier-coordinator');
    const chatroomId = await createTrioChatroom(sessionId);
    const sourceTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'specifier',
      createdBy: 'coordinator',
      content: 'specified work',
      queuePosition: 0,
      sessionPolicy: 'new',
    });

    const result = await handoff(sessionId, chatroomId, 'specifier', 'coordinator');
    expect(result.success).toBe(true);

    const targetTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(targetTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(targetTask?.startInNewSession).toBe(false);

    const sourceTask = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(sourceTask?.taskEnvelope).toEqual(sessionPolicyEnvelope('new'));
  });

  test('coordinator→architect inherits the source session policy (no rule matches)', async () => {
    const { sessionId } = await createTestSession('trio-policy-coordinator-architect');
    const chatroomId = await createTrioChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['architect']);
    const continueTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      content: 'continue coordination',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const continued = await handoff(sessionId, chatroomId, 'coordinator', 'architect');
    expect(continued.success).toBe(true);
    const continuedTask = await t.run(async (ctx) => ctx.db.get(continued.newTaskId!));
    expect(continuedTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(continuedTask?.startInNewSession).toBe(false);
    // The daemon completes the sender task the handoff covered.
    await completeTaskAsDaemon(continueTaskId);

    const freshTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      content: 'fresh coordination',
      queuePosition: 1,
      sessionPolicy: 'new',
    });

    const fresh = await handoff(sessionId, chatroomId, 'coordinator', 'architect');
    expect(fresh.success).toBe(true);
    const freshTask = await t.run(async (ctx) => ctx.db.get(fresh.newTaskId!));
    expect(freshTask?.taskEnvelope?.sessionPolicy).toBe('new');

    const continueSource = await t.run(async (ctx) => ctx.db.get(continueTaskId));
    expect(continueSource?.taskEnvelope).toEqual(sessionPolicyEnvelope('continue'));
    const freshSource = await t.run(async (ctx) => ctx.db.get(freshTaskId));
    expect(freshSource?.taskEnvelope).toEqual(sessionPolicyEnvelope('new'));
  });

  test('specifier→user is rejected with the contract targets and writes nothing', async () => {
    const { sessionId, userId } = await createTestSession('trio-graph-specifier-user');
    const chatroomId = await createTrioChatroom(sessionId);
    const sourceTaskId = await seedTrioTask(chatroomId, {
      assignedTo: 'specifier',
      createdBy: 'coordinator',
      content: 'specifier work',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });
    const messagesBefore = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    const tasksBefore = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    const usageBefore = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_fileStorageUsage')
        .withIndex('by_userId_chatroomId', (q) =>
          q.eq('userId', userId).eq('chatroomId', chatroomId)
        )
        .collect()
    );

    const result = await handoff(sessionId, chatroomId, 'specifier', 'user');
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_TARGET_ROLE');
    expect(result.error?.suggestedTargets).toEqual(['coordinator', 'builder']);
    expect(result.newTaskId).toBeNull();

    const sourceTask = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(sourceTask?.status).toBe('in_progress');

    const messagesAfter = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(messagesAfter).toHaveLength(messagesBefore.length);

    const tasksAfter = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(tasksAfter).toHaveLength(tasksBefore.length);

    const usageAfter = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_fileStorageUsage')
        .withIndex('by_userId_chatroomId', (q) =>
          q.eq('userId', userId).eq('chatroomId', chatroomId)
        )
        .collect()
    );
    expect(usageAfter).toEqual(usageBefore);
    expect(usageAfter).toHaveLength(0);
  });

  test('builder→coordinator is rejected with the builder contract target', async () => {
    const { sessionId } = await createTestSession('trio-graph-builder-coordinator');
    const chatroomId = await createTrioChatroom(sessionId);
    await seedTrioTask(chatroomId, {
      assignedTo: 'builder',
      createdBy: 'specifier',
      content: 'builder work',
      queuePosition: 0,
      sessionPolicy: 'new',
    });

    const result = await handoff(sessionId, chatroomId, 'builder', 'coordinator');
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_TARGET_ROLE');
    expect(result.error?.suggestedTargets).toEqual(['specifier']);
    expect(result.newTaskId).toBeNull();
  });

  test('pins the routing contract: the enforced graph keys on the caller-claimed senderRole, not the session', async () => {
    const { sessionId } = await createTestSession('trio-graph-routing-contract');
    const chatroomId = await createTrioChatroom(sessionId);
    await seedTrioTask(chatroomId, {
      assignedTo: 'builder',
      createdBy: 'specifier',
      content: 'builder work',
      queuePosition: 0,
      sessionPolicy: 'new',
    });

    const rejected = await handoff(sessionId, chatroomId, 'builder', 'coordinator');
    expect(
      rejected.success,
      'routing contract changed: senderRole "builder" must be rejected for targetRole "coordinator"'
    ).toBe(false);
    expect(rejected.error?.code).toBe('INVALID_TARGET_ROLE');
    expect(rejected.error?.suggestedTargets).toEqual(['specifier']);
    expect(rejected.error?.message).toContain('"builder"');
    expect(rejected.error?.message).toContain('"coordinator"');
    expect(rejected.newTaskId).toBeNull();

    const accepted = await handoff(sessionId, chatroomId, 'specifier', 'coordinator');
    expect(
      accepted.success,
      'routing contract changed: the same session claiming "specifier" must reach "coordinator"'
    ).toBe(true);

    const targetTask = await t.run(async (ctx) => ctx.db.get(accepted.newTaskId!));
    expect(targetTask?.assignedTo).toBe('coordinator');
    expect(targetTask?.createdBy).toBe('specifier');
  });

  test('sendMessage type handoff rejects the enforced-graph violation without persisting', async () => {
    const { sessionId } = await createTestSession('trio-graph-send-builder-coordinator');
    const chatroomId = await createTrioChatroom(sessionId);

    // These row counts prove no write persisted. They cannot prove the check ran
    // before the write: a write followed by a throw would roll back to the same counts.
    const messagesBefore = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    const tasksBefore = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );

    await expect(
      t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'builder',
        targetRole: 'coordinator',
        content: 'builder to coordinator via send',
        type: 'handoff',
      }),
      'sendMessage accepted a handoff outside the builder contract: "builder" → "coordinator"'
    ).rejects.toMatchObject({
      data: { code: 'INVALID_TARGET_ROLE', suggestedTargets: ['specifier'] },
    });

    const messagesAfter = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    const tasksAfter = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(messagesAfter).toHaveLength(messagesBefore.length);
    expect(tasksAfter).toHaveLength(tasksBefore.length);
  });

  test('sendMessage type handoff along a contract edge still creates the target task', async () => {
    const { sessionId } = await createTestSession('trio-graph-send-builder-specifier');
    const chatroomId = await createTrioChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'specifier',
      content: 'builder to specifier via send',
      type: 'handoff',
    });

    const message = await t.run(async (ctx) =>
      ctx.db.get('chatroom_messages', messageId as Id<'chatroom_messages'>)
    );
    expect(message?.type).toBe('handoff');
    expect(message?.targetRole).toBe('specifier');

    const task = await t.run(async (ctx) =>
      (
        await ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ).find((candidate) => candidate.sourceMessageId === messageId)
    );
    expect(task?.assignedTo).toBe('specifier');
    expect(task?.status).toBe('pending');
    expect(task?.createdBy).toBe('builder');
  });

  test('coordinator→builder is rejected because the coordinator contract omits builder', async () => {
    const { sessionId } = await createTestSession('trio-graph-coordinator-builder');
    const chatroomId = await createTrioChatroom(sessionId);
    await seedTrioTask(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      content: 'coordination work',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const result = await handoff(sessionId, chatroomId, 'coordinator', 'builder');
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_TARGET_ROLE');
    expect(result.newTaskId).toBeNull();
  });

  test('duo planner→builder keeps inheriting the source session policy', async () => {
    const { sessionId } = await createTestSession('duo-policy-regression');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);

    const freshSourceId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'fresh planner work',
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
        assignedTo: 'planner',
        startedAt: now,
        acknowledgedAt: now,
        taskEnvelope: sessionPolicyEnvelope('new'),
      });
    });

    const fresh = await handoff(sessionId, chatroomId, 'planner', 'builder');
    expect(fresh.success).toBe(true);
    const freshTask = await t.run(async (ctx) => ctx.db.get(fresh.newTaskId!));
    expect(freshTask?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(freshTask?.startInNewSession).toBe(true);
    // The daemon completes the sender task the handoff covered.
    await completeTaskAsDaemon(freshSourceId);

    const continueSourceId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'continue planner work',
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: 1,
        assignedTo: 'planner',
        startedAt: now,
        acknowledgedAt: now,
        taskEnvelope: sessionPolicyEnvelope('continue'),
      });
    });

    const continued = await handoff(sessionId, chatroomId, 'planner', 'builder');
    expect(continued.success).toBe(true);
    const continuedTask = await t.run(async (ctx) => ctx.db.get(continued.newTaskId!));
    expect(continuedTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(continuedTask?.startInNewSession).toBe(false);

    const freshSource = await t.run(async (ctx) => ctx.db.get(freshSourceId));
    expect(freshSource?.taskEnvelope).toEqual(sessionPolicyEnvelope('new'));
    const continueSource = await t.run(async (ctx) => ctx.db.get(continueSourceId));
    expect(continueSource?.taskEnvelope).toEqual(sessionPolicyEnvelope('continue'));
  });
});

describe('trio-v2 handoff graph and session policy', () => {
  function sessionPolicyEnvelope(sessionPolicy: 'continue' | 'new'): TaskEnvelopeV1 {
    return {
      version: 1,
      conversationMode: 'code',
      sessionPolicy,
      handoffWorkflow: { preset: 'team', phase: 'entry' },
    };
  }

  async function createTrioV2Chatroom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'trio-v2',
    });
    await joinParticipants(sessionId, chatroomId, ['coordinator', 'prime', 'refine']);
    return chatroomId;
  }

  async function seedV2Task(
    chatroomId: Id<'chatroom_rooms'>,
    opts: {
      assignedTo: string;
      createdBy: string;
      queuePosition: number;
      sessionPolicy: 'continue' | 'new';
    }
  ): Promise<Id<'chatroom_tasks'>> {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: opts.createdBy,
        content: `${opts.assignedTo} work`,
        status: 'in_progress',
        createdAt: now,
        updatedAt: now,
        queuePosition: opts.queuePosition,
        assignedTo: opts.assignedTo,
        startedAt: now,
        acknowledgedAt: now,
        taskEnvelope: sessionPolicyEnvelope(opts.sessionPolicy),
      });
    });
  }

  async function handoff(
    sessionId: SessionId,
    chatroomId: Id<'chatroom_rooms'>,
    senderRole: string,
    targetRole: string
  ) {
    return await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole,
      content: `${senderRole} to ${targetRole}`,
      targetRole,
    });
  }

  async function countWrites(chatroomId: Id<'chatroom_rooms'>) {
    return {
      messages: await t.run(async (ctx) =>
        ctx.db
          .query('chatroom_messages')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ),
      tasks: await t.run(async (ctx) =>
        ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ),
    };
  }

  test('coordinator→prime forces a new session from a continuing source', async () => {
    const { sessionId } = await createTestSession('trio-v2-policy-coordinator-prime');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    const sourceTaskId = await seedV2Task(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const result = await handoff(sessionId, chatroomId, 'coordinator', 'prime');
    expect(result.success).toBe(true);
    const target = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(target?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(target?.startInNewSession).toBe(true);
    const source = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(source?.taskEnvelope).toEqual(sessionPolicyEnvelope('continue'));
  });

  test('prime→refine forces a new session from a continuing source', async () => {
    const { sessionId } = await createTestSession('trio-v2-policy-prime-refine');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    await seedV2Task(chatroomId, {
      assignedTo: 'prime',
      createdBy: 'coordinator',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const result = await handoff(sessionId, chatroomId, 'prime', 'refine');
    expect(result.success).toBe(true);
    const target = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(target?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(target?.startInNewSession).toBe(true);
  });

  test('refine→coordinator continues the session from a new source', async () => {
    const { sessionId } = await createTestSession('trio-v2-policy-refine-coordinator');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    await seedV2Task(chatroomId, {
      assignedTo: 'refine',
      createdBy: 'prime',
      queuePosition: 0,
      sessionPolicy: 'new',
    });

    const result = await handoff(sessionId, chatroomId, 'refine', 'coordinator');
    expect(result.success).toBe(true);
    const target = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(target?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(target?.startInNewSession).toBe(false);
  });

  test('prime→coordinator continues under the wildcard rule', async () => {
    const { sessionId } = await createTestSession('trio-v2-policy-prime-coordinator');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    await seedV2Task(chatroomId, {
      assignedTo: 'prime',
      createdBy: 'coordinator',
      queuePosition: 0,
      sessionPolicy: 'new',
    });

    const result = await handoff(sessionId, chatroomId, 'prime', 'coordinator');
    expect(result.success).toBe(true);
    const target = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(target?.taskEnvelope?.sessionPolicy).toBe('continue');
    expect(target?.startInNewSession).toBe(false);
  });

  test('coordinator→refine forces a new session from a continuing source', async () => {
    const { sessionId } = await createTestSession('trio-v2-policy-coordinator-refine');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    await seedV2Task(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });

    const result = await handoff(sessionId, chatroomId, 'coordinator', 'refine');
    expect(result.success).toBe(true);
    const target = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(target?.taskEnvelope?.sessionPolicy).toBe('new');
    expect(target?.startInNewSession).toBe(true);
  });

  test('coordinator→reviewer inherits the source session policy', async () => {
    const { sessionId } = await createTestSession('trio-v2-policy-coordinator-reviewer');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['reviewer']);

    const continuedSourceId = await seedV2Task(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });
    const continued = await handoff(sessionId, chatroomId, 'coordinator', 'reviewer');
    expect(continued.success).toBe(true);
    const continuedTask = await t.run(async (ctx) => ctx.db.get(continued.newTaskId!));
    expect(continuedTask?.taskEnvelope?.sessionPolicy).toBe('continue');
    // The daemon completes the sender task the handoff covered.
    await completeTaskAsDaemon(continuedSourceId);

    await seedV2Task(chatroomId, {
      assignedTo: 'coordinator',
      createdBy: 'user',
      queuePosition: 1,
      sessionPolicy: 'new',
    });
    const fresh = await handoff(sessionId, chatroomId, 'coordinator', 'reviewer');
    expect(fresh.success).toBe(true);
    const freshTask = await t.run(async (ctx) => ctx.db.get(fresh.newTaskId!));
    expect(freshTask?.taskEnvelope?.sessionPolicy).toBe('new');
  });

  test.each([
    ['trio-v2-graph-refine-prime', 'refine', 'prime', 'coordinator'],
    ['trio-v2-graph-prime-reviewer', 'prime', 'reviewer', 'refine'],
  ])('%s rejects the target before any write', async (label, sender, target, suggested) => {
    const { sessionId } = await createTestSession(label);
    const chatroomId = await createTrioV2Chatroom(sessionId);
    const sourceTaskId = await seedV2Task(chatroomId, {
      assignedTo: sender,
      createdBy: 'coordinator',
      queuePosition: 0,
      sessionPolicy: 'continue',
    });
    const before = await countWrites(chatroomId);

    const result = await handoff(sessionId, chatroomId, sender, target);
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_TARGET_ROLE');
    expect(result.error?.suggestedTargets).toContain(suggested);
    expect(result.newTaskId == null).toBe(true);

    const after = await countWrites(chatroomId);
    expect(after.messages).toHaveLength(before.messages.length);
    expect(after.tasks).toHaveLength(before.tasks.length);
    const source = await t.run(async (ctx) => ctx.db.get(sourceTaskId));
    expect(source?.taskEnvelope).toEqual(sessionPolicyEnvelope('continue'));
  });

  test('refine→coordinator writes one handoff message and one pending task', async () => {
    const { sessionId } = await createTestSession('trio-v2-graph-refine-return');
    const chatroomId = await createTrioV2Chatroom(sessionId);
    const before = await countWrites(chatroomId);

    const result = await handoff(sessionId, chatroomId, 'refine', 'coordinator');
    expect(result.success).toBe(true);

    const after = await countWrites(chatroomId);
    const handoffMessages = after.messages.filter((message) => message.type === 'handoff');
    expect(handoffMessages).toHaveLength(
      before.messages.filter((m) => m.type === 'handoff').length + 1
    );
    const pending = after.tasks.filter(
      (task) => task.assignedTo === 'coordinator' && task.status === 'pending'
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]?.createdBy).toBe('refine');
  });
});

describe('deleteUserMessageOrTask and materialized counts', () => {
  test('delete by task removes task and linked user message', async () => {
    const { sessionId } = await createTestSession('del-pending-task-1');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'pending message',
      type: 'message',
    });

    const message = await t.run((ctx) => ctx.db.get('chatroom_messages', messageId));
    const taskId = message!.taskId!;

    await t.mutation(api.messages.deleteUserMessageOrTask, { sessionId, type: 'task', taskId });

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task).toBeNull();

    const deletedMessage = await t.run((ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(deletedMessage).toBeNull();

    const counts = await t.query(api.tasks.getTaskCounts, {
      sessionId,
      chatroomId,
    });
    expect(counts.pending).toBe(0);
  });

  test('delete by queued message id removes queue row', async () => {
    const { sessionId } = await createTestSession('del-queued-msg-1');
    const chatroomId = await createChatroom(sessionId);

    await seedActiveTask(chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued message to delete',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queued.length).toBe(1);

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'message',
      messageId: queued[0]._id,
    });

    const queuedAfter = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queuedAfter.length).toBe(0);
  });

  test('delete by message decrements pending count so next send is not queued', async () => {
    const { sessionId } = await createTestSession('del-pending-counts-1');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'pending message',
      type: 'message',
    });

    await t.mutation(api.messages.deleteUserMessageOrTask, {
      sessionId,
      type: 'message',
      messageId,
    });

    const counts = await t.query(api.tasks.getTaskCounts, {
      sessionId,
      chatroomId,
    });
    expect(counts.pending).toBe(0);
    expect(counts.acknowledged).toBe(0);
    expect(counts.in_progress).toBe(0);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'second message after delete',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, {
      sessionId,
      chatroomId,
    });
    expect(queued.length).toBe(0);
  });

  test('update by task syncs linked timeline message', async () => {
    const { sessionId } = await createTestSession('update-task-sync-1');
    const chatroomId = await createChatroom(sessionId);

    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'original content',
      type: 'message',
    });

    const message = await t.run((ctx) => ctx.db.get('chatroom_messages', messageId));
    const taskId = message!.taskId!;

    await t.mutation(api.messages.updateUserMessageOrTask, {
      sessionId,
      type: 'task',
      taskId,
      content: 'updated content',
    });

    const task = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    const updatedMessage = await t.run((ctx) => ctx.db.get('chatroom_messages', messageId));
    expect(task?.content).toBe('updated content');
    expect(updatedMessage?.content).toBe('updated content');
  });
});

describe('updateQueuedMessageConversationMode', () => {
  test('sets conversationMode on the queue row', async () => {
    const { sessionId } = await createTestSession('update-conv-mode-1');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    // Create a queued message
    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'mode update target',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    expect(queued.length).toBe(1);
    const queuedId = queued[0]._id;

    await t.mutation(api.messages.updateQueuedMessageConversationMode, {
      sessionId,
      queuedMessageId: queuedId,
      conversationMode: 'code',
    });

    const updated = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', queuedId);
    });
    expect(updated?.conversationMode).toBe('code');
  });

  test('sets conversationMode=chat on the queue row', async () => {
    const { sessionId } = await createTestSession('update-conv-mode-chat');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'chat mode target',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    const queuedId = queued[0]._id;

    await t.mutation(api.messages.updateQueuedMessageConversationMode, {
      sessionId,
      queuedMessageId: queuedId,
      conversationMode: 'chat',
    });

    const updated = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_messageQueue', queuedId);
    });
    expect(updated?.conversationMode).toBe('chat');
  });

  test('rejects invalid conversationMode values', async () => {
    const { sessionId } = await createTestSession('update-conv-mode-invalid');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'invalid mode target',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    const queuedId = queued[0]._id;

    await expect(
      t.mutation(api.messages.updateQueuedMessageConversationMode, {
        sessionId,
        queuedMessageId: queuedId,
        conversationMode: 'invalid_mode' as 'chat',
      })
    ).rejects.toThrow();

    await expect(
      t.mutation(api.messages.updateQueuedMessageConversationMode, {
        sessionId,
        queuedMessageId: queuedId,
        // The retired literal, built at runtime so this spec does not advertise it.
        conversationMode: ['code', 'enhanced'].join(':') as 'chat',
      })
    ).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// updateQueuedMessageEnvelope + legacy queue-setting adapters
// ---------------------------------------------------------------------------

async function seedQueuePolicyRow(
  chatroomId: Id<'chatroom_rooms'>,
  policy?: {
    taskEnvelope?: {
      version: 1;
      conversationMode: 'chat' | 'code';
      sessionPolicy: 'continue' | 'new';
      handoffWorkflow: { preset: 'direct' | 'team'; phase: string };
    };
    conversationMode?: 'chat' | 'code';
    startInNewSession?: boolean;
  }
): Promise<Id<'chatroom_messageQueue'>> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert('chatroom_messageQueue', {
      chatroomId,
      senderRole: 'user',
      content: 'policy target',
      type: 'message' as const,
      queuePosition: 1,
      ...(policy?.taskEnvelope !== undefined ? { taskEnvelope: policy.taskEnvelope } : {}),
      ...(policy?.conversationMode !== undefined
        ? { conversationMode: policy.conversationMode }
        : {}),
      ...(policy?.startInNewSession !== undefined
        ? { startInNewSession: policy.startInNewSession }
        : {}),
    });
  });
}

describe('updateQueuedMessageEnvelope', () => {
  test('replaces the complete stored envelope in one atomic patch', async () => {
    const { sessionId } = await createTestSession('queue-env-replace');
    const chatroomId = await createChatroom(sessionId);

    const initial = {
      version: 1 as const,
      conversationMode: 'chat' as const,
      sessionPolicy: 'continue' as const,
      handoffWorkflow: { preset: 'direct' as const, phase: 'entry' as const },
    };
    const queuedId = await seedQueuePolicyRow(chatroomId, { taskEnvelope: initial });

    const replacement = {
      version: 1 as const,
      conversationMode: 'code' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'team' as const, phase: 'entry' as const },
    };
    await t.mutation(api.messages.updateQueuedMessageEnvelope, {
      sessionId,
      queuedMessageId: queuedId,
      taskEnvelope: replacement,
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', queuedId));
    // Assert the complete stored object, not separate scalar equality only.
    expect(row?.taskEnvelope).toEqual(replacement);
    expect(row?.conversationMode).toBe('code');
    expect(row?.startInNewSession).toBe(true);
  });

  test('changing mode from chat to code resets preset/phase and preserves session policy', async () => {
    const { sessionId } = await createTestSession('queue-env-mode-edit');
    const chatroomId = await createChatroom(sessionId);

    const current = {
      version: 1 as const,
      conversationMode: 'chat' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'direct' as const, phase: 'entry' as const },
    };
    const queuedId = await seedQueuePolicyRow(chatroomId, { taskEnvelope: current });

    const next = withTaskEnvelopeConversationMode(current, 'code');
    await t.mutation(api.messages.updateQueuedMessageEnvelope, {
      sessionId,
      queuedMessageId: queuedId,
      taskEnvelope: next,
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', queuedId));
    expect(row?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'new',
      handoffWorkflow: { preset: 'team', phase: 'entry' },
    });
    expect(row?.conversationMode).toBe('code');
    expect(row?.startInNewSession).toBe(true);
  });

  test('session policy edit preserves mode, preset, and a non-entry phase', async () => {
    const { sessionId } = await createTestSession('queue-env-session-edit');
    const chatroomId = await createChatroom(sessionId);

    const current = {
      version: 1 as const,
      conversationMode: 'code' as const,
      sessionPolicy: 'new' as const,
      handoffWorkflow: { preset: 'team' as const, phase: 'implementation' as const },
    };
    const queuedId = await seedQueuePolicyRow(chatroomId, { taskEnvelope: current });

    const next = withTaskEnvelopeSessionPolicy(current, 'continue');
    await t.mutation(api.messages.updateQueuedMessageEnvelope, {
      sessionId,
      queuedMessageId: queuedId,
      taskEnvelope: next,
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', queuedId));
    expect(row?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'team', phase: 'implementation' },
    });
    expect(row?.startInNewSession).toBe(false);
  });

  test('updates a legacy queue row without taskEnvelope into a consistent complete state', async () => {
    const { sessionId } = await createTestSession('queue-env-legacy-row');
    const chatroomId = await createChatroom(sessionId);

    const queuedId = await seedQueuePolicyRow(chatroomId, {
      conversationMode: 'chat',
      startInNewSession: true,
    });

    const replacement = {
      version: 1 as const,
      conversationMode: 'code' as const,
      sessionPolicy: 'continue' as const,
      handoffWorkflow: { preset: 'team' as const, phase: 'entry' as const },
    };
    await t.mutation(api.messages.updateQueuedMessageEnvelope, {
      sessionId,
      queuedMessageId: queuedId,
      taskEnvelope: replacement,
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', queuedId));
    expect(row?.taskEnvelope).toEqual(replacement);
    // Scalar projections now derive from the replacement envelope.
    expect(row?.conversationMode).toBe('code');
    expect(row?.startInNewSession).toBe(false);
  });

  test('rejects a semantically inconsistent envelope (chat with team preset)', async () => {
    const { sessionId } = await createTestSession('queue-env-semantic-bad');
    const chatroomId = await createChatroom(sessionId);

    const queuedId = await seedQueuePolicyRow(chatroomId, {
      taskEnvelope: {
        version: 1,
        conversationMode: 'chat',
        sessionPolicy: 'continue',
        handoffWorkflow: { preset: 'direct', phase: 'entry' },
      },
    });

    await expect(
      t.mutation(api.messages.updateQueuedMessageEnvelope, {
        sessionId,
        queuedMessageId: queuedId,
        taskEnvelope: {
          version: 1,
          conversationMode: 'chat',
          sessionPolicy: 'continue',
          handoffWorkflow: { preset: 'team', phase: 'entry' },
        },
      })
    ).rejects.toThrow(/INVALID_TASK_ENVELOPE/);
  });

  test('missing queue row still throws QUEUED_MESSAGE_NOT_FOUND', async () => {
    const { sessionId } = await createTestSession('queue-env-missing');
    const chatroomId = await createChatroom(sessionId);

    const deletedId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'temp',
        type: 'message' as const,
        queuePosition: 0,
      });
      await ctx.db.delete('chatroom_messageQueue', id);
      return id;
    });

    await expect(
      t.mutation(api.messages.updateQueuedMessageEnvelope, {
        sessionId,
        queuedMessageId: deletedId,
        taskEnvelope: {
          version: 1,
          conversationMode: 'chat',
          sessionPolicy: 'continue',
          handoffWorkflow: { preset: 'direct', phase: 'entry' },
        },
      })
    ).rejects.toThrow(/QUEUED_MESSAGE_NOT_FOUND/);
  });

  test('auth rejects updating a queue row in another chatroom', async () => {
    const { sessionId: ownerSession } = await createTestSession('queue-env-auth-owner');
    const { sessionId: otherSession } = await createTestSession('queue-env-auth-other');
    const chatroomId = await createChatroom(ownerSession);

    const queuedId = await seedQueuePolicyRow(chatroomId, {
      conversationMode: 'chat',
    });

    await expect(
      t.mutation(api.messages.updateQueuedMessageEnvelope, {
        sessionId: otherSession,
        queuedMessageId: queuedId,
        taskEnvelope: {
          version: 1,
          conversationMode: 'chat',
          sessionPolicy: 'continue',
          handoffWorkflow: { preset: 'direct', phase: 'entry' },
        },
      })
    ).rejects.toThrow(/ACCESS_DENIED/);
  });
});

describe('legacy queue-setting mutations edit the complete envelope', () => {
  test('updateQueuedMessageConversationMode(chat) rewrites the envelope and scalar projections', async () => {
    const { sessionId } = await createTestSession('queue-adapter-conv-mode');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'adapter conv target',
      type: 'message',
    });
    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });
    const queuedId = queued[0]!._id;

    await t.mutation(api.messages.updateQueuedMessageConversationMode, {
      sessionId,
      queuedMessageId: queuedId,
      conversationMode: 'chat',
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_messageQueue', queuedId));
    expect(row?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'chat',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'direct', phase: 'entry' },
    });
    expect(row?.conversationMode).toBe('chat');
  });
});

describe('generic configured-role handoff authorization', () => {
  test('configured ephemeral roles use ordinary handoff authorization and envelope propagation', async () => {
    const { sessionId } = await createTestSession('generic-ephemeral-handoff');
    const chatroomId = await createChatroom(sessionId, [
      'planner',
      'architect',
      'uiux-engineer',
      'builder',
    ]);
    const sourceEnvelope = createTaskEnvelope({
      conversationMode: 'code',
      sessionPolicy: 'continue',
    });
    const sourceTaskId = await t.run(async (ctx) => {
      const now = Date.now();
      const sourceMessageId = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'ordinary ephemeral task',
        targetRole: 'planner',
        type: 'message',
      });
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'ordinary ephemeral task',
        status: 'in_progress',
        assignedTo: 'planner',
        sourceMessageId,
        queuePosition: 0,
        createdAt: now,
        updatedAt: now,
        taskEnvelope: sourceEnvelope,
      });
    });

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'architect',
      content: 'ordinary handoff content',
    });

    expect(result.success).toBe(true);

    const targetTask = await t.run(async (ctx) => ctx.db.get(result.newTaskId!));
    expect(targetTask?.assignedTo).toBe('architect');
    expect(targetTask?.content).toBe('ordinary handoff content');
    expect(targetTask?.taskEnvelope).toEqual({
      version: 1,
      conversationMode: 'code',
      sessionPolicy: 'continue',
      handoffWorkflow: { preset: 'team', phase: 'implementation' },
    });
    const sourceTask = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', sourceTaskId));
    expect(sourceTask?.taskEnvelope).toEqual(sourceEnvelope);
    expect(sourceTask?.status).toBe('in_progress');
  });
});

describe('canonical Message wire projection', () => {
  test('getContextForRole omits internal handoff bookkeeping fields', async () => {
    const { sessionId } = await createTestSession('message-projection-context');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner']);

    const messageId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'planner',
        targetRole: 'user',
        content: 'terminal handoff',
        type: 'handoff',
        claimedByRole: 'planner',
        terminalHandoffKey: 'terminal-key-1',
      })
    );

    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'planner',
    });
    const message = context.messages.find((item) => item._id === messageId);

    expect(message).toBeDefined();
    expect(message).not.toHaveProperty('claimedByRole');
    expect(message).not.toHaveProperty('terminalHandoffKey');
  });

  test('getContextForRole enriches a document row with its pinned excerpt', async () => {
    const { sessionId } = await createTestSession('message-projection-document-body');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner']);

    const content = '# Design\n\nPinned body.';
    const artifactId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-context-doc',
        kind: 'design',
        authorRole: 'architect',
        filename: 'design.md',
        description: 'Design',
        content,
        version: 1,
        isLatest: true,
        createdBy: 'architect',
        createdAt: Date.now(),
      })
    );
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'architect',
        type: 'document',
        content: '**Design** (design, version 1)\n\nCite as: ' + `${artifactId}@1`,
        documentId: artifactId,
        documentGroupId: 'group-context-doc',
        documentVersion: 1,
        documentKind: 'design',
        documentLabel: 'Design',
      })
    );

    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'planner',
    });
    const message = context.messages.find((item) => item._id === messageId);

    expect(message?.documentBody).toEqual({
      status: 'rendered',
      version: 1,
      currentVersion: 1,
      text: content,
      truncated: false,
    });
  });

  test('getContextForRole keeps window order after filtering pending tasks before enrichment', async () => {
    const { sessionId } = await createTestSession('message-projection-context-order');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner']);

    const pendingTaskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'pending task',
        status: 'pending',
        assignedTo: 'planner',
        createdAt: now,
        updatedAt: now,
        queuePosition: 1,
      });
    });

    const ids = await t.run(async (ctx) => {
      const first = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'planner',
        targetRole: 'user',
        content: 'first visible row',
        type: 'message',
      });
      const hidden = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'planner',
        targetRole: 'user',
        content: 'pending task row',
        type: 'message',
        taskId: pendingTaskId,
      });
      const third = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'planner',
        targetRole: 'user',
        content: 'third visible row',
        type: 'message',
      });
      return { first, hidden, third };
    });

    const context = await t.query(api.messages.getContextForRole, {
      sessionId,
      chatroomId,
      role: 'planner',
    });
    const visibleIds = context.messages.map((item) => item._id);

    expect(visibleIds).toEqual([ids.first, ids.third]);
  });

  test('listQueued does not surface internal handoff bookkeeping fields', async () => {
    const { sessionId } = await createTestSession('message-projection-queue');
    const chatroomId = await createChatroom(sessionId);
    await seedActiveTask(chatroomId);

    await t.mutation(api.messages.sendMessage, {
      sessionId,
      chatroomId,
      senderRole: 'user',
      content: 'queued message',
      type: 'message',
    });

    const queued = await t.query(api.messages.listQueued, { sessionId, chatroomId });

    expect(queued).toHaveLength(1);
    expect(queued[0]).not.toHaveProperty('claimedByRole');
    expect(queued[0]).not.toHaveProperty('terminalHandoffKey');
  });
});

describe('messages.handoff — document references', () => {
  async function seedArtifact(
    chatroomId: Id<'chatroom_rooms'>,
    overrides: Partial<Omit<Doc<'chatroom_artifacts'>, '_id' | '_creationTime'>> = {}
  ): Promise<Id<'chatroom_artifacts'>> {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: `group-${now}`,
        kind: 'design',
        authorRole: 'architect',
        filename: 'design.md',
        content: 'body',
        version: 1,
        isLatest: true,
        createdBy: 'architect',
        createdAt: now,
        ...overrides,
      });
    });
  }

  test('stores a valid in-room artifact id on the handoff row', async () => {
    const { sessionId } = await createTestSession('handoff-doc-ref-valid');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    const artifactId = await seedArtifact(chatroomId);

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      targetRole: 'builder',
      content: 'Read the design.',
      attachedArtifactIds: [artifactId],
    });

    expect(result.success).toBe(true);
    const row = await t.run(async (ctx) =>
      ctx.db.get('chatroom_messages', result.messageId as Id<'chatroom_messages'>)
    );
    expect(row?.attachedArtifactIds).toEqual([artifactId]);
  });

  test('rejects an unknown well-formed artifact id before writing', async () => {
    const { sessionId } = await createTestSession('handoff-doc-ref-missing');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    const taskId = await seedActiveTask(chatroomId);
    const missingId = await t.run(async (ctx) => {
      const now = Date.now();
      const id = await ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'group-missing',
        filename: 'missing.md',
        content: 'body',
        version: 1,
        isLatest: true,
        createdBy: 'architect',
        createdAt: now,
      });
      await ctx.db.delete('chatroom_artifacts', id);
      return id;
    });

    await expect(
      t.mutation(api.messages.handoff, {
        sessionId,
        chatroomId,
        senderRole: 'planner',
        targetRole: 'builder',
        content: 'Read the missing design.',
        attachedArtifactIds: [missingId],
      })
    ).rejects.toThrow(/DOCUMENT_NOT_FOUND/);

    const handoffs = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('type'), 'handoff'))
        .collect()
    );
    expect(handoffs).toHaveLength(0);
    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('in_progress');
  });

  test('rejects a foreign artifact id before writing', async () => {
    const { sessionId } = await createTestSession('handoff-doc-ref-foreign');
    const chatroomId = await createChatroom(sessionId);
    const otherChatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    const taskId = await seedActiveTask(chatroomId);
    const foreignId = await seedArtifact(otherChatroomId);

    await expect(
      t.mutation(api.messages.handoff, {
        sessionId,
        chatroomId,
        senderRole: 'planner',
        targetRole: 'builder',
        content: 'Read the foreign design.',
        attachedArtifactIds: [foreignId],
      })
    ).rejects.toThrow(/ACCESS_DENIED/);

    const handoffs = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .filter((q) => q.eq(q.field('type'), 'handoff'))
        .collect()
    );
    expect(handoffs).toHaveLength(0);
    const task = await t.run(async (ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(task?.status).toBe('in_progress');
  });
});

describe('messages.handoff — staged target delivery snapshot', () => {
  const MACHINE_ID = 'machine-handoff-target-delivery';

  async function seedSenderTask(chatroomId: Id<'chatroom_rooms'>) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'sender work',
        status: 'in_progress',
        assignedTo: 'builder',
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
      });
    });
  }

  async function seedRolePlacement(
    chatroomId: Id<'chatroom_rooms'>,
    role: string,
    machineId = MACHINE_ID
  ) {
    await t.run((ctx) =>
      recordRolePlacement(ctx, {
        chatroomId,
        role,
        machineId,
        agentHarness: 'opencode-sdk',
        model: TEST_MODEL_OPENCODE,
        workingDir: '/workspace/test',
        now: 100,
      })
    );
  }

  test('returns targetDelivery prompt equal to getTaskDeliveryPrompt and the target task view', async () => {
    // A local deployment URL: the staged prompt must name the caller's backend, not production.
    const DEV_CONVEX_URL = 'http://127.0.0.1:3210';
    const { sessionId } = await createTestSession('handoff-target-delivery-happy');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await seedSenderTask(chatroomId);
    await seedRolePlacement(chatroomId, 'planner');

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'planner',
      content: 'work done',
      includeTargetDelivery: true,
      convexUrl: DEV_CONVEX_URL,
    });

    expect(result.success).toBe(true);
    expect(result.newTaskId).toBeTruthy();
    expect(result.targetDelivery).toBeDefined();
    expect(result.targetDelivery?.task).toMatchObject({
      taskId: result.newTaskId,
      chatroomId,
      status: 'pending',
      assignedTo: 'planner',
      agentConfig: { role: 'planner', machineId: MACHINE_ID },
      taskContent: 'work done',
    });

    const expectedPrompt = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId: result.newTaskId!,
      convexUrl: DEV_CONVEX_URL,
    });
    expect(result.targetDelivery?.prompt).toEqual(expectedPrompt);
    expect(result.targetDelivery?.prompt.fullCliOutput).toContain(
      `CHATROOM_CONVEX_URL=${DEV_CONVEX_URL}`
    );
  });

  test('stages the normalized placement role for a mixed-case role request', async () => {
    const DEV_CONVEX_URL = 'http://127.0.0.1:3210';
    const { sessionId } = await createTestSession('handoff-target-delivery-mixed-role');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await seedSenderTask(chatroomId);
    await seedRolePlacement(chatroomId, ' Planner ');

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'planner',
      content: 'work done',
      includeTargetDelivery: true,
      convexUrl: DEV_CONVEX_URL,
    });

    expect(result.success).toBe(true);
    expect(result.newTaskId).toBeTruthy();
    expect(result.targetDelivery?.task.agentConfig.role).toBe('planner');

    const expectedPrompt = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'planner',
      taskId: result.newTaskId!,
      convexUrl: DEV_CONVEX_URL,
    });
    expect(result.targetDelivery?.prompt).toEqual(expectedPrompt);
  });

  test('omits targetDelivery when the request flag is absent', async () => {
    const { sessionId } = await createTestSession('handoff-target-delivery-flag-off');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await seedSenderTask(chatroomId);
    await seedRolePlacement(chatroomId, 'planner');

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'planner',
      content: 'work done',
    });

    expect(result.success).toBe(true);
    expect(result.newTaskId).toBeTruthy();
    expect(result).not.toHaveProperty('targetDelivery');
  });

  test('omits targetDelivery when the target role has no placement', async () => {
    const { sessionId } = await createTestSession('handoff-target-delivery-no-launch');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await seedSenderTask(chatroomId);

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'planner',
      content: 'work done',
      includeTargetDelivery: true,
    });

    expect(result.success).toBe(true);
    expect(result.newTaskId).toBeTruthy();
    expect(result).not.toHaveProperty('targetDelivery');
  });

  test('omits targetDelivery on handoff-to-user', async () => {
    const { sessionId } = await createTestSession('handoff-target-delivery-user');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await seedSenderTask(chatroomId);

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'user',
      content: 'done',
      includeTargetDelivery: true,
    });

    expect(result.success).toBe(true);
    expect(result.newTaskId).toBeNull();
    expect(result).not.toHaveProperty('targetDelivery');
  });

  test('omits targetDelivery on a rejected handoff', async () => {
    const { sessionId } = await createTestSession('handoff-target-delivery-rejected');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await seedSenderTask(chatroomId);
    await seedRolePlacement(chatroomId, 'planner');

    const result = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'ghost',
      content: 'invalid target',
      includeTargetDelivery: true,
    });

    expect(result.success).toBe(false);
    expect(result.newTaskId).toBeNull();
    expect(result).not.toHaveProperty('targetDelivery');
  });

  test('omits targetDelivery on a deduplicated terminal handoff retry', async () => {
    const { sessionId } = await createTestSession('handoff-target-delivery-dedup');
    const chatroomId = await createChatroom(sessionId);
    await joinParticipants(sessionId, chatroomId, ['planner', 'builder']);
    await t.run(async (ctx) => {
      const userMessageId = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'user',
        content: 'Build feature',
        targetRole: 'builder',
        type: 'message',
        acknowledgedAt: Date.now(),
      });
      const now = Date.now();
      await ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'user',
        content: 'Build feature',
        status: 'in_progress',
        assignedTo: 'builder',
        sourceMessageId: userMessageId,
        createdAt: now,
        updatedAt: now,
        queuePosition: 0,
      });
    });

    const first = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'user',
      content: 'done',
      includeTargetDelivery: true,
    });
    expect(first.success).toBe(true);
    expect(first).not.toHaveProperty('targetDelivery');

    const retry = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'builder',
      targetRole: 'user',
      content: 'done',
      includeTargetDelivery: true,
      hasActiveSenderWork: false,
    });
    expect(retry.success).toBe(true);
    expect(retry.messageId).toBe(first.messageId);
    expect(retry.newTaskId).toBeNull();
    expect(retry).not.toHaveProperty('targetDelivery');
  });
});
