import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import type { LaunchBinding } from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';
import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import { getFunctionName } from 'convex/server';
import { Effect, Fiber } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import { runNativeInjectionEffect, type NativeInjectorDeps } from './native-task-injector.js';
import type { Id } from '../../../../api.js';
import { buildActivityLifecycleFact } from '../../../domain/entities/agent-lifecycle-fact.js';
import type { AssignedTaskWithContent } from '../../../domain/entities/assigned-task.js';
import { TaskAssigneeType } from '../../../domain/entities/assigned-task.js';
import type {
  RemoteAgentService,
  SpawnOptions,
} from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import {
  createAgentLifecycleOutboxRegistry,
  agentLifecycleKey,
} from '../../../infrastructure/outbox/agent-lifecycle-outbox.js';
import {
  AgentProcessManager,
  type AgentProcessManagerDeps,
} from '../../agent-process-service/index.js';
import { createConvexNativeTaskDeliveryGateway } from '../infrastructure/adapters/convex-native-task-delivery-gateway.js';
import { createDaemonAuditPort } from '../infrastructure/adapters/daemon-audit-port.js';
import { createStagedTaskDeliveryReader } from '../infrastructure/adapters/staged-task-delivery-reader.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../infrastructure/repository/in-memory-task-delivery-snapshot-store.js';

const HARNESS_SESSION_ID = 'sess_1';

const E2E_LAUNCH_BINDING: LaunchBinding = {
  snapshotId: 'snapshot-e2e' as Id<'chatroom_agentLastSentLaunchRequests'>,
  requestId: 'request-e2e',
  workspaceId: 'workspace-e2e' as Id<'chatroom_workspaces'>,
};

function makeTask(overrides: Partial<AssignedTaskWithContent> = {}): AssignedTaskWithContent {
  return {
    taskId: 'task_1',
    chatroomId: 'room_1',
    status: 'pending',
    assignedTo: 'builder',
    taskContent: '## Goal\nDo work',
    updatedAt: 1_000,
    createdAt: 1_000,
    agentConfig: {
      role: 'builder',
      machineId: 'machine_1',
    },
    assignee: {
      type: TaskAssigneeType.Ephemeral,
      ephemeral: { agentHarness: 'cursor-sdk', model: 'composer-1', workingDir: '/tmp/project' },
    },
    participant: {
      lastSeenAction: 'native:waiting',
      lastSeenAt: 500,
    },
    ...overrides,
  };
}

function createAgentMgrMocks(
  overrides?: Partial<NativeInjectorDeps['agentMgr']>
): NativeInjectorDeps['agentMgr'] {
  return {
    resumeTurnForSlot: vi.fn().mockResolvedValue(undefined),
    isStopRequested: vi.fn(() => false),
    // Existing running session with old context: cold path must stop it first.
    getSlot: vi.fn().mockReturnValue({
      state: 'running',
      pid: 4242,
      harnessSessionId: 'sess_cold',
      nativeTurnPhase: 'idle',
    }),
    ...overrides,
  };
}

function createDeps(overrides?: Partial<NativeInjectorDeps>): NativeInjectorDeps {
  const agentMgr = createAgentMgrMocks();
  const runSerializedForAgent: NativeInjectorDeps['runSerializedForAgent'] = vi.fn(
    async (_key, _options, operation) =>
      operation(
        {
          probeStart: async () => ({ ok: true }),
          startAgent: async () => undefined,
          stopAgent: async () => undefined,
        },
        { signal: new AbortController().signal }
      )
  );
  const backend = {
    mutation: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue({ fullCliOutput: 'DELIVERY OUTPUT' }),
  };
  const logEvent = vi.fn().mockResolvedValue(undefined);
  return {
    sessionId: 'session_1',
    machineId: 'machine_1',
    logEvent,
    backend,
    taskGateway: createConvexNativeTaskDeliveryGateway(backend),
    claimTask: vi.fn(),
    audit: createDaemonAuditPort(logEvent),
    agentMgr,
    runSerializedForAgent,
    lifecycleOutbox: { enqueue: vi.fn().mockResolvedValue(undefined) },
    convexUrl: 'http://test:3210',
    configurationService: {
      get: () => ({ agentHarness: 'codex-sdk', model: 'model-1', workingDir: '/workspace' }),
    } as never,
    ...overrides,
  };
}

describe('runNativeInjectionEffect', () => {
  test('injects a task while prior lifecycle delivery is blocked', async () => {
    const machineId = `test-inject-outbox-${Date.now()}-${Math.random()}`;
    const send = vi.fn(() => new Promise<{ success: true }>(() => {}));
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    const deps = createDeps({
      lifecycleOutbox: {
        enqueue: (fact) => registry.enqueue(agentLifecycleKey(machineId, fact), fact),
      },
    });
    await deps.lifecycleOutbox!.enqueue(
      buildActivityLifecycleFact({ chatroomId: 'room_1', role: 'builder', action: 'heartbeat' })
    );
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    try {
      await Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps));
      expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalledOnce();
    } finally {
      await registry.stopAll();
    }
  });
  test('local claim → query → activity → receipt → resumeTurn in order', async () => {
    const deps = createDeps();
    const task = makeTask();
    const order: string[] = [];
    const auditOrder: string[] = [];
    (deps.lifecycleOutbox!.enqueue as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push('activity');
    });
    (deps.claimTask as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push('claim');
    });

    (deps.logEvent as ReturnType<typeof vi.fn>).mockImplementation(async (event) => {
      if (event.type === 'agent.sessionAugmented') auditOrder.push('augmented');
      if (event.type === 'agent.taskDelivered') auditOrder.push('delivered');
    });
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (_fn: unknown, args: Record<string, unknown>) => {
        if ('mode' in args) order.push('augmented-state');
        else if ('deliveryKind' in args) order.push('receipt');
        return undefined;
      }
    );
    (deps.backend.query as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push('query');
      return { fullCliOutput: 'DELIVERY OUTPUT' };
    });
    (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push('resume');
    });

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    expect(order).toEqual(['claim', 'query', 'activity', 'receipt', 'augmented-state', 'resume']);
    expect(auditOrder).toEqual(['augmented', 'delivered']);
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalled();
    const mutationNames = (deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls.map(
      ([fn]) => getFunctionName(fn as never)
    );
    expect(mutationNames).not.toContain('tasks:claimTask');
    expect(deps.lifecycleOutbox!.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'activity',
        action: 'native:task-injected',
        taskId: 'task_1',
      })
    );
  });

  test('cancellation before claim makes no backend call and no local claim', async () => {
    const deps = createDeps({ isCurrent: () => false });
    await expect(
      Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('cancelled');
    expect(deps.claimTask).not.toHaveBeenCalled();
    expect(deps.backend.mutation).not.toHaveBeenCalled();
    expect(deps.agentMgr.resumeTurnForSlot).not.toHaveBeenCalled();
  });

  test('cancellation after prompt work prevents receipt and resume', async () => {
    let current = true;
    const deps = createDeps({
      isCurrent: () => current,
      lifecycleOutbox: {
        enqueue: vi.fn(async () => {
          current = false;
        }),
      },
    });
    await expect(
      Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('cancelled');
    const receiptCalls = (deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call) => typeof call[1] === 'object' && call[1] !== null && 'deliveryKind' in call[1]
    );
    expect(receiptCalls).toHaveLength(0);
    expect(deps.agentMgr.resumeTurnForSlot).not.toHaveBeenCalled();
  });

  test('a delivery superseded during prompt loading emits no fact and is not delivered', async () => {
    let current = true;
    const deps = createDeps({ isCurrent: () => current });
    (deps.backend.query as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      current = false;
      return { fullCliOutput: 'DELIVERY OUTPUT' };
    });

    await expect(
      Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('cancelled');

    expect(deps.lifecycleOutbox!.enqueue).not.toHaveBeenCalled();
    expect(deps.agentMgr.resumeTurnForSlot).not.toHaveBeenCalled();
  });

  test('claims in the local store without a backend claimTask call', async () => {
    const deps = createDeps();
    const task = makeTask({
      status: 'acknowledged',
      assignedTo: 'builder',
    });

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    expect(deps.claimTask).toHaveBeenCalledExactlyOnceWith({
      chatroomId: 'room_1',
      role: 'builder',
      taskId: 'task_1',
    });
    const mutationNames = (deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls.map(
      ([fn]) => getFunctionName(fn as never)
    );
    expect(mutationNames).not.toContain('tasks:claimTask');
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalled();
  });

  test('emits taskDeliveryFailed when resumeTurn throws', async () => {
    const deps = createDeps({
      agentMgr: createAgentMgrMocks({
        resumeTurnForSlot: vi.fn().mockRejectedValue(new Error('resume failed')),
      }),
      onTaskDelivered: vi.fn(),
    });
    const task = makeTask();

    await expect(
      Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('resume failed');

    expect(deps.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'agent.taskDeliveryFailed',
        error: 'resume failed',
      })
    );
    expect(deps.onTaskDelivered).not.toHaveBeenCalled();
  });

  test('startInNewSession cold-restarts before the local claim and emits sessionAugmented once', async () => {
    const deps = createDeps();
    const task = makeTask({
      startInNewSession: true,
      agentConfig: {
        ...makeTask().agentConfig,
        role: 'planner',
      },
      assignee: {
        type: TaskAssigneeType.Ephemeral,
        ephemeral: { agentHarness: 'cursor-sdk', model: 'composer-1', workingDir: '/tmp/project' },
      },
    });
    const augmentedCalls: Record<string, unknown>[] = [];
    const order: string[] = [];

    (deps.claimTask as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push('claim');
    });
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (_fn: unknown, args: Record<string, unknown>) => {
        if ('mode' in args) {
          augmentedCalls.push(args);
          order.push('augmented');
        } else if ('action' in args) order.push('join');
        else if ('deliveryKind' in args) order.push('receipt');
        else if ('machineId' in args && 'taskId' in args && !('error' in args))
          order.push('delivered');
        return undefined;
      }
    );
    deps.runSerializedForAgent = vi.fn(async (_key, _options, operation) =>
      operation(
        {
          probeStart: async () => ({ ok: true }),
          startAgent: async () => {
            order.push('ensureRunning');
          },
          stopAgent: async () => {
            order.push('stop');
          },
        },
        { signal: new AbortController().signal }
      )
    );
    (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push('resume');
    });

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    expect(deps.runSerializedForAgent).toHaveBeenCalledOnce();
    expect(augmentedCalls).toHaveLength(1);
    expect(augmentedCalls[0]).toMatchObject({
      mode: 'new_session',
      newSessionStarted: true,
      harnessSessionId: 'sess_cold',
    });
    expect(order.indexOf('stop')).toBeLessThan(order.indexOf('augmented'));
    // The cold-session stop runs before the local claim (plan V1).
    expect(order.indexOf('stop')).toBeLessThan(order.indexOf('claim'));
    expect(order.indexOf('claim')).toBeLessThan(order.indexOf('resume'));
    expect(order.indexOf('augmented')).toBeLessThan(order.indexOf('resume'));
  });

  test('entry agent first delivery on a fresh ephemeral session completes without a cold-session failure', async () => {
    const deps = createDeps({
      agentMgr: createAgentMgrMocks({
        getSlot: vi.fn().mockReturnValue({
          state: 'running',
          pid: 4242,
          harnessSessionId: 'sess_entry',
          nativeTurnPhase: 'idle',
          hasServedTurn: false,
        }),
      }),
    });
    const auditEvents: Record<string, unknown>[] = [];
    (deps.logEvent as ReturnType<typeof vi.fn>).mockImplementation(async (event) => {
      auditEvents.push(event as Record<string, unknown>);
    });
    const augmentedCalls: Record<string, unknown>[] = [];
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (_fn: unknown, args: Record<string, unknown>) => {
        if ('mode' in args) augmentedCalls.push(args);
        return undefined;
      }
    );
    const task = makeTask({
      taskId: 'task_run',
      taskContent: 'Raise a PR for the attached backlog item',
      startInNewSession: true,
      status: 'acknowledged',
    });

    await Effect.runPromise(runNativeInjectionEffect(task, 'sess_entry', deps));

    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(augmentedCalls).toHaveLength(1);
    expect(augmentedCalls[0]).toMatchObject({
      mode: 'new_session',
      newSessionStarted: true,
      harnessSessionId: 'sess_entry',
      taskId: 'task_run',
    });
    expect(auditEvents.filter((event) => event.type === 'agent.taskDeliveryFailed')).toEqual([]);
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalledOnce();
    const resumeArgs = (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as { prompt: string };
    expect(resumeArgs.prompt).toContain('Starting a new agent session');
    expect(resumeArgs.prompt).toContain('DELIVERY OUTPUT');
    expect(deps.lifecycleOutbox!.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'native:task-injected', taskId: 'task_run' })
    );
  });

  test('a served session new-session delivery grants the lifecycle budget and completes', async () => {
    const granted: number[] = [];
    const deps = createDeps();
    deps.runSerializedForAgent = vi.fn(async (_key, options, operation) => {
      granted.push(options.timeoutMs);
      return operation(
        {
          probeStart: async () => ({ ok: true }),
          startAgent: async () => undefined,
          stopAgent: async () => undefined,
        },
        { signal: new AbortController().signal }
      );
    });
    const task = makeTask({
      startInNewSession: true,
      agentConfig: { ...makeTask().agentConfig, role: 'planner' },
    });

    await Effect.runPromise(runNativeInjectionEffect(task, 'sess_live', deps));

    expect(granted).toEqual([AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS]);
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalled();
  });

  test('regression: planner without startInNewSession resumes existing session without cold restart', async () => {
    const deps = createDeps();
    const task = makeTask({
      agentConfig: {
        ...makeTask().agentConfig,
        role: 'planner',
      },
    });

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalled();
  });

  test('explicit envelope new with scalar false still cold-restarts and emits augmentation', async () => {
    const deps = createDeps();
    const task = makeTask({
      taskEnvelope: createTaskEnvelope({ conversationMode: 'code', sessionPolicy: 'new' }),
      startInNewSession: false,
      agentConfig: {
        ...makeTask().agentConfig,
        role: 'planner',
      },
      assignee: {
        type: TaskAssigneeType.Ephemeral,
        ephemeral: { agentHarness: 'cursor-sdk', model: 'composer-1', workingDir: '/tmp/project' },
      },
    });
    const augmentedCalls: Record<string, unknown>[] = [];

    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (_fn: unknown, args: Record<string, unknown>) => {
        if ('mode' in args) augmentedCalls.push(args);
        return undefined;
      }
    );

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    expect(deps.runSerializedForAgent).toHaveBeenCalledOnce();
    expect(augmentedCalls).toHaveLength(1);
    expect(augmentedCalls[0]).toMatchObject({
      mode: 'new_session',
      newSessionStarted: true,
      harnessSessionId: 'sess_cold',
    });
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalled();
  });

  test('explicit envelope continue with scalar true does not cold-restart', async () => {
    const deps = createDeps();
    const task = makeTask({
      taskEnvelope: createTaskEnvelope({ conversationMode: 'chat', sessionPolicy: 'continue' }),
      startInNewSession: true,
      agentConfig: {
        ...makeTask().agentConfig,
        role: 'planner',
      },
    });

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(deps.agentMgr.resumeTurnForSlot).toHaveBeenCalled();
  });
});

function promptWriteCalls(deps: NativeInjectorDeps): Record<string, unknown>[] {
  return (deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls
    .filter(([fn]) => getFunctionName(fn as never) === 'promptRecords:writeDeliveredPrompt')
    .map(([, args]) => args as Record<string, unknown>);
}

function depsWithDeliveryHint(hint: { messageId: string }): NativeInjectorDeps {
  const deps = createDeps();
  (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValue({
    fullCliOutput: 'DELIVERY OUTPUT',
    promptRecord: hint,
  });
  return deps;
}

describe('prompt capture', () => {
  test('submits no observation without the backend hint', async () => {
    const deps = createDeps();

    await Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps));

    const resumeArgs = (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as Record<string, unknown>;
    expect(resumeArgs).not.toHaveProperty('onAcceptedDelivery');
    expect(promptWriteCalls(deps)).toHaveLength(0);
  });

  test('submits one observation carrying the exact injected text', async () => {
    const deps = depsWithDeliveryHint({ messageId: 'msg_1' });
    let injectedPrompt: string | undefined;
    (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: {
        prompt: string;
        onAcceptedDelivery?: (observation: {
          text: string;
          observedAt: number;
          systemKey?: string;
          harness?: string;
        }) => void;
      }) => {
        injectedPrompt = args.prompt;
        args.onAcceptedDelivery?.({
          text: args.prompt,
          observedAt: 777,
          systemKey: 'sys-1',
          harness: 'cursor-sdk',
        });
      }
    );

    await Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps));

    const calls = promptWriteCalls(deps);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      chatroomId: 'room_1',
      messageId: 'msg_1',
      taskId: 'task_1',
      role: 'builder',
      deliveryKind: 'native_inject',
      observedAt: 777,
      systemKey: 'sys-1',
      harness: 'cursor-sdk',
    });
    expect(calls[0].text).toBe(injectedPrompt);
    expect(String(calls[0].text)).toContain('DELIVERY OUTPUT');
  });

  test('keeps local claim → receipt → observation order', async () => {
    const deps = depsWithDeliveryHint({ messageId: 'msg_1' });
    const order: string[] = [];
    (deps.claimTask as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push('claim');
    });
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === 'promptRecords:writeDeliveredPrompt') order.push('observation');
      else if (name === 'taskDeliveryReceipts:record') order.push('receipt');
      return undefined;
    });
    (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: { prompt: string; onAcceptedDelivery?: (o: unknown) => void }) => {
        order.push('resume');
        args.onAcceptedDelivery?.({ text: args.prompt, observedAt: 777 });
      }
    );

    await Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps));

    expect(order).toEqual(['claim', 'receipt', 'resume', 'observation']);
  });

  test('a failed pre-inject path registers no observation', async () => {
    const deps = createDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));

    await expect(
      Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('offline');

    expect(deps.agentMgr.resumeTurnForSlot).not.toHaveBeenCalled();
    expect(promptWriteCalls(deps)).toHaveLength(0);
  });

  test('a throwing gateway cannot fail the delivery', async () => {
    const deps = depsWithDeliveryHint({ messageId: 'msg_1' });
    deps.taskGateway = {
      ...deps.taskGateway,
      writeDeliveredPromptObservation: vi.fn(() => {
        throw new Error('denied');
      }),
    };
    const onTaskDelivered = vi.fn();
    deps.onTaskDelivered = onTaskDelivered;
    (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: {
        prompt: string;
        onAcceptedDelivery?: (observation: { text: string; observedAt: number }) => void;
      }) => {
        args.onAcceptedDelivery?.({ text: args.prompt, observedAt: 777 });
      }
    );

    await expect(
      Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps))
    ).resolves.toBeUndefined();

    expect(onTaskDelivered).toHaveBeenCalledOnce();
    expect(deps.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agent.taskDelivered' })
    );
  });
});

const ROOM = 'room_1';
const ROLE = 'builder';
const PID = 42;

function createHarnessService(): RemoteAgentService & { capturedPrompt: string | undefined } {
  const state = { capturedPrompt: undefined as string | undefined };
  return {
    id: 'cursor-sdk',
    displayName: 'Cursor',
    command: 'cursor',
    isInstalled: async () => true,
    getVersion: async () => ({ version: '1.0.0', major: 1 }),
    listModels: async () => [],
    spawn: async (options: SpawnOptions) => {
      // The adapter proves what it applied, exactly as package 3b will.
      options.onSystemPromptObserved?.({
        observedAt: 111,
        body: { kind: 'dedicated_system', text: options.systemPrompt },
      });
      return {
        pid: PID,
        harnessSessionId: 'sess-e2e',
        onExit: () => {},
        onOutput: () => {},
      } as never;
    },
    resumeTurn: async (
      _pid: number,
      prompt: string,
      onDeliveryObserved: ((observation: { text: string; observedAt: number }) => void) | undefined
    ) => {
      state.capturedPrompt = prompt;
      onDeliveryObserved?.({ text: prompt, observedAt: 999 });
    },
    stop: async () => {},
    isAlive: () => true,
    getTrackedProcesses: () => [],
    untrack: () => {},
    get capturedPrompt() {
      return state.capturedPrompt;
    },
  } as never;
}

function createE2eBackend() {
  return {
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === 'messages:getInitPrompt') {
        return {
          prompt: true,
          rolePrompt: 'You are a builder',
          initialMessage: 'warm up',
          promptSnapshotsEnabled: true,
        };
      }
      if (name === 'messages:getTaskDeliveryPrompt') {
        return {
          fullCliOutput: 'DELIVERED BODY',
          promptRecord: { messageId: 'msg_1' },
        };
      }
      return undefined;
    }),
    mutation: vi.fn(async (fn: unknown) => {
      if (getFunctionName(fn as never) === 'machines:authorizeAgentStart')
        return { allowed: true, binding: E2E_LAUNCH_BINDING };
      return undefined;
    }),
  };
}

function createE2eManagerDeps(
  harness: RemoteAgentService & { capturedPrompt: string | undefined },
  backend: ReturnType<typeof createE2eBackend>
): AgentProcessManagerDeps {
  return {
    logEvent: vi.fn().mockResolvedValue(undefined),
    agentServices: new Map([['cursor-sdk', harness]]),
    backend,
    lifecycleOutbox: { enqueue: vi.fn().mockResolvedValue({ success: true }) },
    sessionId: 'session_1',
    machineId: 'machine_1',
    processes: { kill: vi.fn() },
    clock: { delay: vi.fn().mockResolvedValue(undefined), now: () => Date.now() },
    fs: { stat: vi.fn().mockResolvedValue({ isDirectory: () => true }) },
    persistence: {
      persistAgentPid: vi.fn(),
      clearAgentPid: vi.fn(),
      listAgentEntries: vi.fn().mockResolvedValue([]),
    },
    spawning: {
      shouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
      wouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
    },
    convexUrl: 'http://test:3210',
  };
}

describe('prompt capture across the daemon boundary', () => {
  test('submits one system observation at spawn and one delivery observation carrying its key', async () => {
    const harness = createHarnessService();
    const backend = createE2eBackend();
    const manager = new AgentProcessManager(createE2eManagerDeps(harness, backend));

    await manager.ensureRunning({
      chatroomId: ROOM,
      role: ROLE,
      agentHarness: 'cursor-sdk',
      model: 'm',
      workingDir: '/tmp/ws',
      reason: AgentStartReasonCode.USER_START,
      wantResume: true,
    });

    const systemWrites = (backend.mutation as ReturnType<typeof vi.fn>).mock.calls
      .filter(([fn]) => getFunctionName(fn as never) === 'promptRecords:writeSystemPrompt')
      .map(([, args]) => args as Record<string, unknown>);
    expect(systemWrites).toHaveLength(1);
    expect(systemWrites[0]).toMatchObject({
      body: { kind: 'dedicated_system', text: 'You are a builder' },
      observedAt: 111,
      harness: 'cursor-sdk',
    });
    const systemKey = systemWrites[0].systemKey;

    const deps = createDeps({
      backend,
      taskGateway: createConvexNativeTaskDeliveryGateway(backend),
      agentMgr: {
        resumeTurnForSlot: (args) => manager.resumeTurnForSlot(args),
        getSlot: (chatroomId, role) => manager.getSlot(chatroomId, role) as never,
        isStopRequested: (chatroomId, role) => manager.isStopRequested(chatroomId, role),
      },
    });

    await Effect.runPromise(runNativeInjectionEffect(makeTask(), 'sess-e2e', deps));

    const deliveryWrites = (backend.mutation as ReturnType<typeof vi.fn>).mock.calls
      .filter(([fn]) => getFunctionName(fn as never) === 'promptRecords:writeDeliveredPrompt')
      .map(([, args]) => args as Record<string, unknown>);
    expect(deliveryWrites).toHaveLength(1);
    expect(deliveryWrites[0]).toMatchObject({
      messageId: 'msg_1',
      taskId: 'task_1',
      role: 'builder',
      deliveryKind: 'native_inject',
      observedAt: 999,
      harness: 'cursor-sdk',
      systemKey,
    });
    expect(deliveryWrites[0].text).toBe(harness.capturedPrompt);
  });
});

describe('staged delivery prompt', () => {
  function stagedDeps(store: ReturnType<typeof createInMemoryTaskDeliverySnapshotStore>) {
    const deps = createDeps();
    deps.deliveryReader = createStagedTaskDeliveryReader({
      gateway: deps.taskGateway,
      snapshots: store,
      sessionId: deps.sessionId,
      machineId: deps.machineId,
    });
    return deps;
  }

  function stage(
    store: ReturnType<typeof createInMemoryTaskDeliverySnapshotStore>,
    task: AssignedTaskWithContent,
    overrides: Record<string, unknown> = {}
  ) {
    store.put({
      chatroomId: task.chatroomId,
      role: task.agentConfig.role,
      taskId: task.taskId,
      snapshot: {
        task: { ...task, ...overrides } as AssignedTaskWithContent,
        prompt: {
          fullCliOutput: 'STAGED OUTPUT',
          promptRecord: { messageId: 'msg_staged' },
        },
        stagedAt: Date.now(),
      },
    });
  }

  test('uses the staged prompt without a Convex prompt query and keeps local claim/receipt/observation order', async () => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const task = makeTask();
    stage(store, task);
    const deps = stagedDeps(store);
    const order: string[] = [];
    (deps.claimTask as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push('claim');
    });
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === 'taskDeliveryReceipts:record') order.push('receipt');
      else if (name === 'promptRecords:writeDeliveredPrompt') order.push('observation');
      return undefined;
    });
    (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mockImplementation(
      async (args: { prompt: string; onAcceptedDelivery?: (o: unknown) => void }) => {
        order.push('resume');
        args.onAcceptedDelivery?.({ text: args.prompt, observedAt: 777 });
      }
    );

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    const queryNames = (deps.backend.query as ReturnType<typeof vi.fn>).mock.calls.map(([fn]) =>
      getFunctionName(fn as never)
    );
    expect(queryNames).not.toContain('messages:getTaskDeliveryPrompt');
    const resumeArgs = (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as { prompt: string };
    expect(resumeArgs.prompt).toContain('STAGED OUTPUT');
    expect(promptWriteCalls(deps)).toHaveLength(1);
    expect(promptWriteCalls(deps)[0]).toMatchObject({ messageId: 'msg_staged' });
    expect(order).toEqual(['claim', 'receipt', 'resume', 'observation']);
    expect(store.stats()).toMatchObject({ hits: 1, misses: 0, evictions: 1, size: 0 });
    expect(
      store.get({ chatroomId: task.chatroomId, role: task.agentConfig.role, taskId: task.taskId })
    ).toBeUndefined();
  });

  test('falls back to the Convex prompt query when no snapshot is staged', async () => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const deps = stagedDeps(store);

    await Effect.runPromise(runNativeInjectionEffect(makeTask(), HARNESS_SESSION_ID, deps));

    const queryNames = (deps.backend.query as ReturnType<typeof vi.fn>).mock.calls.map(([fn]) =>
      getFunctionName(fn as never)
    );
    expect(queryNames).toContain('messages:getTaskDeliveryPrompt');
    const resumeArgs = (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as { prompt: string };
    expect(resumeArgs.prompt).toContain('DELIVERY OUTPUT');
    expect(store.stats()).toMatchObject({ hits: 0, misses: 1, size: 0 });
  });

  test.each([
    ['foreign machine', { agentConfig: { role: 'builder', machineId: 'machine_other' } }],
    ['terminal status', { status: 'completed' }],
  ])('ignores a stale or foreign snapshot: %s', async (_label, overrides) => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const task = makeTask();
    stage(store, task, overrides);
    const deps = stagedDeps(store);

    await Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));

    const queryNames = (deps.backend.query as ReturnType<typeof vi.fn>).mock.calls.map(([fn]) =>
      getFunctionName(fn as never)
    );
    expect(queryNames).toContain('messages:getTaskDeliveryPrompt');
    const resumeArgs = (deps.agentMgr.resumeTurnForSlot as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as { prompt: string };
    expect(resumeArgs.prompt).toContain('DELIVERY OUTPUT');
    expect(store.stats().evictions).toBeGreaterThanOrEqual(1);
    expect(
      store.get({ chatroomId: task.chatroomId, role: task.agentConfig.role, taskId: task.taskId })
    ).toBeUndefined();
  });

  test('evicts the snapshot when delivery is cancelled by a defect before claim', async () => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const task = makeTask();
    stage(store, task);
    const deps = stagedDeps(store);
    deps.isCurrent = () => false;

    await expect(
      Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('cancelled');

    const key = { chatroomId: task.chatroomId, role: task.agentConfig.role, taskId: task.taskId };
    expect(store.stats()).toMatchObject({ evictions: 1, size: 0 });
    expect(store.peek(key)).toBeUndefined();
  });

  test('evicts the snapshot when the delivery fiber is interrupted', async () => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const task = makeTask();
    stage(store, task);
    const deps = stagedDeps(store);
    let markResumeStarted!: () => void;
    const resumeStarted = new Promise<void>((resolve) => {
      markResumeStarted = resolve;
    });
    deps.agentMgr = createAgentMgrMocks({
      resumeTurnForSlot: vi.fn(async () => {
        markResumeStarted();
        await new Promise<void>(() => {});
      }),
    });

    const fiber = Effect.runFork(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps));
    await resumeStarted;
    await Effect.runPromise(Fiber.interrupt(fiber));

    const key = { chatroomId: task.chatroomId, role: task.agentConfig.role, taskId: task.taskId };
    expect(store.stats()).toMatchObject({ evictions: 1, size: 0 });
    expect(store.peek(key)).toBeUndefined();
  });

  test('evicts the snapshot after a failed injection', async () => {
    const store = createInMemoryTaskDeliverySnapshotStore();
    const task = makeTask();
    stage(store, task);
    const deps = stagedDeps(store);
    deps.agentMgr = createAgentMgrMocks({
      resumeTurnForSlot: vi.fn().mockRejectedValue(new Error('resume failed')),
    });

    await expect(
      Effect.runPromise(runNativeInjectionEffect(task, HARNESS_SESSION_ID, deps))
    ).rejects.toThrow('resume failed');

    expect(store.stats()).toMatchObject({ evictions: 1, size: 0 });
    expect(
      store.get({ chatroomId: task.chatroomId, role: task.agentConfig.role, taskId: task.taskId })
    ).toBeUndefined();
  });
});
