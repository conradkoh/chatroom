import {
  AgentStartReasonCode,
  DaemonStartReasonCode,
} from '@workspace/backend/src/domain/entities/agent.js';
import { NATIVE_WAITING_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import { describe, expect, test, vi } from 'vitest';

import { ensureColdSessionBeforeNativeInject } from './native-cold-session-before-inject.js';
import type { NativeInjectorDeps } from './native-task-injector.js';
import {
  TaskAssigneeType,
  type AssignedTaskWithContent,
} from '../../../domain/entities/assigned-task.js';
import type { AgentProcessSlotView } from '../../agent-process-contracts.js';
import { createConvexNativeTaskDeliveryGateway } from '../infrastructure/adapters/convex-native-task-delivery-gateway.js';
import { createDaemonAuditPort } from '../infrastructure/adapters/daemon-audit-port.js';

function makeTask(overrides: Partial<AssignedTaskWithContent> = {}): AssignedTaskWithContent {
  return {
    taskId: 'task_1',
    chatroomId: 'room_1',
    status: 'pending',
    assignedTo: 'planner',
    taskContent: '## Goal\nUser task',
    updatedAt: 1_000,
    createdAt: 1_000,
    agentConfig: {
      role: 'planner',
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

function createDeps(overrides?: Partial<NativeInjectorDeps>): NativeInjectorDeps {
  const agentMgr: NativeInjectorDeps['agentMgr'] = {
    resumeTurnForSlot: vi.fn().mockResolvedValue(undefined),
    isStopRequested: vi.fn(() => false),
    getSlot: vi
      .fn()
      .mockReturnValue({ state: 'running', pid: 42, harnessSessionId: 'sess_after_cold' }),
  };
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
  const backend = { mutation: vi.fn().mockResolvedValue(undefined), query: vi.fn() };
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
    configurationService: { get: () => undefined } as never,
    ...overrides,
  };
}

describe('ensureColdSessionBeforeNativeInject', () => {
  test('probe refusal leaves the live agent running and warns', async () => {
    const probeStart = vi.fn(async () => ({
      ok: false as const,
      result: { success: false, error: 'stopped' },
    }));
    const stopAgent = vi.fn().mockResolvedValue(undefined);
    const startAgent = vi.fn().mockResolvedValue(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = createDeps({
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation({ probeStart, stopAgent, startAgent }, { signal: new AbortController().signal })
      ),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBeNull();
    expect(probeStart).toHaveBeenCalledOnce();
    expect(stopAgent).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cold-session replacement refused'));
  });

  test('returns null when startInNewSession is not set', async () => {
    const deps = createDeps();
    const result = await ensureColdSessionBeforeNativeInject(makeTask(), deps);

    expect(result).toBeNull();
    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  test.each([
    ['absent', undefined],
    ['idle', { state: 'idle' }],
  ])('does not cold-start when the slot is %s', async (_label, slot) => {
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
        getSlot: vi.fn().mockReturnValue(slot),
      },
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBeNull();
    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
  });

  test('cold-restarts planner harness and emits sessionAugmented before returning session id', async () => {
    const deps = createDeps();
    const task = makeTask({ startInNewSession: true });
    const mutationCalls: { fn: unknown; args: Record<string, unknown> }[] = [];

    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (fn: unknown, args: Record<string, unknown>) => {
        mutationCalls.push({ fn, args });
        return undefined;
      }
    );

    const result = await ensureColdSessionBeforeNativeInject(task, deps);

    expect(result).toBe('sess_after_cold');
    expect(deps.runSerializedForAgent).toHaveBeenCalledOnce();

    const waitingJoin = mutationCalls.find((call) => call.args.action === NATIVE_WAITING_ACTION);
    expect(waitingJoin?.args).toMatchObject({
      chatroomId: 'room_1',
      role: 'planner',
      taskId: 'task_1',
    });

    const augmented = mutationCalls.find((call) => call.args.mode === 'new_session');
    expect(augmented?.args).toMatchObject({
      chatroomId: 'room_1',
      role: 'planner',
      taskId: 'task_1',
      mode: 'new_session',
      newSessionStarted: true,
      harnessSessionId: 'sess_after_cold',
    });
  });

  test('does not bypass the serialized lifecycle capability', async () => {
    const serializedStop = vi.fn().mockResolvedValue(undefined);
    const serializedStart = vi.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
      },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          {
            probeStart: async () => ({ ok: true }),
            startAgent: serializedStart,
            stopAgent: serializedStop,
          },
          { signal: new AbortController().signal }
        )
      ),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBe('sess_after_cold');

    expect(serializedStop).toHaveBeenCalledOnce();
    expect(serializedStart).toHaveBeenCalledOnce();
  });

  test('probes with the task identity and starts the replacement as a daemon respawn', async () => {
    const order: string[] = [];
    const probeStart = vi.fn(async () => {
      order.push('probe');
      return { ok: true as const };
    });
    const stopAgent = vi.fn(async () => {
      order.push('stop');
      return { success: true };
    });
    const startAgent = vi.fn(async () => {
      order.push('start');
      return { success: true, pid: 43 };
    });
    const mutationCalls: { fn: unknown; args: Record<string, unknown> }[] = [];
    const deps = createDeps({
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation({ probeStart, stopAgent, startAgent }, { signal: new AbortController().signal })
      ),
    });
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (fn: unknown, args: Record<string, unknown>) => {
        mutationCalls.push({ fn, args });
        return undefined;
      }
    );

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBe('sess_after_cold');

    expect(order).toEqual(['probe', 'stop', 'start']);
    expect(probeStart).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'task_1',
        reason: AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
      }),
      expect.anything()
    );
    expect(startAgent).toHaveBeenCalledWith(
      expect.objectContaining({ reason: DaemonStartReasonCode.RESPAWN }),
      expect.anything()
    );
    const augmented = mutationCalls.find((call) => call.args.mode === 'new_session');
    expect(augmented?.args).toMatchObject({
      taskId: 'task_1',
      harnessSessionId: 'sess_after_cold',
    });
  });

  test('task-borne ephemeral harness and model take precedence over the pass configuration', async () => {
    const startAgent = vi.fn().mockResolvedValue({ success: true, pid: 43 });
    const deps = createDeps({
      agentConfigOverride: {
        agentHarness: 'codex-sdk',
        model: 'running-model',
        workingDir: '/workspace/current',
      },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          {
            probeStart: async () => ({ ok: true }),
            startAgent,
            stopAgent: async () => undefined,
          },
          { signal: new AbortController().signal }
        )
      ),
    });

    await ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps);

    expect(startAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        agentHarness: 'cursor-sdk',
        model: 'composer-1',
        workingDir: '/workspace/current',
        reason: DaemonStartReasonCode.RESPAWN,
      }),
      expect.anything()
    );
  });

  test('a post-stop refusal for the task-session reason cannot leave the agent stopped', async () => {
    const probeStart = vi.fn(async () => ({ ok: true as const }));
    const stopAgent = vi.fn().mockResolvedValue({ success: true });
    // Models `authorizeConfiguredAdmission`: after the stop no live worker exists,
    // so a stale task-session start is refused with `stopped`. A respawn carries no
    // task policy.
    const startAgent = vi.fn(async (input: { reason: string }) => {
      if (input.reason === AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION) {
        throw new Error('stopped');
      }
      return { success: true, pid: 43 };
    });
    const mutationCalls: { args: Record<string, unknown> }[] = [];
    const deps = createDeps({
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation({ probeStart, stopAgent, startAgent }, { signal: new AbortController().signal })
      ),
    });
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (_fn: unknown, args: Record<string, unknown>) => {
        mutationCalls.push({ args });
        return undefined;
      }
    );

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBe('sess_after_cold');

    expect(stopAgent).toHaveBeenCalledOnce();
    expect(startAgent).toHaveBeenCalledOnce();
    expect(mutationCalls.some((call) => call.args.mode === 'new_session')).toBe(true);
  });

  test('does not replace a process stopped before the serialized callback', async () => {
    const slot = { state: 'running', pid: 42, harnessSessionId: 'old-session' };
    const serializedStop = vi.fn().mockResolvedValue(undefined);
    const serializedStart = vi.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      agentMgr: { ...createDeps().agentMgr, getSlot: vi.fn(() => slot as never) },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) => {
        slot.state = 'stopping';
        return operation(
          {
            probeStart: async () => ({ ok: true }),
            startAgent: serializedStart,
            stopAgent: serializedStop,
          },
          { signal: new AbortController().signal }
        );
      }),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBeNull();
    expect(serializedStop).not.toHaveBeenCalled();
    expect(serializedStart).not.toHaveBeenCalled();
  });

  test('does not serialize a cold replacement when stop intent already exists', async () => {
    const stopAgent = vi.fn().mockResolvedValue(undefined);
    const startAgent = vi.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
        isStopRequested: vi.fn(() => true),
      },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          { probeStart: async () => ({ ok: true }), startAgent, stopAgent },
          { signal: new AbortController().signal }
        )
      ),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBeNull();
    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(stopAgent).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('does not replace a process when stop intent appears before the callback', async () => {
    let stopRequested = false;
    const stopAgent = vi.fn().mockResolvedValue(undefined);
    const startAgent = vi.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
        isStopRequested: vi.fn(() => stopRequested),
      },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) => {
        stopRequested = true;
        return operation(
          { probeStart: async () => ({ ok: true }), startAgent, stopAgent },
          { signal: new AbortController().signal }
        );
      }),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBeNull();
    expect(stopAgent).not.toHaveBeenCalled();
    expect(startAgent).not.toHaveBeenCalled();
  });

  test('returns null when cold spawn fails', async () => {
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
      },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          {
            probeStart: async () => ({ ok: true }),
            startAgent: async () => {
              throw new Error('start failed');
            },
            stopAgent: async () => undefined,
          },
          { signal: new AbortController().signal }
        )
      ),
    });

    const result = await ensureColdSessionBeforeNativeInject(
      makeTask({ startInNewSession: true }),
      deps
    );

    expect(result).toBeNull();
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  test('does not start a replacement when stopping the live process fails', async () => {
    const serializedStart = vi.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          {
            probeStart: async () => ({ ok: true }),
            startAgent: serializedStart,
            stopAgent: async () => {
              throw new Error('stop failed');
            },
          },
          { signal: new AbortController().signal }
        )
      ),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBeNull();
    expect(serializedStart).not.toHaveBeenCalled();
  });

  test('explicit envelope new plus stale scalar false cold-restarts', async () => {
    const deps = createDeps();
    const task = makeTask({
      taskEnvelope: createTaskEnvelope({ conversationMode: 'code', sessionPolicy: 'new' }),
      startInNewSession: false,
    });

    const result = await ensureColdSessionBeforeNativeInject(task, deps);

    expect(result).toBe('sess_after_cold');
    expect(deps.runSerializedForAgent).toHaveBeenCalledOnce();
  });

  test('explicit envelope continue plus stale scalar true does not cold-restart', async () => {
    const deps = createDeps();
    const task = makeTask({
      taskEnvelope: createTaskEnvelope({ conversationMode: 'chat', sessionPolicy: 'continue' }),
      startInNewSession: true,
    });

    const result = await ensureColdSessionBeforeNativeInject(task, deps);

    expect(result).toBeNull();
    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  test('reuses a live session that has served no turn without a replacement', async () => {
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
        getSlot: vi.fn().mockReturnValue({
          state: 'running',
          pid: 42,
          harnessSessionId: 'sess_fresh',
          hasServedTurn: false,
        }),
      },
    });
    const mutationCalls: { args: Record<string, unknown> }[] = [];
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation(
      async (_fn: unknown, args: Record<string, unknown>) => {
        mutationCalls.push({ args });
        return undefined;
      }
    );
    const auditEvents: Record<string, unknown>[] = [];
    (deps.logEvent as ReturnType<typeof vi.fn>).mockImplementation(
      async (event: Record<string, unknown>) => {
        auditEvents.push(event);
      }
    );

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBe('sess_fresh');

    expect(deps.runSerializedForAgent).not.toHaveBeenCalled();
    expect(mutationCalls.some((call) => call.args.action === NATIVE_WAITING_ACTION)).toBe(true);
    // The reuse still consumes the one-shot new-session policy exactly once.
    const augmentWrites = mutationCalls.filter((call) => call.args.mode === 'new_session');
    expect(augmentWrites).toHaveLength(1);
    expect(augmentWrites[0]?.args).toMatchObject({
      chatroomId: 'room_1',
      role: 'planner',
      taskId: 'task_1',
      mode: 'new_session',
      newSessionStarted: true,
      harnessSessionId: 'sess_fresh',
    });
    expect(auditEvents.filter((event) => event.type === 'agent.sessionAugmented')).toHaveLength(1);
    expect(auditEvents.find((event) => event.type === 'agent.sessionAugmented')).toMatchObject({
      chatroomId: 'room_1',
      role: 'planner',
      taskId: 'task_1',
      mode: 'new_session',
      newSessionStarted: true,
      harnessSessionId: 'sess_fresh',
    });
  });

  test.each([
    ['absent', undefined],
    ['empty', ''],
  ])(
    'replaces a fresh session whose harness session id is %s',
    async (_label, observedSessionId) => {
      const serializedStop = vi.fn().mockResolvedValue(undefined);
      const serializedStart = vi.fn().mockResolvedValue(undefined);
      const freshSlot: {
        state: 'running';
        pid: number;
        hasServedTurn: boolean;
        harnessSessionId?: string;
      } = { state: 'running', pid: 42, hasServedTurn: false };
      if (observedSessionId !== undefined) freshSlot.harnessSessionId = observedSessionId;
      const deps = createDeps({
        agentMgr: {
          ...createDeps().agentMgr,
          getSlot: vi.fn(() => freshSlot),
        },
        runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
          operation(
            {
              probeStart: async () => ({ ok: true }),
              startAgent: async () => {
                // The replacement publishes the new session id on the slot.
                freshSlot.harnessSessionId = 'sess_after_cold';
                return serializedStart();
              },
              stopAgent: serializedStop,
            },
            { signal: new AbortController().signal }
          )
        ),
      });

      await expect(
        ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
      ).resolves.toBe('sess_after_cold');

      expect(serializedStop).toHaveBeenCalledOnce();
      expect(serializedStart).toHaveBeenCalledOnce();
    }
  );

  test('replaces a live session that has served a turn', async () => {
    let liveSessionId = 'sess_old';
    const serializedStop = vi.fn(async () => {
      liveSessionId = 'sess_new';
    });
    const serializedStart = vi.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      agentMgr: {
        ...createDeps().agentMgr,
        getSlot: vi.fn((): AgentProcessSlotView => ({
          state: 'running',
          pid: 42,
          harnessSessionId: liveSessionId,
          hasServedTurn: true,
        })),
      },
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          {
            probeStart: async () => ({ ok: true }),
            startAgent: serializedStart,
            stopAgent: serializedStop,
          },
          { signal: new AbortController().signal }
        )
      ),
    });

    await expect(
      ensureColdSessionBeforeNativeInject(makeTask({ startInNewSession: true }), deps)
    ).resolves.toBe('sess_new');

    expect(serializedStop).toHaveBeenCalledOnce();
    expect(serializedStart).toHaveBeenCalledOnce();
  });
});
