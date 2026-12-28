/**
 * Offline-agent watcher — end-to-end over the real AgentWorkManager and TaskService.
 *
 * Only the agent process manager (a fake with a mutable slot), the backend, and
 * the handoff repository (in-memory) are replaced. Mocked harness, no LLM calls.
 * Included in the default `vitest run` suite.
 */
import { Effect } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DaemonStartReasonCode } from '../../../../domain/entities/agent-start-reason.js';
import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';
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
const WATCHER_REASON = DaemonStartReasonCode.OFFLINE_RESTART;

interface FakeSlot {
  state: 'idle' | 'spawning' | 'running' | 'stopping';
  pid?: number | undefined;
  harness?: string | undefined;
  model?: string | undefined;
  workingDir?: string | undefined;
  harnessSessionId?: string | undefined;
  nativeTurnPhase?: string | undefined;
  stopRequested?: boolean | undefined;
  expectedStopReason?: string | undefined;
}

function makeSlot(pid: number, harnessSessionId: string): FakeSlot {
  return {
    state: 'running',
    pid,
    harness: CONFIG.agentHarness,
    model: CONFIG.model,
    workingDir: CONFIG.workingDir,
    harnessSessionId,
    nativeTurnPhase: 'idle',
  };
}

function makeTask(): AssignedTaskWithContent {
  const now = 1_700_000_000_000;
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM,
    status: 'pending',
    assignedTo: ROLE,
    updatedAt: now,
    createdAt: now,
    agentConfig: { role: ROLE, machineId: MACHINE, ...CONFIG },
    taskContent: '## Goal\nDo the thing',
  } as unknown as AssignedTaskWithContent;
}

interface StartRecord {
  readonly reason: string;
  readonly wantResume: boolean;
  readonly agentHarness: string;
  readonly model?: string | undefined;
  readonly workingDir: string;
}

function createFakeAgents(options: { startFailures?: number; startError?: string } = {}) {
  let pidSeq = 101;
  let sessionSeq = 1;
  let slot: FakeSlot | undefined;
  let remainingStartFailures = options.startFailures ?? 0;
  const startError = options.startError ?? 'rate_limited';
  const prompts: string[] = [];
  const stops: { reason: string; pid?: number | undefined }[] = [];
  const starts: StartRecord[] = [];
  const order: string[] = [];
  const presenceListeners = new Set<() => void>();
  const startedListeners = new Set<(event: AgentStartedEvent) => Promise<unknown>>();
  const sessionLostListeners = new Set<
    (event: { chatroomId: string; role: string; pid: number; harnessSessionId?: string }) => void
  >();
  let pendingStarted: Promise<unknown>[] = [];

  const notifyPresence = (): void => {
    for (const listener of [...presenceListeners]) listener();
  };
  const emitStarted = (reason: string): void => {
    for (const listener of [...startedListeners]) {
      pendingStarted.push(
        Promise.resolve(listener({ chatroomId: CHATROOM, role: ROLE, reason: reason as never }))
      );
    }
  };
  const flushStarted = async (): Promise<void> => {
    const pending = pendingStarted;
    pendingStarted = [];
    await Promise.all(pending);
  };

  const agentMgr = {
    getSlot: () => slot,
    isStopRequested: () => slot?.stopRequested === true,
    listAllSlots: () => (slot ? [{ chatroomId: CHATROOM, role: ROLE, slot }] : []),
    subscribeAgentPresenceChanged: (handler: () => void) => {
      presenceListeners.add(handler);
      return () => presenceListeners.delete(handler);
    },
    subscribeAgentStarted: (listener: (event: AgentStartedEvent) => Promise<unknown>) => {
      startedListeners.add(listener);
      return () => startedListeners.delete(listener);
    },
    subscribeAgentTurnEnded: () => () => undefined,
    subscribeAgentSessionLost: (
      listener: (event: {
        chatroomId: string;
        role: string;
        pid: number;
        harnessSessionId?: string;
      }) => void
    ) => {
      sessionLostListeners.add(listener);
      return () => sessionLostListeners.delete(listener);
    },
    subscribeAgentTurnProgress: () => () => undefined,
    resumeTurnForSlot: (args: { prompt: string }) =>
      Effect.promise(async () => {
        prompts.push(args.prompt);
      }),
  };

  const ops = {
    stopAgent: async (input: { reason: string; pid?: number }) => {
      stops.push({ reason: input.reason, pid: input.pid });
      order.push(`stop:${input.reason}`);
      if (slot) {
        slot.stopRequested = true;
        slot.expectedStopReason = input.reason;
        if (slot.state === 'running' && slot.pid !== undefined) {
          slot.state = 'idle';
          slot.pid = undefined;
          slot.harnessSessionId = undefined;
          slot.nativeTurnPhase = undefined;
          notifyPresence();
        }
      }
      return { success: true };
    },
    probeStart: async () => ({ ok: true as const }),
    startAgent: async (input: {
      reason: string;
      wantResume: boolean;
      agentHarness: string;
      model?: string;
      workingDir: string;
    }) => {
      starts.push({
        reason: input.reason,
        wantResume: input.wantResume,
        agentHarness: input.agentHarness,
        model: input.model,
        workingDir: input.workingDir,
      });
      order.push(`start:${input.reason}`);
      if (remainingStartFailures > 0) {
        remainingStartFailures -= 1;
        throw new Error(startError);
      }
      pidSeq += 1;
      sessionSeq += 1;
      slot = {
        ...makeSlot(pidSeq, `sess-${sessionSeq}`),
        harness: input.agentHarness,
        model: input.model,
        workingDir: input.workingDir,
      };
      notifyPresence();
      emitStarted(input.reason);
      return { success: true, pid: pidSeq };
    },
  };

  const serializedTails = new Map<string, Promise<unknown>>();
  const runSerializedForAgent = async <T>(
    key: { chatroomId: string; role: string; workingDir?: string },
    _options: unknown,
    operation: (operations: typeof ops, context: { signal: AbortSignal }) => Promise<T>
  ): Promise<T> => {
    const serializedKey = `${key.chatroomId}:${key.role.toLowerCase()}:${key.workingDir ?? ''}`;
    const previous = serializedTails.get(serializedKey) ?? Promise.resolve();
    const run = previous.then(() => operation(ops, { signal: new AbortController().signal }));
    serializedTails.set(
      serializedKey,
      run.then(
        () => undefined,
        () => undefined
      )
    );
    return run;
  };

  return {
    agentMgr,
    runSerializedForAgent,
    prompts,
    stops,
    starts,
    order,
    current: () => slot,
    flushStarted,
    /** Starts an agent outside the watcher, as a user or wake path would. */
    startExternally: (reason: string) => {
      pidSeq += 1;
      sessionSeq += 1;
      slot = makeSlot(pidSeq, `sess-${sessionSeq}`);
      notifyPresence();
      emitStarted(reason);
    },
    /** Starts the initial agent that makes the role live for the watcher. */
    startInitial: () => {
      pidSeq += 1;
      sessionSeq += 1;
      slot = makeSlot(pidSeq, `sess-${sessionSeq}`);
      notifyPresence();
      emitStarted('user.start');
    },
    /** Mirrors AgentProcessExit.handleExitEffect for a running slot. */
    exitProcess: () => {
      const current = slot;
      if (!current || current.pid === undefined) throw new Error('no running slot to exit');
      order.push('process-exit');
      for (const listener of [...sessionLostListeners]) {
        listener({
          chatroomId: CHATROOM,
          role: ROLE,
          pid: current.pid,
          ...(current.harnessSessionId === undefined
            ? {}
            : { harnessSessionId: current.harnessSessionId }),
        });
      }
      current.state = 'idle';
      current.pid = undefined;
      current.harnessSessionId = undefined;
      current.nativeTurnPhase = undefined;
      notifyPresence();
    },
    resetProcessScope: async () => {
      slot = undefined;
      notifyPresence();
    },
  };
}

function createDaemon(options: { agents?: ReturnType<typeof createFakeAgents> } = {}) {
  const agents = options.agents ?? createFakeAgents();
  const task = makeTask();
  const mutations: Record<string, unknown>[] = [];
  const backend = {
    mutation: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
      mutations.push(args);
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
    query: vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
      // Machine-wide active task snapshot reconciled on boot and agent start.
      if (
        'machineId' in args &&
        'sessionId' in args &&
        !('taskId' in args) &&
        !('chatroomId' in args) &&
        !('role' in args)
      ) {
        return [task];
      }
      if ('machineId' in args && 'taskId' in args && !('chatroomId' in args)) return task;
      if ('chatroomId' in args && 'taskId' in args) return { fullCliOutput: 'DELIVERY OUTPUT' };
      if ('chatroomId' in args && 'role' in args) {
        const matchesRole =
          task.agentConfig.role.toLowerCase() === String(args.role).trim().toLowerCase();
        return args.chatroomId === task.chatroomId && matchesRole ? [task] : [];
      }
      return [];
    }),
  };
  const handoffRepository = createInMemoryTaskHandoffRepository();
  const taskService = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => CONFIG, state: () => 'ready' } as never,
    handoffRepository,
    backend: { mutation: backend.mutation as never, query: backend.query as never },
    lifecycleOutbox: { enqueue: vi.fn(async () => ({ success: true })) },
  } as never);
  // Seed the inbox the way the TaskService's own inbox does; its reader type is read-only.
  (taskService.taskInboxState as unknown as { upsert(tasks: unknown[]): void }).upsert([task]);

  const lifecycleFacts: unknown[] = [];
  const manager = new AgentWorkManager({
    configurationService: { get: () => CONFIG, state: () => 'ready' } as never,
    agentMgr: agents.agentMgr as never,
    runSerializedForAgent: agents.runSerializedForAgent as never,
    acquireNativeDeliverySlot: async () => {
      const current = agents.current();
      return current?.state === 'running' && current.harnessSessionId ? (current as never) : null;
    },
    sessionDeps: {
      sessionId: 'session-1',
      convexUrl: 'http://test:3210',
      machineId: MACHINE,
      backend,
    } as never,
    machineId: MACHINE,
    taskInboxState: taskService.taskInboxState,
    agentTaskState: createAgentTaskStateService(),
    lifecycleOutbox: {
      enqueue: async (fact) => {
        lifecycleFacts.push(fact);
      },
    },
    resetProcessScope: () => agents.resetProcessScope(),
    taskService,
  });

  const flush = async (): Promise<void> => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  };

  return {
    manager,
    taskService,
    agents,
    mutations,
    backend,
    lifecycleFacts,
    injections: () => agents.prompts.filter((prompt) => !prompt.startsWith('Your previous turn')),
    startInitialAgent: async () => {
      agents.startInitial();
      await agents.flushStarted();
      await vi.waitFor(() => expect(agents.prompts).toHaveLength(1));
    },
    flush,
    dispose: () => manager.dispose(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('offline-agent watcher, end to end', () => {
  test('a crash restarts the agent after recovery with the automatic reason and delivers once', async () => {
    const d = createDaemon();
    await d.startInitialAgent();
    const agents = d.agents;
    const manager = d.manager;

    let releaseRecovery!: () => void;
    const recoveryGate = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    const originalRecover = d.taskService.recoverInFlightTasks.bind(d.taskService);
    const recoverSpy = vi
      .spyOn(d.taskService, 'recoverInFlightTasks')
      .mockImplementation(async (args) => {
        await recoveryGate;
        const result = await originalRecover(args);
        agents.order.push('recovery-complete');
        return result;
      });

    agents.exitProcess();
    await vi.waitFor(() => expect(recoverSpy).toHaveBeenCalledTimes(1));
    // The recovery gate is open: the watcher must not start the agent yet.
    expect(agents.starts).toEqual([]);
    expect(manager.debugState(CHATROOM).offlineRestarts[ROLE]?.armed).toBe(true);

    releaseRecovery();
    await vi.waitFor(() => expect(agents.starts).toHaveLength(1));
    await agents.flushStarted();
    await vi.waitFor(() => expect(d.injections()).toHaveLength(2));

    expect(agents.starts).toEqual([
      {
        reason: WATCHER_REASON,
        wantResume: false,
        agentHarness: CONFIG.agentHarness,
        model: CONFIG.model,
        workingDir: CONFIG.workingDir,
      },
    ]);
    expect(agents.stops).toHaveLength(1);
    expect(agents.stops[0]).toMatchObject({ reason: 'daemon.respawn' });
    expect(agents.order.indexOf('recovery-complete')).toBeGreaterThan(-1);
    expect(agents.order.indexOf('recovery-complete')).toBeLessThan(
      agents.order.indexOf(`start:${WATCHER_REASON}`)
    );
    // One initial delivery, one delivery after the crash restart.
    expect(d.injections()).toHaveLength(2);
    expect(
      d.lifecycleFacts.filter((fact) => (fact as { status?: string }).status === 'error')
    ).toEqual([]);
    expect(
      ['pending', 'acknowledged', 'in_progress'].includes(
        d.taskService.taskInboxState.getForRole(CHATROOM, ROLE, TASK_ID)?.status ?? ''
      )
    ).toBe(true);
    d.dispose();
  });

  test('a second path start ends the watcher ladder', async () => {
    vi.useFakeTimers();
    try {
      const agents = createFakeAgents({ startFailures: 1 });
      const d = createDaemon({ agents });
      await d.startInitialAgent();
      d.agents.exitProcess();
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
      await agents.flushStarted();
      await d.flush();

      expect(agents.starts).toHaveLength(1);
      expect(d.manager.debugState(CHATROOM).offlineRestarts[ROLE]).toEqual({
        armed: true,
        attempts: 1,
        nextDelayMs: 1_000,
      });

      agents.startExternally('user.start');
      await agents.flushStarted();
      expect(d.manager.debugState(CHATROOM).offlineRestarts[ROLE]?.armed).toBe(false);

      await vi.advanceTimersByTimeAsync(60_000);
      await d.flush();
      expect(agents.starts).toHaveLength(1);
      d.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test('failed starts schedule the 1, 2, 4, 8, 15, and 15 second delays', async () => {
    vi.useFakeTimers();
    try {
      const agents = createFakeAgents({ startFailures: 100 });
      const d = createDaemon({ agents });
      await d.startInitialAgent();

      const startTime = Date.now();
      const startTimes: number[] = [];
      const recordStartCount = () => {
        while (startTimes.length < agents.starts.length) startTimes.push(Date.now() - startTime);
      };
      d.agents.exitProcess();
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
      await agents.flushStarted();
      await d.flush();
      recordStartCount();
      expect(agents.starts).toHaveLength(1);
      expect(agents.starts[0]?.reason).toBe(WATCHER_REASON);

      for (const delay of [1_000, 2_000, 4_000, 8_000, 15_000, 15_000]) {
        await vi.advanceTimersByTimeAsync(delay);
        await d.flush();
        recordStartCount();
      }

      const watcherStarts = startTimes.slice(0, 7);
      const intervals = watcherStarts.slice(1).map((time, index) => time - watcherStarts[index]!);
      expect(intervals).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
      expect(agents.starts.every((start) => start.reason === WATCHER_REASON)).toBe(true);
      expect(
        d.lifecycleFacts.filter((fact) => (fact as { status?: string }).status === 'error')
      ).toEqual([]);
      d.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test('the automatic watcher restart keeps the redelivery ladder and still parks when exhausted', async () => {
    const d = createDaemon();
    vi.spyOn(d.manager, 'requestReconcile').mockResolvedValue([]);

    const first = await d.taskService.recordTurnFailure({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
    });
    const second = await d.taskService.recordTurnFailure({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
    });
    expect([first.attempts, second.attempts]).toEqual([1, 2]);

    await d.manager.handleAgentStarted({
      chatroomId: CHATROOM,
      role: ROLE,
      reason: WATCHER_REASON,
    });
    const third = await d.taskService.recordTurnFailure({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
    });
    expect(third.attempts).toBe(3);

    const nudge = await d.taskService.decideUncoveredTurnEnd({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
      sessionKey: '1:a',
    });
    expect(nudge.action).toBe('nudge');
    d.taskService.confirmNudgeSent({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
      sessionKey: '1:a',
    });
    const restart = await d.taskService.decideUncoveredTurnEnd({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
      sessionKey: '1:a',
    });
    expect(restart.action).toBe('restart-session');

    await d.manager.handleAgentStarted({
      chatroomId: CHATROOM,
      role: ROLE,
      reason: WATCHER_REASON,
    });
    const nextNudge = await d.taskService.decideUncoveredTurnEnd({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
      sessionKey: '2:b',
    });
    expect(nextNudge.action).toBe('nudge');
    d.taskService.confirmNudgeSent({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
      sessionKey: '2:b',
    });
    const park = await d.taskService.decideUncoveredTurnEnd({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: TASK_ID,
      sessionKey: '2:b',
    });
    expect(park.action).toBe('park');
    expect(
      d.taskService.isRedeliveryExhausted({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID })
    ).toBe(true);
    d.dispose();
  });
});
