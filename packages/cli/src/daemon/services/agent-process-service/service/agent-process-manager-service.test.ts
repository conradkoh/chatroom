import { describe, expect, it, vi } from 'vitest';

import {
  createAgentProcessManagerService as createApplicationService,
  type AgentProcessManagerCommand,
  type AgentProcessManagerExecutionPort,
  type AgentProcessManagerService,
  type AgentProcessManagerServiceDependencies,
} from './agent-process-manager-service.js';
import type {
  AcquireNativeDeliverySlotInput,
  AgentProcessOperationResult,
} from './ports/agent-process-lifecycle.js';
import type {
  EnsureRunningOpts,
  StopOpts,
} from '../../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';
import { AGENT_START_DISPOSITION } from '../../../domain/entities/agent-slot.js';
import { createAgentProcessCommandBus } from '../infrastructure/adapters/agent-process-command-bus.js';
import { InMemoryCommandNotifier } from '../infrastructure/components/command-notifier/index.js';
import type { CommandQueueConsumerOptions } from '../infrastructure/components/command-queue/index.js';

type TestServiceDependencies = Omit<AgentProcessManagerServiceDependencies, 'commandBus'> & {
  consumer?: CommandQueueConsumerOptions;
  restartAgent?: (input: { chatroomId: string; role: string }) => Promise<void>;
};

function createAgentProcessManagerService(
  deps: TestServiceDependencies
): AgentProcessManagerService {
  return createApplicationService({
    execution: deps.execution,
    notifier: deps.notifier,
    commandBus: createAgentProcessCommandBus({
      execution: deps.execution,
      notifier: deps.notifier,
      restartAgent: deps.restartAgent,
      consumer: deps.consumer,
    }),
  });
}

function createExecution(events: string[]): AgentProcessManagerExecutionPort {
  return {
    runSerializedForAgent: async (_key, operation) => operation(),
    probeStart: vi.fn(async () => ({ ok: true as const })),
    ensureRunning: vi.fn(async (input) => {
      events.push(`start:${input.chatroomId}:${input.role}`);
      return { success: true };
    }),
    stop: vi.fn(async (input) => {
      events.push(`stop:${input.chatroomId}:${input.role}`);
      return { success: true };
    }),
    handleExit: vi.fn(async () => undefined),
    reset: vi.fn(async () => undefined),
    getSlot: vi.fn(() => undefined),
    isStopRequested: vi.fn(() => false),
    listActive: vi.fn(() => []),
    clearStuckStoppingSlot: vi.fn(async () => false),
    whenTurnEndsIdle: vi.fn(async () => undefined),
    resumeTurnForSlot: vi.fn(async () => undefined),
    subscribeAgentTurnEnded: () => () => undefined,
    subscribeAgentStarted: () => () => undefined,
    subscribeAgentSessionLost: () => () => undefined,
    subscribeAgentTurnProgress: () => () => undefined,
  };
}

const startInput = (chatroomId: string, role: string) =>
  ({
    chatroomId,
    role,
    agentHarness: 'claude-sdk',
    workingDir: '/tmp/workspace',
    reason: 'test',
    wantResume: false,
  }) as unknown as EnsureRunningOpts;

const acquireInput = (
  chatroomId: string,
  role: string,
  timeoutMs = 1_000
): AcquireNativeDeliverySlotInput => ({ chatroomId, role, timeoutMs });

const stopInput = (chatroomId: string, role: string, workingDir?: string) =>
  ({ chatroomId, role, reason: 'user.stop', ...(workingDir ? { workingDir } : {}) }) as StopOpts;

async function waitForEventCount(events: string[], count: number): Promise<void> {
  await vi.waitFor(() => expect(events).toHaveLength(count), { timeout: 1_000 });
}

describe('AgentProcessManagerService', () => {
  it('purges queued commands and notifies their callers when reset is requested', async () => {
    const events: string[] = [];
    const notifier = new InMemoryCommandNotifier<
      AgentProcessManagerCommand,
      AgentProcessOperationResult
    >();
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      notifier,
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });
    const notifications: string[] = [];
    service.subscribe({}, (notification) => {
      notifications.push(`${notification.operationId}:${notification.status}`);
    });

    const pending = service.stopAgent(stopInput('room-1', 'builder'));
    const result = await service.reset({ scope: 'chatroom', chatroomId: 'room-1' });

    await expect(pending).rejects.toThrow('reset cancelled');
    expect(result.purgedMessageCount).toBe(1);
    expect(result.cancelledOperationIds).toHaveLength(1);
    expect(notifications).toEqual([`${result.cancelledOperationIds[0]}:cancelled`]);
    expect(events).toEqual([]);
  });

  it('serializes concurrent resets instead of rejecting the later ones', async () => {
    const events: string[] = [];
    const execution = createExecution(events);
    let releaseFirst!: () => void;
    let resetCalls = 0;
    execution.reset = vi.fn(async (input) => {
      resetCalls += 1;
      events.push(`reset:${input.scope}:${'role' in input ? input.role : '*'}`);
      if (resetCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    });
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    const first = service.reset({
      scope: 'chatroom-role',
      chatroomId: 'room-1',
      role: 'builder',
    });
    const second = service.reset({
      scope: 'chatroom-role',
      chatroomId: 'room-1',
      role: 'reviewer',
    });
    await vi.waitFor(() => expect(events).toEqual(['reset:chatroom-role:builder']));
    expect(service.debugState?.().resetting).toBe(true);

    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(events).toEqual(['reset:chatroom-role:builder', 'reset:chatroom-role:reviewer']);
    expect(service.debugState?.().resetting).toBe(false);
  });

  it('resumes polling after resetting an active service', async () => {
    const events: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    service.startProcessing();
    await service.reset({ scope: 'chatroom', chatroomId: 'room-1' });
    await expect(service.startAgent(startInput('room-1', 'builder'))).resolves.toMatchObject({
      status: 'succeeded',
    });
    await waitForEventCount(events, 1);
    await service.stopProcessing();

    expect(events).toEqual(['start:room-1:builder']);
  });

  it('leaves another chatroom queue intact during reset', async () => {
    const events: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    const roomOne = service.stopAgent(stopInput('room-1', 'builder'));
    const roomTwo = service.stopAgent(stopInput('room-2', 'builder'));
    await service.reset({ scope: 'chatroom', chatroomId: 'room-1' });

    await expect(roomOne).rejects.toThrow('reset cancelled');
    service.startProcessing();
    await expect(roomTwo).resolves.toMatchObject({ status: 'succeeded' });
    await service.stopProcessing();

    expect(events).toEqual(['stop:room-2:builder']);
  });

  it('can reset one role without purging the other roles in the chatroom', async () => {
    const events: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    const builder = service.stopAgent(stopInput('room-1', 'builder'));
    const reviewer = service.stopAgent(stopInput('room-1', 'reviewer'));
    await service.reset({ scope: 'chatroom-role', chatroomId: 'room-1', role: 'BUILDER' });

    await expect(builder).rejects.toThrow('reset cancelled');
    service.startProcessing();
    await expect(reviewer).resolves.toMatchObject({ status: 'succeeded' });
    await service.stopProcessing();

    expect(events).toEqual(['stop:room-1:reviewer']);
  });

  it('serializes a compound operation with lifecycle commands for the same agent key', async () => {
    const events: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    service.startProcessing();
    const compound = service.runSerializedForAgent(
      { chatroomId: 'room-1', role: 'builder', workingDir: '/tmp/workspace' },
      { timeoutMs: 1_000 },
      async (ops, context) => {
        await ops.stopAgent(stopInput('room-1', 'builder', '/tmp/workspace'), context.signal);
        await ops.startAgent(startInput('room-1', 'builder'), context.signal);
        return 'complete';
      }
    );
    const competing = service.stopAgent(stopInput('room-1', 'builder', '/tmp/workspace'));

    await expect(compound).resolves.toBe('complete');
    await expect(competing).resolves.toMatchObject({ status: 'succeeded' });
    service.stopProcessing();

    expect(events).toEqual(['stop:room-1:builder', 'start:room-1:builder', 'stop:room-1:builder']);
  });

  it('aborts a timed-out operation but holds the key until the operation settles', async () => {
    const events: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    service.startProcessing();
    let aborted = false;
    const timedOut = service.runSerializedForAgent(
      { chatroomId: 'room-1', role: 'builder' },
      { timeoutMs: 10 },
      async (_ops, context) =>
        new Promise<void>((resolve) => {
          context.signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              resolve();
            },
            { once: true }
          );
        })
    );
    const competing = service.stopAgent(stopInput('room-1', 'builder'));

    await expect(timedOut).rejects.toThrow('timed out');
    await expect(competing).resolves.toMatchObject({ status: 'succeeded' });
    service.stopProcessing();

    expect(aborted).toBe(true);
    expect(events).toEqual(['stop:room-1:builder']);
  });

  it('rejects serialized operations without a positive timeout', async () => {
    const service = createAgentProcessManagerService({
      execution: createExecution([]),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.runSerializedForAgent(
        { chatroomId: 'room-1', role: 'builder' },
        { timeoutMs: 0 },
        async () => undefined
      )
    ).rejects.toThrow('timeout must be positive');
  });

  it('serializes lifecycle commands for the same agent key', async () => {
    const events: string[] = [];
    const notifications: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      restartAgent: vi.fn(async () => undefined),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    service.subscribe({ messageGroupId: 'room-1:builder:/tmp/workspace' }, (notification) => {
      notifications.push(`${notification.status}:${notification.messageId}`);
    });
    service.startProcessing();
    const startMessage = await service.startAgent(startInput('room-1', 'builder'));
    const stopMessage = await service.stopAgent(stopInput('room-1', 'builder', '/tmp/workspace'));
    await waitForEventCount(events, 2);
    await waitForEventCount(notifications, 2);
    service.stopProcessing();

    expect(events).toEqual(['start:room-1:builder', 'stop:room-1:builder']);
    expect(notifications).toEqual([
      `succeeded:${startMessage.messageId}`,
      `succeeded:${stopMessage.messageId}`,
    ]);
  });

  it('allows commands for different agent keys to be processed independently', async () => {
    const events: string[] = [];
    const service = createAgentProcessManagerService({
      execution: createExecution(events),
      restartAgent: vi.fn(async () => undefined),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    service.startProcessing();
    await Promise.all([
      service.startAgent(startInput('room-1', 'builder')),
      service.startAgent(startInput('room-2', 'builder')),
    ]);
    await waitForEventCount(events, 2);
    service.stopProcessing();

    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining(['start:room-1:builder', 'start:room-2:builder'])
    );
  });

  it('resolves the start disposition on a successful operation', async () => {
    const events: string[] = [];
    const execution = createExecution(events);
    execution.ensureRunning = vi.fn(async (input) => {
      events.push(`start:${input.chatroomId}:${input.role}`);
      return {
        success: true,
        pid: 42,
        disposition: AGENT_START_DISPOSITION.ALREADY_STARTED,
      };
    });
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });

    service.startProcessing();
    const result = await service.startAgent(startInput('room-1', 'builder'));
    await service.stopProcessing();

    expect(result.status).toBe('succeeded');
    expect(result.result?.disposition).toBe(AGENT_START_DISPOSITION.ALREADY_STARTED);
  });

  it('starts another agent while a slow start in a different role is still running', async () => {
    const events: string[] = [];
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const execution = createExecution(events);
    execution.ensureRunning = vi.fn(async (input) => {
      events.push(`start:${input.chatroomId}:${input.role}`);
      if (input.chatroomId === 'room-1' && input.role === 'builder') await slowGate;
      return { success: true };
    });
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
      consumer: { pollIntervalMs: 1, visibilityTimeoutMs: 100 },
    });
    service.startProcessing();

    const slow = service.startAgent(startInput('room-1', 'builder'));
    await waitForEventCount(events, 1);

    const other = service.startAgent(startInput('room-1', 'reviewer'));
    await vi.waitFor(() => expect(events).toContain('start:room-1:reviewer'), { timeout: 500 });

    releaseSlow();
    await expect(slow).resolves.toMatchObject({ status: 'succeeded' });
    await expect(other).resolves.toMatchObject({ status: 'succeeded' });
    await service.stopProcessing();

    expect(events).toEqual(['start:room-1:builder', 'start:room-1:reviewer']);
  });

  it.each([
    ['missing', undefined],
    ['idle', { state: 'idle' }],
    ['running without a PID', { state: 'running' }],
  ])('does not start native delivery for a %s slot', async (_label, slot) => {
    const events: string[] = [];
    const execution = {
      ...createExecution(events),
      getSlot: vi.fn(() => slot as never),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.acquireNativeDeliverySlot(acquireInput('room-1', 'builder'))
    ).resolves.toBeNull();
    expect(execution.ensureRunning).not.toHaveBeenCalled();
    expect(execution.stop).not.toHaveBeenCalled();
  });

  it('waits for an explicitly spawning native slot to become ready', async () => {
    let slot: Record<string, unknown> = { state: 'spawning' };
    let startedListener:
      ((event: { chatroomId: string; role: string }) => void | Promise<void>) | undefined;
    const execution = {
      ...createExecution([]),
      getSlot: vi.fn(() => slot as never),
      subscribeAgentStarted: vi.fn((listener) => {
        startedListener = listener;
        return () => undefined;
      }),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });
    const acquiring = service.acquireNativeDeliverySlot(acquireInput('room-1', 'builder'));
    setTimeout(() => {
      slot = {
        state: 'running',
        pid: 91,
        harness: 'cursor-sdk',
        model: 'gpt-4',
        workingDir: '/tmp/workspace',
        harnessSessionId: 'session-91',
        nativeTurnPhase: 'idle',
      };
      void startedListener?.({ chatroomId: 'room-1', role: 'builder' });
    }, 5);

    await expect(acquiring).resolves.toMatchObject({ pid: 91, harnessSessionId: 'session-91' });
    expect(execution.ensureRunning).not.toHaveBeenCalled();
  });

  it('returns null when an explicitly spawning slot is stopped while waiting', async () => {
    let slot: Record<string, unknown> = { state: 'spawning' };
    let startedListener:
      ((event: { chatroomId: string; role: string }) => void | Promise<void>) | undefined;
    const execution = {
      ...createExecution([]),
      getSlot: vi.fn(() => slot as never),
      subscribeAgentStarted: vi.fn((listener) => {
        startedListener = listener;
        return () => undefined;
      }),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });
    const acquiring = service.acquireNativeDeliverySlot(acquireInput('room-1', 'builder'));
    setTimeout(() => {
      slot = { state: 'idle' };
      void startedListener?.({ chatroomId: 'room-1', role: 'builder' });
    }, 5);

    await expect(acquiring).resolves.toBeNull();
  });

  it('returns waiting for a ready slot when stop intent is already marked', async () => {
    const slot = {
      state: 'running',
      pid: 55,
      harness: 'cursor-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/workspace',
      harnessSessionId: 'session-55',
      nativeTurnPhase: 'idle',
    };
    const execution = {
      ...createExecution([]),
      getSlot: vi.fn(() => slot as never),
      isStopRequested: vi.fn(() => true),
      stop: vi.fn(async () => ({ success: true })),
      ensureRunning: vi.fn(async () => ({ success: true })),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.acquireNativeDeliverySlot(acquireInput('room-1', 'builder'))
    ).resolves.toBeNull();
    expect(execution.isStopRequested).toHaveBeenCalledWith('room-1', 'builder');
    expect(execution.stop).not.toHaveBeenCalled();
    expect(execution.ensureRunning).not.toHaveBeenCalled();
  });

  it('returns the ready live slot regardless of its config fields', async () => {
    const slot = {
      state: 'running',
      pid: 55,
      harness: 'claude-sdk',
      model: 'old-model',
      workingDir: '/tmp/other',
      harnessSessionId: 'old-session',
      nativeTurnPhase: 'idle',
    };
    const execution = {
      ...createExecution([]),
      getSlot: vi.fn(() => slot as never),
      runSerializedForAgent: vi.fn(async (): Promise<never> => {
        throw new Error('runSerializedForAgent must not be called');
      }),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.acquireNativeDeliverySlot(acquireInput('room-1', 'builder'))
    ).resolves.toMatchObject({ pid: 55, harnessSessionId: 'old-session' });
    expect(execution.getSlot).toHaveBeenCalledWith('room-1', 'builder');
    expect(execution.isStopRequested).toHaveBeenCalledWith('room-1', 'builder');
    expect(execution.probeStart).not.toHaveBeenCalled();
    expect(execution.stop).not.toHaveBeenCalled();
    expect(execution.ensureRunning).not.toHaveBeenCalled();
    expect(execution.runSerializedForAgent).not.toHaveBeenCalled();
  });

  it('returns null at the deadline while the slot stays busy', async () => {
    const slot = {
      state: 'running',
      pid: 55,
      harnessSessionId: 's1',
      nativeTurnPhase: 'turn_in_flight',
    };
    const execution = {
      ...createExecution([]),
      getSlot: vi.fn(() => slot as never),
      runSerializedForAgent: vi.fn(async (): Promise<never> => {
        throw new Error('runSerializedForAgent must not be called');
      }),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.acquireNativeDeliverySlot(acquireInput('room-1', 'builder', 20))
    ).resolves.toBeNull();
    expect(execution.probeStart).not.toHaveBeenCalled();
    expect(execution.stop).not.toHaveBeenCalled();
    expect(execution.ensureRunning).not.toHaveBeenCalled();
    expect(execution.runSerializedForAgent).not.toHaveBeenCalled();
  });

  it('throws when the signal is aborted before acquisition starts', async () => {
    const execution = createExecution([]);
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });
    const controller = new AbortController();
    controller.abort(new Error('slot acquisition cancelled'));

    await expect(
      service.acquireNativeDeliverySlot({
        ...acquireInput('room-1', 'builder'),
        signal: controller.signal,
      })
    ).rejects.toMatchObject({
      _tag: 'NativeDeliverySlotAcquisitionCancelledError',
      message: 'slot acquisition cancelled',
    });
    expect(execution.getSlot).not.toHaveBeenCalled();
  });

  it('throws when the signal aborts while the slot is still starting', async () => {
    const execution = {
      ...createExecution([]),
      getSlot: vi.fn(() => ({ state: 'spawning' }) as never),
    };
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });
    const controller = new AbortController();
    const acquiring = service.acquireNativeDeliverySlot({
      ...acquireInput('room-1', 'builder'),
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(new Error('cancelled while waiting')), 5);

    await expect(acquiring).rejects.toThrow('cancelled while waiting');
    expect(execution.probeStart).not.toHaveBeenCalled();
    expect(execution.stop).not.toHaveBeenCalled();
    expect(execution.ensureRunning).not.toHaveBeenCalled();
  });

  it('forwards the optional accepted-delivery observer through the execution port', async () => {
    const events: string[] = [];
    const execution = createExecution(events);
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });
    const onAcceptedDelivery = vi.fn();

    await service.resumeTurnForSlot({
      chatroomId: 'room-1',
      role: 'builder',
      prompt: 'DELIVERED',
      onAcceptedDelivery,
    });

    expect(execution.resumeTurnForSlot).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      prompt: 'DELIVERED',
      onAcceptedDelivery,
    });
  });

  it('rejects a non-positive serialized timeout with a tagged error', async () => {
    const service = createAgentProcessManagerService({
      execution: createExecution([]),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.runSerializedForAgent(
        { chatroomId: 'room-1', role: 'builder' },
        { timeoutMs: 0 },
        async () => undefined
      )
    ).rejects.toMatchObject({
      _tag: 'InvalidSerializedTimeoutError',
      message: 'Serialized agent operation timeout must be positive',
    });
  });

  it('rejects a timed-out serialized operation with a tagged error', async () => {
    const service = createAgentProcessManagerService({
      execution: createExecution([]),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.runSerializedForAgent(
        { chatroomId: 'room-1', role: 'builder' },
        { timeoutMs: 5 },
        async (_ops, context) =>
          new Promise<void>((resolve) => {
            context.signal.addEventListener('abort', () => resolve(), { once: true });
          })
      )
    ).rejects.toMatchObject({
      _tag: 'SerializedOperationTimeoutError',
      message: 'Serialized agent operation timed out',
    });
  });

  it('rejects lifecycle commands with a tagged error while resetting', async () => {
    const execution = createExecution([]);
    let releaseReset!: () => void;
    const resetGate = new Promise<void>((resolve) => {
      releaseReset = resolve;
    });
    execution.reset = vi.fn(async () => {
      await resetGate;
    });
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    const resetting = service.reset({ scope: 'chatroom', chatroomId: 'room-1' });
    try {
      await expect(service.startAgent(startInput('room-1', 'builder'))).rejects.toMatchObject({
        _tag: 'AgentProcessManagerResettingError',
        message: 'Agent process manager is resetting',
      });
    } finally {
      releaseReset();
      await resetting;
    }
  });

  it('rejects a failed serialized operation with the wrapped cause message', async () => {
    const service = createAgentProcessManagerService({
      execution: createExecution([]),
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.runSerializedForAgent(
        { chatroomId: 'room-1', role: 'builder' },
        { timeoutMs: 1_000 },
        async () => {
          throw new Error('operation failed');
        }
      )
    ).rejects.toMatchObject({
      _tag: 'SerializedOperationFailureError',
      message: 'operation failed',
    });
  });

  it('rejects a serialized operation whose stop port op reports failure', async () => {
    const execution = createExecution([]);
    execution.stop = vi.fn(async () => ({ success: false }));
    const service = createAgentProcessManagerService({
      execution,
      notifier: new InMemoryCommandNotifier<
        AgentProcessManagerCommand,
        AgentProcessOperationResult
      >(),
    });

    await expect(
      service.runSerializedForAgent(
        { chatroomId: 'room-1', role: 'builder' },
        { timeoutMs: 1_000 },
        (ops, context) => ops.stopAgent(stopInput('room-1', 'builder'), context.signal)
      )
    ).rejects.toMatchObject({
      _tag: 'SerializedOperationFailureError',
      message: 'Agent stop failed',
    });
  });
});
