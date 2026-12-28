/**
 * P4 start contract and task-change ingress — end-to-end over the real
 * AgentWorkManager and the real TaskService.
 *
 * A start reconciles the authoritative machine snapshot into the durable task
 * store, rehydrates the role from the store, and can clear the role's delivery
 * state. Later task state arrives as ordered `task_change` entries. A new task
 * id is adopted and a duplicate emit is deduped.
 */

import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { getFunctionName } from 'convex/server';
import { Effect } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api } from '../../../../../api.js';
import { createTaskChangeFeed } from '../../../../action-stream/domain/usecase/test-fixtures/task-change-feed.js';
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import {
  AgentWorkManager,
  createAgentTaskStateService,
  type AgentStartedEvent,
} from '../../../agent-process-service/index.js';
import { createInMemoryTaskHandoffRepository } from '../../infrastructure/repository/task-handoff/index.js';
import { createTaskService } from '../task-service.js';

const CHATROOM = 'room-1';
const ROLE = 'builder';
const MACHINE = 'machine-1';
const TASK_ID = 'task-1';
const CONFIG = { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test/workspace' };
const TASK_TIME = 1_700_000_000_000;
const WARN_TASK_ID = 'task-warn';

function activeTask(overrides: Record<string, unknown> = {}): AssignedTask {
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM,
    status: 'pending',
    assignedTo: ROLE,
    updatedAt: TASK_TIME,
    createdAt: TASK_TIME,
    agentConfig: { role: ROLE, machineId: MACHINE },
    ...overrides,
  } as AssignedTask;
}

function createHarness(
  options: { feed?: AssignedTask[]; taskExists?: (taskId: string) => boolean } = {}
) {
  const feed = options.feed ?? [activeTask()];
  const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
  const getTaskPresenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
  const assignedTaskName = getFunctionName(api.machines.getAssignedTaskForAction);
  const deliveryPromptName = getFunctionName(api.messages.getTaskDeliveryPrompt);
  const taskProjectionApplyName = getFunctionName(api.daemon.taskProjection.apply);
  const mutations: { name: string; args: Record<string, unknown> }[] = [];
  const queries: { name: string; args: Record<string, unknown> }[] = [];
  const stopAgent = vi.fn(async () => ({ success: true }));
  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      mutations.push({ name, args });
      if (name === taskProjectionApplyName) return { results: ['applied'] };
      return {
        cleared: true,
        recorded: true,
        processed: true,
        marked: true,
        released: true,
        status: 'pending',
        updatedAt: Date.now(),
      };
    }),
    query: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      queries.push({ name, args });
      if (name === listActiveName) return feed;
      if (name === getTaskPresenceName) {
        return { exists: options.taskExists?.(String(args.taskId)) ?? false };
      }
      if (name === assignedTaskName) {
        return feed[0] ? { ...feed[0], taskContent: '## Goal\nDeliver the thing' } : null;
      }
      if (name === deliveryPromptName) return { fullCliOutput: 'DELIVERY OUTPUT' };
      return [];
    }),
  };

  const prompts: string[] = [];
  let slot: { state: 'running'; pid: number; harnessSessionId: string } | undefined = {
    state: 'running',
    pid: 101,
    harnessSessionId: 'sess-1',
  };
  const agentMgr = {
    getSlot: () => slot,
    isStopRequested: () => false,
    resumeTurnForSlot: (args: { prompt: string }) =>
      Effect.promise(async () => {
        prompts.push(args.prompt);
      }),
    subscribeAgentStarted: () => () => undefined,
    subscribeAgentTurnEnded: () => () => undefined,
    subscribeAgentSessionLost: () => () => undefined,
    subscribeAgentTurnProgress: () => () => undefined,
    subscribeAgentPresenceChanged: () => () => undefined,
    listAllSlots: () => [],
  };

  const taskService = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => CONFIG } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    backend: backend as never,
  });

  const manager = new AgentWorkManager({
    configurationService: { get: () => CONFIG } as never,
    agentMgr: agentMgr as never,
    runSerializedForAgent: (async (
      _key: unknown,
      _options: unknown,
      operation: (ops: unknown, context: { signal: AbortSignal }) => Promise<unknown>
    ) =>
      operation(
        {
          probeStart: vi.fn(async () => ({ ok: true })),
          startAgent: vi.fn(async () => ({ success: true })),
          stopAgent,
        },
        { signal: new AbortController().signal }
      )) as never,
    acquireNativeDeliverySlot: async () => slot ?? null,
    sessionDeps: {
      sessionId: 'session-1',
      convexUrl: 'http://test:3210',
      machineId: MACHINE,
      backend,
    } as never,
    machineId: MACHINE,
    taskInboxState: taskService.taskInboxState,
    agentTaskState: createAgentTaskStateService(),
    resetProcessScope: async () => undefined,
    taskService,
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
  });

  return {
    manager,
    taskService,
    taskChangeFeed: createTaskChangeFeed(taskService),
    feed,
    prompts,
    mutations,
    taskProjectionApplyName,
    queries,
    stopAgent,
    listActiveQueries: () => queries.filter((query) => query.name === listActiveName),
    dispose: () => {
      manager.dispose();
      taskService.stopTaskInbox();
      slot = undefined;
    },
  };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('agent start rehydrates the role before reconciling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a start reconciles the snapshot, rehydrates the role, and delivers known tasks', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness({ feed: [activeTask()] });
    try {
      expect(harness.taskService.listTasksForRole(CHATROOM, ROLE)).toEqual([]);
      harness.taskChangeFeed.pushStatuses([activeTask()]);
      expect(harness.taskService.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
        { taskId: TASK_ID, status: 'pending' },
      ]);

      await harness.manager.handleAgentStarted({
        chatroomId: CHATROOM,
        role: ROLE,
        reason: AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
      } as AgentStartedEvent);
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));

      expect(harness.listActiveQueries()).toHaveLength(1);
      expect(harness.listActiveQueries()[0]?.args).toMatchObject({
        sessionId: 'session-1',
        machineId: MACHINE,
      });
      expect(harness.prompts[0]).toContain('DELIVERY OUTPUT');
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });

  test('a start discovers and delivers a pending task missing from a non-empty local store', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness({ feed: [activeTask()] });
    try {
      // The local store already has another task, but not the pending backend task.
      harness.taskChangeFeed.pushStatuses([
        activeTask({
          taskId: 'task-local-other',
          updatedAt: TASK_TIME - 1,
          createdAt: TASK_TIME - 1,
        }),
      ]);
      expect(harness.taskService.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
        { taskId: 'task-local-other' },
      ]);

      await harness.manager.handleAgentStarted({
        chatroomId: CHATROOM,
        role: ROLE,
        reason: AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
      } as AgentStartedEvent);
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));

      expect(harness.listActiveQueries()).toHaveLength(1);
      expect(
        harness.taskService.listTasksForRole(CHATROOM, ROLE).find((task) => task.taskId === TASK_ID)
      ).toMatchObject({ status: 'acknowledged' });
      expect(harness.prompts[0]).toContain('DELIVERY OUTPUT');
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });

  test('the initial reconnect feed delivers a task created while the daemon was offline', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness({
      feed: [activeTask({ updatedAt: TASK_TIME + 1, createdAt: TASK_TIME + 1 })],
    });
    try {
      expect(harness.taskService.listTasksForRole(CHATROOM, ROLE)).toEqual([]);

      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));

      // The daemon claims locally; the backend sees one acknowledged projection fact.
      expect(harness.taskService.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
        { taskId: TASK_ID, status: 'acknowledged' },
      ]);
      await vi.waitFor(() =>
        expect(
          harness.mutations.filter((mutation) => mutation.name === harness.taskProjectionApplyName)
        ).toEqual([
          expect.objectContaining({
            args: expect.objectContaining({
              facts: [expect.objectContaining({ taskId: TASK_ID, status: 'acknowledged' })],
            }),
          }),
        ])
      );
      expect(harness.prompts[0]).toContain('DELIVERY OUTPUT');
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });

  test('a new task id is adopted from a later task change and a duplicate emit is deduped', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness({ feed: [] });
    try {
      await harness.taskService.startTaskInbox();
      expect(harness.prompts).toEqual([]);

      const created = activeTask({ updatedAt: TASK_TIME + 1, createdAt: TASK_TIME + 1 });
      harness.feed.push(created);
      harness.taskChangeFeed.pushStatuses([created]);
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));
      expect(harness.taskService.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
        { taskId: TASK_ID, status: 'acknowledged' },
      ]);
      await vi.waitFor(() =>
        expect(
          harness.mutations.filter((mutation) => mutation.name === harness.taskProjectionApplyName)
        ).toHaveLength(1)
      );

      // A duplicate emit for the active delivery must not inject again.
      harness.taskChangeFeed.pushStatuses([created]);
      await harness.manager.handleTaskServiceNotification({
        kind: 'feed-changed',
        chatroomId: CHATROOM,
        role: ROLE,
        tasks: [created],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(harness.prompts).toHaveLength(1);
      expect(
        harness.mutations.filter((mutation) => mutation.name === harness.taskProjectionApplyName)
      ).toHaveLength(1);
      expect(
        harness.mutations.filter((mutation) => mutation.name === 'tasks:claimTask')
      ).toHaveLength(0);
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });

  test('a start clears redelivery exhaustion and retry warnings for the role', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness();
    try {
      const taskService = harness.taskService;
      // Provider failures past the warning threshold record the retry warning.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await taskService.recordTurnFailure({
          chatroomId: CHATROOM,
          role: ROLE,
          taskId: WARN_TASK_ID,
        });
      }
      // Walk the uncovered-turn ladder: nudge in session 1:a, restart-session,
      // nudge in session 2:b, then park.
      await taskService.decideUncoveredTurnEnd({
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
        sessionKey: '1:a',
      });
      taskService.confirmNudgeSent({
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
        sessionKey: '1:a',
      });
      await taskService.decideUncoveredTurnEnd({
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
        sessionKey: '1:a',
      });
      await taskService.decideUncoveredTurnEnd({
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
        sessionKey: '2:b',
      });
      taskService.confirmNudgeSent({
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
        sessionKey: '2:b',
      });
      await taskService.decideUncoveredTurnEnd({
        chatroomId: CHATROOM,
        role: ROLE,
        taskId: TASK_ID,
        sessionKey: '2:b',
      });
      await flush();

      const before = taskService.debugState(CHATROOM).roleScopedCounts[ROLE];
      expect(
        taskService.isRedeliveryExhausted({
          chatroomId: CHATROOM,
          role: ROLE,
          taskId: TASK_ID,
        })
      ).toBe(true);
      expect(before).toMatchObject({
        turnFailureCounts: 1,
        uncoveredLadder: 1,
        redeliveryExhaustedKeys: 1,
        retryWarnings: 1,
      });

      await harness.manager.handleAgentStarted({
        chatroomId: CHATROOM,
        role: ROLE,
        reason: AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
      } as AgentStartedEvent);
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));

      expect(
        taskService.isRedeliveryExhausted({
          chatroomId: CHATROOM,
          role: ROLE,
          taskId: TASK_ID,
        })
      ).toBe(false);
      const after = taskService.debugState(CHATROOM).roleScopedCounts[ROLE];
      expect(after).toMatchObject({
        turnFailureCounts: 0,
        uncoveredLadder: 0,
        redeliveryExhaustedKeys: 0,
        retryWarnings: 0,
        warningProbed: 0,
        pendingTurnFailureReleases: 0,
      });
      await vi.waitFor(() =>
        expect(
          harness.mutations.some((mutation) => mutation.args.expectedReason === 'delivery_retrying')
        ).toBe(true)
      );
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });

  test('deleting the active task stops the agent with platform.task_cancelled', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness({ feed: [activeTask()], taskExists: () => false });
    try {
      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));
      expect(harness.manager.agentTaskState.get({ chatroomId: CHATROOM, role: ROLE })?.taskId).toBe(
        TASK_ID
      );

      harness.feed.splice(0);
      harness.taskChangeFeed.pushStatuses([]);

      await vi.waitFor(() =>
        expect(harness.stopAgent).toHaveBeenCalledWith(
          expect.objectContaining({
            chatroomId: CHATROOM,
            role: ROLE,
            reason: 'platform.task_cancelled',
          }),
          expect.any(AbortSignal)
        )
      );
      expect(
        harness.manager.agentTaskState.get({ chatroomId: CHATROOM, role: ROLE })
      ).toBeUndefined();
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });

  test('a completed task leaving the feed does not stop the agent', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const harness = createHarness({ feed: [activeTask()], taskExists: () => true });
    try {
      await harness.taskService.startTaskInbox();
      await vi.waitFor(() => expect(harness.prompts).toHaveLength(1));

      harness.feed.splice(0);
      harness.taskChangeFeed.pushStatuses([]);

      await vi.waitFor(() =>
        expect(
          harness.queries.some(
            (query) => query.name === getFunctionName(api.daemon.taskStatus.getTaskPresence)
          )
        ).toBe(true)
      );
      await flush();
      expect(harness.stopAgent).not.toHaveBeenCalled();
      expect(harness.manager.agentTaskState.get({ chatroomId: CHATROOM, role: ROLE })?.taskId).toBe(
        TASK_ID
      );
    } finally {
      harness.dispose();
      log.mockRestore();
    }
  });
});
