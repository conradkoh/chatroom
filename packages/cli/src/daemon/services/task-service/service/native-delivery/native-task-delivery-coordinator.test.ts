import { NATIVE_TASK_INJECTED_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { NativeTaskDeliveryCoordinator } from './native-task-delivery-coordinator.js';
import { getRoleDeliveryState } from './role-delivery-state.js';
import { TaskAssigneeType } from '../../../../domain/entities/assigned-task.js';

const CHATROOM_ID = 'room_coordinator_facade';
const ROLE = 'builder';
const TASK_ID = 'task_coordinator_1';
const HARNESS_SESSION_ID = 'harness-coordinator-session';

function acknowledgedRow() {
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM_ID,
    status: 'acknowledged' as const,
    assignedTo: ROLE,
    updatedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    agentConfig: {
      role: ROLE,
      machineId: 'machine_coordinator',
    },
    assignee: {
      type: TaskAssigneeType.Ephemeral,
      ephemeral: { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/test' },
    },
    participant: {
      lastSeenAction: NATIVE_TASK_INJECTED_ACTION,
      lastSeenAt: 1_700_000_000_000,
      lastStatus: 'task.acknowledged',
    },
  } as never;
}

function baseParams(overrides: Record<string, any> = {}) {
  const taskService = overrides.taskService;
  const executors = overrides.executors ?? {
    deliverTask: async (row: any) => {
      const lookup = await taskService.loadAssignedTaskForAction({
        chatroomId: row.chatroomId,
        role: row.agentConfig.role,
        taskId: row.taskId,
      });
      if (lookup.kind !== 'found') return { kind: 'task-unavailable' as const };
      let delivered: any;
      await taskService.deliverNativeTask(
        lookup.task,
        'harness-coordinator-session',
        (result: any) => {
          delivered = result;
        }
      );
      return { kind: 'delivered' as const, ...(delivered ? { delivered } : {}) };
    },
  };
  return {
    tasks: [acknowledgedRow()],
    configurationService: {
      get: () => undefined,
      state: () => 'ready',
    },
    executors,
    sessionDeps: {
      sessionId: 'session_coordinator',
      machineId: 'machine_coordinator',
      convexUrl: 'http://test:3210',
      backend: { mutation: vi.fn(), query: vi.fn() },
    } as never,
    lifecycleOutbox: { enqueue: async () => undefined },
    isTaskActive: () => false,
    machineId: 'machine_coordinator',
    ...overrides,
  } as never;
}

describe('native-task-delivery-coordinator exact-task hydration', () => {
  afterEach(() => {
    getRoleDeliveryState().resetDeliveryState(CHATROOM_ID, ROLE);
    vi.restoreAllMocks();
  });

  test('default injection path hydrates through TaskService.loadAssignedTaskForAction and delivers the full task', async () => {
    const row = acknowledgedRow();
    const full = { ...(row as unknown as Record<string, unknown>), taskContent: 'Do the thing' };
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task: full }));
    const deliverNativeTask = vi.fn(
      async (
        _task: unknown,
        _harnessSessionId: unknown,
        onTaskDelivered?: (args: never) => void
      ) => {
        onTaskDelivered?.({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          taskId: TASK_ID,
          harnessSessionId: HARNESS_SESSION_ID,
        } as never);
      }
    );
    const onTaskDelivered = vi.fn();
    const coordinator = new NativeTaskDeliveryCoordinator();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await coordinator.reconcileRoleTasks(
      baseParams({
        taskService: {
          deliverNativeTask,
          loadAssignedTaskForAction,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          isRedeliveryExhausted: () => false,
        },
        onTaskDelivered,
      })
    );

    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
    });
    expect(deliverNativeTask).toHaveBeenCalledWith(full, HARNESS_SESSION_ID, expect.any(Function));
    expect(onTaskDelivered).toHaveBeenCalledWith({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
      harnessSessionId: HARNESS_SESSION_ID,
    });
  });

  test('a pass config override wins over a stale registry entry that is still syncing', async () => {
    const deliverTask = vi.fn(async () => ({
      kind: 'delivered' as const,
      delivered: {
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: HARNESS_SESSION_ID,
      },
    }));
    const configurationService = {
      get: () => ({ agentHarness: 'claude-sdk', model: 'old-model', workingDir: '/stale' }),
      state: () => 'syncing' as const,
    };
    const requestedConfig = {
      agentHarness: 'codex-sdk',
      model: 'new-model',
      workingDir: '/test',
    };
    const coordinator = new NativeTaskDeliveryCoordinator();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(
      coordinator.reconcileRoleTasks(
        baseParams({
          configurationService,
          agentConfigOverride: requestedConfig,
          taskService: {
            isNativeHarness: () => true,
            explainNativeDeliveryBlock: () => null,
            isRedeliveryExhausted: () => false,
            loadAssignedTaskForAction: async () => ({
              kind: 'found' as const,
              task: acknowledgedRow(),
            }),
            recordDeliveryFailure: vi.fn(),
            clearDeliveryFailure: vi.fn(),
          },
          executors: { deliverTask },
        })
      )
    ).resolves.toEqual([TASK_ID]);

    expect(deliverTask).toHaveBeenCalledWith(expect.anything(), requestedConfig);
  });

  test('without an override the registry config still governs the pass', async () => {
    const deliverTask = vi.fn(async () => ({
      kind: 'delivered' as const,
      delivered: {
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: HARNESS_SESSION_ID,
      },
    }));
    const registryConfig = {
      agentHarness: 'claude-sdk',
      model: 'registry-model',
      workingDir: '/registry-dir',
    };
    const coordinator = new NativeTaskDeliveryCoordinator();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await coordinator.reconcileRoleTasks(
      baseParams({
        configurationService: {
          get: () => registryConfig,
          state: () => 'ready' as const,
        },
        taskService: {
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          isRedeliveryExhausted: () => false,
          loadAssignedTaskForAction: async () => ({
            kind: 'found' as const,
            task: acknowledgedRow(),
          }),
          recordDeliveryFailure: vi.fn(),
          clearDeliveryFailure: vi.fn(),
        },
        executors: { deliverTask },
      })
    );

    expect(deliverTask).toHaveBeenCalledWith(expect.anything(), registryConfig);
  });

  test('keeps a task pending while no agent runs, then delivers the same task when one runs', async () => {
    const onTaskDelivered = vi.fn();
    const recordDeliveryFailure = vi.fn();
    const clearDeliveryFailure = vi.fn().mockResolvedValue(undefined);
    const taskService = {
      deliverNativeTask: vi.fn(),
      loadAssignedTaskForAction: vi.fn(),
      recordDeliveryFailure,
      clearDeliveryFailure,
      isNativeHarness: () => true,
      explainNativeDeliveryBlock: () => null,
      isRedeliveryExhausted: () => false,
    };
    const coordinator = new NativeTaskDeliveryCoordinator();
    const params = baseParams({
      taskService,
      onTaskDelivered,
      executors: {
        deliverTask: vi
          .fn()
          .mockResolvedValueOnce({ kind: 'agent-not-running' as const })
          .mockResolvedValueOnce({
            kind: 'delivered' as const,
            delivered: {
              chatroomId: CHATROOM_ID,
              role: ROLE,
              taskId: TASK_ID,
              harnessSessionId: HARNESS_SESSION_ID,
            },
          }),
      },
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(coordinator.reconcileRoleTasks(params)).resolves.toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(
      `[NativeDelivery:skip] ${ROLE}@${CHATROOM_ID} task ${TASK_ID} — agent_not_ready`
    );
    expect(recordDeliveryFailure).not.toHaveBeenCalled();
    expect(clearDeliveryFailure).not.toHaveBeenCalled();
    expect(onTaskDelivered).not.toHaveBeenCalled();

    await expect(coordinator.reconcileRoleTasks(params)).resolves.toEqual([TASK_ID]);
    expect(recordDeliveryFailure).not.toHaveBeenCalled();
    expect(onTaskDelivered).toHaveBeenCalledWith({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
      harnessSessionId: HARNESS_SESSION_ID,
    });
  });

  test('an invalidated completed pass neither reports success nor releases the new generation lock', async () => {
    let resolveDelivery!: (value: any) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const delivered = vi.fn();
    const recordDeliveryFailure = vi.fn();
    const clearDeliveryFailure = vi.fn();
    const coordinator = new NativeTaskDeliveryCoordinator();
    const deliveryState = getRoleDeliveryState();
    const isCurrent = vi.fn(() => true);
    const taskService = {
      isNativeHarness: () => true,
      explainNativeDeliveryBlock: () => null,
      isRedeliveryExhausted: () => false,
      loadAssignedTaskForAction: async () => ({ kind: 'found' as const, task: acknowledgedRow() }),
      recordDeliveryFailure,
      clearDeliveryFailure,
    };
    const pass = coordinator.reconcileRoleTasks(
      baseParams({
        taskService,
        configurationService: { get: () => ({ agentHarness: 'cursor-sdk' }), state: () => 'ready' },
        isCurrent,
        onTaskDelivered: delivered,
        executors: {
          deliverTask: () => {
            markStarted();
            return new Promise((resolve) => {
              resolveDelivery = resolve;
            });
          },
        },
      })
    );
    await started;
    isCurrent.mockReturnValue(false);
    getRoleDeliveryState().resetDeliveryState(CHATROOM_ID, ROLE);
    expect(deliveryState.tryAcquireDelivery(CHATROOM_ID, ROLE)).toBe(true);
    resolveDelivery({
      kind: 'delivered',
      delivered: {
        chatroomId: CHATROOM_ID,
        role: ROLE,
        taskId: TASK_ID,
        harnessSessionId: HARNESS_SESSION_ID,
      },
    });
    await pass;
    expect(delivered).not.toHaveBeenCalled();
    expect(clearDeliveryFailure).not.toHaveBeenCalled();
    expect(recordDeliveryFailure).not.toHaveBeenCalled();
    expect(deliveryState.tryAcquireDelivery(CHATROOM_ID, ROLE)).toBe(false);
  });

  test('an invalidation during failure clearing neither reports success nor releases the new generation lock', async () => {
    let resolveClear!: () => void;
    let markClearStarted!: () => void;
    const clearStarted = new Promise<void>((resolve) => {
      markClearStarted = resolve;
    });
    const delivered = vi.fn();
    const clearDeliveryFailure = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
          markClearStarted();
        })
    );
    const coordinator = new NativeTaskDeliveryCoordinator();
    const deliveryState = getRoleDeliveryState();
    const isCurrent = vi.fn(() => true);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const taskService = {
      isNativeHarness: () => true,
      explainNativeDeliveryBlock: () => null,
      isRedeliveryExhausted: () => false,
      loadAssignedTaskForAction: async () => ({ kind: 'found' as const, task: acknowledgedRow() }),
      recordDeliveryFailure: vi.fn(),
      clearDeliveryFailure,
    };
    const pass = coordinator.reconcileRoleTasks(
      baseParams({
        taskService,
        configurationService: { get: () => ({ agentHarness: 'cursor-sdk' }), state: () => 'ready' },
        isCurrent,
        onTaskDelivered: delivered,
        executors: {
          deliverTask: async () => ({
            kind: 'delivered' as const,
            delivered: {
              chatroomId: CHATROOM_ID,
              role: ROLE,
              taskId: TASK_ID,
              harnessSessionId: HARNESS_SESSION_ID,
            },
          }),
        },
      })
    );

    await clearStarted;
    isCurrent.mockReturnValue(false);
    getRoleDeliveryState().resetDeliveryState(CHATROOM_ID, ROLE);
    expect(deliveryState.tryAcquireDelivery(CHATROOM_ID, ROLE)).toBe(true);
    resolveClear();

    await expect(pass).resolves.toEqual([]);
    expect(delivered).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('operation=inject result=success')
    );
    expect(deliveryState.tryAcquireDelivery(CHATROOM_ID, ROLE)).toBe(false);
  });

  test('missing hydration skips delivery and preserves the task_hydration_missing warning', async () => {
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'missing' as const }));
    const deliverNativeTask = vi.fn(async () => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const coordinator = new NativeTaskDeliveryCoordinator();

    await coordinator.reconcileRoleTasks(
      baseParams({
        taskService: {
          deliverNativeTask,
          loadAssignedTaskForAction,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          isRedeliveryExhausted: () => false,
        },
      })
    );

    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      taskId: TASK_ID,
    });
    expect(deliverNativeTask).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('task_hydration_missing'));
  });

  test('stale hydration does not record a retryable delivery failure', async () => {
    const recordDeliveryFailure = vi.fn();
    const coordinator = new NativeTaskDeliveryCoordinator();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await coordinator.reconcileRoleTasks(
      baseParams({
        taskService: {
          recordDeliveryFailure,
          isNativeHarness: () => true,
          explainNativeDeliveryBlock: () => null,
          isRedeliveryExhausted: () => false,
        },
        executors: {
          deliverTask: async () => ({ kind: 'task-unavailable' as const, stale: true }),
        },
      })
    );

    expect(recordDeliveryFailure).not.toHaveBeenCalled();
  });
});
