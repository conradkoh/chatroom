// fallow-ignore-file code-duplication
import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { AgentWorkManager } from './agent-work-manager.js';
import { DaemonStartReasonCode } from '../../../domain/entities/agent-start-reason.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import { TaskInboxState } from '../../../infrastructure/inbox/task-inbox-state.js';
import { createAgentTaskStateService } from '../index.js';
import { createChatroomScopeBarrier } from '../infrastructure/execute-stop-targets-adapter.js';

const CHATROOM = 'room-1';
const ROLE = 'builder';
const MACHINE = 'machine-1';
const DEFAULT_CONFIG = { agentHarness: 'cursor-sdk', model: 'model-1', workingDir: '/work' };

type SlotState = 'idle' | 'spawning' | 'running' | 'stopping';

interface TestSlot {
  state: SlotState;
  pid?: number | undefined;
  harness?: string | undefined;
  model?: string | undefined;
  workingDir?: string | undefined;
  harnessSessionId?: string | undefined;
  nativeTurnPhase?: string | undefined;
  stopRequested?: boolean | undefined;
  expectedStopReason?: string | undefined;
}

interface StartRecord {
  readonly chatroomId: string;
  readonly role: string;
  readonly agentHarness: string;
  readonly model: string | undefined;
  readonly workingDir: string;
  readonly reason: string;
  readonly wantResume: boolean;
}

type StartBehavior =
  | { readonly kind: 'success' }
  | { readonly kind: 'fail'; readonly error: string; readonly stopReason?: string | undefined };

const roleKey = (chatroomId: string, role: string): string => `${chatroomId}:${role.toLowerCase()}`;

function parseRoleKey(key: string): { chatroomId: string; role: string } {
  const separator = key.indexOf(':');
  return { chatroomId: key.slice(0, separator), role: key.slice(separator + 1) };
}

function task(
  taskId: string,
  overrides: Partial<AssignedTask> & { status?: AssignedTask['status'] } = {}
): AssignedTask {
  return {
    taskId,
    chatroomId: CHATROOM,
    status: 'pending',
    assignedTo: ROLE,
    updatedAt: 1,
    createdAt: 1,
    agentConfig: { role: ROLE, machineId: MACHINE },
    ...overrides,
  } as AssignedTask;
}

function pendingTask(taskId = 'task-1'): AssignedTask {
  return task(taskId);
}

interface HarnessOptions {
  readonly tasks?: readonly AssignedTask[];
  readonly parkedTaskIds?: readonly string[];
}

function createHarness(options: HarnessOptions = {}) {
  const taskInbox = new TaskInboxState();
  if (options.tasks) taskInbox.upsert(options.tasks);
  const parked = new Set(options.parkedTaskIds ?? []);

  const slots = new Map<string, TestSlot>();
  const presenceHandlers = new Set<() => void>();
  const startedHandlers = new Set<(event: unknown) => Promise<unknown>>();
  const sessionLostHandlers = new Set<(event: unknown) => void>();
  const starts: StartRecord[] = [];
  const stops: { chatroomId: string; role: string; reason: string }[] = [];
  const order: string[] = [];
  const lifecycleFacts: unknown[] = [];
  let nextPid = 100;
  let nextSession = 0;
  let config: typeof DEFAULT_CONFIG | undefined = DEFAULT_CONFIG;
  let configState: 'ready' | 'syncing' | 'absent' | undefined = 'ready';
  let startBehavior: StartBehavior = { kind: 'success' };
  let pendingStartedPromises: Promise<unknown>[] = [];

  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

  const notifyPresence = (): void => {
    for (const handler of [...presenceHandlers]) handler();
  };

  const emitStarted = (event: {
    chatroomId: string;
    role: string;
    reason?: string | undefined;
  }): void => {
    for (const handler of [...startedHandlers]) {
      pendingStartedPromises.push(Promise.resolve(handler(event)));
    }
  };

  let recoverImpl = async (): Promise<{ released: number; skipped: number }> => {
    order.push('recover');
    return { released: 1, skipped: 0 };
  };

  const clearRoleDeliveryState = vi.fn((args: { mode: string }) => {
    order.push(`clear:${args.mode}`);
  });
  const recoverInFlightTasks = vi.fn((args: unknown) =>
    (recoverImpl as (a: unknown) => Promise<{ released: number; skipped: number }>)(args)
  );

  const taskService = {
    subscribe: () => () => undefined,
    claimTaskForDelivery: vi.fn(async () => undefined),
    recoverInFlightTasks,
    clearRoleDeliveryState,
    reconcileTasksFromBackend: vi.fn(async () => undefined),
    rehydrateRoleTasks: vi.fn(async () => []),
    releaseTaskAfterTurnFailure: vi.fn(async () => ({
      released: true,
      status: 'pending' as const,
      updatedAt: Date.now(),
    })),
    recordDeliveryFailure: vi.fn(),
    clearDeliveryFailure: vi.fn(async () => true),
    recordTurnFailure: vi.fn(async () => ({ attempts: 1, parked: false })),
    decideUncoveredTurnEnd: vi.fn(async () => ({ action: 'nudge' as const })),
    confirmNudgeSent: vi.fn(),
    resetTurnTracking: vi.fn(),
    isRedeliveryExhausted: (args: { chatroomId: string; role: string; taskId: string }) =>
      parked.has(`${args.chatroomId}:${args.role.toLowerCase()}:${args.taskId}`),
    clearRedeliveryTracking: vi.fn(),
    markTurnFailureReleasePending: vi.fn(),
    clearTurnFailureReleasePending: vi.fn(),
    forgetStaleTask: vi.fn(),
    loadAssignedTaskForAction: vi.fn(async ({ taskId }: { taskId: string }) => ({
      kind: 'found' as const,
      task: { taskId },
    })),
    getLatestHandoff: vi.fn(async () => null),
    clearRoleHandoff: vi.fn(async () => undefined),
    handleAgentTurnProgress: vi.fn(async () => undefined),
    getTaskWorkEvidence: vi.fn(() => undefined),
  };

  const agentMgr = {
    getSlot: (chatroomId: string, role: string): TestSlot | undefined =>
      slots.get(roleKey(chatroomId, role)),
    isStopRequested: (chatroomId: string, role: string): boolean =>
      slots.get(roleKey(chatroomId, role))?.stopRequested === true,
    listAllSlots: () =>
      [...slots.entries()].map(([key, slot]) => ({
        ...parseRoleKey(key),
        slot,
      })),
    subscribeAgentPresenceChanged: (handler: () => void) => {
      presenceHandlers.add(handler);
      return () => presenceHandlers.delete(handler);
    },
    subscribeAgentStarted: (handler: (event: unknown) => Promise<unknown>) => {
      startedHandlers.add(handler);
      return () => startedHandlers.delete(handler);
    },
    subscribeAgentTurnEnded: () => () => undefined,
    subscribeAgentSessionLost: (handler: (event: unknown) => void) => {
      sessionLostHandlers.add(handler);
      return () => sessionLostHandlers.delete(handler);
    },
    subscribeAgentTurnProgress: () => () => undefined,
    resumeTurnForSlot: () => Effect.promise(async () => undefined),
  };

  const serializedTails = new Map<string, Promise<unknown>>();
  const runSerializedForAgent = async (
    key: { chatroomId: string; role: string; workingDir?: string },
    _options: unknown,
    operation: (ops: unknown, context: { signal: AbortSignal }) => Promise<unknown>
  ): Promise<unknown> => {
    const serializedKey = `${key.chatroomId}:${key.role.toLowerCase()}:${key.workingDir ?? ''}`;
    const previous = serializedTails.get(serializedKey) ?? Promise.resolve();
    const run = previous.then(async () => {
      const ops = {
        probeStart: async () => ({ ok: true as const }),
        stopAgent: async (input: { chatroomId: string; role: string; reason: string }) => {
          stops.push({ chatroomId: input.chatroomId, role: input.role, reason: input.reason });
          order.push(`stop:${input.reason}`);
          const slot = slots.get(roleKey(input.chatroomId, input.role));
          if (slot) {
            slot.stopRequested = true;
            slot.expectedStopReason = input.reason;
            if (slot.state !== 'idle' && slot.pid !== undefined) {
              slot.state = 'idle';
              slot.pid = undefined;
              slot.harnessSessionId = undefined;
              slot.nativeTurnPhase = undefined;
              notifyPresence();
            }
          }
          return { success: true };
        },
        startAgent: async (input: {
          chatroomId: string;
          role: string;
          agentHarness: string;
          model?: string;
          workingDir: string;
          reason: string;
          wantResume: boolean;
        }) => {
          starts.push({
            chatroomId: input.chatroomId,
            role: input.role,
            agentHarness: input.agentHarness,
            model: input.model,
            workingDir: input.workingDir,
            reason: input.reason,
            wantResume: input.wantResume,
          });
          order.push(`start:${input.reason}`);
          if (startBehavior.kind === 'fail') {
            if (startBehavior.stopReason) {
              const slot = slots.get(roleKey(input.chatroomId, input.role));
              if (slot) {
                slot.stopRequested = true;
                slot.expectedStopReason = startBehavior.stopReason;
              }
            }
            throw new Error(startBehavior.error);
          }
          nextPid += 1;
          nextSession += 1;
          slots.set(roleKey(input.chatroomId, input.role), {
            state: 'running',
            pid: nextPid,
            harness: input.agentHarness,
            model: input.model,
            workingDir: input.workingDir,
            harnessSessionId: `sess-${nextSession}`,
            nativeTurnPhase: 'idle',
          });
          notifyPresence();
          emitStarted({
            chatroomId: input.chatroomId,
            role: input.role,
            reason: input.reason,
          });
          return { success: true, pid: nextPid };
        },
      };
      return operation(ops, { signal: new AbortController().signal });
    });
    serializedTails.set(
      serializedKey,
      run.then(
        () => undefined,
        () => undefined
      )
    );
    return run;
  };

  const resetProcessScope = vi.fn(
    async ({ chatroomId, role }: { chatroomId: string; role: string }) => {
      slots.delete(roleKey(chatroomId, role));
      notifyPresence();
    }
  );

  const manager = new AgentWorkManager({
    configurationService: {
      get: () => config,
      state: () => configState,
    } as never,
    agentMgr: agentMgr as never,
    runSerializedForAgent: runSerializedForAgent as never,
    acquireNativeDeliverySlot: vi.fn(async () => null) as never,
    sessionDeps: {} as never,
    machineId: MACHINE,
    taskInboxState: taskInbox,
    agentTaskState: createAgentTaskStateService(),
    lifecycleOutbox: {
      enqueue: vi.fn(async (fact: unknown) => {
        lifecycleFacts.push(fact);
      }),
    } as never,
    taskService: taskService as never,
    resetProcessScope,
  });
  vi.spyOn(manager, 'requestReconcile').mockResolvedValue([]);

  const settle = async (): Promise<void> => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
  };

  const flushStarted = async (): Promise<void> => {
    const pending = pendingStartedPromises;
    pendingStartedPromises = [];
    await Promise.all(pending);
    await settle();
  };

  const setRunning = (
    chatroomId: string = CHATROOM,
    role: string = ROLE,
    overrides: Partial<TestSlot> = {}
  ): void => {
    nextPid += 1;
    nextSession += 1;
    slots.set(roleKey(chatroomId, role), {
      state: 'running',
      pid: nextPid,
      harness: config?.agentHarness ?? DEFAULT_CONFIG.agentHarness,
      model: config?.model ?? DEFAULT_CONFIG.model,
      workingDir: config?.workingDir ?? DEFAULT_CONFIG.workingDir,
      harnessSessionId: `sess-${nextSession}`,
      nativeTurnPhase: 'idle',
      ...overrides,
    });
    notifyPresence();
  };

  const setSlot = (slot: TestSlot, chatroomId: string = CHATROOM, role: string = ROLE): void => {
    slots.set(roleKey(chatroomId, role), slot);
    notifyPresence();
  };

  const goOffline = (
    options: {
      stopRequested?: boolean | undefined;
      expectedStopReason?: string | undefined;
      chatroomId?: string;
      role?: string;
    } = {}
  ): void => {
    const chatroomId = options.chatroomId ?? CHATROOM;
    const role = options.role ?? ROLE;
    const slot = slots.get(roleKey(chatroomId, role));
    if (!slot) throw new Error('no slot to take offline');
    slot.state = 'idle';
    slot.pid = undefined;
    slot.harnessSessionId = undefined;
    slot.nativeTurnPhase = undefined;
    if (options.stopRequested !== undefined) slot.stopRequested = options.stopRequested;
    if (options.expectedStopReason !== undefined) {
      slot.expectedStopReason = options.expectedStopReason;
    }
    notifyPresence();
  };

  /** Mirrors AgentProcessExit.handleExitEffect: session-lost first, then idle + presence. */
  const exitProcess = (chatroomId: string = CHATROOM, role: string = ROLE): void => {
    const slot = slots.get(roleKey(chatroomId, role));
    if (!slot || slot.pid === undefined) throw new Error('no running slot to exit');
    const event = {
      chatroomId,
      role,
      pid: slot.pid,
      ...(slot.harnessSessionId ? { harnessSessionId: slot.harnessSessionId } : {}),
    };
    for (const handler of [...sessionLostHandlers]) handler(event);
    slot.state = 'idle';
    slot.pid = undefined;
    slot.harnessSessionId = undefined;
    slot.nativeTurnPhase = undefined;
    notifyPresence();
  };

  return {
    manager,
    taskInbox,
    parked,
    slots,
    starts,
    stops,
    order,
    lifecycleFacts,
    clearRoleDeliveryState,
    recoverInFlightTasks,
    resetProcessScope,
    setRunning,
    setSlot,
    goOffline,
    exitProcess,
    emitStarted,
    notifyPresence,
    settle,
    flushStarted,
    setConfig: (next: typeof DEFAULT_CONFIG | undefined) => {
      config = next;
    },
    setConfigState: (next: 'ready' | 'syncing' | 'absent' | undefined) => {
      configState = next;
    },
    setStartBehavior: (next: StartBehavior) => {
      startBehavior = next;
    },
    setRecoverInFlightTasks: (next: typeof recoverImpl) => {
      recoverImpl = next;
    },
    logs: (): string =>
      [...logSpy.mock.calls, ...errorSpy.mock.calls].map((call) => call.join(' ')).join('\n'),
    logCalls: () => logSpy.mock.calls.map((call) => call.join(' ')),
    errorCalls: () => errorSpy.mock.calls.map((call) => call.join(' ')),
    dispose: () => manager.dispose(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('offline-agent watcher detection (R1)', () => {
  test('an offline change after a live agent starts immediately with the watcher reason', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.goOffline();
    await h.settle();
    await h.flushStarted();

    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]).toMatchObject({
      reason: DaemonStartReasonCode.OFFLINE_RESTART,
      wantResume: false,
      model: DEFAULT_CONFIG.model,
      agentHarness: DEFAULT_CONFIG.agentHarness,
      workingDir: DEFAULT_CONFIG.workingDir,
    });
    expect(h.logs()).toContain('[NativeDelivery:offline-restart]');
    expect(h.logs()).toContain('reason=armed');
    expect(h.logs()).toContain('reason=agent_running');
    h.dispose();
  });

  test('a role that never ran in this daemon session does not qualify', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setSlot({ state: 'idle' });
    await h.settle();

    expect(h.starts).toHaveLength(0);
    expect(h.logs()).toBe('');
    h.dispose();
  });

  test('an idle slot with no prior live agent is not an offline change', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setSlot({ state: 'idle' });
    h.notifyPresence();
    await h.settle();

    expect(h.starts).toHaveLength(0);
    h.dispose();
  });

  test('spawning, stopping, and running without a pid are not offline changes', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.setSlot({ state: 'spawning' });
    h.setSlot({ state: 'stopping' });
    h.setSlot({ state: 'running' });
    h.setSlot({ state: 'idle' });
    await h.settle();

    expect(h.starts).toHaveLength(0);
    h.dispose();
  });

  test('a reaped dead process becomes an offline change when its slot returns to idle', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    // The liveness sweep reaps a dead pid through handleExit, which resets the slot to idle.
    h.goOffline();
    await h.settle();
    await h.flushStarted();

    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]?.reason).toBe(DaemonStartReasonCode.OFFLINE_RESTART);
    h.dispose();
  });
});

describe('offline-agent watcher task qualification (R2)', () => {
  test.each(['pending', 'acknowledged', 'in_progress'] as const)(
    'qualifies a role whose only local task is %s',
    async (status) => {
      const h = createHarness({ tasks: [task('task-1', { status })] });
      h.setRunning();
      h.goOffline();
      await h.settle();

      expect(h.starts).toHaveLength(1);
      h.dispose();
    }
  );

  test('does not qualify a role with only a completed task', async () => {
    const h = createHarness({ tasks: [task('task-1', { status: 'completed' })] });
    h.setRunning();
    h.goOffline();
    await h.settle();

    expect(h.starts).toHaveLength(0);
    expect(h.logs()).toContain('reason=no_qualifying_task');
    h.dispose();
  });

  test('does not qualify a role with only a parked task', async () => {
    const h = createHarness({
      tasks: [pendingTask()],
      parkedTaskIds: [`${CHATROOM}:${ROLE}:task-1`],
    });
    h.setRunning();
    h.goOffline();
    await h.settle();

    expect(h.starts).toHaveLength(0);
    expect(h.logs()).toContain('reason=no_qualifying_task');
    h.dispose();
  });

  test('qualifies a role with a parked task and another active task', async () => {
    const h = createHarness({
      tasks: [pendingTask('task-parked'), pendingTask('task-active')],
      parkedTaskIds: [`${CHATROOM}:${ROLE}:task-parked`],
    });
    h.setRunning();
    h.goOffline();
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.logs()).toContain('task=task-active');
    h.dispose();
  });

  test('does not qualify a role with no local task', async () => {
    const h = createHarness();
    h.setRunning();
    h.goOffline();
    await h.settle();

    expect(h.starts).toHaveLength(0);
    expect(h.logs()).toContain('reason=no_qualifying_task');
    h.dispose();
  });
});

describe('offline-agent watcher recovery ordering (R3)', () => {
  test('waits for the session-loss recovery gate to close before the first start', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    let releaseRecovery!: () => void;
    const recoveryGate = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    h.setRecoverInFlightTasks(async () => {
      h.order.push('recover-start');
      await recoveryGate;
      h.order.push('recover-end');
      return { released: 1, skipped: 0 };
    });
    h.setRunning();
    h.exitProcess();
    await h.settle();

    expect(h.recoverInFlightTasks).toHaveBeenCalledTimes(1);
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]?.armed).toBe(true);
    expect(h.starts).toHaveLength(0);

    releaseRecovery();
    await h.settle();
    await h.flushStarted();

    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]?.reason).toBe(DaemonStartReasonCode.OFFLINE_RESTART);
    expect(h.order.indexOf('recover-end')).toBeGreaterThan(-1);
    expect(h.order.indexOf('recover-end')).toBeLessThan(
      h.order.indexOf(`start:${DaemonStartReasonCode.OFFLINE_RESTART}`)
    );
    expect(h.stops.map((stop) => stop.reason)).toEqual(['daemon.respawn']);
    h.dispose();
  });

  test('the recovery gate stays open across the process-scope reset', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    let releaseRecovery!: () => void;
    const recoveryGate = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    h.setRecoverInFlightTasks(async () => {
      await recoveryGate;
      return { released: 1, skipped: 0 };
    });
    h.setRunning();
    h.exitProcess();
    await h.settle();
    expect(h.resetProcessScope).toHaveBeenCalledTimes(1);
    expect(h.starts).toHaveLength(0);

    releaseRecovery();
    await h.settle();
    await h.flushStarted();
    expect(h.starts).toHaveLength(1);
    h.dispose();
  });
});

describe('offline-agent watcher retry ladder (R4)', () => {
  test('first attempt is immediate, then delays are 1, 2, 4, 8, 15, 15, 15, 15 seconds', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    const startTime = Date.now();
    h.goOffline();
    await h.settle();

    const startTimes: number[] = [];
    // The harness records starts; capture their wall-clock time from logs instead by
    // driving timers stepwise and counting attempts.
    expect(h.starts).toHaveLength(1);
    startTimes.push(Date.now() - startTime);

    const delays = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000, 15_000];
    for (const delay of delays) {
      await vi.advanceTimersByTimeAsync(delay);
      await h.settle();
      startTimes.push(Date.now() - startTime);
    }

    expect(h.starts).toHaveLength(9);
    expect(h.starts.every((start) => start.reason === DaemonStartReasonCode.OFFLINE_RESTART)).toBe(
      true
    );
    expect(startTimes).toEqual([0, 1_000, 3_000, 7_000, 15_000, 30_000, 45_000, 60_000, 75_000]);
    expect(h.logs()).toContain('delayMs=1000');
    expect(h.logs()).toContain('delayMs=2000');
    expect(h.logs()).toContain('delayMs=4000');
    expect(h.logs()).toContain('delayMs=8000');
    expect(h.logs()).toContain('delayMs=15000');
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toEqual({
      armed: true,
      attempts: 9,
      nextDelayMs: 15_000,
    });
    h.dispose();
  });

  test('the ladder keeps firing after 50 failed attempts', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    for (const delay of [1_000, 2_000, 4_000, 8_000]) {
      await vi.advanceTimersByTimeAsync(delay);
      await h.settle();
    }
    for (let index = 0; index < 50; index += 1) {
      await vi.advanceTimersByTimeAsync(15_000);
      await h.settle();
    }

    expect(h.starts.length).toBeGreaterThan(50);
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toMatchObject({
      armed: true,
      nextDelayMs: 15_000,
    });
    expect(vi.getTimerCount()).toBe(1);
    h.dispose();
  });
});

describe('offline-agent watcher ladder end conditions (R5)', () => {
  test('a running agent ends the ladder and clears its timer', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(vi.getTimerCount()).toBe(1);

    h.setRunning(); // another path started the agent
    await h.settle();
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toMatchObject({
      armed: false,
      nextDelayMs: null,
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.starts).toHaveLength(1);
    expect(h.logs()).toContain('reason=agent_running');
    h.dispose();
  });

  test('a successful attempt ends the ladder', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.goOffline();
    await h.settle();
    await h.flushStarted();

    expect(h.starts).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.logs()).toContain('reason=agent_running');
    h.dispose();
  });

  test('no qualifying task remaining ends the ladder before the next start', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    h.taskInbox.remove(CHATROOM, ROLE, 'task-1');
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.logs()).toContain('reason=no_qualifying_task');
    h.dispose();
  });

  test('an explicit reset ends the ladder and clears live tracking', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(vi.getTimerCount()).toBe(1);

    h.manager.resetRole({ chatroomId: CHATROOM, role: ROLE, mode: 'explicit' });
    expect(vi.getTimerCount()).toBe(0);
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toBeUndefined();
    expect(h.logs()).toContain('reason=role_reset');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.starts).toHaveLength(1);
    h.dispose();
  });

  test('dispose ends the ladder and clears its timer', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(vi.getTimerCount()).toBe(1);

    h.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.starts).toHaveLength(1);
  });

  test('a new qualifying offline change resets the attempt count', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();
    expect(h.starts).toHaveLength(2);
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]?.attempts).toBe(2);

    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toEqual({
      armed: true,
      attempts: 1,
      nextDelayMs: 1_000,
    });
    h.dispose();
  });
});

describe('offline-agent watcher stop handling (R6)', () => {
  test.each([
    'user.stop',
    'user.restart',
    'platform.team_switch',
    'platform.task_cancelled',
    'platform.ephemeral_task_complete',
    'daemon.shutdown',
  ])('a directed %s stop blocks the restart at detection', async (reason) => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.goOffline({ stopRequested: true, expectedStopReason: reason });
    await h.settle();

    expect(h.starts).toHaveLength(0);
    expect(h.logs()).toContain(`reason=directed_stop:${reason}`);
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toBeUndefined();
    h.dispose();
  });

  test('a directed stop ends an armed ladder at the next attempt', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    const slot = h.slots.get(`${CHATROOM}:${ROLE}`);
    if (slot) {
      slot.stopRequested = true;
      slot.expectedStopReason = 'user.stop';
    }
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.logs()).toContain('reason=directed_stop:user.stop');
    h.dispose();
  });

  test('an active chatroom stop scope blocks the restart', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    const barrier = createChatroomScopeBarrier();
    const release = await barrier.acquire(CHATROOM);
    try {
      h.setRunning();
      h.goOffline();
      await h.settle();

      expect(h.starts).toHaveLength(0);
      expect(h.logs()).toContain('reason=chatroom_stop_scope');
    } finally {
      release();
      h.dispose();
    }
  });

  test('the automatic crash-cleanup stop does not block the restart', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.goOffline({ stopRequested: true, expectedStopReason: 'daemon.respawn' });
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]?.reason).toBe(DaemonStartReasonCode.OFFLINE_RESTART);
    h.dispose();
  });

  test('a start that races with a user stop is refused with stop_requested and ends the ladder', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'stop_requested', stopReason: 'user.stop' });
    h.setRunning();
    h.goOffline();
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.errorCalls().join('\n')).toContain('error=stop_requested');
    expect(h.logs()).toContain('reason=stop_requested');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.starts).toHaveLength(1);
    h.dispose();
  });

  test('a user-stopped role with an assigned task stays stopped', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.goOffline({ stopRequested: true, expectedStopReason: 'user.stop' });
    await h.settle();
    await vi.advanceTimersByTimeAsync(60_000);
    await h.settle();

    expect(h.starts).toHaveLength(0);
    h.dispose();
  });
});

describe('offline-agent watcher configuration handling (R7)', () => {
  test('re-resolves the model and harness on each attempt', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts.map((start) => start.model)).toEqual([DEFAULT_CONFIG.model]);

    h.setConfig({ ...DEFAULT_CONFIG, model: 'model-2' });
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();
    expect(h.starts.map((start) => start.model)).toEqual([DEFAULT_CONFIG.model, 'model-2']);

    h.setConfig({ ...DEFAULT_CONFIG, model: 'model-2', agentHarness: 'claude-sdk' });
    await vi.advanceTimersByTimeAsync(2_000);
    await h.settle();
    expect(h.starts.map((start) => start.agentHarness)).toEqual([
      DEFAULT_CONFIG.agentHarness,
      DEFAULT_CONFIG.agentHarness,
      'claude-sdk',
    ]);
    h.dispose();
  });

  test('keeps the ladder armed while the configuration is syncing', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    h.setConfig(undefined);
    h.setConfigState('syncing');
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.logs()).toContain('reason=config_syncing');
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toMatchObject({
      armed: true,
      nextDelayMs: 2_000,
    });
    expect(vi.getTimerCount()).toBe(1);

    h.setConfig({ ...DEFAULT_CONFIG, model: 'model-3' });
    h.setConfigState('ready');
    await vi.advanceTimersByTimeAsync(2_000);
    await h.settle();
    expect(h.starts).toHaveLength(2);
    expect(h.starts.at(-1)?.model).toBe('model-3');
    h.dispose();
  });

  test('a synced absent configuration ends the ladder with one log line and no start', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    h.setConfig(undefined);
    h.setConfigState('absent');
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.logs()).toContain('reason=config_absent');
    expect(h.logCalls().filter((line) => line.includes('reason=config_absent'))).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toBeUndefined();
    h.dispose();
  });

  test('a removed configuration does not start an agent', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setRunning();
    h.setConfig(undefined);
    h.setConfigState('absent');
    h.goOffline();
    await h.settle();

    expect(h.starts).toHaveLength(0);
    expect(h.logs()).toContain('reason=config_absent');
    h.dispose();
  });
});

describe('offline-agent watcher duplicate-start guards (R8)', () => {
  test('does not start while the slot is spawning', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    h.slots.set(`${CHATROOM}:${ROLE}`, { state: 'spawning' });
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.logs()).toContain('reason=slot_spawning');
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toMatchObject({
      armed: true,
      attempts: 2,
      nextDelayMs: 2_000,
    });
    h.dispose();
  });

  test('does not start while the slot is running with a live process', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    h.setRunning();
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    h.dispose();
  });

  test('does not start while another respawn restart is pending', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);

    (h.manager as unknown as { respawnStartRetries: Map<string, unknown> }).respawnStartRetries.set(
      `${CHATROOM}:${ROLE}`,
      { restartId: 1, request: {}, attempts: 1 }
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(1);
    expect(h.logs()).toContain('reason=respawn_retry_pending');
    expect(vi.getTimerCount()).toBe(0);
    h.dispose();
  });

  test.each(['user.start', 'user.restart', 'platform.pending_task_wake', 'daemon.respawn'])(
    'any other start for the role (%s) ends the watcher ladder',
    async (reason) => {
      const h = createHarness({ tasks: [pendingTask()] });
      h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
      h.setRunning();
      h.goOffline();
      await h.settle();
      expect(h.starts).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(1);

      h.emitStarted({ chatroomId: CHATROOM, role: ROLE, reason });
      await h.flushStarted();

      expect(vi.getTimerCount()).toBe(0);
      expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toMatchObject({ armed: false });
      await vi.advanceTimersByTimeAsync(60_000);
      await h.settle();
      expect(h.starts).toHaveLength(1);
      expect(h.logs()).toContain(`reason=agent_started:${reason}`);
      h.dispose();
    }
  );

  test('the existing respawn retry path ends the watcher ladder', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    expect(h.starts).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    (
      h.manager as unknown as {
        beginRespawnStartRetries: (request: unknown) => void;
      }
    ).beginRespawnStartRetries({
      chatroomId: CHATROOM,
      role: ROLE,
      workingDir: DEFAULT_CONFIG.workingDir,
      startInput: {
        chatroomId: CHATROOM,
        role: ROLE,
        agentHarness: DEFAULT_CONFIG.agentHarness,
        model: DEFAULT_CONFIG.model,
        workingDir: DEFAULT_CONFIG.workingDir,
        reason: DaemonStartReasonCode.RESPAWN,
        wantResume: false,
      },
    });

    expect(h.logs()).toContain('reason=respawn_retry_pending');
    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toBeUndefined();
    h.dispose();
  });
});

describe('offline-agent watcher diagnostics (R10)', () => {
  test('debug state shows armed, attempts, and next delay while retrying', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();

    expect(h.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toEqual({
      armed: true,
      attempts: 1,
      nextDelayMs: 1_000,
    });
    const failed = h.errorCalls().join('\n');
    expect(failed).toContain('[NativeDelivery:offline-restart]');
    expect(failed).toContain(`chatroom=${CHATROOM}`);
    expect(failed).toContain(`role=${ROLE}`);
    expect(failed).toContain('task=task-1');
    expect(failed).toContain('attempt=1');
    expect(failed).toContain('error=rate_limited');
    h.dispose();
  });

  test('failed attempts emit no error lifecycle fact', async () => {
    const h = createHarness({ tasks: [pendingTask()] });
    h.setStartBehavior({ kind: 'fail', error: 'rate_limited' });
    h.setRunning();
    h.goOffline();
    await h.settle();
    await vi.advanceTimersByTimeAsync(1_000);
    await h.settle();

    expect(h.starts).toHaveLength(2);
    expect(h.lifecycleFacts).toEqual([]);
    h.dispose();
  });
});
