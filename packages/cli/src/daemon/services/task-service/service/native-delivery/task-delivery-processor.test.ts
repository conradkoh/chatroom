import { NATIVE_DELIVERY_SLOT_WAIT_MS } from '@workspace/backend/config/reliability.js';
import { NATIVE_TASK_INJECTED_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import { describe, expect, test, vi } from 'vitest';

import { NativeTaskDeliveryCoordinator } from './native-task-delivery-coordinator.js';
import { processTasksUpdate } from './task-delivery-processor.js';
import { createStagedTaskDeliveryReader } from '../../infrastructure/adapters/staged-task-delivery-reader.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../../infrastructure/repository/in-memory-task-delivery-snapshot-store.js';

const CHATROOM_ID = 'room_processor_facade';
const ROLE = 'builder';
const TASK_ID = 'task_processor_1';

function snapshotRow() {
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM_ID,
    status: 'pending' as const,
    assignedTo: ROLE,
    updatedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    agentConfig: { role: ROLE, machineId: 'machine_processor' },
    assignee: {
      type: 'permanent' as const,
    },
    participant: {
      lastSeenAction: NATIVE_TASK_INJECTED_ACTION,
      lastSeenAt: 1_700_000_000_000,
      lastStatus: 'task.acknowledged',
    },
  } as never;
}

function fullTask() {
  return {
    ...(snapshotRow() as unknown as Record<string, unknown>),
    taskContent: 'Do the thing',
  } as never;
}

const config = { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/test' };

describe('task-delivery-processor exact-task hydration', () => {
  test('merged delivery hydrates before deliverNativeTask', async () => {
    const row = snapshotRow();
    const full = fullTask();
    const order: string[] = [];
    const onTaskDeliveryStarted = vi.fn(() => order.push('started'));
    const onTaskDeliveryFailed = vi.fn();
    const onTaskDelivered = vi.fn();
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task: full }));
    const deliverNativeTask = vi.fn(async (_task, _session, onDelivered) => {
      order.push('deliver');
      onDelivered?.({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      });
    });
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    let capturedOnTaskDelivered: ((args: never) => void) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        capturedOnTaskDelivered = params.onTaskDelivered as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          releaseTaskAfterTurnFailure: async () => ({
            released: false,
            status: 'pending',
            updatedAt: 0,
          }),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        {
          tasks: [row],
          agentConfigOverride: config,
          onTaskDeliveryStarted,
          onTaskDeliveryFailed,
          onTaskDelivered,
        },
        vi.fn(async () => ({ harnessSessionId: 'harness-1' })) as never
      );

      expect(capturedDeliver).toBeDefined();
      const result = await capturedDeliver?.(row, config as never);
      expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        expectedRevision: { status: 'pending', updatedAt: 1_700_000_000_000 },
      });
      expect(onTaskDeliveryStarted).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      });
      expect(order).toEqual(['started', 'deliver']);
      expect(onTaskDeliveryFailed).not.toHaveBeenCalled();
      expect(deliverNativeTask).toHaveBeenCalledWith(
        full,
        'harness-1',
        expect.any(Function),
        expect.any(Function),
        config
      );
      expect(result).toMatchObject({ kind: 'delivered' });
      capturedOnTaskDelivered?.({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      } as never);
      expect(onTaskDelivered).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      });
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('merged delivery returns task-unavailable when hydration is null', async () => {
    const row = snapshotRow();
    const onTaskDeliveryStarted = vi.fn();
    const onTaskDeliveryFailed = vi.fn();
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'missing' as const }));
    const deliverNativeTask = vi.fn(async () => undefined);
    const forgetStaleTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn(async () => ({ harnessSessionId: 'harness-1' }));
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          forgetStaleTask,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          releaseTaskAfterTurnFailure: async () => ({
            released: false,
            status: 'pending',
            updatedAt: 0,
          }),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row], onTaskDeliveryStarted, onTaskDeliveryFailed },
        acquireNativeDeliverySlot as never
      );

      const result = await capturedDeliver?.(row, config as never);
      expect(result).toEqual({ kind: 'task-unavailable', stale: true });
      expect(forgetStaleTask).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
      });
      expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
      expect(deliverNativeTask).not.toHaveBeenCalled();
      expect(onTaskDeliveryStarted).not.toHaveBeenCalled();
      expect(onTaskDeliveryFailed).not.toHaveBeenCalled();
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('returns task-unavailable on a stale revision without forgetting the local row', async () => {
    const row = snapshotRow();
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'stale_revision' as const }));
    const deliverNativeTask = vi.fn(async () => undefined);
    const forgetStaleTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn(async () => ({ harnessSessionId: 'harness-1' }));
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          forgetStaleTask,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row] },
        acquireNativeDeliverySlot as never
      );

      const result = await capturedDeliver?.(row, config as never);
      expect(result).toEqual({ kind: 'task-unavailable', stale: true });
      expect(forgetStaleTask).not.toHaveBeenCalled();
      expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
      expect(deliverNativeTask).not.toHaveBeenCalled();
      expect(consoleWarn).not.toHaveBeenCalled();
    } finally {
      reconcileSpy.mockRestore();
      consoleWarn.mockRestore();
    }
  });

  test('returns task-unavailable on a stale revision after slot acquisition', async () => {
    const row = snapshotRow();
    const loadAssignedTaskForAction = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'found' as const, task: fullTask() })
      .mockResolvedValueOnce({ kind: 'stale_revision' as const });
    const deliverNativeTask = vi.fn(async () => undefined);
    const forgetStaleTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn(async () => ({ harnessSessionId: 'harness-1' }));
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          forgetStaleTask,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row] },
        acquireNativeDeliverySlot as never
      );

      const result = await capturedDeliver?.(row, config as never);
      expect(result).toEqual({ kind: 'task-unavailable', stale: true });
      expect(loadAssignedTaskForAction).toHaveBeenCalledTimes(2);
      expect(acquireNativeDeliverySlot).toHaveBeenCalledExactlyOnceWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        timeoutMs: NATIVE_DELIVERY_SLOT_WAIT_MS,
      });
      expect(forgetStaleTask).not.toHaveBeenCalled();
      expect(deliverNativeTask).not.toHaveBeenCalled();
      expect(consoleWarn).not.toHaveBeenCalled();
    } finally {
      reconcileSpy.mockRestore();
      consoleWarn.mockRestore();
    }
  });

  test('a stale cached ephemeral assignee model cannot change the slot request', async () => {
    const staleRow = {
      ...(snapshotRow() as unknown as Record<string, unknown>),
      assignee: {
        type: 'ephemeral' as const,
        ephemeral: { agentHarness: 'claude-sdk', model: 'stale-model', workingDir: '/test' },
      },
    } as never;
    const authoritative = {
      ...(staleRow as unknown as Record<string, unknown>),
      taskContent: 'Do the thing',
      assignee: {
        type: 'ephemeral' as const,
        ephemeral: { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/test' },
      },
    } as never;
    const loadAssignedTaskForAction = vi.fn(async () => ({
      kind: 'found' as const,
      task: authoritative,
    }));
    const deliverNativeTask = vi.fn(async (_task, _session, onDelivered) => {
      onDelivered?.({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      });
    });
    const acquireNativeDeliverySlot = vi.fn(async () => ({ harnessSessionId: 'harness-1' }));
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [staleRow], agentConfigOverride: config },
        acquireNativeDeliverySlot as never
      );

      const result = await capturedDeliver?.(staleRow, config as never);
      expect(result).toMatchObject({ kind: 'delivered' });
      expect(acquireNativeDeliverySlot).toHaveBeenCalledExactlyOnceWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        timeoutMs: NATIVE_DELIVERY_SLOT_WAIT_MS,
      });
      expect(deliverNativeTask).toHaveBeenCalledWith(
        authoritative,
        'harness-1',
        expect.any(Function),
        expect.any(Function),
        config
      );
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('returns waiting when slot acquisition reports no running agent', async () => {
    const row = snapshotRow();
    const onTaskDeliveryStarted = vi.fn();
    const onTaskDeliveryFailed = vi.fn();
    const onTaskDelivered = vi.fn();
    const loadAssignedTaskForAction = vi.fn(async () => ({
      kind: 'found' as const,
      task: fullTask(),
    }));
    const deliverNativeTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn(async () => null);
    const forgetStaleTask = vi.fn();
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          forgetStaleTask,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          recordDeliveryFailure: vi.fn(),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row], onTaskDeliveryStarted, onTaskDeliveryFailed, onTaskDelivered },
        acquireNativeDeliverySlot as never
      );

      await expect(capturedDeliver?.(row, config as never)).resolves.toEqual({
        kind: 'agent-not-running',
      });
      expect(loadAssignedTaskForAction).toHaveBeenCalledTimes(1);
      expect(acquireNativeDeliverySlot).toHaveBeenCalledOnce();
      expect(forgetStaleTask).not.toHaveBeenCalled();
      expect(deliverNativeTask).not.toHaveBeenCalled();
      expect(onTaskDeliveryStarted).not.toHaveBeenCalled();
      expect(onTaskDeliveryFailed).not.toHaveBeenCalled();
      expect(onTaskDelivered).not.toHaveBeenCalled();
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('invalidation during slot acquisition prevents marker start and queue enqueue', async () => {
    let current = true;
    let resolveSlot!: (slot: { harnessSessionId: string }) => void;
    const slotReady = new Promise<{ harnessSessionId: string }>((resolve) => {
      resolveSlot = resolve;
    });
    const onTaskDeliveryStarted = vi.fn();
    const deliverNativeTask = vi.fn();
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });
    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction: vi.fn(async () => ({
            kind: 'found' as const,
            task: fullTask(),
          })),
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [snapshotRow()], isCurrent: () => current, onTaskDeliveryStarted },
        vi.fn(() => slotReady) as never
      );
      const delivery = capturedDeliver?.(snapshotRow(), config as never);
      await Promise.resolve();
      current = false;
      resolveSlot({ harnessSessionId: 'harness-1' });
      expect(await delivery).toEqual({ kind: 'cancelled' });
      expect(onTaskDeliveryStarted).not.toHaveBeenCalled();
      expect(deliverNativeTask).not.toHaveBeenCalled();
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('signals failed delivery when injection is not confirmed', async () => {
    const row = snapshotRow();
    const full = fullTask();
    const onTaskDeliveryStarted = vi.fn();
    const onTaskDeliveryFailed = vi.fn();
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task: full }));
    const deliverNativeTask = vi.fn(async () => undefined);
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          releaseTaskAfterTurnFailure: async () => ({
            released: false,
            status: 'pending',
            updatedAt: 0,
          }),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row], onTaskDeliveryStarted, onTaskDeliveryFailed },
        vi.fn(async () => ({ harnessSessionId: 'harness-1' })) as never
      );

      const result = await capturedDeliver?.(row, config as never);
      expect(result).toEqual({ kind: 'failed', reason: 'injection_not_confirmed' });
      expect(onTaskDeliveryStarted).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      });
      expect(onTaskDeliveryFailed).toHaveBeenCalledTimes(1);
      expect(onTaskDeliveryFailed).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
        reason: 'injection_not_confirmed',
      });
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('signals failed delivery before rethrowing an injection error', async () => {
    const row = snapshotRow();
    const full = fullTask();
    const onTaskDeliveryStarted = vi.fn();
    const onTaskDeliveryFailed = vi.fn();
    const error = new Error('injection failed');
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task: full }));
    const deliverNativeTask = vi.fn(async () => {
      throw error;
    });
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask,
          loadAssignedTaskForAction,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          releaseTaskAfterTurnFailure: async () => ({
            released: false,
            status: 'pending',
            updatedAt: 0,
          }),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row], onTaskDeliveryStarted, onTaskDeliveryFailed },
        vi.fn(async () => ({ harnessSessionId: 'harness-1' })) as never
      );

      await expect(capturedDeliver?.(row, config as never)).rejects.toBe(error);
      expect(onTaskDeliveryStarted).toHaveBeenCalledTimes(1);
      expect(onTaskDeliveryFailed).toHaveBeenCalledTimes(1);
      expect(onTaskDeliveryFailed).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'injection_not_confirmed', taskId: TASK_ID })
      );
    } finally {
      reconcileSpy.mockRestore();
    }
  });

  test('returns waiting when native slot acquisition is unavailable', async () => {
    const row = snapshotRow();
    const full = fullTask();
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task: full }));
    const forgetStaleTask = vi.fn();
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });

    try {
      await processTasksUpdate(
        {
          deliverNativeTask: vi.fn(),
          loadAssignedTaskForAction,
          forgetStaleTask,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          releaseTaskAfterTurnFailure: async () => ({
            released: false,
            status: 'pending',
            updatedAt: 0,
          }),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        { tasks: [row] },
        vi.fn(async () => null) as never
      );

      const result = await capturedDeliver?.(row, config as never);
      expect(result).toEqual({ kind: 'agent-not-running' });
      expect(loadAssignedTaskForAction).toHaveBeenCalledTimes(1);
      expect(forgetStaleTask).not.toHaveBeenCalled();
    } finally {
      reconcileSpy.mockRestore();
    }
  });
});

describe('task-delivery-processor staged target delivery', () => {
  const MACHINE_ID = 'machine_processor';

  function stagedFullTask(overrides: Record<string, unknown> = {}) {
    return {
      ...(snapshotRow() as unknown as Record<string, unknown>),
      taskContent: 'STAGED CONTENT',
      ...overrides,
    } as never;
  }

  async function runDelivery(options: {
    loadAssignedTaskForAction: (args: {
      chatroomId: string;
      role: string;
      taskId: string;
      expectedRevision?: { status: string; updatedAt: number };
    }) => Promise<unknown>;
    deliverNativeTask: ReturnType<typeof vi.fn>;
    row?: unknown;
    forgetStaleTask?: ReturnType<typeof vi.fn>;
    acquireNativeDeliverySlot?: ReturnType<typeof vi.fn>;
  }) {
    const row = (options.row ?? snapshotRow()) as never;
    const onTaskDeliveryStarted = vi.fn();
    const onTaskDeliveryFailed = vi.fn();
    const forgetStaleTask = options.forgetStaleTask ?? vi.fn();
    const acquireNativeDeliverySlot =
      options.acquireNativeDeliverySlot ?? vi.fn(async () => ({ harnessSessionId: 'harness-1' }));
    let capturedDeliver: ((task: never, agentConfig: never) => Promise<unknown>) | undefined;
    const reconcileSpy = vi
      .spyOn(NativeTaskDeliveryCoordinator.prototype, 'reconcileRoleTasks')
      .mockImplementation(async (params) => {
        capturedDeliver = params.executors.deliverTask as never;
        return [];
      });
    try {
      await processTasksUpdate(
        {
          deliverNativeTask: options.deliverNativeTask,
          loadAssignedTaskForAction: options.loadAssignedTaskForAction,
          forgetStaleTask,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          releaseTaskAfterTurnFailure: async () => ({
            released: false,
            status: 'pending',
            updatedAt: 0,
          }),
        } as never,
        { get: () => config } as never,
        'bootstrap',
        () => false,
        {
          tasks: [row],
          agentConfigOverride: config,
          onTaskDeliveryStarted,
          onTaskDeliveryFailed,
        },
        acquireNativeDeliverySlot as never
      );
      return {
        result: await capturedDeliver?.(row, config as never),
        forgetStaleTask,
        acquireNativeDeliverySlot,
      };
    } finally {
      reconcileSpy.mockRestore();
    }
  }

  test('cache hit hydrates both loads from the staged snapshot without a Convex task read', async () => {
    const now = Date.now();
    const store = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    store.put({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
      snapshot: {
        task: stagedFullTask(),
        prompt: { fullCliOutput: 'STAGED PROMPT' },
        stagedAt: now,
      },
    });
    const loadAssignedTaskForAction = vi.fn(async () => null);
    const reader = createStagedTaskDeliveryReader({
      gateway: {
        loadAssignedTaskForAction,
        loadDeliveryPrompt: vi.fn(),
      },
      snapshots: store,
      sessionId: 'session_1',
      machineId: MACHINE_ID,
    });
    const deliverNativeTask = vi.fn(async (_task, _session, onDelivered) => {
      onDelivered?.({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: 'harness-1',
      });
    });

    const { result } = await runDelivery({
      loadAssignedTaskForAction: (args) => reader.loadAssignedTaskForAction(args) as never,
      deliverNativeTask,
    });

    expect(result).toMatchObject({ kind: 'delivered' });
    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(deliverNativeTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: TASK_ID, taskContent: 'STAGED CONTENT' }),
      'harness-1',
      expect.any(Function),
      expect.any(Function),
      config
    );
    expect(store.stats()).toMatchObject({ hits: 2, misses: 0 });
  });

  test('cache miss keeps the existing two-read call sequence', async () => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const full = fullTask();
    const loadAssignedTaskForAction = vi.fn(async () => full);
    const reader = createStagedTaskDeliveryReader({
      gateway: {
        loadAssignedTaskForAction,
        loadDeliveryPrompt: vi.fn(),
      },
      snapshots: store,
      sessionId: 'session_1',
      machineId: MACHINE_ID,
    });
    const deliverNativeTask = vi.fn(async () => undefined);

    const { result } = await runDelivery({
      loadAssignedTaskForAction: (args) => reader.loadAssignedTaskForAction(args) as never,
      deliverNativeTask,
    });

    expect(result).toEqual({ kind: 'failed', reason: 'injection_not_confirmed' });
    expect(loadAssignedTaskForAction).toHaveBeenCalledTimes(2);
    expect(loadAssignedTaskForAction.mock.calls).toEqual([
      [
        {
          sessionId: 'session_1',
          machineId: MACHINE_ID,
          taskId: TASK_ID,
          role: ROLE,
        },
      ],
      [
        {
          sessionId: 'session_1',
          machineId: MACHINE_ID,
          taskId: TASK_ID,
          role: ROLE,
        },
      ],
    ]);
    expect(deliverNativeTask).toHaveBeenCalledWith(
      full,
      'harness-1',
      expect.any(Function),
      expect.any(Function),
      config
    );
    expect(store.stats()).toMatchObject({ hits: 0, misses: 2 });
  });

  test.each([
    ['foreign machine', { agentConfig: { role: ROLE, machineId: 'machine-other' } }],
    ['completed status', { status: 'completed' }],
    ['wrong task', { taskId: 'task-other' }],
  ])('ignores a stale or foreign staged snapshot: %s', async (_label, taskOverride) => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    store.put({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
      snapshot: {
        task: stagedFullTask(taskOverride),
        prompt: { fullCliOutput: 'STAGED PROMPT' },
        stagedAt: Date.now(),
      },
    });
    const fallbackTask = fullTask();
    const loadAssignedTaskForAction = vi.fn(async () => fallbackTask);
    const reader = createStagedTaskDeliveryReader({
      gateway: {
        loadAssignedTaskForAction,
        loadDeliveryPrompt: vi.fn(),
      },
      snapshots: store,
      sessionId: 'session_1',
      machineId: MACHINE_ID,
    });
    const deliverNativeTask = vi.fn(async () => undefined);

    await runDelivery({
      loadAssignedTaskForAction: (args) => reader.loadAssignedTaskForAction(args) as never,
      deliverNativeTask,
    });

    expect(loadAssignedTaskForAction).toHaveBeenCalledTimes(2);
    expect(deliverNativeTask).toHaveBeenCalledWith(
      fallbackTask,
      'harness-1',
      expect.any(Function),
      expect.any(Function),
      config
    );
    expect(store.stats().evictions).toBeGreaterThanOrEqual(1);
  });

  test('evicts a staged snapshot with a stale revision and does not acquire a slot when Convex has no task', async () => {
    const now = Date.now();
    const store = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    const currentRow = snapshotRow() as unknown as Record<string, unknown>;
    const staleRow = { ...currentRow, updatedAt: 1_700_000_000_100 } as never;
    store.put({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
      snapshot: {
        task: stagedFullTask(),
        prompt: { fullCliOutput: 'STAGED PROMPT' },
        stagedAt: now,
      },
    });
    const loadAssignedTaskForAction = vi.fn(async () => null);
    const reader = createStagedTaskDeliveryReader({
      gateway: {
        loadAssignedTaskForAction,
        loadDeliveryPrompt: vi.fn(),
      },
      snapshots: store,
      sessionId: 'session_1',
      machineId: MACHINE_ID,
    });
    const deliverNativeTask = vi.fn();
    const forgetStaleTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn(async () => ({ harnessSessionId: 'harness-1' }));

    const { result } = await runDelivery({
      loadAssignedTaskForAction: (args) => reader.loadAssignedTaskForAction(args) as never,
      deliverNativeTask,
      row: staleRow,
      forgetStaleTask,
      acquireNativeDeliverySlot,
    });

    expect(result).toEqual({ kind: 'task-unavailable', stale: true });
    expect(loadAssignedTaskForAction).toHaveBeenCalledTimes(1);
    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      sessionId: 'session_1',
      machineId: MACHINE_ID,
      taskId: TASK_ID,
      role: ROLE,
    });
    expect(forgetStaleTask).toHaveBeenCalledWith({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
    });
    expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
    expect(deliverNativeTask).not.toHaveBeenCalled();
    expect(store.stats()).toMatchObject({ evictions: 1, size: 0 });
    expect(store.peek({ chatroomId: CHATROOM_ID, role: ROLE, taskId: TASK_ID })).toBeUndefined();
  });
});
