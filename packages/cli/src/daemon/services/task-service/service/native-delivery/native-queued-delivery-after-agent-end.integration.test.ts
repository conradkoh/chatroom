/**
 * Daemon native delivery after agent_end + queue promotion — integration test
 *
 * Uses mocked harness (no real LLM calls). Included in default `pnpm test` suite.
 * Uses snapshot/participant shape produced by backend integration test.
 * Wires NativeTaskDeliveryCoordinator → runNativeInjectionEffect → resumeTurn.
 */

import { NATIVE_DELIVERY_SLOT_WAIT_MS } from '@workspace/backend/config/reliability.js';
import type { Id } from '@workspace/backend/convex/_generated/dataModel.js';
import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { NATIVE_TASK_INJECTED_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import { resolveSessionAugmentationForTask } from '@workspace/backend/src/domain/handoff/parse-session-augmentation.js';
import { getFunctionName } from 'convex/server';
import { Effect } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import { NativeTaskDeliveryCoordinator } from './native-task-delivery-coordinator.js';
import {
  createTaskState,
  taskDocToSignal,
  type TaskFixtureDoc,
} from './test-fixtures/task-fixture.js';
import { withTestTaskService } from './test-task-service.js';
import { api } from '../../../../../api.js';
import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';
import {
  createRestartOrchestratorInFlight,
  runRestartOrchestrator,
} from '../../../../domain/usecase/restart-orchestrator.js';
import { createRestartOrchestratorDeps } from '../../../../entry/bridge/restart-orchestrator-bridge.js';
import type { DaemonAgentProcessManagerServiceShape } from '../../../../entry/daemon-services.js';
import { TaskInboxState } from '../../../../infrastructure/inbox/task-inbox-state.js';
import {
  AgentWorkManager,
  createAgentProcessManagerService,
  createAgentTaskStateService,
  type AgentKey,
  type AgentProcessSlotView,
  type AgentStartedHandler,
  type AgentProcessManagerExecutionPort,
  type AgentWorkManagerTaskService,
  type SerializedAgentOperationContext,
  type SerializedAgentOperationOptions,
  type SerializedAgentOperations,
} from '../../../agent-process-service/index.js';
import type { NativeDeliverySessionHandles } from '../../../service-interfaces.js';
import { buildNativeInjectionPrompt, shouldDeliverNativeTask } from '../../index.js';

type NativeTaskDeliverySessionDeps = NativeDeliverySessionHandles & { convexUrl: string };

const HARNESS_SESSION_ID = 'harness-session-post-agent-end';
const MACHINE_ID = 'machine-native-queued-delivery';
const SESSION_ID = 'session-native-queued-delivery';

function makePostAgentEndSnapshotDoc(overrides: Partial<TaskFixtureDoc> = {}): TaskFixtureDoc {
  const now = 1_700_000_000_000;
  return {
    machineId: MACHINE_ID,
    taskId: 'task_promoted' as Id<'chatroom_tasks'>,
    chatroomId: 'room_1' as Id<'chatroom_rooms'>,
    role: 'builder',
    taskStatus: 'pending',
    taskAssignedTo: 'builder',
    taskCreatedAt: now,
    taskUpdatedAt: now,
    agentHarness: 'cursor-sdk',
    workingDir: '/test/workspace',
    configUpdatedAt: now,
    revisionKey: 'revision-key',
    ...overrides,
  };
}

function makeFullTaskFromSnapshot(
  row: NonNullable<ReturnType<ReturnType<typeof createTaskState>['mergeSignal']>>
): AssignedTaskWithContent {
  return {
    ...row,
    taskContent: '## Goal\nQueued follow-up after agent_end',
  };
}

function makeNativeSlot(state: 'idle' | 'running', pid?: number) {
  return {
    state,
    ...(pid === undefined ? {} : { pid }),
    harness: 'cursor-sdk',
    model: 'test-model',
    workingDir: '/test/workspace',
    ...(state === 'running'
      ? { harnessSessionId: `${HARNESS_SESSION_ID}-${pid}`, nativeTurnPhase: 'idle' as const }
      : {}),
  };
}

describe('native queued delivery after agent_end', () => {
  test('recovered pending tasks wait through stop and boot until explicit start', async () => {
    const chatroomId = 'room_1';
    const builderSnapshot = createTaskState();
    builderSnapshot.replaceAll([]);
    const builderTask = builderSnapshot.mergeSignal(
      taskDocToSignal(
        makePostAgentEndSnapshotDoc({
          taskId: 'task_builder_recovered' as Id<'chatroom_tasks'>,
          taskStatus: 'in_progress',
          role: 'builder',
          taskAssignedTo: 'builder',
        })
      )
    )!;
    const reviewerSnapshot = createTaskState();
    reviewerSnapshot.replaceAll([]);
    const reviewerTask = reviewerSnapshot.mergeSignal(
      taskDocToSignal(
        makePostAgentEndSnapshotDoc({
          taskId: 'task_reviewer_running' as Id<'chatroom_tasks'>,
          role: 'reviewer',
          taskAssignedTo: 'reviewer',
        })
      )
    )!;
    const inbox = new TaskInboxState();
    inbox.replace([builderTask, reviewerTask]);
    const backendStatuses = new Map<string, string>([
      [builderTask.taskId, 'in_progress'],
      [reviewerTask.taskId, 'pending'],
    ]);
    const claims = vi.fn(async (args: Record<string, unknown>) => {
      const taskId = String(args.taskId);
      expect(backendStatuses.get(taskId)).toBe('pending');
      backendStatuses.set(taskId, 'in_progress');
    });
    const resumeTurnForSlot = vi.fn(async (_args: Record<string, unknown>) => undefined);
    const slotByRole = new Map<string, ReturnType<typeof makeNativeSlot>>([
      ['builder', makeNativeSlot('running', 201)],
      ['reviewer', makeNativeSlot('running', 202)],
    ]);
    const stopIntent = new Set<string>(['builder']);
    let acquireCalls = 0;
    let startCalls = 0;
    let startedListener: ((event: never) => Promise<unknown>) | undefined;
    let taskListener:
      | ((notification: {
          kind: 'feed-changed' | 'periodic-reconcile';
          chatroomId?: never;
          role?: never;
          tasks?: never;
          task?: never;
        }) => Promise<unknown>)
      | undefined;
    const serviceExecution = {
      runSerializedForAgent: async (_key: unknown, op: () => Promise<unknown>) => op(),
      ensureRunning: async () => {
        startCalls += 1;
        throw new Error('autonomous start must not run');
      },
      stop: async () => ({ success: true }),
      handleExit: async () => undefined,
      reset: async () => undefined,
      getSlot: (_room: string, role: string) => slotByRole.get(role),
      isStopRequested: (_room: string, role: string) => stopIntent.has(role),
      listActive: () => [],
      clearStuckStoppingSlot: async () => false,
      whenTurnEndsIdle: async () => undefined,
      resumeTurnForSlot,
      subscribeAgentTurnEnded: () => () => undefined,
      subscribeAgentStarted: () => () => undefined,
      subscribeAgentSessionLost: () => () => undefined,
      subscribeAgentTurnProgress: () => () => undefined,
    };
    const commandBus = { send: vi.fn(async () => undefined) };
    const notifier = { subscribe: () => () => undefined };
    const createProcessManager = () =>
      createAgentProcessManagerService({
        execution: serviceExecution as never,
        commandBus: commandBus as never,
        notifier: notifier as never,
      });
    const processManager = createProcessManager();
    const assignedById = new Map([
      [builderTask.taskId, makeFullTaskFromSnapshot(builderTask)],
      [reviewerTask.taskId, makeFullTaskFromSnapshot(reviewerTask)],
    ]);
    const backend = {
      mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
        const taskId = typeof args.taskId === 'string' ? args.taskId : undefined;
        if (taskId && backendStatuses.get(taskId) === 'pending') {
          await claims(args);
        }
        return { cleared: true, recorded: true, processed: true, marked: true };
      }),
      query: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
        if ('machineId' in args && 'taskId' in args && !('chatroomId' in args)) {
          return assignedById.get(String(args.taskId)) ?? null;
        }
        if ('chatroomId' in args && 'taskId' in args) return { fullCliOutput: 'DELIVERY OUTPUT' };
        throw new Error(`Unexpected query with keys: ${Object.keys(args).join(',')}`);
      }),
    };
    const taskService = {
      subscribe: (listener: Parameters<AgentWorkManagerTaskService['subscribe']>[0]) => {
        taskListener = listener as unknown as typeof taskListener;
        return () => {
          taskListener = undefined;
        };
      },
      recoverInFlightTasks: vi.fn(
        async (args: { chatroomId?: string; role?: string; mode: 'automatic' | 'explicit' }) => {
          expect(slotByRole.get(args.role ?? '')?.state).toBe('running');
          backendStatuses.set(builderTask.taskId, 'pending');
          inbox.markStatus(chatroomId, 'builder', builderTask.taskId, 'pending', 1_700_000_000_001);
          slotByRole.set('builder', makeNativeSlot('idle'));
          return { released: 1, skipped: 0 };
        }
      ),
      loadAssignedTaskForAction: vi.fn(async ({ taskId }: { taskId: string }) => {
        const task = assignedById.get(taskId);
        return task ? { kind: 'found' as const, task } : { kind: 'missing' as const };
      }),
      recordDeliveryFailure: vi.fn(),
      clearDeliveryFailure: vi.fn(),
      recordTurnFailure: vi.fn(async () => ({ attempts: 1, parked: false })),
      markTurnFailureReleasePending: vi.fn(),
      clearTurnFailureReleasePending: vi.fn(),
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'nudge' as const })),
      confirmNudgeSent: vi.fn(),
      resetTurnTracking: vi.fn(),
      releaseTaskAfterTurnFailure: vi.fn(),
      getLatestHandoff: vi.fn(async () => null),
      clearRoleHandoff: vi.fn(async () => undefined),
      isRedeliveryExhausted: vi.fn(() => false),
      clearRedeliveryTracking: vi.fn(),
      forgetStaleTask: vi.fn(),
      clearRoleDeliveryState: vi.fn(),
      reconcileTasksFromBackend: vi.fn(async () => undefined),
      rehydrateRoleTasks: vi.fn(async () => []),
      handleAgentTurnProgress: vi.fn(),
      getTaskWorkEvidence: vi.fn(() => undefined),
      claimTaskForDelivery: vi.fn((args: { taskId: string }) =>
        claims(args as Record<string, unknown>)
      ),
    } satisfies AgentWorkManagerTaskService;
    const configurationService = {
      get: (_room: string, _role: string) => ({
        agentHarness: 'cursor-sdk',
        model: 'test-model',
        workingDir: '/test/workspace',
      }),
    };
    const createWorkManager = (
      state: TaskInboxState,
      managerService: ReturnType<typeof createProcessManager>
    ) =>
      new AgentWorkManager({
        configurationService: configurationService as never,
        agentMgr: {
          getSlot: (_room: string, role: string) => slotByRole.get(role),
          isStopRequested: (_room: string, role: string) => stopIntent.has(role),
          resumeTurnForSlot: (args: never) => Effect.promise(() => resumeTurnForSlot(args)),
          subscribeAgentStarted: (listener: (event: never) => Promise<unknown>) => {
            startedListener = listener;
            return () => {
              startedListener = undefined;
            };
          },
          subscribeAgentTurnEnded: () => () => undefined,
          subscribeAgentSessionLost: () => () => undefined,
          subscribeAgentTurnProgress: () => () => undefined,
          subscribeAgentPresenceChanged: () => () => undefined,
          listAllSlots: () => [],
        } as never,
        runSerializedForAgent: managerService.runSerializedForAgent.bind(managerService),
        acquireNativeDeliverySlot: async (input) => {
          acquireCalls += 1;
          return managerService.acquireNativeDeliverySlot(input);
        },
        sessionDeps: {
          sessionId: SESSION_ID,
          convexUrl: 'http://test:3210',
          machineId: MACHINE_ID,
          backend,
        } as never,
        machineId: MACHINE_ID,
        taskInboxState: state,
        agentTaskState: createAgentTaskStateService(),
        lifecycleOutbox: { enqueue: async () => undefined },
        resetProcessScope: async () => undefined,
        taskService,
      });
    const feedChanged = (role: string, tasks: readonly unknown[]) => ({
      kind: 'feed-changed' as const,
      chatroomId,
      role,
      tasks,
    });
    const periodic = (task: typeof builderTask) => ({ kind: 'periodic-reconcile' as const, task });
    const builderPending = () => inbox.getForRole(chatroomId, 'builder', builderTask.taskId);

    const manager = createWorkManager(inbox, processManager);
    await manager.prepareRoleRecovery({ chatroomId, role: 'builder' });
    await manager.recoverStoppedRole({ chatroomId, role: 'builder', mode: 'explicit' });
    expect(backendStatuses.get(builderTask.taskId)).toBe('pending');
    expect(builderPending()?.status).toBe('pending');

    await taskListener!(feedChanged('builder', [builderPending()!]) as never);
    await taskListener!(feedChanged('builder', [builderPending()!]) as never);
    await taskListener!(periodic(builderPending()!) as never);
    expect(acquireCalls).toBe(0);
    expect(startCalls).toBe(0);
    expect(claims).not.toHaveBeenCalled();
    expect(resumeTurnForSlot).not.toHaveBeenCalled();
    expect(builderPending()?.status).toBe('pending');

    await manager.disposeAndDrain();
    const bootInbox = new TaskInboxState();
    bootInbox.replace(inbox.listAll());
    const bootProcessManager = createProcessManager();
    const bootManager = createWorkManager(bootInbox, bootProcessManager);
    await taskListener!(
      feedChanged('builder', [
        bootInbox.getForRole(chatroomId, 'builder', builderTask.taskId)!,
      ]) as never
    );
    await taskListener!(
      periodic(bootInbox.getForRole(chatroomId, 'builder', builderTask.taskId)!) as never
    );
    expect(bootInbox.getForRole(chatroomId, 'builder', builderTask.taskId)?.status).toBe('pending');
    expect(acquireCalls).toBe(0);
    expect(startCalls).toBe(0);

    await taskListener!(feedChanged('reviewer', [reviewerTask]) as never);
    await vi.waitFor(() => expect(resumeTurnForSlot).toHaveBeenCalledTimes(1));
    expect(resumeTurnForSlot.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ role: 'reviewer' })
    );
    expect(backendStatuses.get(builderTask.taskId)).toBe('pending');
    expect(claims).toHaveBeenCalledTimes(1);

    slotByRole.set('builder', makeNativeSlot('running', 203));
    stopIntent.delete('builder');
    await startedListener!({ chatroomId, role: 'builder', reason: 'user.start' } as never);
    await vi.waitFor(() => expect(resumeTurnForSlot).toHaveBeenCalledTimes(2));
    expect(resumeTurnForSlot.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ role: 'builder' })
    );
    expect(claims).toHaveBeenCalledTimes(2);
    expect(backendStatuses.get(builderTask.taskId)).toBe('in_progress');
    expect(startCalls).toBe(0);
    expect(taskService).toBeDefined();
    await bootManager.disposeAndDrain();
  });

  test.each([
    { registryState: 'ready', oldHarness: 'claude-sdk', startNewSession: false },
    { registryState: 'syncing', oldHarness: 'claude-sdk', startNewSession: false },
    { registryState: 'ready', oldHarness: 'codex-sdk', startNewSession: false },
    { registryState: 'ready', oldHarness: 'claude-sdk', startNewSession: true },
  ] as const)(
    'separate user.start uses the running configuration while the registry lags ($registryState, $oldHarness, new session: $startNewSession)',
    async ({ registryState, oldHarness, startNewSession }) => {
      const chatroomId = 'room_1';
      const role = 'builder';
      const staleConfig = {
        agentHarness: oldHarness,
        model: 'old-model',
        workingDir: '/test/workspace',
      };
      const runningConfig = {
        ...staleConfig,
        agentHarness: 'codex-sdk',
        model: 'new-model',
      } as const;
      // Omit the directory to keep this a permanent role task without an ephemeral override.
      const taskDoc = makePostAgentEndSnapshotDoc({ taskStatus: 'in_progress' });
      delete taskDoc.workingDir;
      const snapshot = createTaskState();
      const task = snapshot.mergeSignal(taskDocToSignal(taskDoc))!;
      expect(task.assignee).toBeUndefined();
      const taskWithContent = {
        ...makeFullTaskFromSnapshot(task),
        ...(startNewSession ? { startInNewSession: true } : {}),
      };
      const inbox = new TaskInboxState();
      inbox.replace([task]);
      let backendStatus = task.status;
      const claims = vi.fn(async (args: Record<string, unknown>) => {
        expect(args.taskId).toBe(task.taskId);
        expect(backendStatus).toBe('pending');
        backendStatus = 'acknowledged';
      });
      const reads = vi.fn(async (args: Record<string, unknown>) => {
        expect(args.taskId).toBe(task.taskId);
        expect(backendStatus).toBe('acknowledged');
        backendStatus = 'in_progress';
        return { status: backendStatus };
      });
      const backend = {
        mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
          const endpoint = getFunctionName(fn as never);
          if (endpoint === getFunctionName(api.tasks.claimTask)) return claims(args);
          if (endpoint === getFunctionName(api.tasks.readTask)) return reads(args);
          return { cleared: true, recorded: true, marked: true };
        }),
        query: vi.fn(async (fn: unknown) => {
          const endpoint = getFunctionName(fn as never);
          if (endpoint === getFunctionName(api.machines.getAssignedTaskForAction)) {
            return { ...taskWithContent, status: backendStatus };
          }
          if (endpoint === getFunctionName(api.messages.getTaskDeliveryPrompt)) {
            return { fullCliOutput: 'START OUTPUT' };
          }
          throw new Error(`Unexpected query: ${endpoint}`);
        }),
      };
      let slot: AgentProcessSlotView = {
        ...makeNativeSlot('running', 401),
        harness: oldHarness,
        model: staleConfig.model,
      };
      let stopped = false;
      let startedListener: AgentStartedHandler | undefined;
      // Simulate the agent reading its task after it accepts the injected prompt.
      const resumeTurnForSlot = vi.fn(async () => {
        await backend.mutation(api.tasks.readTask, {
          sessionId: SESSION_ID,
          chatroomId,
          role,
          taskId: task.taskId,
        });
      });
      const execution: AgentProcessManagerExecutionPort = {
        runSerializedForAgent: async (_key, operation) => operation(),
        probeStart: async () => ({ ok: true }),
        ensureRunning: vi.fn(async (input) => {
          stopped = false;
          slot = {
            ...makeNativeSlot('running', 402),
            harness: input.agentHarness,
            model: input.model,
            workingDir: input.workingDir,
          };
          return { success: true, pid: slot.pid };
        }),
        stop: async () => {
          stopped = true;
          slot = { ...slot, state: 'idle', pid: undefined };
          return { success: true };
        },
        handleExit: async () => undefined,
        reset: async () => undefined,
        getSlot: () => slot,
        isStopRequested: () => stopped,
        listActive: () => [],
        clearStuckStoppingSlot: async () => false,
        whenTurnEndsIdle: async () => undefined,
        resumeTurnForSlot,
        subscribeAgentStarted: (listener) => {
          startedListener = listener;
          return () => {
            startedListener = undefined;
          };
        },
        subscribeAgentTurnEnded: () => () => undefined,
        subscribeAgentSessionLost: () => () => undefined,
        subscribeAgentTurnProgress: () => () => undefined,
      };
      const managerService = createAgentProcessManagerService({
        execution,
        commandBus: { send: vi.fn() } as never,
        notifier: { subscribe: () => () => undefined } as never,
      });
      const taskService = {
        subscribe: () => () => undefined,
        recoverInFlightTasks: vi.fn(async () => {
          expect(stopped).toBe(true);
          backendStatus = 'pending';
          inbox.markStatus(chatroomId, role, task.taskId, 'pending', task.updatedAt + 1);
          return { released: 1, skipped: 0 };
        }),
        loadAssignedTaskForAction: vi.fn(async () => ({
          kind: 'found' as const,
          task: { ...taskWithContent, status: backendStatus },
        })),
        recordDeliveryFailure: vi.fn(),
        clearDeliveryFailure: vi.fn(),
        recordTurnFailure: vi.fn(async () => ({ attempts: 1, parked: false })),
        markTurnFailureReleasePending: vi.fn(),
        clearTurnFailureReleasePending: vi.fn(),
        decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'nudge' as const })),
        confirmNudgeSent: vi.fn(),
        resetTurnTracking: vi.fn(),
        releaseTaskAfterTurnFailure: vi.fn(),
        getLatestHandoff: vi.fn(async () => null),
        clearRoleHandoff: vi.fn(async () => undefined),
        isRedeliveryExhausted: vi.fn(() => false),
        clearRedeliveryTracking: vi.fn(),
        forgetStaleTask: vi.fn(),
        clearRoleDeliveryState: vi.fn(),
        reconcileTasksFromBackend: vi.fn(async () => undefined),
        rehydrateRoleTasks: vi.fn(async () => []),
        handleAgentTurnProgress: vi.fn(),
        getTaskWorkEvidence: vi.fn(() => undefined),
        claimTaskForDelivery: vi.fn((args: { taskId: string }) =>
          claims(args as Record<string, unknown>)
        ),
      } satisfies AgentWorkManagerTaskService;
      const acquireNativeDeliverySlot = vi.fn(managerService.acquireNativeDeliverySlot);
      const configurationService = {
        get: () => staleConfig,
        state: () => registryState,
      };
      const workManager = new AgentWorkManager({
        configurationService: configurationService as never,
        agentMgr: {
          ...execution,
          resumeTurnForSlot: () => Effect.promise(resumeTurnForSlot),
          subscribeAgentPresenceChanged: () => () => undefined,
          listAllSlots: () => [],
        } as never,
        runSerializedForAgent: managerService.runSerializedForAgent.bind(managerService),
        acquireNativeDeliverySlot,
        sessionDeps: {
          sessionId: SESSION_ID,
          convexUrl: 'http://test:3210',
          machineId: MACHINE_ID,
          backend,
        } as never,
        machineId: MACHINE_ID,
        taskInboxState: inbox,
        agentTaskState: createAgentTaskStateService(),
        lifecycleOutbox: { enqueue: async () => undefined },
        resetProcessScope: async () => undefined,
        taskService,
      });
      try {
        await workManager.prepareRoleRecovery({ chatroomId, role });
        await execution.stop({ chatroomId, role, reason: 'user.stop' });
        await workManager.recoverStoppedRole({ chatroomId, role, mode: 'explicit' });
        await workManager.requestReconcile({ chatroomId, role, source: 'periodic-reconcile' });
        expect(backendStatus).toBe('pending');
        expect(inbox.getForRole(chatroomId, role, task.taskId)?.status).toBe('pending');
        expect(acquireNativeDeliverySlot).not.toHaveBeenCalled();
        expect(claims).not.toHaveBeenCalled();
        expect(resumeTurnForSlot).not.toHaveBeenCalled();
        expect(execution.ensureRunning).not.toHaveBeenCalled();

        await execution.ensureRunning({
          chatroomId,
          role,
          ...runningConfig,
          reason: 'user.start',
          wantResume: false,
        });
        await startedListener!({ chatroomId, role, reason: 'user.start' });
        await vi.waitFor(() => expect(acquireNativeDeliverySlot).toHaveBeenCalledTimes(1));
        expect(acquireNativeDeliverySlot).toHaveBeenCalledExactlyOnceWith({
          chatroomId,
          role,
          timeoutMs: NATIVE_DELIVERY_SLOT_WAIT_MS,
        });
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
        expect(claims).toHaveBeenCalledTimes(1);
        expect(resumeTurnForSlot).toHaveBeenCalledTimes(1);
        expect(backendStatus).toBe('in_progress');
        expect(execution.ensureRunning).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ ...runningConfig, reason: 'user.start' })
        );
        if (startNewSession) {
          expect(execution.ensureRunning).toHaveBeenCalledTimes(2);
          expect(execution.ensureRunning).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ ...runningConfig, reason: 'daemon.respawn' })
          );
        } else {
          expect(execution.ensureRunning).toHaveBeenCalledTimes(1);
        }
        expect(configurationService.get()).toEqual(staleConfig);
        expect(configurationService.state()).toBe(registryState);
      } finally {
        await workManager.disposeAndDrain();
      }
    }
  );

  test('explicit user.restart delivers one pending task after the process is ready', async () => {
    const chatroomId = 'room_1';
    const role = 'builder';
    const taskSnapshot = createTaskState();
    taskSnapshot.replaceAll([]);
    const task = taskSnapshot.mergeSignal(
      taskDocToSignal(
        makePostAgentEndSnapshotDoc({
          taskId: 'task_restart_pending' as Id<'chatroom_tasks'>,
          taskStatus: 'pending',
        })
      )
    )!;
    const taskWithContent = makeFullTaskFromSnapshot(task);
    const inbox = new TaskInboxState();
    inbox.replace([task]);
    const backendStatuses = new Map<string, string>([[task.taskId, 'pending']]);
    const claims = vi.fn(async (args: Record<string, unknown>) => {
      expect(backendStatuses.get(String(args.taskId))).toBe('pending');
      backendStatuses.set(task.taskId, 'in_progress');
    });
    const resumeTurnForSlot = vi.fn(async (_args: Record<string, unknown>) => undefined);
    const slot = { current: makeNativeSlot('idle') };
    const stopIntent = new Set([role]);
    let acquiredSlots = 0;
    let taskListener:
      | ((notification: {
          kind: 'feed-changed' | 'periodic-reconcile';
          chatroomId?: never;
          role?: never;
          tasks?: never;
          task?: never;
        }) => Promise<unknown>)
      | undefined;
    const logEvents: Record<string, unknown>[] = [];
    // Records the lifecycle calls in order: the restart stop goes through
    // workManager.stopRole (execution.stop), then the orchestrator spawns.
    const lifecycleCalls: string[] = [];
    const backend = {
      mutation: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
        if (typeof args.taskId === 'string' && backendStatuses.get(args.taskId) === 'pending') {
          await claims(args);
        }
        return { cleared: true, recorded: true, processed: true, marked: true };
      }),
      query: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
        if ('machineId' in args && 'taskId' in args && !('chatroomId' in args)) {
          return taskWithContent;
        }
        if ('chatroomId' in args && 'taskId' in args) return { fullCliOutput: 'RESTART OUTPUT' };
        throw new Error(`Unexpected query with keys: ${Object.keys(args).join(',')}`);
      }),
    };
    const execution = {
      runSerializedForAgent: async (_key: unknown, operation: () => Promise<unknown>) =>
        operation(),
      ensureRunning: async () => {
        throw new Error('delivery acquisition must not autonomously start a process');
      },
      stop: async () => {
        lifecycleCalls.push('stop');
        return { success: true };
      },
      handleExit: async () => undefined,
      reset: async () => undefined,
      getSlot: () => slot.current,
      isStopRequested: () => stopIntent.has(role),
      listActive: () =>
        slot.current.state === 'running' ? [{ chatroomId, role, slot: slot.current }] : [],
      clearStuckStoppingSlot: async () => false,
      whenTurnEndsIdle: async () => undefined,
      resumeTurnForSlot,
      subscribeAgentTurnEnded: () => () => undefined,
      subscribeAgentStarted: () => () => undefined,
      subscribeAgentSessionLost: () => () => undefined,
      subscribeAgentTurnProgress: () => () => undefined,
    };
    const managerService = createAgentProcessManagerService({
      execution: execution as never,
      commandBus: { send: vi.fn() } as never,
      notifier: { subscribe: () => () => undefined } as never,
    });
    const taskService = {
      subscribe: (listener: Parameters<AgentWorkManagerTaskService['subscribe']>[0]) => {
        taskListener = listener as unknown as typeof taskListener;
        return () => {
          taskListener = undefined;
        };
      },
      recoverInFlightTasks: vi.fn(
        async (args: { chatroomId?: string; role?: string; mode: 'automatic' | 'explicit' }) => {
          expect(args).toEqual({ chatroomId, role, mode: 'explicit' });
          expect(slot.current.state).toBe('idle');
          expect(inbox.getForRole(chatroomId, role, task.taskId)?.status).toBe('pending');
          return { released: 0, skipped: 0 };
        }
      ),
      loadAssignedTaskForAction: vi.fn(async () => ({
        kind: 'found' as const,
        task: taskWithContent,
      })),
      recordDeliveryFailure: vi.fn(),
      clearDeliveryFailure: vi.fn(),
      recordTurnFailure: vi.fn(async () => ({ attempts: 1, parked: false })),
      markTurnFailureReleasePending: vi.fn(),
      clearTurnFailureReleasePending: vi.fn(),
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'nudge' as const })),
      confirmNudgeSent: vi.fn(),
      resetTurnTracking: vi.fn(),
      releaseTaskAfterTurnFailure: vi.fn(),
      getLatestHandoff: vi.fn(async () => null),
      clearRoleHandoff: vi.fn(async () => undefined),
      isRedeliveryExhausted: vi.fn(() => false),
      clearRedeliveryTracking: vi.fn(),
      forgetStaleTask: vi.fn(),
      clearRoleDeliveryState: vi.fn(),
      reconcileTasksFromBackend: vi.fn(async () => undefined),
      rehydrateRoleTasks: vi.fn(async () => []),
      handleAgentTurnProgress: vi.fn(),
      getTaskWorkEvidence: vi.fn(() => undefined),
      claimTaskForDelivery: vi.fn((args: { taskId: string }) =>
        claims(args as Record<string, unknown>)
      ),
    } satisfies AgentWorkManagerTaskService;
    const workManager = new AgentWorkManager({
      configurationService: {
        get: () => ({
          agentHarness: 'cursor-sdk',
          model: 'test-model',
          workingDir: '/test/workspace',
        }),
      } as never,
      agentMgr: {
        getSlot: () => slot.current,
        isStopRequested: () => stopIntent.has(role),
        resumeTurnForSlot: (args: never) => Effect.promise(() => resumeTurnForSlot(args)),
        subscribeAgentStarted: () => () => undefined,
        subscribeAgentTurnEnded: () => () => undefined,
        subscribeAgentSessionLost: () => () => undefined,
        subscribeAgentTurnProgress: () => () => undefined,
        subscribeAgentPresenceChanged: () => () => undefined,
        listAllSlots: () => [],
      } as never,
      runSerializedForAgent: managerService.runSerializedForAgent.bind(managerService),
      acquireNativeDeliverySlot: async (input) => {
        acquiredSlots += 1;
        return managerService.acquireNativeDeliverySlot(input);
      },
      sessionDeps: {
        sessionId: SESSION_ID,
        convexUrl: 'http://test:3210',
        machineId: MACHINE_ID,
        backend,
      } as never,
      machineId: MACHINE_ID,
      taskInboxState: inbox,
      agentTaskState: createAgentTaskStateService(),
      lifecycleOutbox: { enqueue: async (fact) => logEvents.push(fact as Record<string, unknown>) },
      resetProcessScope: async () => undefined,
      taskService: taskService,
    });
    const feedChanged = {
      kind: 'feed-changed' as const,
      chatroomId,
      role,
      tasks: [task],
    };
    const session = {
      sessionId: SESSION_ID,
      machineId: MACHINE_ID,
      convexUrl: 'http://test:3210',
      backend,
      logEvent: async (event: Record<string, unknown>) => {
        logEvents.push(event);
      },
    };

    await taskListener!(feedChanged as never);
    await taskListener!({ kind: 'periodic-reconcile', task } as never);
    expect(inbox.getForRole(chatroomId, role, task.taskId)?.status).toBe('pending');
    expect(backendStatuses.get(task.taskId)).toBe('pending');
    expect(acquiredSlots).toBe(0);
    expect(claims).not.toHaveBeenCalled();
    expect(resumeTurnForSlot).not.toHaveBeenCalled();

    await runRestartOrchestrator(
      createRestartOrchestratorDeps({
        session,
        agentMgr: { getSlot: () => slot.current, isProcessPidAlive: () => true } as never,
        runSerializedForAgent: async (
          _key: AgentKey,
          _options: SerializedAgentOperationOptions,
          operation: (
            ops: SerializedAgentOperations,
            context: SerializedAgentOperationContext
          ) => Promise<unknown>
        ) =>
          operation(
            {
              probeStart: async () => ({ ok: true }),
              stopAgent: async () => {
                lifecycleCalls.push('stop');
                slot.current = makeNativeSlot('idle');
                return { success: true };
              },
              startAgent: async (input) => {
                lifecycleCalls.push('start');
                expect(input.reason).toBe(AgentStartReasonCode.USER_RESTART);
                stopIntent.delete(role);
                slot.current = makeNativeSlot('running', 301);
                return { success: true, pid: 301 };
              },
            },
            { signal: new AbortController().signal }
          ),
        nativeDelivery: workManager,
        inFlight: createRestartOrchestratorInFlight(),
      } as never),
      {
        chatroomId,
        role,
        agentHarness: 'cursor-sdk',
        model: 'test-model',
        workingDir: '/test/workspace',
        correlationId: 'restart-pending-task',
        wantResume: false,
      }
    );

    expect(lifecycleCalls).toEqual(['stop', 'start']);
    expect(taskService.recoverInFlightTasks).toHaveBeenCalledWith({
      chatroomId,
      role,
      mode: 'explicit',
    });
    expect(acquiredSlots).toBe(1);
    expect(claims).toHaveBeenCalledTimes(1);
    expect(resumeTurnForSlot).toHaveBeenCalledTimes(1);
    expect(backendStatuses.get(task.taskId)).toBe('in_progress');
    const restartCompleted = logEvents.find((event) => event.type === 'agent.restartCompleted');
    expect(restartCompleted).toEqual(expect.objectContaining({ deliveredTaskIds: [task.taskId] }));

    await taskListener!(feedChanged as never);
    await taskListener!({ kind: 'periodic-reconcile', task } as never);
    expect(acquiredSlots).toBe(1);
    expect(claims).toHaveBeenCalledTimes(1);
    expect(resumeTurnForSlot).toHaveBeenCalledTimes(1);
    await workManager.disposeAndDrain();
  });

  test('explicit user.restart delivers with the requested config while the registry still hides the previous harness', async () => {
    const chatroomId = 'room_1';
    const role = 'builder';
    const requestedHarness = 'codex-sdk';
    const staleHarness = 'claude-sdk';
    // A permanent (team) task. The fixture adds an ephemeral assignee whenever a
    // working directory is present, and that assignee config would mask the
    // stale registry by forcing its own harness during slot acquisition.
    const permanentTaskDoc = makePostAgentEndSnapshotDoc({
      taskId: 'task_restart_stale_config' as Id<'chatroom_tasks'>,
      taskStatus: 'pending',
    });
    delete permanentTaskDoc.workingDir;
    const taskSnapshot = createTaskState();
    taskSnapshot.replaceAll([]);
    const task = taskSnapshot.mergeSignal(taskDocToSignal(permanentTaskDoc))!;
    expect(task.assignee).toBeUndefined();
    const taskWithContent: AssignedTaskWithContent = {
      ...task,
      taskContent: '## Goal\nDeliver after the user restart',
    };
    const inbox = new TaskInboxState();
    inbox.replace([task]);
    const backendStatuses = new Map<string, string>([[task.taskId, 'pending']]);
    const claims = vi.fn(async (args: Record<string, unknown>) => {
      expect(backendStatuses.get(String(args.taskId))).toBe('pending');
      backendStatuses.set(String(args.taskId), 'in_progress');
    });
    const resumeTurnForSlot = vi.fn(async (_args: Record<string, unknown>) => undefined);
    const slot: { current: ReturnType<typeof makeNativeSlot> } = {
      current: makeNativeSlot('idle'),
    };
    const stopIntent = new Set<string>();
    const harnessStarts: { agentHarness: string; reason: string | undefined }[] = [];
    const logEvents: Record<string, unknown>[] = [];
    const backend = {
      mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
        if (typeof args.taskId === 'string' && backendStatuses.get(args.taskId) === 'pending') {
          await claims(args);
        }
        return {
          cleared: true,
          recorded: true,
          processed: true,
          marked: true,
          status: 'in_progress',
        };
      }),
      query: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
        if ('machineId' in args && 'taskId' in args && !('chatroomId' in args)) {
          return taskWithContent;
        }
        if ('chatroomId' in args && 'taskId' in args) return { fullCliOutput: 'RESTART OUTPUT' };
        throw new Error(`Unexpected query with keys: ${Object.keys(args).join(',')}`);
      }),
    };
    const startHarness = (input: { agentHarness: string; reason?: string }, pid: number) => {
      harnessStarts.push({ agentHarness: input.agentHarness, reason: input.reason });
      stopIntent.delete(role);
      slot.current = { ...makeNativeSlot('running', pid), harness: input.agentHarness };
      return { success: true, pid };
    };
    const execution = {
      runSerializedForAgent: async (_key: unknown, operation: () => Promise<unknown>) =>
        operation(),
      ensureRunning: async (input: { agentHarness: string; reason?: string }) =>
        startHarness(input, 302),
      probeStart: async () => ({ ok: true }),
      stop: async () => {
        slot.current = makeNativeSlot('idle');
        return { success: true };
      },
      handleExit: async () => undefined,
      reset: async () => undefined,
      getSlot: () => slot.current,
      isStopRequested: () => stopIntent.has(role),
      listActive: () =>
        slot.current.state === 'running' ? [{ chatroomId, role, slot: slot.current }] : [],
      clearStuckStoppingSlot: async () => false,
      whenTurnEndsIdle: async () => undefined,
      resumeTurnForSlot,
      subscribeAgentTurnEnded: () => () => undefined,
      subscribeAgentStarted: () => () => undefined,
      subscribeAgentSessionLost: () => () => undefined,
      subscribeAgentTurnProgress: () => () => undefined,
    };
    const managerService = createAgentProcessManagerService({
      execution: execution as never,
      commandBus: { send: vi.fn() } as never,
      notifier: { subscribe: () => () => undefined } as never,
    });
    const taskService = {
      subscribe: () => () => undefined,
      recoverInFlightTasks: vi.fn(
        async (args: { chatroomId?: string; role?: string; mode: 'automatic' | 'explicit' }) => {
          expect(args).toEqual({ chatroomId, role, mode: 'explicit' });
          expect(slot.current.state).toBe('idle');
          expect(inbox.getForRole(chatroomId, role, task.taskId)?.status).toBe('pending');
          return { released: 0, skipped: 0 };
        }
      ),
      loadAssignedTaskForAction: vi.fn(async () => ({
        kind: 'found' as const,
        task: taskWithContent,
      })),
      recordDeliveryFailure: vi.fn(),
      clearDeliveryFailure: vi.fn(),
      recordTurnFailure: vi.fn(async () => ({ attempts: 1, parked: false })),
      markTurnFailureReleasePending: vi.fn(),
      clearTurnFailureReleasePending: vi.fn(),
      decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'nudge' as const })),
      confirmNudgeSent: vi.fn(),
      resetTurnTracking: vi.fn(),
      releaseTaskAfterTurnFailure: vi.fn(),
      getLatestHandoff: vi.fn(async () => null),
      clearRoleHandoff: vi.fn(async () => undefined),
      isRedeliveryExhausted: vi.fn(() => false),
      clearRedeliveryTracking: vi.fn(),
      forgetStaleTask: vi.fn(),
      clearRoleDeliveryState: vi.fn(),
      reconcileTasksFromBackend: vi.fn(async () => undefined),
      rehydrateRoleTasks: vi.fn(async () => []),
      handleAgentTurnProgress: vi.fn(),
      getTaskWorkEvidence: vi.fn(() => undefined),
      claimTaskForDelivery: vi.fn((args: { taskId: string }) =>
        claims(args as Record<string, unknown>)
      ),
    } satisfies AgentWorkManagerTaskService;
    const workManager = new AgentWorkManager({
      // A lagging config inbox: the entry is acknowledged and ready, but it
      // still holds the harness that the user replaced.
      configurationService: {
        get: () => ({
          agentHarness: staleHarness,
          model: 'test-model',
          workingDir: '/test/workspace',
        }),
        state: () => 'ready' as const,
      } as never,
      agentMgr: {
        getSlot: () => slot.current,
        isStopRequested: () => stopIntent.has(role),
        resumeTurnForSlot: (args: never) => Effect.promise(() => resumeTurnForSlot(args)),
        subscribeAgentStarted: () => () => undefined,
        subscribeAgentTurnEnded: () => () => undefined,
        subscribeAgentSessionLost: () => () => undefined,
        subscribeAgentTurnProgress: () => () => undefined,
        subscribeAgentPresenceChanged: () => () => undefined,
        listAllSlots: () => [],
      } as never,
      runSerializedForAgent: managerService.runSerializedForAgent.bind(managerService),
      acquireNativeDeliverySlot: async (input) => managerService.acquireNativeDeliverySlot(input),
      sessionDeps: {
        sessionId: SESSION_ID,
        convexUrl: 'http://test:3210',
        machineId: MACHINE_ID,
        backend,
      } as never,
      machineId: MACHINE_ID,
      taskInboxState: inbox,
      agentTaskState: createAgentTaskStateService(),
      lifecycleOutbox: {
        enqueue: async (fact) => {
          logEvents.push(fact as Record<string, unknown>);
        },
      },
      resetProcessScope: async () => undefined,
      taskService,
    });
    const session = {
      sessionId: SESSION_ID,
      machineId: MACHINE_ID,
      convexUrl: 'http://test:3210',
      backend,
      logEvent: async (event: Record<string, unknown>) => {
        logEvents.push(event);
      },
    };

    await runRestartOrchestrator(
      createRestartOrchestratorDeps({
        session,
        agentMgr: { getSlot: () => slot.current, isProcessPidAlive: () => true } as never,
        runSerializedForAgent: async (
          _key: AgentKey,
          _options: SerializedAgentOperationOptions,
          operation: (
            ops: SerializedAgentOperations,
            context: SerializedAgentOperationContext
          ) => Promise<unknown>
        ) =>
          operation(
            {
              probeStart: async () => ({ ok: true }),
              stopAgent: async () => {
                slot.current = makeNativeSlot('idle');
                return { success: true };
              },
              startAgent: async (input) => startHarness(input, 301),
            },
            { signal: new AbortController().signal }
          ),
        nativeDelivery: workManager,
        inFlight: createRestartOrchestratorInFlight(),
      } as never),
      {
        chatroomId,
        role,
        agentHarness: requestedHarness,
        model: 'test-model',
        workingDir: '/test/workspace',
        correlationId: 'restart-stale-config',
        wantResume: false,
      }
    );

    // Exactly one harness start, by the restart, with the requested harness.
    // A second start with `daemon.respawn` would replace the process the user
    // asked for with the previous harness.
    expect(harnessStarts).toEqual([
      { agentHarness: requestedHarness, reason: AgentStartReasonCode.USER_RESTART },
    ]);
    expect(claims).toHaveBeenCalledTimes(1);
    expect(resumeTurnForSlot).toHaveBeenCalledTimes(1);
    expect(backendStatuses.get(task.taskId)).toBe('in_progress');
    const restartCompleted = logEvents.find((event) => event.type === 'agent.restartCompleted');
    expect(restartCompleted).toEqual(expect.objectContaining({ deliveredTaskIds: [task.taskId] }));
    await workManager.disposeAndDrain();
  });

  test('coordinator injects promoted pending task when participant is idle-after-complete', async () => {
    const snapshot = createTaskState();
    snapshot.replaceAll([]);
    const row = snapshot.mergeSignal(taskDocToSignal(makePostAgentEndSnapshotDoc()));
    expect(row).toBeDefined();

    const backendMutation = vi.fn().mockResolvedValue({ cleared: true, recorded: true });
    const resumeTurnForSlot = vi.fn().mockResolvedValue(undefined);
    const lifecycleEnqueue = vi.fn().mockResolvedValue(undefined);
    const agentMgr = {
      getSlot: vi.fn().mockReturnValue({
        state: 'running',
        pid: 42_424,
        harnessSessionId: HARNESS_SESSION_ID,
        nativeTurnPhase: 'idle',
      }),
      resumeTurnForSlot,
    } as unknown as DaemonAgentProcessManagerServiceShape;

    const coordinator = new NativeTaskDeliveryCoordinator();
    coordinator.reconcileRoleTasks(
      withTestTaskService({
        tasks: [row!],
        agentMgr,
        runSerializedForAgent: vi.fn() as never,
        sessionDeps: {
          sessionId: SESSION_ID,
          convexUrl: 'http://test:3210',
          machineId: MACHINE_ID,
          logEvent: async () => undefined,
          backend: {
            mutation: backendMutation,
            query: vi.fn(async (fn, args) => {
              if (args && 'machineId' in args && !('chatroomId' in args)) {
                return makeFullTaskFromSnapshot(row!);
              }
              if (args && 'chatroomId' in args) {
                return { fullCliOutput: 'DELIVERY OUTPUT' };
              }
              throw new Error(`Unexpected query: ${String(fn)}`);
            }),
          },
        } satisfies NativeTaskDeliverySessionDeps,
        machineId: MACHINE_ID,
        lifecycleOutbox: { enqueue: lifecycleEnqueue },
        isTaskActive: () => false,
      })
    );

    await vi.waitFor(() => {
      expect(resumeTurnForSlot).toHaveBeenCalled();
    });

    expect(resumeTurnForSlot).toHaveBeenCalledWith({
      chatroomId: row!.chatroomId,
      role: 'builder',
      prompt: buildNativeInjectionPrompt({
        taskDeliveryOutput: 'DELIVERY OUTPUT',
        augmentationMode: resolveSessionAugmentationForTask(
          { content: '## Goal\nQueued follow-up after agent_end', startInNewSession: undefined },
          'builder'
        ),
      }),
    });
    expect(lifecycleEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: NATIVE_TASK_INJECTED_ACTION, taskId: row!.taskId })
    );
  });

  test('shouldDeliverNativeTask true for post-agent_end participant shape', () => {
    const snapshot = createTaskState();
    snapshot.replaceAll([]);
    const row = snapshot.mergeSignal(taskDocToSignal(makePostAgentEndSnapshotDoc()));
    expect(row).toBeDefined();

    const slot = {
      state: 'running' as const,
      pid: 42_424,
      harnessSessionId: HARNESS_SESSION_ID,
      nativeTurnPhase: 'idle' as const,
    };
    expect(shouldDeliverNativeTask(row!, { slot })).toBe(true);
  });
});
