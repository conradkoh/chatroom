import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  AgentStartReasonCode,
  DaemonStartReasonCode,
} from '@workspace/backend/src/domain/entities/agent.js';
import { Effect } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import { AgentWorkManager } from './agent-work-manager.js';
import {
  buildActivityLifecycleFact,
  type AgentLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import {
  TASK_WORK_EVIDENCE_FRESHNESS_MS,
  type TaskWorkEvidence,
} from '../../../domain/usecase/task-work-evidence.js';
import { TaskInboxState } from '../../../infrastructure/inbox/task-inbox-state.js';
import {
  createAgentLifecycleOutboxRegistry,
  agentLifecycleKey,
} from '../../../infrastructure/outbox/agent-lifecycle-outbox.js';
import { createStagedTaskDeliveryReader } from '../../task-service/infrastructure/adapters/staged-task-delivery-reader.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../../task-service/infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import { getRoleDeliveryState } from '../../task-service/service/native-delivery/role-delivery-state.js';
import { NativeTaskDeliveryQueue } from '../../task-service/service/native-task-delivery-queue.js';
import { createAgentTaskStateService } from '../index.js';

function createService(
  options: {
    readonly onTurnEnded?: (handler: (event: never) => Promise<unknown>) => void;
    readonly onAgentStarted?: (handler: (event: never) => Promise<unknown>) => void;
    readonly onSessionLost?: (handler: (event: never) => void) => void;
    readonly onTurnProgress?: (handler: (event: never) => void) => void;
    readonly releaseTaskAfterTurnFailure?: (
      args: Record<string, string>
    ) => Promise<{ released: boolean; status: 'pending'; updatedAt: number }>;
    readonly recordTurnFailure?: (
      args: Record<string, string>
    ) => Promise<{ attempts: number; parked: boolean }>;
    readonly isRedeliveryExhausted?: () => boolean;
    readonly clearRedeliveryTracking?: () => void;
    readonly markTurnFailureReleasePending?: ReturnType<typeof vi.fn>;
    readonly clearTurnFailureReleasePending?: ReturnType<typeof vi.fn>;
    readonly forgetStaleTask?: ReturnType<typeof vi.fn>;
    readonly loadAssignedTaskForAction?: (args: Record<string, string>) => Promise<unknown>;
    readonly initialTasks?: readonly AssignedTask[];
    readonly taskInboxState?: TaskInboxState;
    readonly getLatestHandoff?: () => Promise<{ taskIds: readonly string[] } | null>;
    readonly enqueueFact?: (fact: Record<string, unknown>) => Promise<unknown>;
    readonly getSlot?: () =>
      | {
          state: 'running' | 'idle' | 'spawning' | 'stopping';
          pid?: number;
          harness?: string;
          model?: string;
          workingDir?: string;
          harnessSessionId?: string;
          nativeTurnPhase?: string;
          stopRequested?: boolean;
          expectedStopReason?: string;
        }
      | undefined;
    readonly listAllSlots?: () => readonly {
      chatroomId: string;
      role: string;
      slot: {
        state: 'running' | 'idle' | 'spawning' | 'stopping';
        pid?: number;
        harness?: string;
        model?: string;
        workingDir?: string;
        harnessSessionId?: string;
        nativeTurnPhase?: string;
        stopRequested?: boolean;
        expectedStopReason?: string;
      };
    }[];
    readonly onPresenceChanged?: (handler: () => void) => void;
    readonly resumeTurnForSlot?: (args: unknown) => Promise<unknown>;
    readonly decideUncoveredTurnEnd?: ReturnType<typeof vi.fn>;
    readonly confirmNudgeSent?: ReturnType<typeof vi.fn>;
    readonly resetTurnTracking?: ReturnType<typeof vi.fn>;
    readonly handleAgentTurnProgress?: ReturnType<typeof vi.fn>;
    readonly getTaskWorkEvidence?: (args: Record<string, string>) => TaskWorkEvidence | undefined;
    readonly startAgent?: ReturnType<typeof vi.fn>;
    readonly probeStart?: ReturnType<typeof vi.fn>;
    readonly runSerializedForAgent?: ReturnType<typeof vi.fn>;
    readonly agentConfig?:
      | { agentHarness: string; model: string; workingDir: string }
      | (() => { agentHarness: string; model: string; workingDir: string } | undefined);
    readonly isStopRequested?: () => boolean;
    readonly acquireNativeDeliverySlot?: ReturnType<typeof vi.fn>;
    readonly recordDeliveryFailure?: ReturnType<typeof vi.fn>;
    readonly stopAgent?: ReturnType<typeof vi.fn>;
    readonly recoverInFlightTasks?: ReturnType<typeof vi.fn>;
    readonly clearRoleDeliveryState?: ReturnType<typeof vi.fn>;
    readonly reconcileTasksFromBackend?: ReturnType<typeof vi.fn>;
    readonly rehydrateRoleTasks?: ReturnType<typeof vi.fn>;
    readonly configState?: () => 'ready' | 'syncing' | 'absent';
  } = {}
): AgentWorkManager {
  const taskInboxState = options.taskInboxState ?? new TaskInboxState();
  const configState = options.configState;
  taskInboxState.upsert(options.initialTasks ?? []);
  return new AgentWorkManager({
    configurationService: {
      get: () =>
        typeof options.agentConfig === 'function' ? options.agentConfig() : options.agentConfig,
      ...(configState ? { state: () => configState() } : {}),
    } as never,
    agentMgr: {
      subscribeAgentTurnEnded: (handler: (event: never) => Promise<unknown>) => {
        options.onTurnEnded?.(handler);
        return () => undefined;
      },
      subscribeAgentStarted: (handler: (event: never) => Promise<unknown>) => {
        options.onAgentStarted?.(handler);
        return () => undefined;
      },
      subscribeAgentSessionLost: (handler: (event: never) => void) => {
        options.onSessionLost?.(handler);
        return () => undefined;
      },
      subscribeAgentTurnProgress: (handler: (event: never) => void) => {
        options.onTurnProgress?.(handler);
        return () => undefined;
      },
      subscribeAgentPresenceChanged: (handler: () => void) => {
        options.onPresenceChanged?.(handler);
        return () => undefined;
      },
      listAllSlots: options.listAllSlots ?? (() => []),
      getSlot: options.getSlot ?? (() => undefined),
      isStopRequested: options.isStopRequested ?? (() => false),
      resumeTurnForSlot: (args: unknown) =>
        Effect.promise(() => (options.resumeTurnForSlot ?? (async () => undefined))(args)),
    } as never,
    runSerializedForAgent: (options.runSerializedForAgent ??
      (async (_key: never, _options: never, operation: any) =>
        operation(
          {
            probeStart: options.probeStart ?? vi.fn(async () => ({ ok: true })),
            startAgent: options.startAgent ?? vi.fn(async () => ({ success: true })),
            stopAgent: options.stopAgent ?? vi.fn(async () => ({ success: true })),
          },
          { signal: new AbortController().signal }
        ))) as never,
    acquireNativeDeliverySlot: (options.acquireNativeDeliverySlot ??
      vi.fn().mockResolvedValue({ state: 'running' })) as never,
    sessionDeps: {} as never,
    machineId: 'machine-1',
    taskInboxState,
    agentTaskState: createAgentTaskStateService(),
    lifecycleOutbox: { enqueue: (options.enqueueFact ?? (async () => undefined)) as never },
    resetProcessScope: async () => undefined,
    taskService: {
      subscribe: () => () => undefined,
      startTaskInbox: async () => undefined,
      stopTaskInbox: () => undefined,
      listTasksForRole: () => [],
      listAllTasks: () => [],
      taskInboxState,
      isNativeHarness: () => true,
      loadAssignedTaskForAction:
        options.loadAssignedTaskForAction ??
        (async ({ taskId }: { taskId: string }) => ({
          kind: 'found' as const,
          task: { taskId },
        })),
      forgetStaleTask: options.forgetStaleTask ?? vi.fn(),
      recordDeliveryFailure: options.recordDeliveryFailure ?? vi.fn(),
      clearDeliveryFailure: vi.fn(async () => true),
      getLatestHandoff: options.getLatestHandoff ?? (async () => null),
      clearRoleHandoff: vi.fn(async () => undefined),
      recoverInFlightTasks:
        options.recoverInFlightTasks ?? (async () => ({ released: 0, skipped: 0 })),
      clearRoleDeliveryState: options.clearRoleDeliveryState ?? vi.fn(),
      reconcileTasksFromBackend: options.reconcileTasksFromBackend ?? vi.fn(async () => undefined),
      rehydrateRoleTasks: options.rehydrateRoleTasks ?? vi.fn(async () => []),
      releaseTaskAfterTurnFailure: (options.releaseTaskAfterTurnFailure ??
        (async () => ({ released: true, status: 'pending', updatedAt: Date.now() }))) as never,
      recordTurnFailure:
        options.recordTurnFailure ?? (async () => ({ attempts: 1, parked: false })),
      decideUncoveredTurnEnd:
        options.decideUncoveredTurnEnd ?? (async () => ({ action: 'nudge' as const })),
      confirmNudgeSent: options.confirmNudgeSent ?? vi.fn(),
      resetTurnTracking: options.resetTurnTracking ?? vi.fn(),
      isRedeliveryExhausted: options.isRedeliveryExhausted ?? (() => false),
      clearRedeliveryTracking: options.clearRedeliveryTracking ?? (() => undefined),
      markTurnFailureReleasePending: options.markTurnFailureReleasePending ?? vi.fn(),
      clearTurnFailureReleasePending: options.clearTurnFailureReleasePending ?? vi.fn(),
      handleAgentTurnProgress: options.handleAgentTurnProgress ?? vi.fn(async () => undefined),
      getTaskWorkEvidence: options.getTaskWorkEvidence ?? (() => undefined),
      explainNativeDeliveryBlock: () => null,
    } as never,
  });
}

function pendingTask(taskId: string, role = 'builder'): AssignedTask {
  return {
    taskId,
    chatroomId: 'room-1',
    status: 'pending',
    assignedTo: role,
    updatedAt: 1,
    createdAt: 1,
    agentConfig: { role, machineId: 'machine-1' },
  } as AssignedTask;
}

function inProgressTask(taskId: string, role = 'builder'): AssignedTask {
  return { ...pendingTask(taskId, role), status: 'in_progress' } as AssignedTask;
}

function failedTurnEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chatroomId: 'room-1',
    role: 'builder',
    pid: 42,
    harness: 'opencode-sdk',
    slot: { state: 'running', nativeTurnPhase: 'turn_in_flight' },
    eventId: 'turn-1',
    completion: {
      turnId: 'turn-1',
      status: 'failed',
      source: 'provider.transport',
      error: 'boom',
    },
    ...overrides,
  };
}

function completedTurnEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chatroomId: 'room-1',
    role: 'builder',
    pid: 42,
    harness: 'opencode-sdk',
    slot: { state: 'running', harnessSessionId: 'sess-1', nativeTurnPhase: 'turn_in_flight' },
    eventId: 'turn-1',
    completion: { turnId: 'turn-1', status: 'completed', source: 'provider.result' },
    ...overrides,
  };
}

/** Lets the out-of-band nudge timer (setTimeout 0) and its async send run to completion. */
const flushTimers = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

const runningSlot = () => ({ state: 'running' as const, pid: 42, harnessSessionId: 'sess-1' });

/**
 * Runs a fake-timer test with Math.random pinned to its neutral value (0.5), so a
 * jittered backoff delay is exactly its neutral value: the capped exponential below
 * the cap, and 54s at the 60s cap.
 */
const withFakeTimersAndNeutralJitter = async (fn: () => Promise<void> | void): Promise<void> => {
  vi.useFakeTimers();
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    await fn();
  } finally {
    random.mockRestore();
    vi.useRealTimers();
  }
};

/** Seeds the active task and ends a failed turn, arming the provider-failure release. */
const armFailedTurnRelease = async (
  options: Parameters<typeof createService>[0] = {},
  overrides?: Record<string, unknown>
): Promise<{ service: AgentWorkManager; inbox: TaskInboxState }> => {
  const inbox = options.taskInboxState ?? new TaskInboxState();
  inbox.upsert([inProgressTask('task-1')]);
  const service = createService({ ...options, taskInboxState: inbox });
  service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
  await service.handleAgentTurnEnded(failedTurnEvent(overrides) as never);
  return { service, inbox };
};

/** A service whose uncovered-turn ladder always takes the restart step. */
const createRestartService = (
  options: Parameters<typeof createService>[0] = {}
): AgentWorkManager => {
  // The respawn stop removes the running slot, as the real manager does; the
  // retry pre-check therefore sees no running agent unless a test overrides it.
  let slot: ReturnType<typeof runningSlot> | undefined = runningSlot();
  return createService({
    getSlot: () => slot,
    stopAgent: vi.fn(async () => {
      slot = undefined;
      return { success: true };
    }),
    decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
    initialTasks: [pendingTask('task-1')],
    ...options,
  });
};

/**
 * Ends an uncovered turn so the out-of-band restart runs and its first start
 * attempt fails, leaving the respawn retry ladder armed.
 */
const armRespawnStartRetries = async (
  service: AgentWorkManager,
  event: Record<string, unknown> = completedTurnEvent()
): Promise<void> => {
  service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
  await service.handleAgentTurnEnded(event as never);
  // The restart is scheduled out of band; flush its timer and promise chain.
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
};

describe('AgentWorkManager', () => {
  test('releases a completed turn while a previous lifecycle send is blocked', async () => {
    const machineId = `test-turn-outbox-${Date.now()}-${Math.random()}`;
    const send = vi.fn(() => new Promise<{ success: true }>(() => {}));
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    const enqueue = (fact: AgentLifecycleFact) =>
      registry.enqueue(agentLifecycleKey(machineId, fact), fact);
    await enqueue(
      buildActivityLifecycleFact({ chatroomId: 'room-1', role: 'builder', action: 'heartbeat' })
    );
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    const service = createService({
      enqueueFact: (fact) => enqueue(fact as AgentLifecycleFact),
      getLatestHandoff: async () => ({ taskIds: ['task-1'] }),
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
    const disposition = await service.handleAgentTurnEnded(
      failedTurnEvent({
        completion: { turnId: 'turn-1', status: 'completed', source: 'provider.result' },
      }) as never
    );
    expect(disposition).toEqual({ kind: 'release-slot' });
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
    await registry.stopAll();
  });

  test('releases a completed turn even if its projection cannot be persisted', async () => {
    const service = createService({
      enqueueFact: async () => {
        throw new Error('disk full');
      },
    });
    const disposition = await service.handleAgentTurnEnded(
      failedTurnEvent({
        completion: { turnId: 'turn-1', status: 'completed', source: 'provider.result' },
      }) as never
    );
    expect(disposition).toEqual({ kind: 'release-slot' });
    service.dispose();
  });
  test('an uncovered completed turn never releases the task and keeps its active state until the nudge', async () => {
    const releaseTaskAfterTurnFailure = vi.fn();
    const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      releaseTaskAfterTurnFailure,
      decideUncoveredTurnEnd,
      resumeTurnForSlot,
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    const disposition = await service.handleAgentTurnEnded(completedTurnEvent() as never);

    expect(disposition).toEqual({ kind: 'release-slot' });
    expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
    expect(decideUncoveredTurnEnd).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task-1', sessionKey: '42:sess-1' })
    );
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toEqual(
      expect.objectContaining({ taskId: 'task-1' })
    );
    // The nudge is scheduled out of band, never sent during the handler.
    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    service.dispose();
  });

  test('sends one nudge naming the task, and commits it only after the send resolves', async () => {
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const confirmNudgeSent = vi.fn();
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      resumeTurnForSlot,
      confirmNudgeSent,
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await vi.waitFor(() => expect(resumeTurnForSlot).toHaveBeenCalledTimes(1));
    await flushTimers();

    expect(resumeTurnForSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'builder',
        prompt: expect.stringContaining('task-1'),
      })
    );
    expect(confirmNudgeSent).toHaveBeenCalledTimes(1);
    expect(confirmNudgeSent).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      sessionKey: '42:sess-1',
    });
    service.dispose();
  });

  test('holds the role delivery mutex during the nudge send and releases it after success', async () => {
    const heldDuringSend: boolean[] = [];
    const resumeTurnForSlot = vi.fn(async () => {
      heldDuringSend.push(getRoleDeliveryState().isDeliveryInFlight('room-1', 'builder'));
    });
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      resumeTurnForSlot,
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await vi.waitFor(() => expect(resumeTurnForSlot).toHaveBeenCalledTimes(1));
    await flushTimers();

    expect(heldDuringSend).toEqual([true]);
    expect(getRoleDeliveryState().isDeliveryInFlight('room-1', 'builder')).toBe(false);
    service.dispose();
  });

  test('a failed nudge releases the mutex and logs the ladder failure with the action context', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const decideUncoveredTurnEnd = vi
        .fn()
        .mockResolvedValueOnce({ action: 'nudge' as const })
        .mockRejectedValueOnce(new Error('decision backend down'));
      const service = createService({
        initialTasks: [pendingTask('task-1')],
        getSlot: runningSlot,
        decideUncoveredTurnEnd,
        resumeTurnForSlot: vi.fn(async () => {
          throw new Error('send failed');
        }),
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.waitFor(() =>
        expect(errorLog.mock.calls.join('\n')).toContain('uncovered-action-error')
      );

      const logged = errorLog.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('action=nudge chatroom=room-1 role=builder task=task-1');
      expect(logged).toContain('send failed');
      expect(logged).toContain('decision backend down');
      expect(getRoleDeliveryState().isDeliveryInFlight('room-1', 'builder')).toBe(false);
      service.dispose();
    } finally {
      errorLog.mockRestore();
    }
  });

  test('a nudge commits nothing when the delivery mutex is busy', async () => {
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const confirmNudgeSent = vi.fn();
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      resumeTurnForSlot,
      confirmNudgeSent,
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
    const deliveryState = getRoleDeliveryState();
    expect(deliveryState.tryAcquireDelivery('room-1', 'builder')).toBe(true);
    try {
      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await flushTimers();
    } finally {
      deliveryState.releaseDelivery('room-1', 'builder');
    }

    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    expect(confirmNudgeSent).not.toHaveBeenCalled();
    service.dispose();
  });

  test('a nudge commits nothing when the harness session changed before the send', async () => {
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const confirmNudgeSent = vi.fn();
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      resumeTurnForSlot,
      confirmNudgeSent,
      getSlot: () => ({ state: 'running', pid: 43, harnessSessionId: 'sess-1' }),
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await flushTimers();

    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    expect(confirmNudgeSent).not.toHaveBeenCalled();
    service.dispose();
  });

  test('a nudge commits nothing when the slot is not idle before the send', async () => {
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const confirmNudgeSent = vi.fn();
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      resumeTurnForSlot,
      confirmNudgeSent,
      getSlot: () => ({
        state: 'running',
        pid: 42,
        harnessSessionId: 'sess-1',
        nativeTurnPhase: 'turn_in_flight',
      }),
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await flushTimers();

    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    expect(confirmNudgeSent).not.toHaveBeenCalled();
    service.dispose();
  });

  test('a throwing nudge escalates with nudgeUnavailable and parks the task', async () => {
    const decideUncoveredTurnEnd = vi.fn(async (args: { nudgeUnavailable?: boolean }) =>
      args.nudgeUnavailable ? { action: 'park' as const } : { action: 'nudge' as const }
    );
    const confirmNudgeSent = vi.fn();
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      resumeTurnForSlot: vi.fn(async () => {
        throw new Error('send failed');
      }),
      decideUncoveredTurnEnd,
      confirmNudgeSent,
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await vi.waitFor(() => expect(decideUncoveredTurnEnd).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined()
    );

    expect(decideUncoveredTurnEnd).toHaveBeenLastCalledWith(
      expect.objectContaining({ nudgeUnavailable: true, sessionKey: '42:sess-1' })
    );
    expect(confirmNudgeSent).not.toHaveBeenCalled();
    service.dispose();
  });

  test('a park decision clears the active task, schedules delivery, and sends no nudge', async () => {
    const releaseTaskAfterTurnFailure = vi.fn();
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      releaseTaskAfterTurnFailure,
      resumeTurnForSlot,
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'park' as const })),
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
    const scheduleRoleDelivery = vi.spyOn(service as never, 'scheduleRoleDelivery');

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await flushTimers();

    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    expect(scheduleRoleDelivery).toHaveBeenCalledWith('room-1', 'builder');
    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
    service.dispose();
  });

  const restartConfig = { agentHarness: 'opencode-sdk', model: 'model-1', workingDir: '/work' };

  test('a restart-session decision stops, recovers, and starts in the order prepare, stop, recover, start', async () => {
    const calls: string[] = [];
    const runSerializedForAgent = vi.fn(async (_key: unknown, _opts: unknown, operation: any) =>
      operation(
        {
          probeStart: async () => {
            calls.push('admit');
            return { ok: true };
          },
          stopAgent: async (input: { reason: string; pid: number }) => {
            calls.push(`stop:${input.reason}:${input.pid}`);
            return { success: true };
          },
          startAgent: async (input: { reason: string; wantResume: boolean }) => {
            calls.push(`start:${input.reason}:${input.wantResume}`);
            return { success: true };
          },
        },
        { signal: new AbortController().signal }
      )
    );
    const service = createService({
      runSerializedForAgent,
      agentConfig: restartConfig,
      getSlot: runningSlot,
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
      initialTasks: [pendingTask('task-1')],
    });
    vi.spyOn(service, 'prepareRoleRecovery').mockImplementation(async () => {
      calls.push('prepare');
    });
    vi.spyOn(service, 'recoverStoppedRole').mockImplementation(async (args) => {
      calls.push(`recover:${args.mode}`);
      return { released: 1 };
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await vi.waitFor(() => expect(calls).toHaveLength(5));
    await flushTimers();

    expect(calls).toEqual([
      'admit',
      'prepare',
      'stop:daemon.respawn:42',
      'recover:automatic',
      'start:daemon.respawn:false',
    ]);
    expect(runSerializedForAgent).toHaveBeenCalledTimes(1);
    expect(runSerializedForAgent).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: 'room-1', role: 'builder' }),
      { timeoutMs: 120_000 },
      expect.any(Function)
    );
    service.dispose();
  });

  test('a refused respawn admission leaves the live agent running and uses the retry failure path', async () => {
    const stopAgent = vi.fn(async () => ({ success: true }));
    const startAgent = vi.fn(async () => ({ success: true }));
    const probeStart = vi.fn(async () => ({
      ok: false as const,
      result: { success: false, error: 'stopped' },
    }));
    const runSerializedForAgent = vi.fn(async (_key: unknown, _opts: unknown, operation: any) =>
      operation({ probeStart, stopAgent, startAgent }, { signal: new AbortController().signal })
    );
    const service = createService({
      runSerializedForAgent,
      agentConfig: restartConfig,
      getSlot: runningSlot,
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
      initialTasks: [pendingTask('task-1')],
    });
    const prepare = vi.spyOn(service, 'prepareRoleRecovery');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.waitFor(() =>
        expect(error).toHaveBeenCalledWith(expect.stringContaining('attempt=1 error=stopped'))
      );
      expect(probeStart).toHaveBeenCalledOnce();
      expect(probeStart).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'daemon.respawn' }),
        expect.anything()
      );
      expect(prepare).not.toHaveBeenCalled();
      expect(stopAgent).not.toHaveBeenCalled();
      expect(startAgent).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      service.dispose();
    }
  });

  test('a restart-session decision clears active state through prepare and sends no nudge', async () => {
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const service = createService({
      agentConfig: restartConfig,
      getSlot: runningSlot,
      resumeTurnForSlot,
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
      initialTasks: [pendingTask('task-1')],
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await vi.waitFor(() =>
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined()
    );
    await flushTimers();

    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    service.dispose();
  });

  test('a restart does nothing when the slot changed before the serialized section ran', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const stopAgent = vi.fn(async () => ({ success: true }));
      const startAgent = vi.fn(async () => ({ success: true }));
      const recoverInFlightTasks = vi.fn(async () => ({ released: 0, skipped: 0 }));
      const service = createService({
        agentConfig: restartConfig,
        getSlot: () => ({ state: 'running', pid: 43, harnessSessionId: 'sess-1' }),
        stopAgent,
        startAgent,
        recoverInFlightTasks,
        decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
        initialTasks: [pendingTask('task-1')],
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(stopAgent).not.toHaveBeenCalled();
      expect(startAgent).not.toHaveBeenCalled();
      expect(recoverInFlightTasks).not.toHaveBeenCalled();
      service.dispose();
    });
  });

  test('a restart does nothing when a stop was requested before the serialized section ran', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const stopAgent = vi.fn(async () => ({ success: true }));
      const startAgent = vi.fn(async () => ({ success: true }));
      const recoverInFlightTasks = vi.fn(async () => ({ released: 0, skipped: 0 }));
      const service = createService({
        agentConfig: restartConfig,
        getSlot: runningSlot,
        isStopRequested: () => true,
        stopAgent,
        startAgent,
        recoverInFlightTasks,
        decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
        initialTasks: [pendingTask('task-1')],
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(stopAgent).not.toHaveBeenCalled();
      expect(startAgent).not.toHaveBeenCalled();
      expect(recoverInFlightTasks).not.toHaveBeenCalled();
      service.dispose();
    });
  });

  test('a rejected start is logged, never re-runs the ladder, and does not throw', async () => {
    const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'restart-session' as const }));
    const service = createService({
      agentConfig: restartConfig,
      getSlot: runningSlot,
      startAgent: vi.fn(async () => ({ success: false, error: 'rate_limited' })),
      decideUncoveredTurnEnd,
      initialTasks: [pendingTask('task-1')],
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await expect(service.handleAgentTurnEnded(completedTurnEvent() as never)).resolves.toEqual({
      kind: 'release-slot',
    });
    await flushTimers();

    expect(decideUncoveredTurnEnd).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  test('a stop failure inside the restart keeps the recovery gate and schedules a retry without throwing', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'restart-session' as const }));
      const recoverInFlightTasks = vi.fn(async () => ({ released: 0, skipped: 0 }));
      const service = createService({
        agentConfig: restartConfig,
        getSlot: runningSlot,
        stopAgent: vi.fn(async () => {
          throw new Error('stop failed');
        }),
        decideUncoveredTurnEnd,
        recoverInFlightTasks,
        initialTasks: [pendingTask('task-1')],
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await expect(service.handleAgentTurnEnded(completedTurnEvent() as never)).resolves.toEqual({
        kind: 'release-slot',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(recoverInFlightTasks).not.toHaveBeenCalled();

      // The failed stop leaves the recovery gate prepared; its retry runs
      // recovery again after the one-second first backoff step.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(recoverInFlightTasks).toHaveBeenCalledTimes(1);

      expect(decideUncoveredTurnEnd).toHaveBeenCalledTimes(1);
      service.dispose();
    });
  });

  test('a park decision sends no nudge and no restart', async () => {
    const stopAgent = vi.fn(async () => ({ success: true }));
    const runSerializedForAgent = vi.fn();
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const service = createService({
      agentConfig: restartConfig,
      getSlot: runningSlot,
      stopAgent,
      runSerializedForAgent,
      resumeTurnForSlot,
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'park' as const })),
      initialTasks: [pendingTask('task-1')],
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleAgentTurnEnded(completedTurnEvent() as never);
    await flushTimers();

    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    expect(stopAgent).not.toHaveBeenCalled();
    expect(runSerializedForAgent).not.toHaveBeenCalled();
    service.dispose();
  });

  test('recovery retries cap their interval at thirty seconds', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const startedAt = Date.now();
      const recoveryTimes: number[] = [];
      const recoverInFlightTasks = vi.fn(async () => {
        recoveryTimes.push(Date.now() - startedAt);
        throw new Error('status read failed');
      });
      let onSessionLost: ((event: never) => void) | undefined;
      const service = createService({
        recoverInFlightTasks,
        agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
        getSlot: () => ({ state: 'running', pid: 41 }),
        onSessionLost: (handler) => {
          onSessionLost = handler;
        },
      });

      // The session-lost entry point runs the first automatic pass, which fails
      // and arms the retry ladder.
      onSessionLost?.({ chatroomId: 'room-1', role: 'builder', pid: 41 } as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(recoveryTimes).toEqual([0]);

      // 1s, 2s, 4s, 8s, 16s, then the 30-second cap for every later retry.
      for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
        await vi.advanceTimersByTimeAsync(delay);
      }

      expect(recoveryTimes).toEqual([0, 1_000, 3_000, 7_000, 15_000, 31_000, 61_000, 91_000]);
      for (let index = 1; index < recoveryTimes.length; index += 1) {
        expect(recoveryTimes[index] - recoveryTimes[index - 1]).toBeLessThanOrEqual(30_000);
      }
      service.dispose();
    });
  });

  test('native harness respawn retries double to the ten-minute cap and never give up', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const startedAt = Date.now();
      const startTimes: number[] = [];
      const startAgent = vi.fn(async () => {
        startTimes.push(Date.now() - startedAt);
        return { success: false, error: 'rate_limited' };
      });
      const service = createRestartService({
        startAgent,
        agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
      });

      await armRespawnStartRetries(service);
      expect(startAgent).toHaveBeenCalledTimes(1);

      const delays = [
        1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 512_000, 600_000,
        600_000,
      ];
      for (const delay of delays) {
        await vi.advanceTimersByTimeAsync(delay);
      }

      expect(startTimes).toEqual([
        0, 1_000, 3_000, 7_000, 15_000, 31_000, 63_000, 127_000, 255_000, 511_000, 1_023_000,
        1_623_000, 2_223_000,
      ]);
      service.dispose();
    });
  });

  test('native respawn retries stop once a retry starts the agent', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const startAgent = vi
        .fn()
        .mockResolvedValueOnce({ success: false, error: 'rate_limited' })
        .mockResolvedValue({ success: true });
      const service = createRestartService({
        startAgent,
        agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
      });

      await armRespawnStartRetries(service);
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(startAgent).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
      service.dispose();
    });
  });

  test('native respawn retries stop on stop_requested', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let stopRequested = false;
      const startAgent = vi.fn(async () => {
        stopRequested = true;
        return { success: false, error: 'rate_limited' };
      });
      const service = createRestartService({
        startAgent,
        isStopRequested: () => stopRequested,
        agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
      });

      await armRespawnStartRetries(service);
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(vi.getTimerCount()).toBe(0);
      service.dispose();
    });
  });

  test('native respawn retries stop when the agent is already running', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let slot: { state: 'running'; pid: number; harnessSessionId?: string } | undefined =
        runningSlot();
      const startAgent = vi.fn(async () => {
        slot = { state: 'running', pid: 7 };
        return { success: false, error: 'rate_limited' };
      });
      const service = createRestartService({
        startAgent,
        getSlot: () => slot,
        agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
      });

      await armRespawnStartRetries(service);
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(vi.getTimerCount()).toBe(0);
      service.dispose();
    });
  });

  test('a newer restart supersedes pending respawn retries', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        let slot: ReturnType<typeof runningSlot> | undefined = runningSlot();
        const service = createRestartService({
          getSlot: () => slot,
          stopAgent: vi.fn(async () => {
            slot = undefined;
            return { success: true };
          }),
          startAgent: vi.fn(async () => ({ success: false, error: 'rate_limited' })),
          agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
        });

        await armRespawnStartRetries(service);
        // A fresh agent appears before the next turn ends, so the new restart
        // supersedes the pending retry intent.
        slot = runningSlot();
        await armRespawnStartRetries(service);
        expect(log.mock.calls.join('\n')).toContain('reason=superseded_by_new_restart');
        // The replacement intent still has one timer; dispose clears it.
        expect(vi.getTimerCount()).toBe(1);

        service.dispose();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        log.mockRestore();
      }
    });
  });

  test('dispose cancels pending respawn retries', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const startAgent = vi.fn(async () => ({ success: false, error: 'rate_limited' }));
      const service = createRestartService({
        startAgent,
        agentConfig: { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' },
      });

      await armRespawnStartRetries(service);

      service.dispose();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(startAgent).toHaveBeenCalledTimes(1);
    });
  });

  test('respawn retries cancel on config removal before the next start', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const startAgent = vi.fn(async () => ({ success: false, error: 'rate_limited' }));
        let config: { agentHarness: string; model: string; workingDir: string } | undefined = {
          agentHarness: 'cursor-sdk',
          model: 'test-model',
          workingDir: '/test',
        };
        const service = createRestartService({
          startAgent,
          agentConfig: () => config,
        });

        await armRespawnStartRetries(service);
        expect(startAgent).toHaveBeenCalledTimes(1);
        config = undefined;

        await vi.advanceTimersByTimeAsync(1_000);

        expect(startAgent).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(log.mock.calls.join('\n')).toContain(
          'chatroom=room-1 role=builder attempts=1 reason=config_removed'
        );
        service.dispose();
      } finally {
        log.mockRestore();
      }
    });
  });

  test('respawn retries wait while the config registry is syncing', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const startAgent = vi.fn(async () => ({ success: false, error: 'rate_limited' }));
        let config: { agentHarness: string; model: string; workingDir: string } | undefined = {
          agentHarness: 'cursor-sdk',
          model: 'test-model',
          workingDir: '/test',
        };
        let state: 'ready' | 'syncing' | 'absent' = 'ready';
        const service = createRestartService({
          startAgent,
          agentConfig: () => config,
          configState: () => state,
        });

        await armRespawnStartRetries(service);
        expect(startAgent).toHaveBeenCalledTimes(1);

        config = undefined;
        state = 'syncing';
        await vi.advanceTimersByTimeAsync(1_000);

        const logs = log.mock.calls.join('\n');
        expect(logs).toContain('uncovered-restart-config-syncing');
        expect(logs).not.toContain('reason=config_removed');
        expect(startAgent).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(1);

        // Once the registry is ready the same retry proceeds.
        config = { agentHarness: 'cursor-sdk', model: 'test-model', workingDir: '/test' };
        state = 'ready';
        await vi.advanceTimersByTimeAsync(1_000);

        expect(startAgent).toHaveBeenCalledTimes(2);
        service.dispose();
      } finally {
        log.mockRestore();
      }
    });
  });

  test('respawn retries rebuild the start input from a changed config', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const startModels: string[] = [];
      const startAgent = vi.fn(async (input: { model: string }) => {
        startModels.push(input.model);
        return { success: false, error: 'rate_limited' };
      });
      let config = { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/test' };
      const service = createRestartService({
        startAgent,
        agentConfig: () => config,
      });

      await armRespawnStartRetries(service);
      expect(startModels).toEqual(['model-1']);

      config = { ...config, model: 'model-2' };
      await vi.advanceTimersByTimeAsync(1_000);

      expect(startModels).toEqual(['model-1', 'model-2']);
      service.dispose();
    });
  });

  /**
   * A restart service whose serialized sections run normally except for the
   * calls listed in `failCalls` (1-based), which reject before the start.
   */
  const createSerializedFailureService = (args: {
    config: () => { agentHarness: string; model: string; workingDir: string };
    startAgent: ReturnType<typeof vi.fn>;
    failCalls: readonly number[];
  }): AgentWorkManager => {
    let slot: ReturnType<typeof runningSlot> | undefined = runningSlot();
    let serializedCalls = 0;
    return createService({
      getSlot: () => slot,
      agentConfig: args.config,
      runSerializedForAgent: (async (
        _key: unknown,
        _options: unknown,
        operation: (ops: unknown, context: { signal: AbortSignal }) => unknown
      ) => {
        serializedCalls += 1;
        if (args.failCalls.includes(serializedCalls)) throw new Error('serialized failure');
        return operation(
          {
            probeStart: vi.fn(async () => ({ ok: true })),
            startAgent: args.startAgent,
            stopAgent: vi.fn(async () => {
              slot = undefined;
              return { success: true };
            }),
          },
          { signal: new AbortController().signal }
        );
      }) as never,
      startAgent: args.startAgent,
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'restart-session' as const })),
      initialTasks: [pendingTask('task-1')],
    });
  };

  test('an unexpected retry error re-arms the next respawn attempt', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const startedAt = Date.now();
        const startTimes: number[] = [];
        const startAgent = vi.fn(async () => {
          startTimes.push(Date.now() - startedAt);
          return { success: false, error: 'rate_limited' };
        });
        const config = {
          agentHarness: 'cursor-sdk',
          model: 'test-model',
          workingDir: '/test',
        };
        const service = createSerializedFailureService({
          config: () => config,
          startAgent,
          failCalls: [2],
        });

        await armRespawnStartRetries(service);
        expect(startTimes).toEqual([0]);

        // The first retry's serialized section throws before it can start.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(errorLog.mock.calls.join('\n')).toContain('uncovered-restart-error-retry');
        expect(vi.getTimerCount()).toBe(1);

        // The re-armed retry still runs, one backoff step later.
        await vi.advanceTimersByTimeAsync(2_000);
        expect(startTimes).toEqual([0, 3_000]);
        service.dispose();
      } finally {
        errorLog.mockRestore();
      }
    });
  });

  test('unexpected retry errors keep re-arming for an SDK harness', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const startAgent = vi.fn(async () => ({ success: false, error: 'rate_limited' }));
        const config = {
          agentHarness: 'cursor-sdk',
          model: 'test-model',
          workingDir: '/test',
        };
        const service = createSerializedFailureService({
          config: () => config,
          startAgent,
          failCalls: [2, 3, 4, 5, 6],
        });

        await armRespawnStartRetries(service);
        for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
          await vi.advanceTimersByTimeAsync(delay);
        }

        expect(startAgent).toHaveBeenCalledTimes(1);
        expect(errorLog.mock.calls.join('\n').match(/uncovered-restart-error-retry/g)).toHaveLength(
          5
        );
        expect(vi.getTimerCount()).toBe(1);
        service.dispose();
      } finally {
        errorLog.mockRestore();
      }
    });
  });

  test('automatic recovery rejection still lets a waiting explicit recovery run', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let rejectAutomatic!: (error: Error) => void;
      const automaticRun = new Promise<{ released: number; skipped: number }>(
        (_resolve, reject) => {
          rejectAutomatic = reject;
        }
      );
      const recoverInFlightTasks = vi
        .fn()
        .mockImplementationOnce(() => automaticRun)
        .mockResolvedValueOnce({ released: 1, skipped: 0 });
      const { service } = await armFailedTurnRelease({ recoverInFlightTasks });
      await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

      const automatic = service.recoverStoppedRole({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'automatic',
      });
      await Promise.resolve();
      const explicit = service.recoverStoppedRole({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'explicit',
      });

      rejectAutomatic(new Error('backend unavailable'));
      await expect(automatic).rejects.toThrow('backend unavailable');
      await expect(explicit).resolves.toEqual({ released: 1 });

      expect(recoverInFlightTasks).toHaveBeenCalledTimes(2);
      expect(recoverInFlightTasks.mock.calls[1][0]).toEqual({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'explicit',
      });
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(60_000);
      service.dispose();
    });
  });

  test('a failed turn records a failure, never consults the ladder, and defers the release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const recordTurnFailure = vi.fn(async () => ({ attempts: 1, parked: false }));
      const decideUncoveredTurnEnd = vi.fn();
      const { service } = await armFailedTurnRelease({
        recordTurnFailure,
        releaseTaskAfterTurnFailure,
        decideUncoveredTurnEnd,
      });

      expect(recordTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      // The turn-ended handler no longer releases inline.
      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(4_999);
      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('the second failure waits the second backoff delay, not the first', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const recordTurnFailure = vi
        .fn()
        .mockResolvedValueOnce({ attempts: 1, parked: false })
        .mockResolvedValueOnce({ attempts: 2, parked: false });
      const { service } = await armFailedTurnRelease({
        recordTurnFailure,
        releaseTaskAfterTurnFailure,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);

      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
      await service.handleAgentTurnEnded(
        failedTurnEvent({
          eventId: 'turn-2',
          completion: {
            turnId: 'turn-2',
            status: 'failed',
            source: 'provider.transport',
            error: 'boom',
          },
        }) as never
      );

      await vi.advanceTimersByTimeAsync(9_999);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(2);
      service.dispose();
    });
  });

  test('retries without a cap: twelve failures each arm a release and no delay exceeds 60s', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const startedAt = Date.now();
      const releaseTimes: number[] = [];
      const releaseTaskAfterTurnFailure = vi.fn(async () => {
        releaseTimes.push(Date.now() - startedAt);
        return { released: true, status: 'pending' as const, updatedAt: Date.now() };
      });
      let attempts = 0;
      const inbox = new TaskInboxState();
      inbox.upsert([inProgressTask('task-1')]);
      const service = createService({
        releaseTaskAfterTurnFailure,
        recordTurnFailure: async () => ({ attempts: ++attempts, parked: false }),
        taskInboxState: inbox,
      });
      // Neutral jitter (0.5). Attempts 5+ are capped at 60s and jitter downward, so they sit at 54s.
      const delayAfter = [
        5_000, 10_000, 20_000, 40_000, 54_000, 54_000, 54_000, 54_000, 54_000, 54_000, 54_000,
        54_000,
      ];

      for (let attempt = 1; attempt <= 12; attempt += 1) {
        service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
        await service.handleAgentTurnEnded(failedTurnEvent() as never);
        await vi.advanceTimersByTimeAsync(delayAfter[attempt - 1]!);
      }

      expect(releaseTimes).toEqual([
        5_000, 15_000, 35_000, 75_000, 129_000, 183_000, 237_000, 291_000, 345_000, 399_000,
        453_000, 507_000,
      ]);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(12);
      expect(attempts).toBe(12);
      service.dispose();
    });
  });

  test('a release that keeps failing never parks and keeps exactly one timer armed', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => {
        throw new Error('backend unavailable');
      });
      const recordTurnFailure = vi
        .fn()
        .mockResolvedValueOnce({ attempts: 1, parked: false })
        .mockRejectedValue(new Error('accounting failed'));
      const { service } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        recordTurnFailure,
      });

      // First backoff elapses, then ten more 5s retries: every attempt leaves
      // exactly one timer armed and never parks.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(vi.getTimerCount()).toBe(1);
      for (let step = 0; step < 10; step += 1) {
        await vi.advanceTimersByTimeAsync(5_000);
        expect(vi.getTimerCount()).toBe(1);
      }

      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(11);
      service.dispose();
    });
  });

  test('cancels a waiting release when the task leaves the feed', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const clearTurnFailureReleasePending = vi.fn();
      const { service, inbox } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        clearTurnFailureReleasePending,
      });
      inbox.remove('room-1', 'builder', 'task-1');

      await service.handleTaskServiceNotification({
        kind: 'feed-changed',
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [],
      });
      await vi.advanceTimersByTimeAsync(60_000);

      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('cancels a waiting release when the feed marks the task pending', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const clearTurnFailureReleasePending = vi.fn();
      const { service, inbox } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        clearTurnFailureReleasePending,
      });
      inbox.markStatus('room-1', 'builder', 'task-1', 'pending', 2_000);
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      await service.handleTaskServiceNotification({
        kind: 'feed-changed',
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [pendingTask('task-1')],
      });
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('a new task assigned to the role does not cancel the superseded task release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const markTurnFailureReleasePending = vi.fn();
      const clearTurnFailureReleasePending = vi.fn();
      const { service, inbox } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        markTurnFailureReleasePending,
        clearTurnFailureReleasePending,
      });
      inbox.upsert([pendingTask('task-2')]);

      await service.handleTaskServiceNotification({
        kind: 'feed-changed',
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [pendingTask('task-2')],
      });

      // task-1 is superseded but still in flight, so its release must still fire.
      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('does not release when the task is the role active task when the timer fires', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const releaseTaskAfterTurnFailure = vi.fn(async () => ({
          released: true,
          status: 'pending' as const,
          updatedAt: 1700000000000,
        }));
        const { service } = await armFailedTurnRelease({ releaseTaskAfterTurnFailure });

        // A new turn has started on the same task before the release fires.
        service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
        await vi.advanceTimersByTimeAsync(5_000);

        expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
        expect(log.mock.calls.join('\n')).toContain('reason=task_active');
        service.dispose();
      } finally {
        log.mockRestore();
      }
    });
  });

  test('explicit recovery cancels a waiting backoff release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const clearTurnFailureReleasePending = vi.fn();
      const { service } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        clearTurnFailureReleasePending,
      });

      await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });
      await service.recoverStoppedRole({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'explicit',
      });
      await vi.advanceTimersByTimeAsync(60_000);

      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('explicit recovery waits for an in-flight automatic run and releases its waiting task', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let resolveAutomatic!: (value: { released: number; skipped: number }) => void;
      const automaticRun = new Promise<{ released: number; skipped: number }>((resolve) => {
        resolveAutomatic = resolve;
      });
      const recoverInFlightTasks = vi
        .fn()
        .mockImplementationOnce(() => automaticRun)
        .mockResolvedValueOnce({ released: 1, skipped: 0 });
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const clearTurnFailureReleasePending = vi.fn();
      const { service } = await armFailedTurnRelease({
        recoverInFlightTasks,
        releaseTaskAfterTurnFailure,
        clearTurnFailureReleasePending,
      });
      await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

      const automatic = service.recoverStoppedRole({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'automatic',
      });
      await Promise.resolve();
      const explicit = service.recoverStoppedRole({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'explicit',
      });

      resolveAutomatic({ released: 0, skipped: 1 });
      await automatic;
      await explicit;

      expect(recoverInFlightTasks).toHaveBeenCalledTimes(2);
      expect(recoverInFlightTasks.mock.calls[1][0]).toEqual({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'explicit',
      });
      // The successful explicit pass is what cancels the waiting release.
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      service.dispose();
    });
  });

  test('a rejected explicit recovery keeps the waiting release armed', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const recoverInFlightTasks = vi.fn(async () => {
        throw new Error('backend unavailable');
      });
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const { service } = await armFailedTurnRelease({
        recoverInFlightTasks,
        releaseTaskAfterTurnFailure,
      });
      await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

      await expect(
        service.recoverStoppedRole({
          chatroomId: 'room-1',
          role: 'builder',
          mode: 'explicit',
        })
      ).rejects.toThrow('backend unavailable');
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('a stop during recovery suppresses the late reconcile callback', async () => {
    let stopRequested = false;
    const recoverInFlightTasks = vi.fn(async () => {
      // A verified stop lands while recovery is in flight.
      stopRequested = true;
      return { released: 0, skipped: 0 };
    });
    const service = createService({
      isStopRequested: () => stopRequested,
      recoverInFlightTasks,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
    await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

    await service.recoverStoppedRole({
      chatroomId: 'room-1',
      role: 'builder',
      mode: 'automatic',
    });
    await Promise.resolve();

    expect(recoverInFlightTasks).toHaveBeenCalledTimes(1);
    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('a delivery reset during recovery suppresses the late reconcile callback', async () => {
    let resolveRecovery!: (value: { released: number; skipped: number }) => void;
    const recovery = new Promise<{ released: number; skipped: number }>((resolve) => {
      resolveRecovery = resolve;
    });
    const recoverInFlightTasks = vi.fn(() => recovery);
    const service = createService({ recoverInFlightTasks });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
    await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

    const running = service.recoverStoppedRole({
      chatroomId: 'room-1',
      role: 'builder',
      mode: 'automatic',
    });
    await vi.waitFor(() => expect(recoverInFlightTasks).toHaveBeenCalledTimes(1));
    // A delivery reset lands while recovery is in flight.
    getRoleDeliveryState().resetDeliveryState('room-1', 'builder');
    resolveRecovery({ released: 0, skipped: 0 });
    await running;
    await Promise.resolve();

    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('an explicit recovery without a gate does not cancel the waiting release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const clearTurnFailureReleasePending = vi.fn();
      const { service } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        clearTurnFailureReleasePending,
      });

      await expect(
        service.recoverStoppedRole({
          chatroomId: 'room-1',
          role: 'builder',
          mode: 'explicit',
        })
      ).rejects.toThrow('role recovery gate not prepared');
      expect(clearTurnFailureReleasePending).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('cancels a waiting release on a user start and on a user restart', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      for (const reason of [AgentStartReasonCode.USER_START, AgentStartReasonCode.USER_RESTART]) {
        let startedHandler: ((event: never) => Promise<void>) | undefined;
        const releaseTaskAfterTurnFailure = vi.fn(async () => ({
          released: true,
          status: 'pending' as const,
          updatedAt: 1700000000000,
        }));
        const inbox = new TaskInboxState();
        inbox.upsert([inProgressTask('task-1')]);
        const clearTurnFailureReleasePending = vi.fn();
        const service = createService({
          releaseTaskAfterTurnFailure,
          clearTurnFailureReleasePending,
          taskInboxState: inbox,
          onAgentStarted: (handler) => {
            startedHandler = handler as never;
          },
        });
        service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
        await service.handleAgentTurnEnded(failedTurnEvent() as never);

        await startedHandler?.({
          chatroomId: 'room-1',
          role: 'builder',
          reason,
        } as never);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
        expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
        });
        service.dispose();
      }
    });
  });

  test('cancels a waiting release on dispose', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const { service } = await armFailedTurnRelease({ releaseTaskAfterTurnFailure });
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      service.dispose();
      // Dispose clears the timer itself, not just the disposed guard.
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
    });
  });

  test('marks the backoff release for auto-recovery and clears the marker when it fires', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const markTurnFailureReleasePending = vi.fn();
      const clearTurnFailureReleasePending = vi.fn();
      const { service } = await armFailedTurnRelease({
        markTurnFailureReleasePending,
        clearTurnFailureReleasePending,
      });

      expect(markTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(clearTurnFailureReleasePending).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('a failed deferred release retries with the next backoff delay', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi
        .fn()
        .mockRejectedValueOnce(new Error('backend unavailable'))
        .mockResolvedValue({ released: true, status: 'pending', updatedAt: 1700000000000 });
      const recordTurnFailure = vi
        .fn()
        .mockResolvedValueOnce({ attempts: 1, parked: false })
        .mockResolvedValueOnce({ attempts: 2, parked: false });
      const { service } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        recordTurnFailure,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      expect(recordTurnFailure).toHaveBeenCalledTimes(2);
      expect(recordTurnFailure).toHaveBeenLastCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });

      // The second release waits the second delay, not the first.
      await vi.advanceTimersByTimeAsync(9_999);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(2);
      service.dispose();
    });
  });

  test('reschedules with the previous delay when failure recording throws', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi
        .fn()
        .mockRejectedValueOnce(new Error('backend unavailable'))
        .mockResolvedValue({ released: true, status: 'pending', updatedAt: 1700000000000 });
      const recordTurnFailure = vi
        .fn()
        .mockResolvedValueOnce({ attempts: 1, parked: false })
        .mockRejectedValueOnce(new Error('record failed'));
      const { service } = await armFailedTurnRelease({
        releaseTaskAfterTurnFailure,
        recordTurnFailure,
      });
      await vi.advanceTimersByTimeAsync(5_000);

      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      expect(recordTurnFailure).toHaveBeenCalledTimes(2);
      // The failed accounting is replaced by a retry on the previous delay.
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(2);
      service.dispose();
    });
  });

  test('a failed turn whose task the ladder already parked cancels the pending release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const recordTurnFailure = vi
        .fn()
        .mockResolvedValueOnce({ attempts: 1, parked: false })
        .mockResolvedValueOnce({ attempts: 2, parked: true });
      const clearTurnFailureReleasePending = vi.fn();
      const { service } = await armFailedTurnRelease({
        recordTurnFailure,
        releaseTaskAfterTurnFailure,
        clearTurnFailureReleasePending,
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

      expect(disposition).toEqual({ kind: 'release-slot' });
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
      expect(clearTurnFailureReleasePending).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      service.dispose();
    });
  });

  test('skips the release when the task is no longer current when the timer fires', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const releaseTaskAfterTurnFailure = vi.fn(async () => ({
          released: true,
          status: 'pending' as const,
          updatedAt: 1700000000000,
        }));
        const { service, inbox } = await armFailedTurnRelease({ releaseTaskAfterTurnFailure });

        inbox.remove('room-1', 'builder', 'task-1');
        await vi.advanceTimersByTimeAsync(60_000);

        expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
        expect(log.mock.calls.join('\n')).toContain('reason=task_not_current');
        service.dispose();
      } finally {
        log.mockRestore();
      }
    });
  });

  test('a user.start agent start clears role delivery state, reconciles the snapshot, rehydrates, then reconciles', async () => {
    let startedHandler: ((event: never) => Promise<void>) | undefined;
    const order: string[] = [];
    const clearRoleDeliveryState = vi.fn(() => order.push('clearRoleDeliveryState'));
    const reconcileTasksFromBackend = vi.fn(async () => {
      order.push('reconcileTasksFromBackend');
    });
    const rehydrateRoleTasks = vi.fn(async () => {
      order.push('rehydrateRoleTasks');
      return [];
    });
    const service = createService({
      onAgentStarted: (handler) => {
        startedHandler = handler as never;
      },
      clearRoleDeliveryState,
      reconcileTasksFromBackend,
      rehydrateRoleTasks,
    });
    vi.spyOn(service, 'requestReconcile').mockImplementation(async () => {
      order.push('requestReconcile');
      return [];
    });

    await startedHandler?.({
      chatroomId: 'room-1',
      role: 'builder',
      reason: AgentStartReasonCode.USER_START,
    } as never);

    expect(clearRoleDeliveryState).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      mode: 'explicit',
    });
    expect(rehydrateRoleTasks).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
    });
    expect(order).toEqual([
      'clearRoleDeliveryState',
      'reconcileTasksFromBackend',
      'rehydrateRoleTasks',
      'requestReconcile',
    ]);
    service.dispose();
  });

  test('every start clears role delivery state and rehydrates, not only user.start', async () => {
    let startedHandler: ((event: never) => Promise<void>) | undefined;
    const clearRoleDeliveryState = vi.fn();
    const rehydrateRoleTasks = vi.fn(async () => []);
    const service = createService({
      onAgentStarted: (handler) => {
        startedHandler = handler as never;
      },
      clearRoleDeliveryState,
      rehydrateRoleTasks,
    });
    vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

    await startedHandler?.({
      chatroomId: 'room-1',
      role: 'builder',
      reason: AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
    } as never);

    expect(clearRoleDeliveryState).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      mode: 'explicit',
    });
    expect(rehydrateRoleTasks).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
    });
    service.dispose();
  });

  test('the daemon uncovered-turn respawn keeps the redelivery ladder', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let startedHandler: ((event: never) => Promise<void>) | undefined;
      const clearRoleDeliveryState = vi.fn();
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1_700_000_000_000,
      }));
      const service = createService({
        onAgentStarted: (handler) => {
          startedHandler = handler as never;
        },
        clearRoleDeliveryState,
        releaseTaskAfterTurnFailure,
        taskInboxState: (() => {
          const inbox = new TaskInboxState();
          inbox.upsert([inProgressTask('task-1')]);
          return inbox;
        })(),
      });
      vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
      await service.handleAgentTurnEnded(failedTurnEvent() as never);

      await startedHandler?.({
        chatroomId: 'room-1',
        role: 'builder',
        reason: DaemonStartReasonCode.RESPAWN,
      } as never);
      await vi.advanceTimersByTimeAsync(5_000);

      expect(clearRoleDeliveryState).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'automatic',
      });
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('the offline-agent watcher restart keeps the redelivery ladder and pending release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let startedHandler: ((event: never) => Promise<void>) | undefined;
      const clearRoleDeliveryState = vi.fn();
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1_700_000_000_000,
      }));
      const service = createService({
        onAgentStarted: (handler) => {
          startedHandler = handler as never;
        },
        clearRoleDeliveryState,
        releaseTaskAfterTurnFailure,
        taskInboxState: (() => {
          const inbox = new TaskInboxState();
          inbox.upsert([inProgressTask('task-1')]);
          return inbox;
        })(),
      });
      vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
      await service.handleAgentTurnEnded(failedTurnEvent() as never);

      await startedHandler?.({
        chatroomId: 'room-1',
        role: 'builder',
        reason: DaemonStartReasonCode.OFFLINE_RESTART,
      } as never);
      await vi.advanceTimersByTimeAsync(5_000);

      expect(clearRoleDeliveryState).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        mode: 'automatic',
      });
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('reads role tasks only through TaskService, never the machine task feed', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./agent-work-manager.ts', import.meta.url)),
      'utf8'
    );
    expect(source).not.toContain('daemon.taskStatus.listActive');
    expect(source).not.toContain('listActiveTaskStatuses');
  });

  test('a failed start rehydration still reconciles the local read model', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let startedHandler: ((event: never) => Promise<void>) | undefined;
      const rehydrateRoleTasks = vi.fn(async () => {
        throw new Error('backend unavailable');
      });
      const service = createService({
        onAgentStarted: (handler) => {
          startedHandler = handler as never;
        },
        rehydrateRoleTasks,
      });
      const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

      await startedHandler?.({ chatroomId: 'room-1', role: 'builder' } as never);

      expect(rehydrateRoleTasks).toHaveBeenCalled();
      expect(requestReconcile).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        source: 'agent-started',
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('start rehydration failed'));
      service.dispose();
    } finally {
      warn.mockRestore();
    }
  });

  test('a failed start snapshot reconcile still rehydrates and reconciles known tasks', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let startedHandler: ((event: never) => Promise<void>) | undefined;
      const reconcileTasksFromBackend = vi.fn(async () => {
        throw new Error('snapshot unavailable');
      });
      const rehydrateRoleTasks = vi.fn(async () => []);
      const service = createService({
        onAgentStarted: (handler) => {
          startedHandler = handler as never;
        },
        reconcileTasksFromBackend,
        rehydrateRoleTasks,
      });
      const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

      await startedHandler?.({ chatroomId: 'room-1', role: 'builder' } as never);

      expect(reconcileTasksFromBackend).toHaveBeenCalledWith();
      expect(rehydrateRoleTasks).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
      });
      expect(requestReconcile).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        source: 'agent-started',
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('start snapshot reconcile failed'));
      service.dispose();
    } finally {
      warn.mockRestore();
    }
  });

  test('does not release an active task covered by the latest handoff', async () => {
    const releaseTaskAfterTurnFailure = vi.fn();
    const decideUncoveredTurnEnd = vi.fn();
    const resetTurnTracking = vi.fn();
    const service = createService({
      releaseTaskAfterTurnFailure,
      getLatestHandoff: async () => ({ taskIds: ['task-1'] }),
      decideUncoveredTurnEnd,
      resetTurnTracking,
    });
    service.recordTaskDelivered({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    await service.handleAgentTurnEnded({
      chatroomId: 'room-1',
      role: 'builder',
      pid: 42,
      harness: 'opencode-sdk',
      slot: { state: 'running', nativeTurnPhase: 'turn_in_flight' },
      eventId: 'turn-with-handoff',
      completion: { turnId: 'turn-with-handoff', status: 'completed', source: 'provider.result' },
    } as never);

    expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
    expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
    expect(resetTurnTracking).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
    service.dispose();
  });

  test('forgets a feed task when the authoritative task was removed', async () => {
    const forgetStaleTask = vi.fn();
    const task = {
      taskId: 'task-stale-event',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 1,
      createdAt: 1,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    } as AssignedTask;
    const service = createService({
      initialTasks: [task],
      getSlot: () => ({ state: 'running', pid: 42 }),
      loadAssignedTaskForAction: async () => ({ kind: 'missing' as const }),
      forgetStaleTask,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    await service.handleTaskServiceNotification({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [task],
    });

    expect(forgetStaleTask).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-stale-event',
    });
    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('stops the active agent when its task is removed', async () => {
    const stopAgent = vi.fn().mockResolvedValue({ success: true });
    const service = createService({
      getSlot: () => ({ state: 'running', pid: 42 }),
      stopAgent,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleTaskServiceNotification({
      kind: 'task-removed',
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    expect(stopAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'builder',
        pid: 42,
        reason: 'platform.task_cancelled',
      }),
      expect.any(AbortSignal)
    );
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
  });

  test('does not stop the agent when a different task is removed', async () => {
    const stopAgent = vi.fn().mockResolvedValue({ success: true });
    const service = createService({
      getSlot: () => ({ state: 'running', pid: 42 }),
      stopAgent,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-2' });

    await service.handleTaskServiceNotification({
      kind: 'task-removed',
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    expect(stopAgent).not.toHaveBeenCalled();
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })?.taskId).toBe(
      'task-2'
    );
    service.dispose();
  });

  test('clears the active task without a stop when the slot is idle', async () => {
    const stopAgent = vi.fn().mockResolvedValue({ success: true });
    const service = createService({
      getSlot: () => ({ state: 'idle' }),
      stopAgent,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleTaskServiceNotification({
      kind: 'task-removed',
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    expect(stopAgent).not.toHaveBeenCalled();
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
  });

  test('evicts a stale staged snapshot on feed revision mismatch and never reaches slot acquisition', async () => {
    const now = Date.now();
    const task = pendingTask('task-stale-snapshot');
    const key = { chatroomId: 'room-1', role: 'builder', taskId: task.taskId };
    const snapshots = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    snapshots.put({
      ...key,
      snapshot: {
        task: { ...task, taskContent: 'stale content' },
        prompt: { fullCliOutput: 'STALE PROMPT' },
        stagedAt: now,
      },
    });
    const convexLoad = vi.fn(async () => null);
    const reader = createStagedTaskDeliveryReader({
      gateway: {
        loadAssignedTaskForAction: convexLoad,
        loadDeliveryPrompt: vi.fn(),
      },
      snapshots,
      sessionId: 'session-1',
      machineId: 'machine-1',
    });
    const loadAssignedTaskForAction = vi.fn((args: never) =>
      reader.loadAssignedTaskForAction(args)
    );
    const forgetStaleTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn();
    const feedTask = { ...task, updatedAt: 99 };
    const inbox = new TaskInboxState();
    inbox.upsert([feedTask]);
    const service = createService({
      taskInboxState: inbox,
      initialTasks: [feedTask],
      getSlot: () => ({ state: 'running', pid: 42 }),
      loadAssignedTaskForAction: loadAssignedTaskForAction as never,
      forgetStaleTask,
      acquireNativeDeliverySlot,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    await service.handleTaskServiceNotification({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [feedTask],
    });

    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      ...key,
      expectedRevision: { status: 'pending', updatedAt: 99 },
    });
    expect(convexLoad).toHaveBeenCalledTimes(1);
    expect(convexLoad).toHaveBeenCalledWith({
      sessionId: 'session-1',
      machineId: 'machine-1',
      taskId: task.taskId,
      role: 'builder',
    });
    expect(forgetStaleTask).toHaveBeenCalledWith(key);
    expect(requestReconcile).not.toHaveBeenCalled();
    expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
    expect(snapshots.stats()).toMatchObject({ evictions: 1, size: 0 });
    expect(snapshots.peek(key)).toBeUndefined();
    service.dispose();
  });

  test('evicts a stale staged snapshot on periodic revision mismatch and never wakes an agent', async () => {
    const now = Date.now();
    const task = pendingTask('task-stale-periodic-snapshot');
    const key = { chatroomId: 'room-1', role: 'builder', taskId: task.taskId };
    const snapshots = createInMemoryTaskDeliverySnapshotStore({ now: () => now });
    snapshots.put({
      ...key,
      snapshot: {
        task: { ...task, taskContent: 'stale content' },
        prompt: { fullCliOutput: 'STALE PROMPT' },
        stagedAt: now,
      },
    });
    const convexLoad = vi.fn(async () => null);
    const reader = createStagedTaskDeliveryReader({
      gateway: {
        loadAssignedTaskForAction: convexLoad,
        loadDeliveryPrompt: vi.fn(),
      },
      snapshots,
      sessionId: 'session-1',
      machineId: 'machine-1',
    });
    const loadAssignedTaskForAction = vi.fn((args: never) =>
      reader.loadAssignedTaskForAction(args)
    );
    const forgetStaleTask = vi.fn();
    const acquireNativeDeliverySlot = vi.fn();
    const service = createService({
      initialTasks: [task],
      getSlot: () => ({ state: 'running', pid: 42 }),
      loadAssignedTaskForAction: loadAssignedTaskForAction as never,
      forgetStaleTask,
      acquireNativeDeliverySlot,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    await service.handleTaskServiceNotification({
      kind: 'periodic-reconcile',
      task: { ...task, updatedAt: 99 } as never,
    });

    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      ...key,
      expectedRevision: { status: 'pending', updatedAt: 99 },
    });
    expect(convexLoad).toHaveBeenCalledTimes(1);
    expect(forgetStaleTask).toHaveBeenCalledWith(key);
    expect(requestReconcile).not.toHaveBeenCalled();
    expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
    expect(snapshots.stats()).toMatchObject({ evictions: 1, size: 0 });
    expect(snapshots.peek(key)).toBeUndefined();
    service.dispose();
  });

  test('evicts a removed task during periodic reconciliation without waking an agent', async () => {
    const forgetStaleTask = vi.fn();
    const service = createService({
      getSlot: () => ({ state: 'running', pid: 42 }),
      loadAssignedTaskForAction: async () => ({ kind: 'missing' as const }),
      forgetStaleTask,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    await service.handleTaskServiceNotification({
      kind: 'periodic-reconcile',
      task: {
        taskId: 'task-stale-periodic',
        chatroomId: 'room-1',
        agentConfig: { role: 'builder' },
      } as never,
    });

    expect(forgetStaleTask).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-stale-periodic',
    });
    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test.each([
    ['absent', undefined, false],
    ['idle', { state: 'idle' }, false],
    ['stopping', { state: 'stopping', pid: 42 }, false],
    ['running without a PID', { state: 'running' }, false],
    ['stopped by intent', { state: 'running', pid: 42 }, true],
  ])(
    'skips a feed change for a %s role without evicting its snapshot',
    async (_label, slot, stopRequested) => {
      const task = pendingTask('task-stopped-event');
      const inbox = new TaskInboxState();
      inbox.upsert([task]);
      const loadAssignedTaskForAction = vi.fn(async () => ({
        kind: 'found' as const,
        task,
      }));
      const acquireNativeDeliverySlot = vi.fn();
      const recordDeliveryFailure = vi.fn();
      const service = createService({
        taskInboxState: inbox,
        initialTasks: [task],
        getSlot: () => slot as never,
        isStopRequested: () => stopRequested,
        loadAssignedTaskForAction,
        acquireNativeDeliverySlot,
        recordDeliveryFailure,
      });

      await service.handleTaskServiceNotification({
        kind: 'feed-changed',
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [task],
      });

      expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
      expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
      expect(recordDeliveryFailure).not.toHaveBeenCalled();
      expect(inbox.getForRole('room-1', 'builder', task.taskId)?.status).toBe('pending');
      service.dispose();
    }
  );

  test('a duplicate feed emit for the active delivery skips reconcile through isDeliveringTask', async () => {
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      getSlot: runningSlot,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.handleTaskServiceNotification({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [pendingTask('task-1')],
    });

    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('the delivery decision dedups an active task on a duplicate feed pass', async () => {
    const acquireNativeDeliverySlot = vi.fn(async () => ({
      state: 'running',
      pid: 42,
      harnessSessionId: 'sess-1',
    }));
    const resumeTurnForSlot = vi.fn(async () => undefined);
    const service = createService({
      initialTasks: [pendingTask('task-1')],
      getSlot: runningSlot,
      acquireNativeDeliverySlot,
      resumeTurnForSlot,
    });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await service.requestReconcile({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'feed-changed',
    });

    expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    service.dispose();
  });

  test('periodic reconcile skips authoritative hydration for a stopped role', async () => {
    const task = pendingTask('task-stopped-periodic');
    const inbox = new TaskInboxState();
    inbox.upsert([task]);
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task }));
    const acquireNativeDeliverySlot = vi.fn();
    const service = createService({
      taskInboxState: inbox,
      initialTasks: [task],
      getSlot: () => ({ state: 'idle' }),
      loadAssignedTaskForAction,
      acquireNativeDeliverySlot,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    await service.handleTaskServiceNotification({
      kind: 'periodic-reconcile',
      task,
    });

    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(requestReconcile).not.toHaveBeenCalled();
    expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
    expect(inbox.getForRole('room-1', 'builder', task.taskId)?.status).toBe('pending');
    service.dispose();
  });

  test('reconcile after recovery leaves a stopped role pending', async () => {
    const task = pendingTask('task-recovered-pending');
    const inbox = new TaskInboxState();
    inbox.upsert([task]);
    const acquireNativeDeliverySlot = vi.fn();
    const service = createService({
      taskInboxState: inbox,
      initialTasks: [task],
      getSlot: () => ({ state: 'idle' }),
      acquireNativeDeliverySlot,
    });

    await expect(
      service.requestReconcile({
        chatroomId: 'room-1',
        role: 'builder',
        source: 'periodic-reconcile',
      })
    ).resolves.toEqual([]);
    expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
    expect(inbox.getForRole('room-1', 'builder', task.taskId)?.status).toBe('pending');
    service.dispose();
  });

  test('reconcileAfterAgentRestart returns delivered task ids', async () => {
    const service = createService();
    const order: string[] = [];
    const requestReconcile = vi
      .spyOn(service, 'requestReconcile')
      .mockImplementation(async (params) => {
        order.push('reconcile');
        expect(params).toEqual({
          chatroomId: 'room-1',
          role: 'builder',
          source: 'restart-completed',
          onTaskDelivered: expect.any(Function),
        });
        params.onTaskDelivered?.({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
          harnessSessionId: 'session-1',
        });
        params.onTaskDelivered?.({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-2',
          harnessSessionId: 'session-1',
        });
        return ['task-1', 'task-2'];
      });

    const delivered = await service.reconcileAfterAgentRestart({
      chatroomId: 'room-1',
      role: 'builder',
    });

    expect(requestReconcile).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['reconcile']);
    expect(delivered).toEqual(['task-1', 'task-2']);
    service.dispose();
  });

  test('reconcileAfterAgentRestart forwards the restart config override', async () => {
    const service = createService();
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
    const agentConfigOverride = {
      agentHarness: 'codex-sdk',
      model: 'gpt-6.2-sol',
      workingDir: '/test/workspace',
    };

    await service.reconcileAfterAgentRestart({
      chatroomId: 'room-1',
      role: 'builder',
      agentConfigOverride,
    });

    expect(requestReconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'builder',
        source: 'restart-completed',
        agentConfigOverride,
      })
    );
    service.dispose();
  });

  test('tracks delivered task state for duplicate-delivery suppression', () => {
    const service = createService();

    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toMatchObject({
      taskId: 'task-1',
    });
  });

  test('records task state before native delivery starts', () => {
    const service = createService();

    service.recordTaskDeliveryStarted({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-started',
      harnessSessionId: 'session-1',
    });

    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toMatchObject({
      taskId: 'task-started',
    });
    service.dispose();
  });

  test('clears the matching task after native delivery fails', () => {
    const service = createService();
    service.recordTaskDeliveryStarted({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-failed',
      harnessSessionId: 'session-1',
    });

    service.recordTaskDeliveryFailed({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-failed',
    });

    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
  });

  test('does not clear a newer task after an older delivery fails', () => {
    const service = createService();
    service.recordTaskDeliveryStarted({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-newer',
      harnessSessionId: 'session-1',
    });

    service.recordTaskDeliveryFailed({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-older',
    });

    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toMatchObject({
      taskId: 'task-newer',
    });
    service.dispose();
  });

  test('schedules delivery after an agent-end event', async () => {
    let onTurnEnded: ((event: never) => Promise<unknown>) | undefined;
    const service = createService({
      onTurnEnded: (handler) => {
        onTurnEnded = handler;
      },
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

    await onTurnEnded?.({
      chatroomId: 'room-1',
      role: 'builder',
      pid: 42,
      harness: 'cursor-sdk',
      slot: { state: 'running' },
      eventId: 'turn-1',
      completion: {
        turnId: 'turn-1',
        status: 'completed',
        source: 'provider.result',
      },
    } as never);
    await vi.waitFor(() => {
      expect(requestReconcile).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        source: 'turn-ended',
      });
    });
    service.dispose();
  });

  test('clears stale active-task state after a successful native turn', async () => {
    const facts: Record<string, unknown>[] = [];
    const service = createService({
      enqueueFact: async (fact) => {
        facts.push(fact);
      },
      getLatestHandoff: async () => ({ taskIds: ['task-1'] }),
    });
    service.recordTaskDelivered({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    const disposition = await service.handleAgentTurnEnded({
      chatroomId: 'room-1',
      role: 'builder',
      pid: 42,
      harness: 'opencode-sdk',
      slot: { state: 'running', nativeTurnPhase: 'turn_in_flight' },
      eventId: 'turn-1',
      completion: {
        turnId: 'turn-1',
        status: 'completed',
        source: 'provider.result',
      },
    } as never);

    expect(disposition).toEqual({ kind: 'release-slot' });
    expect(facts).toEqual([
      expect.objectContaining({
        kind: 'status',
        chatroomId: 'room-1',
        role: 'builder',
        status: 'waiting',
      }),
    ]);
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
  });

  test('clears stale active-task state before reconciling a newly started agent', async () => {
    let onAgentStarted: ((event: never) => Promise<unknown>) | undefined;
    const service = createService({
      onAgentStarted: (handler) => {
        onAgentStarted = handler;
      },
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    await onAgentStarted?.({ chatroomId: 'room-1', role: 'builder' } as never);

    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    expect(requestReconcile).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'agent-started',
    });
    service.dispose();
  });

  test('routes agent-started lifecycle events through reconciliation', async () => {
    let onAgentStarted: ((event: never) => Promise<unknown>) | undefined;
    const service = createService({
      onAgentStarted: (handler) => {
        onAgentStarted = handler;
      },
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

    await onAgentStarted?.({ chatroomId: 'room-1', role: 'builder' } as never);

    expect(requestReconcile).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'agent-started',
    });
    service.dispose();
  });

  test('unexpected exit installs a gate synchronously and recovers once', async () => {
    let onSessionLost: ((event: never) => void) | undefined;
    const recoverInFlightTasks = vi.fn(async () => ({ released: 1, skipped: 0 }));
    const clearRoleDeliveryState = vi.fn();
    const clearRedeliveryTracking = vi.fn();
    const service = createService({
      onSessionLost: (handler) => {
        onSessionLost = handler;
      },
      getSlot: () => ({ state: 'running', pid: 41 }),
      recoverInFlightTasks,
      clearRoleDeliveryState,
      clearRedeliveryTracking,
    });
    onSessionLost?.({ chatroomId: 'room-1', role: 'Builder', pid: 41 } as never);
    onSessionLost?.({ chatroomId: 'room-1', role: 'builder', pid: 41 } as never);
    expect((service as any).recoveryGates.has('room-1:builder')).toBe(true);
    await vi.waitFor(() => expect(recoverInFlightTasks).toHaveBeenCalledOnce());
    expect(clearRoleDeliveryState).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'Builder',
      mode: 'automatic',
    });
    expect(clearRedeliveryTracking).not.toHaveBeenCalled();
    expect(recoverInFlightTasks).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'Builder',
      mode: 'automatic',
    });
    expect((service as any).recoveryGates.has('room-1:builder')).toBe(false);
    service.dispose();
  });

  test('ignores an exit callback whose PID belongs to a replaced slot', () => {
    let onSessionLost: ((event: never) => void) | undefined;
    const recoverInFlightTasks = vi.fn();
    const service = createService({
      onSessionLost: (handler) => {
        onSessionLost = handler;
      },
      getSlot: () => ({ state: 'running', pid: 99 }),
      recoverInFlightTasks,
    });
    onSessionLost?.({
      chatroomId: 'room-1',
      role: 'builder',
      pid: 41,
    } as never);
    expect((service as any).recoveryGates.size).toBe(0);
    expect(recoverInFlightTasks).not.toHaveBeenCalled();
    service.dispose();
  });

  test('ignores an exit callback with a matching PID but stale harness session', () => {
    let onSessionLost: ((event: never) => void) | undefined;
    const recoverInFlightTasks = vi.fn();
    const service = createService({
      onSessionLost: (handler) => {
        onSessionLost = handler;
      },
      getSlot: () => ({ state: 'running', pid: 41, harnessSessionId: 'replacement-session' }),
      recoverInFlightTasks,
    });
    onSessionLost?.({
      chatroomId: 'room-1',
      role: 'builder',
      pid: 41,
      harnessSessionId: 'old-session',
    } as never);
    expect((service as any).recoveryGates.size).toBe(0);
    expect(recoverInFlightTasks).not.toHaveBeenCalled();
    service.dispose();
  });

  test('role recovery waits for an already running native sender to drain', async () => {
    let finishSender!: () => void;
    let senderStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      senderStarted = resolve;
    });
    const senderTail = new Promise<void>((resolve) => {
      finishSender = resolve;
    });
    const recoverInFlightTasks = vi.fn(async () => ({ released: 1, skipped: 0 }));
    const service = createService({ recoverInFlightTasks });
    const queue = new NativeTaskDeliveryQueue(async () => {
      senderStarted();
      await senderTail;
    });
    (service as any).nativeTaskDeliveryQueue = queue;
    const sending = queue.enqueue({
      task: { chatroomId: 'room-1', agentConfig: { role: 'builder' } } as never,
      harnessSessionId: 'old-session',
      onTaskDelivered: undefined,
    });
    await started;
    const prepare = service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });
    const recovery = service.recoverStoppedRole({
      chatroomId: 'room-1',
      role: 'builder',
      mode: 'automatic',
    });
    await Promise.resolve();
    expect(recoverInFlightTasks).not.toHaveBeenCalled();
    finishSender();
    await Promise.all([sending, prepare]);
    await expect(recovery).resolves.toEqual({ released: 1 });
    expect(recoverInFlightTasks).toHaveBeenCalledOnce();
    service.dispose();
  });

  test('failed automatic recovery retains the gate, retries, then reopens it', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let onSessionLost: ((event: never) => void) | undefined;
    const recoverInFlightTasks = vi
      .fn()
      .mockRejectedValueOnce(new Error('backend unavailable'))
      .mockResolvedValue({ released: 0, skipped: 0 });
    const service = createService({
      onSessionLost: (handler) => {
        onSessionLost = handler;
      },
      getSlot: () => ({ state: 'running', pid: 41 }),
      recoverInFlightTasks,
    });
    try {
      onSessionLost?.({ chatroomId: 'room-1', role: 'builder', pid: 41 } as never);
      await vi.waitFor(() => expect(recoverInFlightTasks).toHaveBeenCalledTimes(1));
      expect((service as any).recoveryGates.has('room-1:builder')).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(recoverInFlightTasks).toHaveBeenCalledTimes(2));
      expect((service as any).recoveryGates.has('room-1:builder')).toBe(false);
    } finally {
      service.dispose();
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  test('dispose cancels scheduled automatic recovery retries', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let onSessionLost: ((event: never) => void) | undefined;
    const recoverInFlightTasks = vi.fn().mockRejectedValue(new Error('backend unavailable'));
    const service = createService({
      onSessionLost: (handler) => {
        onSessionLost = handler;
      },
      getSlot: () => ({ state: 'running', pid: 41 }),
      recoverInFlightTasks,
    });
    try {
      onSessionLost?.({ chatroomId: 'room-1', role: 'builder', pid: 41 } as never);
      await vi.waitFor(() => expect(recoverInFlightTasks).toHaveBeenCalledTimes(1));
      expect((service as any).recoveryGates.get('room-1:builder')?.retryTimer).toBeDefined();
      service.dispose();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(recoverInFlightTasks).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose();
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  test('routes bootstrap notifications by affected role', async () => {
    const service = createService();
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);
    const snapshot = {
      chatroomId: 'room-1',
      agentConfig: { role: 'builder' },
    } as never;

    await service.handleTaskServiceNotification({ kind: 'bootstrap', tasks: [snapshot] });

    expect(requestReconcile).toHaveBeenNthCalledWith(1, {
      chatroomId: 'room-1',
      role: 'builder',
      source: 'bootstrap',
    });
    service.dispose();
  });

  test('coalesces duplicate role reconciliations and runs a fresh pass afterward', async () => {
    const service = createService({ getSlot: () => ({ state: 'running', pid: 42 }) });
    let release!: () => void;
    const gate = new Promise<readonly string[]>((resolve) => {
      release = () => resolve([]);
    });
    const reconcileRole = vi
      .spyOn(service as any, 'reconcileRole')
      .mockImplementationOnce(async () => gate)
      .mockResolvedValue([]);

    const first = service.requestReconcile({
      chatroomId: 'room-1',
      role: 'Builder',
      source: 'periodic-reconcile',
    });
    const second = service.requestReconcile({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'agent-session-lost',
    });

    release();
    await Promise.all([first, second]);

    expect(reconcileRole).toHaveBeenCalledTimes(2);
    expect(reconcileRole).toHaveBeenNthCalledWith(
      2,
      'agent-session-lost',
      expect.any(Array),
      undefined,
      expect.any(Function),
      undefined
    );
  });

  test('a pass queued behind a restart pass does not inherit the restart config', async () => {
    const service = createService({ getSlot: () => ({ state: 'running', pid: 42 }) });
    let release!: () => void;
    const gate = new Promise<readonly string[]>((resolve) => {
      release = () => resolve([]);
    });
    const reconcileRole = vi
      .spyOn(service as any, 'reconcileRole')
      .mockImplementationOnce(async () => gate)
      .mockResolvedValue([]);
    const restartConfig = {
      agentHarness: 'codex-sdk',
      model: 'gpt-6.2-sol',
      workingDir: '/test/workspace',
    };

    const restart = service.requestReconcile({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'restart-completed',
      agentConfigOverride: restartConfig,
    });
    const turnEnded = service.requestReconcile({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'turn-ended',
    });

    release();
    await Promise.all([restart, turnEnded]);

    expect(reconcileRole).toHaveBeenCalledTimes(2);
    expect(reconcileRole).toHaveBeenNthCalledWith(
      1,
      'restart-completed',
      expect.any(Array),
      undefined,
      expect.any(Function),
      restartConfig
    );
    // The restart config is authoritative for its own pass only. A pass queued
    // behind it must read the registry again, so it receives no override.
    expect(reconcileRole).toHaveBeenNthCalledWith(
      2,
      'turn-ended',
      expect.any(Array),
      undefined,
      expect.any(Function),
      undefined
    );
  });

  test('failed turn with an active task schedules the exact task release after backoff', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const releaseTaskAfterTurnFailure = vi.fn(async () => ({
        released: true,
        status: 'pending' as const,
        updatedAt: 1700000000000,
      }));
      const enqueueFact = vi.fn(async () => undefined);
      const inbox = new TaskInboxState();
      inbox.upsert([inProgressTask('task-1')]);
      const service = createService({
        releaseTaskAfterTurnFailure,
        enqueueFact,
        taskInboxState: inbox,
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
      expect(disposition).toEqual({ kind: 'release-slot' });
      expect(enqueueFact).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'turn_failed', taskId: 'task-1', turnId: 'turn-1' })
      );

      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      service.dispose();
    });
  });

  test('failed-turn disposition resolves before the deferred backend release', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      let resolveRecovery!: (value: {
        released: boolean;
        status: 'pending';
        updatedAt: number;
      }) => void;
      const recovery = new Promise<{ released: boolean; status: 'pending'; updatedAt: number }>(
        (resolve) => {
          resolveRecovery = resolve;
        }
      );
      const releaseTaskAfterTurnFailure = vi.fn(() => recovery);
      const inbox = new TaskInboxState();
      inbox.upsert([inProgressTask('task-1')]);
      const service = createService({ releaseTaskAfterTurnFailure, taskInboxState: inbox });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

      expect(disposition).toEqual({ kind: 'release-slot' });
      expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
      resolveRecovery({ released: true, status: 'pending', updatedAt: 1700000000000 });
      service.dispose();
    });
  });

  test('a deferred release rejection is logged after the slot was already released', async () => {
    await withFakeTimersAndNeutralJitter(async () => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const releaseTaskAfterTurnFailure = vi.fn(async () => {
          throw new Error('backend unavailable');
        });
        const enqueueFact = vi.fn(async () => undefined);
        const inbox = new TaskInboxState();
        inbox.upsert([inProgressTask('task-1')]);
        const service = createService({
          releaseTaskAfterTurnFailure,
          enqueueFact,
          taskInboxState: inbox,
        });
        service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

        const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

        expect(disposition).toEqual({ kind: 'release-slot' });
        expect(enqueueFact).toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5_000);
        expect(releaseTaskAfterTurnFailure).toHaveBeenCalledTimes(1);
        expect(errorLog.mock.calls.join('\n')).toContain('turn-failed-release-error');
        service.dispose();
      } finally {
        errorLog.mockRestore();
      }
    });
  });

  test('failed turn with no active task records the fact and releases the slot', async () => {
    const releaseTaskAfterTurnFailure = vi.fn();
    const enqueueFact = vi.fn(async () => undefined);
    const service = createService({ releaseTaskAfterTurnFailure, enqueueFact });

    const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

    expect(releaseTaskAfterTurnFailure).not.toHaveBeenCalled();
    expect(enqueueFact).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'turn_failed', turnId: 'turn-1' })
    );
    expect(disposition).toEqual({ kind: 'release-slot' });
    service.dispose();
  });

  test('failed turn with no active task releases the slot when projection persistence fails', async () => {
    const enqueueFact = vi.fn(async () => {
      throw new Error('outbox down');
    });
    const service = createService({ enqueueFact });

    const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

    expect(disposition).toEqual({ kind: 'release-slot' });
    service.dispose();
  });

  test('fact-enqueue failure after successful recovery still releases the slot', async () => {
    const releaseTaskAfterTurnFailure = vi.fn(async () => ({
      released: false,
      status: 'pending' as const,
      updatedAt: 1700000000000,
    }));
    const enqueueFact = vi.fn(async () => {
      throw new Error('outbox down');
    });
    const service = createService({ releaseTaskAfterTurnFailure, enqueueFact });
    service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

    const disposition = await service.handleAgentTurnEnded(failedTurnEvent() as never);

    expect(disposition).toEqual({ kind: 'release-slot' });
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
  });

  describe('an undeliverable nudge never leaves the task stuck', () => {
    test('a throwing nudge with restart budget left schedules a restart, not a park', async () => {
      const calls: string[] = [];
      const runSerializedForAgent = vi.fn(async (_key: unknown, _opts: unknown, operation: any) =>
        operation(
          {
            probeStart: async () => {
              calls.push('admit');
              return { ok: true };
            },
            stopAgent: async (input: { reason: string; pid: number }) => {
              calls.push(`stop:${input.reason}:${input.pid}`);
              return { success: true };
            },
            startAgent: async (input: { reason: string; wantResume: boolean }) => {
              calls.push(`start:${input.reason}:${input.wantResume}`);
              return { success: true };
            },
          },
          { signal: new AbortController().signal }
        )
      );
      const decideUncoveredTurnEnd = vi.fn(async (args: { nudgeUnavailable?: boolean }) =>
        args.nudgeUnavailable
          ? { action: 'restart-session' as const }
          : { action: 'nudge' as const }
      );
      const service = createService({
        runSerializedForAgent,
        agentConfig: restartConfig,
        getSlot: runningSlot,
        decideUncoveredTurnEnd,
        resumeTurnForSlot: vi.fn(async () => {
          throw new Error('send failed');
        }),
        initialTasks: [pendingTask('task-1')],
      });
      vi.spyOn(service, 'prepareRoleRecovery').mockImplementation(async () => {
        calls.push('prepare');
      });
      vi.spyOn(service, 'recoverStoppedRole').mockImplementation(async () => {
        calls.push('recover');
        return { released: 1 };
      });
      const scheduleRoleDelivery = vi.spyOn(service as never, 'scheduleRoleDelivery');
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.waitFor(() =>
        expect(calls).toEqual([
          'admit',
          'prepare',
          'stop:daemon.respawn:42',
          'recover',
          'start:daemon.respawn:false',
        ])
      );
      await flushTimers();

      expect(decideUncoveredTurnEnd).toHaveBeenLastCalledWith(
        expect.objectContaining({ nudgeUnavailable: true, sessionKey: '42:sess-1' })
      );
      // The restart path replaces the session instead of re-delivering into it.
      expect(scheduleRoleDelivery).not.toHaveBeenCalled();
      service.dispose();
    });

    test('a throwing nudge with the restart budget spent parks: no restart, active state cleared', async () => {
      const runSerializedForAgent = vi.fn();
      const decideUncoveredTurnEnd = vi.fn(async (args: { nudgeUnavailable?: boolean }) =>
        args.nudgeUnavailable ? { action: 'park' as const } : { action: 'nudge' as const }
      );
      const service = createService({
        runSerializedForAgent,
        agentConfig: restartConfig,
        getSlot: runningSlot,
        decideUncoveredTurnEnd,
        resumeTurnForSlot: vi.fn(async () => {
          throw new Error('send failed');
        }),
        initialTasks: [pendingTask('task-1')],
      });
      const scheduleRoleDelivery = vi.spyOn(service as never, 'scheduleRoleDelivery');
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.waitFor(() =>
        expect(
          service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })
        ).toBeUndefined()
      );

      expect(decideUncoveredTurnEnd).toHaveBeenLastCalledWith(
        expect.objectContaining({ nudgeUnavailable: true, sessionKey: '42:sess-1' })
      );
      expect(runSerializedForAgent).not.toHaveBeenCalled();
      // Park action: the task service recorded redelivery_exhausted, then delivery is scheduled.
      expect(scheduleRoleDelivery).toHaveBeenCalledWith('room-1', 'builder');
      service.dispose();
    });

    test('a restart without agent config parks instead of leaving the task active', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const runSerializedForAgent = vi.fn();
      const decideUncoveredTurnEnd = vi.fn(async (args: { nudgeUnavailable?: boolean }) =>
        args.nudgeUnavailable ? { action: 'park' as const } : { action: 'restart-session' as const }
      );
      const service = createService({
        runSerializedForAgent,
        getSlot: () => ({ state: 'running', pid: 42, harnessSessionId: 'sess-1' }),
        decideUncoveredTurnEnd,
        initialTasks: [pendingTask('task-1')],
      });
      const scheduleRoleDelivery = vi.spyOn(service as never, 'scheduleRoleDelivery');
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      await service.handleAgentTurnEnded(completedTurnEvent() as never);
      await vi.waitFor(() =>
        expect(
          service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })
        ).toBeUndefined()
      );

      expect(errors).toHaveBeenCalledWith(expect.stringContaining('error=missing_agent_config'));
      expect(decideUncoveredTurnEnd).toHaveBeenLastCalledWith(
        expect.objectContaining({ nudgeUnavailable: true, sessionKey: '42:sess-1' })
      );
      expect(runSerializedForAgent).not.toHaveBeenCalled();
      expect(scheduleRoleDelivery).toHaveBeenCalledWith('room-1', 'builder');
      errors.mockRestore();
      service.dispose();
    });

    test('a busy delivery mutex retries the nudge a bounded number of times, then escalates', async () => {
      vi.useFakeTimers();
      try {
        const decideUncoveredTurnEnd = vi.fn(async (args: { nudgeUnavailable?: boolean }) =>
          args.nudgeUnavailable ? { action: 'park' as const } : { action: 'nudge' as const }
        );
        const resumeTurnForSlot = vi.fn(async () => undefined);
        const confirmNudgeSent = vi.fn();
        const service = createService({
          initialTasks: [pendingTask('task-1')],
          resumeTurnForSlot,
          confirmNudgeSent,
          decideUncoveredTurnEnd,
          getSlot: runningSlot,
        });
        service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });
        const deliveryState = getRoleDeliveryState();
        expect(deliveryState.tryAcquireDelivery('room-1', 'builder')).toBe(true);
        try {
          await service.handleAgentTurnEnded(completedTurnEvent() as never);
          await vi.advanceTimersByTimeAsync(1_000);
        } finally {
          deliveryState.releaseDelivery('room-1', 'builder');
        }

        expect(resumeTurnForSlot).not.toHaveBeenCalled();
        expect(confirmNudgeSent).not.toHaveBeenCalled();
        // After the bounded retries the ladder escalates rather than dropping silently.
        expect(decideUncoveredTurnEnd).toHaveBeenLastCalledWith(
          expect.objectContaining({ nudgeUnavailable: true, sessionKey: '42:sess-1' })
        );
        expect(
          service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })
        ).toBeUndefined();
        service.dispose();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('in-progress recheck', () => {
    const recheckTask = inProgressTask('task-1');
    const idleSlot = () => ({
      state: 'running' as const,
      pid: 42,
      harnessSessionId: 'sess-1',
      nativeTurnPhase: 'idle' as const,
    });

    const createRecheckService = (options: Parameters<typeof createService>[0] = {}) =>
      createService({ initialTasks: [recheckTask], getSlot: idleSlot, ...options });

    test('an idle turn with stale evidence runs the nudge path', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const confirmNudgeSent = vi.fn();
      const getTaskWorkEvidence = vi.fn(() => ({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        firstEvidenceAt: 1_000,
        lastEvidenceAt: Date.now() - TASK_WORK_EVIDENCE_FRESHNESS_MS - 1,
      }));
      const service = createRecheckService({
        decideUncoveredTurnEnd,
        resumeTurnForSlot,
        confirmNudgeSent,
        getTaskWorkEvidence,
      });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await vi.waitFor(() => expect(resumeTurnForSlot).toHaveBeenCalledTimes(1));
      await flushTimers();

      expect(getTaskWorkEvidence).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(decideUncoveredTurnEnd).toHaveBeenCalledWith(
        expect.objectContaining({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
          sessionKey: '42:sess-1',
        })
      );
      expect(resumeTurnForSlot).toHaveBeenCalledWith(
        expect.objectContaining({
          chatroomId: 'room-1',
          role: 'builder',
          prompt: expect.stringContaining('task-1'),
        })
      );
      expect(confirmNudgeSent).toHaveBeenCalledTimes(1);
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })?.taskId).toBe(
        'task-1'
      );
      service.dispose();
    });

    test('does nothing while the native turn is in flight', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const service = createRecheckService({
        getSlot: () => ({ ...idleSlot(), nativeTurnPhase: 'turn_in_flight' }),
        decideUncoveredTurnEnd,
        resumeTurnForSlot,
      });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await flushTimers();

      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      service.dispose();
    });

    test('does nothing while role delivery is in flight', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const service = createRecheckService({ decideUncoveredTurnEnd, resumeTurnForSlot });
      const deliveryState = getRoleDeliveryState();
      expect(deliveryState.tryAcquireDelivery('room-1', 'builder')).toBe(true);
      try {
        await service.handleTaskServiceNotification({
          kind: 'in-progress-recheck',
          task: recheckTask,
        });
        await flushTimers();
      } finally {
        deliveryState.releaseDelivery('room-1', 'builder');
      }

      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      service.dispose();
    });

    test('does nothing while a recovery gate exists', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const service = createRecheckService({ decideUncoveredTurnEnd, resumeTurnForSlot });
      await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await flushTimers();

      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      service.dispose();
    });

    test('does nothing while work evidence is fresh', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const getTaskWorkEvidence = vi.fn(() => ({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        firstEvidenceAt: Date.now(),
        lastEvidenceAt: Date.now(),
      }));
      const service = createRecheckService({
        decideUncoveredTurnEnd,
        resumeTurnForSlot,
        getTaskWorkEvidence,
      });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await flushTimers();

      expect(getTaskWorkEvidence).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      service.dispose();
    });

    test('does nothing when another task is active for the role', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const service = createRecheckService({ decideUncoveredTurnEnd, resumeTurnForSlot });
      service.agentTaskState.start({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-other',
      });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await flushTimers();

      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })?.taskId).toBe(
        'task-other'
      );
      service.dispose();
    });

    test('does nothing when the task has left in_progress in the inbox', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const inbox = new TaskInboxState();
      inbox.upsert([recheckTask]);
      inbox.markStatus('room-1', 'builder', 'task-1', 'pending', 2);
      const service = createService({
        taskInboxState: inbox,
        getSlot: idleSlot,
        decideUncoveredTurnEnd,
        resumeTurnForSlot,
      });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await flushTimers();

      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      service.dispose();
    });

    test('clears the active task when a handoff covers the task', async () => {
      const decideUncoveredTurnEnd = vi.fn(async () => ({ action: 'nudge' as const }));
      const resumeTurnForSlot = vi.fn(async () => undefined);
      const resetTurnTracking = vi.fn();
      const service = createRecheckService({
        getLatestHandoff: async () => ({ taskIds: ['task-1'] }),
        decideUncoveredTurnEnd,
        resumeTurnForSlot,
        resetTurnTracking,
      });

      await service.handleTaskServiceNotification({
        kind: 'in-progress-recheck',
        task: recheckTask,
      });
      await flushTimers();

      expect(resetTurnTracking).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });
      expect(decideUncoveredTurnEnd).not.toHaveBeenCalled();
      expect(resumeTurnForSlot).not.toHaveBeenCalled();
      expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
      service.dispose();
    });
  });
});

describe('handoff-committed local wake', () => {
  test('reconciles the target role with source handoff after authoritative hydration', async () => {
    const task = pendingTask('task-handoff');
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task }));
    const service = createService({
      initialTasks: [task],
      getSlot: runningSlot,
      loadAssignedTaskForAction,
    });
    const requestReconcile = vi
      .spyOn(service, 'requestReconcile')
      .mockResolvedValue(['task-handoff']);

    const confirmation = await service.handleTaskServiceNotification({
      kind: 'handoff-committed',
      task,
    });

    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-handoff',
      expectedRevision: { status: 'pending', updatedAt: 1 },
    });
    expect(requestReconcile).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'handoff',
    });
    expect(confirmation).toEqual({ deliveredTaskIds: ['task-handoff'] });
    service.dispose();
  });

  test('does nothing early when the target role has no running agent and leaves the task pending', async () => {
    const task = pendingTask('task-no-agent');
    const inbox = new TaskInboxState();
    inbox.upsert([task]);
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task }));
    const service = createService({
      taskInboxState: inbox,
      getSlot: () => undefined,
      loadAssignedTaskForAction,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    const confirmation = await service.handleTaskServiceNotification({
      kind: 'handoff-committed',
      task,
    });

    expect(confirmation).toEqual({ skipReason: 'role_not_active' });
    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(requestReconcile).not.toHaveBeenCalled();
    expect(inbox.getForRole('room-1', 'builder', 'task-no-agent')?.status).toBe('pending');
    expect(service.agentTaskState.get({ chatroomId: 'room-1', role: 'builder' })).toBeUndefined();
    service.dispose();
  });

  test('does nothing when the local inbox does not hold the handoff task yet', async () => {
    const task = pendingTask('task-not-staged');
    const loadAssignedTaskForAction = vi.fn(async () => ({ kind: 'found' as const, task }));
    const service = createService({
      initialTasks: [],
      getSlot: runningSlot,
      loadAssignedTaskForAction,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    const confirmation = await service.handleTaskServiceNotification({
      kind: 'handoff-committed',
      task,
    });

    expect(confirmation).toEqual({ skipReason: 'task_not_in_inbox' });
    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('skips a task the role already is delivering', async () => {
    const task = pendingTask('task-active');
    const service = createService({
      initialTasks: [task],
      getSlot: runningSlot,
    });
    service.recordTaskDelivered({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-active',
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    const confirmation = await service.handleTaskServiceNotification({
      kind: 'handoff-committed',
      task,
    });

    expect(confirmation).toEqual({ skipReason: 'already_delivering' });
    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('skips a notification whose task status is no longer pending or acknowledged', async () => {
    const task = pendingTask('task-completed');
    const service = createService({
      initialTasks: [task],
      getSlot: runningSlot,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile');

    const confirmation = await service.handleTaskServiceNotification({
      kind: 'handoff-committed',
      task: { ...task, status: 'completed' as never },
    });

    expect(confirmation).toEqual({ skipReason: 'task_not_deliverable' });
    expect(requestReconcile).not.toHaveBeenCalled();
    service.dispose();
  });

  test('reports not_delivered when reconciliation delivers no task', async () => {
    const task = pendingTask('task-not-delivered');
    const service = createService({
      initialTasks: [task],
      getSlot: runningSlot,
      loadAssignedTaskForAction: async () => ({ kind: 'found' as const, task }),
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

    const confirmation = await service.handleTaskServiceNotification({
      kind: 'handoff-committed',
      task,
    });

    expect(requestReconcile).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'handoff',
    });
    expect(confirmation).toEqual({ deliveredTaskIds: [], skipReason: 'not_delivered' });
    service.dispose();
  });

  test('forwards turn progress with the active task and isFirstForTurn flag', () => {
    let progressHandler: ((event: never) => void) | undefined;
    const handleAgentTurnProgress = vi.fn(async () => undefined);
    const service = createService({
      onTurnProgress: (handler) => {
        progressHandler = handler;
      },
      handleAgentTurnProgress,
    });
    service.recordTaskDelivered({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-progress',
    });

    progressHandler?.({
      chatroomId: 'room-1',
      role: 'builder',
      isFirstForTurn: true,
    } as never);
    progressHandler?.({
      chatroomId: 'room-1',
      role: 'builder',
      isFirstForTurn: false,
    } as never);

    expect(handleAgentTurnProgress).toHaveBeenNthCalledWith(1, {
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-progress',
      isFirstForTurn: true,
    });
    expect(handleAgentTurnProgress).toHaveBeenNthCalledWith(2, {
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-progress',
      isFirstForTurn: false,
    });
    service.dispose();
  });

  test('does not forward turn progress without an active task', () => {
    let progressHandler: ((event: never) => void) | undefined;
    const handleAgentTurnProgress = vi.fn(async () => undefined);
    const service = createService({
      onTurnProgress: (handler) => {
        progressHandler = handler;
      },
      handleAgentTurnProgress,
    });

    progressHandler?.({
      chatroomId: 'room-1',
      role: 'builder',
      isFirstForTurn: true,
    } as never);

    expect(handleAgentTurnProgress).not.toHaveBeenCalled();
    service.dispose();
  });

  test('forgets a stale task when the authoritative task is missing', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const task = pendingTask('task-stale-handoff');
      const forgetStaleTask = vi.fn();
      const service = createService({
        initialTasks: [task],
        getSlot: runningSlot,
        loadAssignedTaskForAction: async () => ({ kind: 'missing' as const }),
        forgetStaleTask,
      });
      const requestReconcile = vi.spyOn(service, 'requestReconcile');

      const confirmation = await service.handleTaskServiceNotification({
        kind: 'handoff-committed',
        task,
      });

      expect(confirmation).toEqual({ skipReason: 'authoritative_task_missing' });
      expect(forgetStaleTask).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-stale-handoff',
      });
      expect(requestReconcile).not.toHaveBeenCalled();
      expect(consoleWarn).toHaveBeenCalledWith(
        '[NativeDelivery:stale-task] chatroom=room-1 role=builder task=task-stale-handoff reason=handoff_authoritative_task_missing'
      );
      service.dispose();
    } finally {
      consoleWarn.mockRestore();
    }
  });

  test('keeps a feed task when authoritative hydration reports a stale revision', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const task = pendingTask('task-stale-revision');
      const forgetStaleTask = vi.fn();
      const service = createService({
        initialTasks: [task],
        getSlot: runningSlot,
        loadAssignedTaskForAction: async () => ({ kind: 'stale_revision' as const }),
        forgetStaleTask,
      });
      const requestReconcile = vi.spyOn(service, 'requestReconcile');

      await service.handleTaskServiceNotification({
        kind: 'feed-changed',
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [task],
      });

      expect(forgetStaleTask).not.toHaveBeenCalled();
      expect(requestReconcile).not.toHaveBeenCalled();
      expect(consoleWarn).not.toHaveBeenCalled();
      service.dispose();
    } finally {
      consoleWarn.mockRestore();
    }
  });

  test('validates a feed notification against the local row revision', async () => {
    const feedTask = pendingTask('task-feed-lag');
    const localTask = {
      ...feedTask,
      status: 'acknowledged' as const,
      updatedAt: 500,
    };
    const inbox = new TaskInboxState();
    inbox.upsert([localTask]);
    const loadAssignedTaskForAction = vi.fn(async () => ({
      kind: 'found' as const,
      task: localTask,
    }));
    const service = createService({
      taskInboxState: inbox,
      getSlot: runningSlot,
      loadAssignedTaskForAction,
    });
    const requestReconcile = vi.spyOn(service, 'requestReconcile').mockResolvedValue([]);

    await service.handleTaskServiceNotification({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [feedTask],
    });

    expect(loadAssignedTaskForAction).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-feed-lag',
      expectedRevision: { status: 'acknowledged', updatedAt: 500 },
    });
    expect(requestReconcile).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      source: 'feed-changed',
    });
    service.dispose();
  });

  test('recoverStoppedRole rejects with a tagged error when no gate is prepared', async () => {
    const service = createService();

    await expect(
      service.recoverStoppedRole({ chatroomId: 'room-1', role: 'builder', mode: 'automatic' })
    ).rejects.toMatchObject({
      _tag: 'RoleRecoveryGateMissingError',
      message: 'role recovery gate not prepared for builder@room-1',
    });
    service.dispose();
  });

  test('recoverStoppedRole rejects with RoleRecoveryFailedError carrying the cause message', async () => {
    const service = createService({
      recoverInFlightTasks: vi.fn(async () => {
        throw new Error('backend unavailable');
      }),
    });
    await service.prepareRoleRecovery({ chatroomId: 'room-1', role: 'builder' });

    await expect(
      service.recoverStoppedRole({ chatroomId: 'room-1', role: 'builder', mode: 'automatic' })
    ).rejects.toMatchObject({
      _tag: 'RoleRecoveryFailedError',
      message: 'backend unavailable',
    });
    service.dispose();
  });

  test('logs a warning when turn-progress handling rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let progressHandler: ((event: never) => void) | undefined;
      const service = createService({
        getSlot: runningSlot,
        onTurnProgress: (handler) => {
          progressHandler = handler;
        },
        handleAgentTurnProgress: vi.fn(async () => {
          throw new Error('progress failed');
        }),
      });
      service.recordTaskDelivered({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

      progressHandler?.({
        chatroomId: 'room-1',
        role: 'builder',
        isFirstForTurn: true,
      } as never);

      await vi.waitFor(() =>
        expect(warn.mock.calls.join('\n')).toContain('turn-progress handling failed')
      );
      expect(warn.mock.calls.join('\n')).toContain('progress failed');
      service.dispose();
    } finally {
      warn.mockRestore();
    }
  });
});
