/**
 * Reset-completeness behavior test for the daemon role-scoped stop.
 *
 * Builds the real `TaskService` and `AgentWorkManager` with fake ports, seeds
 * every role-scoped state holder for role A and role B, runs `stopRole(role A)`,
 * then asserts role A matches the clean baseline while role B is unchanged.
 */
import { getFunctionName } from 'convex/server';
import { Effect } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentWorkManager } from './agent-work-manager.js';
import { api } from '../../../../api.js';
import { createTaskChangeFeed } from '../../../action-stream/domain/usecase/test-fixtures/task-change-feed.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskInboxState } from '../../../infrastructure/inbox/task-inbox-state.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../../task-service/infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import { createInMemoryTaskHandoffRepository } from '../../task-service/infrastructure/repository/task-handoff/index.js';
import { getRoleDeliveryState } from '../../task-service/service/native-delivery/role-delivery-state.js';
import { createTaskService } from '../../task-service/service/task-service.js';
import { createAgentTaskStateService } from '../index.js';

const CHATROOM = 'room-stop-role-reset';
const MACHINE = 'machine-stop-role-reset';
const ROLE_A = 'planner';
const ROLE_B = 'builder';
const CONFIG = { agentHarness: 'opencode-sdk', model: 'test-model', workingDir: '/work' };

const CLEAN_TASK_COUNTS = {
  turnFailureCounts: 0,
  uncoveredLadder: 0,
  redeliveryExhaustedKeys: 0,
  retryWarnings: 0,
  warningProbed: 0,
  pendingTurnFailureReleases: 0,
  workEvidence: 0,
  feedRoleSignatures: 0,
  pendingTaskReconciliationTimers: 0,
  stagedSnapshots: 0,
};

const CLEAN_WORK_MANAGER_COUNTS = {
  reconcileStates: 0,
  recoveryGates: 0,
  respawnStartRetries: 0,
  turnFailureReleaseTimers: 0,
  offlineRestartLadders: 0,
  offlineLiveRoles: 0,
  deliveryQueueTails: 0,
  deliveryQueueEpochs: 0,
  deliveryInFlight: false,
  hasAgentTaskState: false,
};

const CLEAN_PROCESS_SCOPE = { slots: 0, queuedCommands: 0, pendingOperations: 0 };

type NativeTaskDeliveryQueueEntryShape = {
  task: { chatroomId: string; agentConfig: { role: string } };
};

function task(
  taskId: string,
  role: string,
  status: 'pending' | 'acknowledged' | 'in_progress',
  updatedAt = 2000
): AssignedTask {
  return {
    taskId,
    chatroomId: CHATROOM,
    status,
    assignedTo: role,
    updatedAt,
    createdAt: 1000,
    agentConfig: { role, machineId: MACHINE },
  };
}

async function settleTicks(): Promise<void> {
  for (let index = 0; index < 6; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function createHarness(
  options: {
    getSlot?: () => { state: string; pid?: number } | undefined;
    assignedTaskForAction?: (args: Record<string, unknown>) => unknown;
    acquireNativeDeliverySlot?: (input: never) => Promise<unknown>;
    /** Runs inside the serialized stop call, before the role resets. */
    onStopAgent?: (input: { chatroomId: string; role: string }) => void;
  } = {}
) {
  const snapshots = createInMemoryTaskDeliverySnapshotStore();
  const agentTaskState = createAgentTaskStateService();
  const handoffRepository = createInMemoryTaskHandoffRepository();
  const feedStatuses: unknown[] = [];
  const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
  const assignedTaskForActionName = getFunctionName(api.machines.getAssignedTaskForAction);

  const projectionEndpoint = getFunctionName(api.daemon.taskProjection.apply);
  const projectionFacts: Record<string, unknown>[] = [];
  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (getFunctionName(fn as never) === projectionEndpoint) {
        const batch = (args.facts as Record<string, unknown>[]) ?? [];
        projectionFacts.push(...batch);
        return { results: batch.map(() => 'applied') };
      }
      if (args.eventId === 'event-a-deleted') throw new Error('ack write failed');
      return { cleared: true, recorded: true, marked: true, processed: true };
    }),
    query: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      if (name === listActiveName) return feedStatuses;
      if (name === assignedTaskForActionName) {
        return options.assignedTaskForAction?.(args) ?? null;
      }
      return [];
    }),
  };

  const taskService = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository,
    snapshots,
    backend: backend as never,
    now: () => 2_500,
  });

  const processState = {
    slots: new Map<string, { chatroomId: string; role: string }>(),
    queuedCommands: [] as { chatroomId: string; role: string; type: string }[],
    pendingOperations: new Set<string>(),
  };
  const stoppedRoles: string[] = [];
  const resetProcessScope = vi.fn(
    async ({ chatroomId, role }: { chatroomId: string; role: string }) => {
      const roleLower = role.toLowerCase();
      for (const [key, slot] of processState.slots) {
        if (slot.chatroomId === chatroomId && slot.role.toLowerCase() === roleLower) {
          processState.slots.delete(key);
        }
      }
      processState.queuedCommands = processState.queuedCommands.filter(
        (command) =>
          !(command.chatroomId === chatroomId && command.role.toLowerCase() === roleLower)
      );
      for (const key of processState.pendingOperations) {
        if (key.startsWith(`${chatroomId}:${roleLower}:`))
          processState.pendingOperations.delete(key);
      }
    }
  );

  const manager = new AgentWorkManager({
    configurationService: { get: () => CONFIG, state: () => 'ready' } as never,
    agentMgr: {
      getSlot: options.getSlot ?? (() => undefined),
      isStopRequested: () => false,
      resumeTurnForSlot: () => Effect.promise(async () => undefined),
      subscribeAgentStarted: () => () => undefined,
      subscribeAgentTurnEnded: () => () => undefined,
      subscribeAgentSessionLost: () => () => undefined,
      subscribeAgentTurnProgress: () => () => undefined,
      subscribeAgentPresenceChanged: () => () => undefined,
      listAllSlots: () => [],
    } as never,
    runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
      operation(
        {
          probeStart: vi.fn(async () => ({ ok: true })),
          startAgent: vi.fn(async () => ({ success: true, pid: 1001 })),
          stopAgent: vi.fn(async (input: { chatroomId: string; role: string }) => {
            stoppedRoles.push(input.role.toLowerCase());
            options.onStopAgent?.(input);
            for (const [key, slot] of processState.slots) {
              if (
                slot.chatroomId === input.chatroomId &&
                slot.role.toLowerCase() === input.role.toLowerCase()
              ) {
                processState.slots.delete(key);
              }
            }
            return { success: true };
          }),
        },
        { signal: new AbortController().signal }
      )
    ) as never,
    acquireNativeDeliverySlot: (options.acquireNativeDeliverySlot ??
      vi.fn(async () => null)) as never,
    sessionDeps: {
      sessionId: 'session-1',
      machineId: MACHINE,
      convexUrl: 'http://test:3210',
      backend,
    } as never,
    machineId: MACHINE,
    taskInboxState: taskService.taskInboxState,
    agentTaskState,
    taskService,
    resetProcessScope,
    snapshots,
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
  });

  return {
    snapshots,
    agentTaskState,
    handoffRepository,
    feedStatuses,
    backend,
    projectionFacts,
    taskService,
    manager,
    processState,
    stoppedRoles,
    resetProcessScope,
  };
}

type Harness = ReturnType<typeof createHarness>;

function processScopeSnapshot(harness: Harness, role: string) {
  const roleLower = role.toLowerCase();
  return {
    slots: [...harness.processState.slots.values()].filter(
      (slot) => slot.chatroomId === CHATROOM && slot.role.toLowerCase() === roleLower
    ).length,
    queuedCommands: harness.processState.queuedCommands.filter(
      (command) => command.chatroomId === CHATROOM && command.role.toLowerCase() === roleLower
    ).length,
    pendingOperations: [...harness.processState.pendingOperations].filter((key) =>
      key.startsWith(`${CHATROOM}:${roleLower}:`)
    ).length,
  };
}

function snapshotRole(harness: Harness, role: string) {
  const taskCounts = harness.taskService.debugState(CHATROOM).roleScopedCounts[role];
  const managerCounts = harness.manager.debugState(CHATROOM).roleScopedCounts[role];
  return {
    taskService: taskCounts ?? CLEAN_TASK_COUNTS,
    workManager: managerCounts ?? CLEAN_WORK_MANAGER_COUNTS,
    processScope: processScopeSnapshot(harness, role),
    deliveryGeneration: getRoleDeliveryState().getGeneration(CHATROOM, role),
  };
}

function readModelStatuses(harness: Harness, role: string): string[] {
  return harness.taskService.taskInboxState
    .listForRole(CHATROOM, role)
    .map((entry) => `${entry.taskId}:${entry.status}`)
    .sort();
}

/** Seeds the automatic-retry ladder: turn failures, uncovered steps, pending release and warning. */
async function seedRedeliveryLadder(
  taskService: Harness['taskService'],
  role: string,
  suffix: string
): Promise<void> {
  await taskService.decideUncoveredTurnEnd({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-park`,
    sessionKey: '1:a',
  });
  taskService.confirmNudgeSent({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-park`,
    sessionKey: '1:a',
  });
  await taskService.decideUncoveredTurnEnd({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-park`,
    sessionKey: '1:a',
  });
  await taskService.decideUncoveredTurnEnd({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-park`,
    sessionKey: '2:b',
  });
  taskService.confirmNudgeSent({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-park`,
    sessionKey: '2:b',
  });
  await taskService.decideUncoveredTurnEnd({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-park`,
    sessionKey: '2:b',
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    await taskService.recordTurnFailure({
      chatroomId: CHATROOM,
      role,
      taskId: `task-${suffix}-fail`,
    });
  }
  taskService.markTurnFailureReleasePending({
    chatroomId: CHATROOM,
    role,
    taskId: `task-${suffix}-release`,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AgentWorkManager.stopRole reset completeness', () => {
  test('role A returns to the clean baseline and role B is unchanged', async () => {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = createHarness();
    const { taskService, manager, snapshots, agentTaskState, processState, feedStatuses } = harness;
    const cleanBaselineA = snapshotRole(harness, ROLE_A);
    const cleanBaselineB = snapshotRole(harness, ROLE_B);
    expect(cleanBaselineA.taskService).toEqual(CLEAN_TASK_COUNTS);
    expect(cleanBaselineA.workManager).toEqual(CLEAN_WORK_MANAGER_COUNTS);
    expect(cleanBaselineA.processScope).toEqual(CLEAN_PROCESS_SCOPE);
    expect(cleanBaselineB).toEqual(cleanBaselineA);

    // ── TaskService: seed an empty store, then apply an ordered task change ──
    feedStatuses.push(
      task('task-a-pending', ROLE_A, 'pending'),
      task('task-b-pending', ROLE_B, 'pending')
    );
    const feed = createTaskChangeFeed(taskService);
    await taskService.startTaskInbox();

    // The stream adopts one more pending task for role A.
    feed.pushStatuses([
      task('task-a-pending', ROLE_A, 'pending'),
      task('task-a-block', ROLE_A, 'pending'),
      task('task-b-pending', ROLE_B, 'pending'),
    ]);
    await settleTicks();

    // Seed in-flight tasks in the read model so recovery releases them.
    const inboxState = taskService.taskInboxState as unknown as TaskInboxState;
    inboxState.upsert([
      task('task-a-inflight', ROLE_A, 'in_progress'),
      task('task-b-inflight', ROLE_B, 'in_progress'),
    ]);

    for (const role of [ROLE_A, ROLE_B]) {
      const suffix = role === ROLE_A ? 'a' : 'b';
      await seedRedeliveryLadder(taskService, role, suffix);
      // Work evidence and the local start from turn progress.
      await taskService.handleAgentTurnProgress({
        chatroomId: CHATROOM,
        role,
        taskId: `task-${suffix}-pending`,
        isFirstForTurn: true,
      });
      // Staged snapshot for the role.
      snapshots.put({
        chatroomId: CHATROOM,
        role,
        taskId: `task-${suffix}-inflight`,
        snapshot: {
          task: { ...task(`task-${suffix}-inflight`, role, 'in_progress'), taskContent: 'x' },
          prompt: { fullCliOutput: 'prompt' },
          stagedAt: 1,
        } as never,
      });
      // Process scope: slot, queued command, pending operation.
      processState.slots.set(`${CHATROOM}:${role}:/work`, { chatroomId: CHATROOM, role });
      processState.queuedCommands.push({
        chatroomId: CHATROOM,
        role,
        type: 'agent.requestStart',
      });
      processState.pendingOperations.add(`${CHATROOM}:${role.toLowerCase()}:op-1`);
    }

    // ── AgentWorkManager: gates, reconcile, respawn, timer, queue, agentTaskState ──
    await manager.prepareRoleRecovery({ chatroomId: CHATROOM, role: ROLE_A });
    await manager.prepareRoleRecovery({ chatroomId: CHATROOM, role: ROLE_B });
    const internals = manager as unknown as {
      reconcileStates: Map<string, unknown>;
      respawnStartRetries: Map<string, unknown>;
      turnFailureReleaseTimers: Map<string, unknown>;
      offlineRestartLadders: Map<string, unknown>;
      offlineLiveRoles: Set<string>;
      recoveryGates: Map<string, { retryTimer?: ReturnType<typeof setTimeout> }>;
      nativeTaskDeliveryQueue: {
        sender: (entry: NativeTaskDeliveryQueueEntryShape) => Promise<void>;
        enqueue: (entry: unknown) => Promise<void>;
      };
    };
    const pendingSenders = new Map<string, () => void>();
    for (const role of [ROLE_A, ROLE_B]) {
      const suffix = role === ROLE_A ? 'a' : 'b';
      const key = `${CHATROOM}:${role}`;
      internals.reconcileStates.set(key, {
        pendingSource: undefined,
        pendingAgentConfigOverride: undefined,
        promise: Promise.resolve([]),
      });
      internals.respawnStartRetries.set(key, {
        restartId: 1,
        request: { chatroomId: CHATROOM, role, workingDir: '/work', startInput: {} },
        attempts: 1,
        timer: setTimeout(() => undefined, 60_000),
      });
      internals.turnFailureReleaseTimers.set(
        `${CHATROOM}:${role.toLowerCase()}:task-${suffix}-release`,
        {
          key: { chatroomId: CHATROOM, role, taskId: `task-${suffix}-release` },
          timer: setTimeout(() => undefined, 60_000),
        }
      );
      internals.offlineLiveRoles.add(key);
      internals.offlineRestartLadders.set(key, {
        chatroomId: CHATROOM,
        role,
        taskId: `task-${suffix}-inflight`,
        attempts: 1,
        nextDelayMs: 1_000,
        timer: setTimeout(() => undefined, 60_000),
      });
      const gate = internals.recoveryGates.get(key);
      if (!gate) throw new Error(`recovery gate missing for ${role}`);
      gate.retryTimer = setTimeout(() => undefined, 60_000);
      agentTaskState.start({ chatroomId: CHATROOM, role, taskId: `task-${suffix}-inflight` });
      expect(getRoleDeliveryState().tryAcquireDelivery(CHATROOM, role)).toBe(true);
    }
    // Queue a real role entry per role; its sender stays pending until resolved.
    internals.nativeTaskDeliveryQueue.sender = (entry) =>
      new Promise<void>((resolve) => {
        pendingSenders.set(entry.task.agentConfig.role.toLowerCase(), resolve);
      });
    for (const role of [ROLE_A, ROLE_B]) {
      void internals.nativeTaskDeliveryQueue.enqueue({
        task: {
          taskId: `task-${role === ROLE_A ? 'a' : 'b'}-inflight`,
          chatroomId: CHATROOM,
          status: 'in_progress',
          assignedTo: role,
          updatedAt: 2000,
          createdAt: 1000,
          agentConfig: { role, machineId: MACHINE },
        } as never,
        harnessSessionId: undefined,
        onTaskDelivered: undefined,
      });
    }
    await settleTicks();
    expect(pendingSenders.size).toBe(2);

    // Role A and role B start from populated state.
    const seededA = snapshotRole(harness, ROLE_A);
    const seededB = snapshotRole(harness, ROLE_B);
    expect(seededA.taskService).toEqual({
      turnFailureCounts: 1,
      uncoveredLadder: 1,
      redeliveryExhaustedKeys: 1,
      retryWarnings: 1,
      warningProbed: 1,
      pendingTurnFailureReleases: 1,
      workEvidence: 1,
      feedRoleSignatures: 1,
      pendingTaskReconciliationTimers: 2,
      stagedSnapshots: 1,
    });
    expect(seededA.workManager).toEqual({
      reconcileStates: 1,
      recoveryGates: 1,
      respawnStartRetries: 1,
      turnFailureReleaseTimers: 1,
      offlineRestartLadders: 1,
      offlineLiveRoles: 1,
      deliveryQueueTails: 1,
      deliveryQueueEpochs: 1,
      deliveryInFlight: true,
      hasAgentTaskState: true,
    });
    expect(seededA.processScope).toEqual({
      slots: 1,
      queuedCommands: 1,
      pendingOperations: 1,
    });
    expect(seededB.taskService).toMatchObject({
      turnFailureCounts: 1,
      uncoveredLadder: 1,
      redeliveryExhaustedKeys: 1,
      retryWarnings: 1,
      warningProbed: 1,
      pendingTurnFailureReleases: 1,
      workEvidence: 1,
      feedRoleSignatures: 1,
      pendingTaskReconciliationTimers: 1,
      stagedSnapshots: 1,
    });
    expect(seededB.workManager).toEqual(seededA.workManager);
    expect(seededB.processScope).toEqual(seededA.processScope);
    expect(readModelStatuses(harness, ROLE_A)).toEqual([
      'task-a-block:pending',
      'task-a-inflight:in_progress',
      'task-a-pending:in_progress',
    ]);
    expect(readModelStatuses(harness, ROLE_B)).toEqual([
      'task-b-inflight:in_progress',
      'task-b-pending:in_progress',
    ]);
    // ── Stop role A ────────────────────────────────────────────────────────
    const stopping = manager.stopRole({
      chatroomId: CHATROOM,
      role: ROLE_A,
      reason: 'user.stop',
      mode: 'explicit',
    });
    await settleTicks();
    pendingSenders.get(ROLE_A)?.();
    await expect(stopping).resolves.toEqual({ released: 2 });
    await settleTicks();

    const stoppedA = snapshotRole(harness, ROLE_A);
    expect(stoppedA.taskService).toEqual(CLEAN_TASK_COUNTS);
    expect(stoppedA.workManager).toEqual(CLEAN_WORK_MANAGER_COUNTS);
    expect(stoppedA.processScope).toEqual(CLEAN_PROCESS_SCOPE);
    expect(stoppedA.deliveryGeneration).toBeGreaterThan(cleanBaselineA.deliveryGeneration);
    // The in-flight task is pending; pending tasks stay deliverable.
    expect(readModelStatuses(harness, ROLE_A)).toEqual([
      'task-a-block:pending',
      'task-a-inflight:pending',
      'task-a-pending:pending',
    ]);
    expect(harness.stoppedRoles).toEqual([ROLE_A]);
    expect(harness.resetProcessScope).toHaveBeenCalledWith({
      chatroomId: CHATROOM,
      role: ROLE_A,
    });
    await taskService.flushTaskProjections();
    const pendingFacts = harness.projectionFacts.filter(
      (fact) => fact.status === 'pending' && fact.taskId === 'task-a-inflight'
    );
    expect(pendingFacts).toHaveLength(1);
    expect(pendingFacts[0]).toMatchObject({
      machineId: MACHINE,
      taskId: 'task-a-inflight',
      status: 'pending',
      assignedTo: ROLE_A,
    });

    // Role B is unchanged by role A's stop.
    expect(snapshotRole(harness, ROLE_B)).toEqual(seededB);
    expect(readModelStatuses(harness, ROLE_B)).toEqual([
      'task-b-inflight:in_progress',
      'task-b-pending:in_progress',
    ]);
    // ── Cleanup: release pending work and dispose ──────────────────────────
    pendingSenders.get(ROLE_B)?.();
    await settleTicks();
    manager.dispose();
    taskService.stopTaskInbox();
    consoleLog.mockRestore();
    consoleWarn.mockRestore();
  });
});

describe('AgentWorkManager.stopRole automatic session-loss mode', () => {
  test('clears transient state and preserves the redelivery ladder and pending releases', async () => {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = createHarness();
    const { taskService, manager, snapshots, agentTaskState, processState, feedStatuses } = harness;

    feedStatuses.push(
      task('task-a-inflight', ROLE_A, 'in_progress'),
      task('task-b-inflight', ROLE_B, 'in_progress')
    );
    const inboxState = taskService.taskInboxState as unknown as TaskInboxState;
    inboxState.upsert([
      task('task-a-inflight', ROLE_A, 'in_progress'),
      task('task-b-inflight', ROLE_B, 'in_progress'),
    ]);

    for (const role of [ROLE_A, ROLE_B]) {
      const suffix = role === ROLE_A ? 'a' : 'b';
      await seedRedeliveryLadder(taskService, role, suffix);
      await taskService.handleAgentTurnProgress({
        chatroomId: CHATROOM,
        role,
        taskId: `task-${suffix}-inflight`,
        isFirstForTurn: true,
      });
      snapshots.put({
        chatroomId: CHATROOM,
        role,
        taskId: `task-${suffix}-inflight`,
        snapshot: {
          task: { ...task(`task-${suffix}-inflight`, role, 'in_progress'), taskContent: 'x' },
          prompt: { fullCliOutput: 'prompt' },
          stagedAt: 1,
        } as never,
      });
      processState.slots.set(`${CHATROOM}:${role}:/work`, { chatroomId: CHATROOM, role });
      processState.queuedCommands.push({ chatroomId: CHATROOM, role, type: 'agent.requestStart' });
      processState.pendingOperations.add(`${CHATROOM}:${role.toLowerCase()}:op-1`);
    }

    await manager.prepareRoleRecovery({ chatroomId: CHATROOM, role: ROLE_A });
    await manager.prepareRoleRecovery({ chatroomId: CHATROOM, role: ROLE_B });
    const internals = manager as unknown as {
      reconcileStates: Map<string, unknown>;
      respawnStartRetries: Map<string, unknown>;
      turnFailureReleaseTimers: Map<string, unknown>;
      offlineRestartLadders: Map<string, unknown>;
      offlineLiveRoles: Set<string>;
      recoveryGates: Map<string, { retryTimer?: ReturnType<typeof setTimeout> }>;
    };
    for (const role of [ROLE_A, ROLE_B]) {
      const suffix = role === ROLE_A ? 'a' : 'b';
      const key = `${CHATROOM}:${role}`;
      internals.reconcileStates.set(key, {
        pendingSource: undefined,
        pendingAgentConfigOverride: undefined,
        promise: Promise.resolve([]),
      });
      internals.respawnStartRetries.set(key, {
        restartId: 1,
        request: { chatroomId: CHATROOM, role, workingDir: '/work', startInput: {} },
        attempts: 1,
        timer: setTimeout(() => undefined, 60_000),
      });
      internals.turnFailureReleaseTimers.set(
        `${CHATROOM}:${role.toLowerCase()}:task-${suffix}-release`,
        {
          key: { chatroomId: CHATROOM, role, taskId: `task-${suffix}-release` },
          timer: setTimeout(() => undefined, 60_000),
        }
      );
      internals.offlineLiveRoles.add(key);
      internals.offlineRestartLadders.set(key, {
        chatroomId: CHATROOM,
        role,
        taskId: `task-${suffix}-inflight`,
        attempts: 1,
        nextDelayMs: 1_000,
        timer: setTimeout(() => undefined, 60_000),
      });
      const gate = internals.recoveryGates.get(key);
      if (!gate) throw new Error(`recovery gate missing for ${role}`);
      gate.retryTimer = setTimeout(() => undefined, 60_000);
      agentTaskState.start({ chatroomId: CHATROOM, role, taskId: `task-${suffix}-inflight` });
      expect(getRoleDeliveryState().tryAcquireDelivery(CHATROOM, role)).toBe(true);
    }

    const seededA = taskService.debugState(CHATROOM).roleScopedCounts[ROLE_A];
    expect(seededA).toMatchObject({
      turnFailureCounts: 1,
      uncoveredLadder: 1,
      redeliveryExhaustedKeys: 1,
      retryWarnings: 1,
      warningProbed: 1,
      pendingTurnFailureReleases: 1,
      workEvidence: 1,
      stagedSnapshots: 1,
    });
    const seededB = snapshotRole(harness, ROLE_B);
    expect(manager.debugState(CHATROOM).roleScopedCounts[ROLE_A]).toEqual({
      reconcileStates: 1,
      recoveryGates: 1,
      respawnStartRetries: 1,
      turnFailureReleaseTimers: 1,
      offlineRestartLadders: 1,
      offlineLiveRoles: 1,
      deliveryQueueTails: 0,
      deliveryQueueEpochs: 0,
      deliveryInFlight: true,
      hasAgentTaskState: true,
    });

    await expect(
      manager.stopRole({
        chatroomId: CHATROOM,
        role: ROLE_A,
        reason: 'daemon.respawn',
        mode: 'automatic',
      })
    ).resolves.toEqual({ released: 1 });
    await settleTicks();

    expect(taskService.debugState(CHATROOM).roleScopedCounts[ROLE_A]).toMatchObject({
      turnFailureCounts: 1,
      uncoveredLadder: 1,
      redeliveryExhaustedKeys: 1,
      retryWarnings: 1,
      warningProbed: 1,
      pendingTurnFailureReleases: 1,
      workEvidence: 0,
      feedRoleSignatures: 0,
      stagedSnapshots: 0,
      // Automatic recovery re-arms pending tracking for the task it released.
      pendingTaskReconciliationTimers: 1,
    });
    expect(manager.debugState(CHATROOM).roleScopedCounts[ROLE_A]).toEqual({
      reconcileStates: 0,
      recoveryGates: 0,
      respawnStartRetries: 0,
      // The redelivery ladder keeps its pending release timers on automatic mode.
      turnFailureReleaseTimers: 1,
      // The watcher ladder survives the automatic session-loss recovery.
      offlineRestartLadders: 1,
      offlineLiveRoles: 1,
      deliveryQueueTails: 0,
      deliveryQueueEpochs: 0,
      deliveryInFlight: false,
      hasAgentTaskState: false,
    });
    expect(processScopeSnapshot(harness, ROLE_A)).toEqual(CLEAN_PROCESS_SCOPE);
    expect(readModelStatuses(harness, ROLE_A)).toEqual(['task-a-inflight:pending']);
    await taskService.flushTaskProjections();
    expect(
      harness.projectionFacts.filter(
        (fact) => fact.status === 'pending' && fact.taskId === 'task-a-inflight'
      )
    ).toHaveLength(1);
    expect(harness.stoppedRoles).toEqual([ROLE_A]);
    // Role B is unchanged by role A's automatic stop.
    expect(snapshotRole(harness, ROLE_B)).toEqual(seededB);
    expect(readModelStatuses(harness, ROLE_B)).toEqual(['task-b-inflight:in_progress']);

    manager.dispose();
    taskService.stopTaskInbox();
    consoleLog.mockRestore();
    consoleWarn.mockRestore();
  });
});

describe('AgentWorkManager.stopRole stop then start', () => {
  test('delivers the pending task after an explicit stop', async () => {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const slotRef: { current: { state: string; pid?: number } | undefined } = {
      current: undefined,
    };
    const harness = createHarness({
      getSlot: () => slotRef.current,
      acquireNativeDeliverySlot: vi.fn(async () => ({
        state: 'running',
        pid: 1001,
        harnessSessionId: 'sess-1',
      })),
      assignedTaskForAction: (args) => ({
        taskId: args.taskId,
        chatroomId: CHATROOM,
        status: 'pending',
        assignedTo: ROLE_A,
        // The backend row lags the local release revision (2_500) until the
        // pending projection lands.
        updatedAt: 2_400,
        createdAt: 1000,
        agentConfig: { role: ROLE_A, machineId: MACHINE },
        taskContent: 'Task for role',
      }),
    });
    const { taskService, manager, feedStatuses } = harness;
    feedStatuses.push(task('task-a-inflight', ROLE_A, 'in_progress'));
    const inboxState = taskService.taskInboxState as unknown as TaskInboxState;
    inboxState.upsert([task('task-a-inflight', ROLE_A, 'in_progress')]);

    await expect(
      manager.stopRole({
        chatroomId: CHATROOM,
        role: ROLE_A,
        reason: 'user.stop',
        mode: 'explicit',
      })
    ).resolves.toEqual({ released: 1 });
    await settleTicks();
    expect(readModelStatuses(harness, ROLE_A)).toEqual(['task-a-inflight:pending']);
    await taskService.flushTaskProjections();
    expect(
      harness.projectionFacts.filter(
        (fact) => fact.status === 'pending' && fact.taskId === 'task-a-inflight'
      )
    ).toHaveLength(1);

    const delivered: string[] = [];
    const internals = manager as unknown as {
      nativeTaskDeliveryQueue: {
        sender: (entry: {
          task: { taskId: string; chatroomId: string; agentConfig: { role: string } };
          harnessSessionId?: string;
          onTaskDelivered?: (args: {
            chatroomId: string;
            role: string;
            taskId: string;
            harnessSessionId: string;
          }) => void;
        }) => Promise<void>;
      };
    };
    internals.nativeTaskDeliveryQueue.sender = async (entry) => {
      delivered.push(entry.task.taskId);
      entry.onTaskDelivered?.({
        chatroomId: entry.task.chatroomId,
        role: entry.task.agentConfig.role,
        taskId: entry.task.taskId,
        harnessSessionId: entry.harnessSessionId ?? 'sess-1',
      });
    };

    slotRef.current = { state: 'running', pid: 1001 };
    await manager.handleAgentStarted({ chatroomId: CHATROOM, role: ROLE_A });
    await vi.waitFor(() => expect(delivered).toEqual(['task-a-inflight']));
    expect(harness.agentTaskState.get({ chatroomId: CHATROOM, role: ROLE_A })?.taskId).toBe(
      'task-a-inflight'
    );

    manager.dispose();
    taskService.stopTaskInbox();
    consoleLog.mockRestore();
    consoleWarn.mockRestore();
  });
});

describe('AgentWorkManager.stopRole role handoff row', () => {
  test('explicit stop deletes the role handoff row and keeps other roles', async () => {
    const harness = createHarness();
    await harness.handoffRepository.record({
      chatroomId: CHATROOM,
      role: ROLE_A,
      taskIds: ['task-a'],
      targetRole: ROLE_B,
      handedOffAt: 1,
    });
    await harness.handoffRepository.record({
      chatroomId: CHATROOM,
      role: ROLE_B,
      taskIds: ['task-b'],
      targetRole: ROLE_A,
      handedOffAt: 1,
    });

    await expect(
      harness.manager.stopRole({
        chatroomId: CHATROOM,
        role: ROLE_A,
        reason: 'user.stop',
        mode: 'explicit',
      })
    ).resolves.toEqual({ released: 0 });

    await expect(harness.handoffRepository.getLatest(CHATROOM, ROLE_A)).resolves.toBeNull();
    await expect(harness.handoffRepository.getLatest(CHATROOM, ROLE_B)).resolves.toEqual({
      chatroomId: CHATROOM,
      role: ROLE_B,
      taskIds: ['task-b'],
      targetRole: ROLE_A,
      handedOffAt: 1,
    });

    harness.manager.dispose();
    harness.taskService.stopTaskInbox();
  });

  test('automatic stop keeps the role handoff row', async () => {
    const harness = createHarness();
    await harness.handoffRepository.record({
      chatroomId: CHATROOM,
      role: ROLE_A,
      taskIds: ['task-a'],
      targetRole: ROLE_B,
      handedOffAt: 1,
    });

    await expect(
      harness.manager.stopRole({
        chatroomId: CHATROOM,
        role: ROLE_A,
        reason: 'daemon.respawn',
        mode: 'automatic',
      })
    ).resolves.toEqual({ released: 0 });

    await expect(harness.handoffRepository.getLatest(CHATROOM, ROLE_A)).resolves.toEqual({
      chatroomId: CHATROOM,
      role: ROLE_A,
      taskIds: ['task-a'],
      targetRole: ROLE_B,
      handedOffAt: 1,
    });

    harness.manager.dispose();
    harness.taskService.stopTaskInbox();
  });
});

describe('AgentWorkManager.stopRole delivery drain', () => {
  test('the recovery waits for a delivery that starts during the stop', async () => {
    let releaseSender: (() => void) | undefined;
    type QueueInternals = {
      nativeTaskDeliveryQueue: {
        sender: (entry: NativeTaskDeliveryQueueEntryShape) => Promise<void>;
        enqueue: (entry: unknown) => Promise<void>;
      };
    };
    // The stop hook needs the manager, which the harness returns after it wires the hook.
    const late: { enqueueDelivery?: () => void } = {};
    const harness = createHarness({ onStopAgent: () => late.enqueueDelivery?.() });
    const internals = harness.manager as unknown as QueueInternals;
    late.enqueueDelivery = () => {
      void internals.nativeTaskDeliveryQueue.enqueue({
        task: task('task-a-inflight', ROLE_A, 'pending'),
        harnessSessionId: undefined,
        onTaskDelivered: undefined,
      } as never);
    };
    // The delivery starts inside the stop call, after the first role drain.
    internals.nativeTaskDeliveryQueue.sender = () =>
      new Promise<void>((resolve) => {
        releaseSender = resolve;
      });
    const recoverSpy = vi.spyOn(harness.taskService, 'recoverInFlightTasks');

    const stopping = harness.manager.stopRole({
      chatroomId: CHATROOM,
      role: ROLE_A,
      reason: 'user.stop',
      mode: 'explicit',
    });
    await settleTicks();
    expect(releaseSender).toBeDefined();
    // The stop must not release tasks while the delivery is in flight.
    expect(recoverSpy).not.toHaveBeenCalled();

    releaseSender?.();
    await expect(stopping).resolves.toEqual({ released: 0 });
    expect(recoverSpy).toHaveBeenCalledTimes(1);

    harness.manager.dispose();
    harness.taskService.stopTaskInbox();
  });
});
