import { Effect } from 'effect';
import { describe, expect, test, vi } from 'vitest';

import {
  createRestartOrchestratorInFlight,
  runRestartOrchestrator,
} from './restart-orchestrator.js';
import { createRestartOrchestratorDeps } from '../../entry/bridge/restart-orchestrator-bridge.js';
import type {
  EnsureRunningOpts,
  StopOpts,
} from '../../../infrastructure/services/agent-lifecycle/agent-lifecycle-types.js';

vi.mock('../../../api.js', () => ({
  api: {
    daemon: {
      agentStop: {
        stopRole: 'daemon.agentStop.stopRole',
      },
    },
    machines: {
      getAssignedTaskForAction: 'getAssignedTaskForAction',
    },
    participants: {
      join: 'participants.join',
    },
  },
}));

function createMockDeps(overrides?: {
  spawnSuccess?: boolean | undefined;
  harnessSessionId?: string | null | undefined;
  stopFailure?: boolean | undefined;
  releaseFailureCount?: number | undefined;
  admissionFailure?: string | undefined;
  processAlive?: boolean | undefined;
}) {
  const calls: string[] = [];
  const auditLog: Record<string, unknown>[] = [];
  const logEvent = vi.fn(async (event: Record<string, unknown>) => {
    auditLog.push(event);
  });
  const backend = {
    mutation: vi.fn(async () => undefined),
    query: vi.fn(async () => ({ tasks: [] })),
  };
  const agentMgr = {
    stop: vi.fn().mockImplementation(async () => {
      calls.push('stop');
      return { success: !overrides?.stopFailure };
    }),
    ensureRunning: vi.fn().mockReturnValue(
      Effect.succeed({
        success: overrides?.spawnSuccess ?? true,
        pid: overrides?.spawnSuccess === false ? null : 12345,
        error: overrides?.spawnSuccess === false ? 'spawn failed' : undefined,
      })
    ),
    getSlot: vi
      .fn()
      .mockReturnValue(
        overrides?.harnessSessionId !== undefined
          ? { harnessSessionId: overrides.harnessSessionId }
          : { harnessSessionId: 'test-harness-session' }
      ),
    resumeTurnForSlot: vi.fn(),
    isProcessPidAlive: vi.fn(() => overrides?.processAlive ?? true),
  } as any;
  const serializedStartAgent = vi.fn(async (input: EnsureRunningOpts) => {
    calls.push('start');
    return Effect.runPromise(agentMgr.ensureRunning(input));
  });

  const inFlight = createRestartOrchestratorInFlight();
  const session = {
    sessionId: 'test-session',
    machineId: 'test-machine',
    convexUrl: 'http://test:3210',
    logEvent,
    backend,
  };
  const runSerializedForAgent = vi.fn(async (_key, _options, operation) =>
    operation(
      {
        probeStart: async () => {
          calls.push('admit');
          return overrides?.admissionFailure
            ? {
                ok: false as const,
                result: { success: false, error: overrides.admissionFailure },
              }
            : { ok: true as const };
        },
        stopAgent: async (input: StopOpts) => {
          const result = await agentMgr.stop(input);
          if (!result?.success) throw new Error('stop failed');
          return result ?? { success: true };
        },
        startAgent: serializedStartAgent,
      },
      { signal: new AbortController().signal }
    )
  );
  const nativeDelivery = {
    stopRole: vi.fn(async ({ chatroomId, role }: { chatroomId: string; role: string }) => {
      calls.push('prepare');
      const result = await agentMgr.stop({ chatroomId, role, reason: 'user.restart' });
      if (!result?.success) throw new Error('stop failed');
      calls.push('recover');
      if (overrides?.releaseFailureCount && overrides.releaseFailureCount > 0) {
        overrides.releaseFailureCount -= 1;
        throw new Error('release failed');
      }
      return { released: 1 };
    }),
    reconcileAfterAgentRestart: vi.fn(async () => {
      calls.push('reconcile');
      return [];
    }),
  };
  const deps = createRestartOrchestratorDeps({
    session: session as never,
    agentMgr: agentMgr as never,
    runSerializedForAgent: runSerializedForAgent as never,
    nativeDelivery,
    inFlight,
  });

  return {
    deps,
    nativeDelivery,
    calls,
    auditLog,
    logEvent,
    agentMgrMock: agentMgr,
    serializedStartAgent,
    backendMock: backend,
    inFlight,
  };
}

describe('runRestartOrchestrator', () => {
  test('success path emits ordered phases and completes once', async () => {
    const { deps, auditLog, calls, serializedStartAgent, backendMock, nativeDelivery } = createMockDeps();

    await runRestartOrchestrator(deps as any, {
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      correlationId: 'test-correlation',
      wantResume: false,
    });

    const restartCompleted = auditLog.filter((event) => event.type === 'agent.restartCompleted');
    expect(restartCompleted).toHaveLength(1);

    expect(deps.nativeDelivery.reconcileAfterAgentRestart).toHaveBeenCalledTimes(1);
    // The restart request config is authoritative for its delivery pass; the
    // registry is eventually consistent and may still hold the old harness.
    expect(deps.nativeDelivery.reconcileAfterAgentRestart).toHaveBeenCalledWith({
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentConfigOverride: {
        agentHarness: 'opencode-sdk',
        model: 'gpt-4',
        workingDir: '/tmp/test',
      },
    });
    expect(calls).toEqual(['admit', 'prepare', 'stop', 'recover', 'start', 'reconcile']);
    expect(serializedStartAgent.mock.calls[0]).toHaveLength(2);
    expect(backendMock.mutation).toHaveBeenCalledWith(
      'daemon.agentStop.stopRole',
      expect.objectContaining({
        sessionId: 'test-session',
        machineId: 'test-machine',
        chatroomId: 'test-chatroom',
        role: 'builder',
      })
    );
    // The backend stop runs after the local role stop and before the spawn, so
    // the released task is pending when the new agent reconciles.
    const backendStopOrder = backendMock.mutation.mock.invocationCallOrder[0];
    expect(backendStopOrder).toBeGreaterThan(
      nativeDelivery.stopRole.mock.invocationCallOrder[0]
    );
    expect(backendStopOrder).toBeLessThan(serializedStartAgent.mock.invocationCallOrder[0]);

    const phaseEvents = auditLog.filter((event) => event.type === 'agent.restartPhase');
    expect(phaseEvents.map((event) => event.phase)).toEqual([
      'reset',
      'spawn',
      'await_session',
      'ready',
      'deliver',
      'completed',
    ]);
    expect(phaseEvents.every((event) => event.correlationId === 'test-correlation')).toBe(true);
  });

  test('a process that dies after the session id emits failed and delivers nothing', async () => {
    const { agentMgrMock, deps, auditLog, calls, backendMock, logEvent } = createMockDeps({
      processAlive: false,
    });

    await runRestartOrchestrator(deps as any, {
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      correlationId: 'dead-process',
      wantResume: false,
    });

    // probe → prepare → stop → recover → start → stop the dead pid
    expect(calls).toEqual(['admit', 'prepare', 'stop', 'recover', 'start', 'stop']);
    expect(agentMgrMock.stop).toHaveBeenLastCalledWith({
      chatroomId: 'test-chatroom',
      role: 'builder',
      reason: 'user.restart',
      pid: 12345,
      workingDir: '/tmp/test',
    });

    const phaseEvents = auditLog.filter((event) => event.type === 'agent.restartPhase');
    expect(phaseEvents.map((event) => event.phase)).toEqual([
      'reset',
      'spawn',
      'await_session',
      'failed',
    ]);
    expect(phaseEvents.at(-1)).toMatchObject({
      phase: 'failed',
      detail: 'process exited before ready',
      correlationId: 'dead-process',
    });

    // The stop of the dead pid is awaited before the failed phase is emitted.
    const reclaimStopOrder = vi.mocked(agentMgrMock.stop).mock.invocationCallOrder.at(-1)!;
    const failedPhaseOrder = vi.mocked(logEvent).mock.invocationCallOrder.at(-1)!;
    expect(reclaimStopOrder).toBeLessThan(failedPhaseOrder);

    // No native-waiting join, no delivery, no completion.
    expect(backendMock.mutation).not.toHaveBeenCalledWith('participants.join', expect.anything());
    expect(deps.nativeDelivery.reconcileAfterAgentRestart).not.toHaveBeenCalled();
    expect(auditLog.some((event) => event.type === 'agent.restartCompleted')).toBe(false);
  });

  test('admission refusal leaves the live agent running and emits only failed', async () => {
    const { deps, auditLog, calls } = createMockDeps({ admissionFailure: 'stopped' });
    await runRestartOrchestrator(deps as any, {
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      correlationId: 'refused',
      wantResume: false,
    });
    expect(calls).toEqual(['admit']);
    expect(deps.nativeDelivery.stopRole).not.toHaveBeenCalled();
    expect(
      auditLog
        .filter((event) => event.type === 'agent.restartPhase')
        .map((event) => [event.phase, event.detail])
    ).toEqual([['failed', 'stopped']]);
  });

  test('stop failure retains the gate and never releases or starts', async () => {
    const { deps, auditLog, calls, agentMgrMock } = createMockDeps({ stopFailure: true });

    await runRestartOrchestrator(deps as any, {
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      correlationId: 'stop-failure',
      wantResume: false,
    });

    expect(calls).toEqual(['admit', 'prepare', 'stop']);
    expect(deps.nativeDelivery.stopRole).toHaveBeenCalledTimes(1);
    expect(deps.nativeDelivery.reconcileAfterAgentRestart).not.toHaveBeenCalled();
    expect(agentMgrMock.ensureRunning).not.toHaveBeenCalled();
    expect(auditLog.filter((event) => event.phase === 'failed')).toHaveLength(1);
    expect(auditLog.some((event) => event.type === 'agent.restartCompleted')).toBe(false);
  });

  test('release failure prevents start and a retry with the held gate succeeds', async () => {
    const { deps, auditLog, calls, agentMgrMock } = createMockDeps({ releaseFailureCount: 1 });
    const event = {
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      correlationId: 'release-retry',
      wantResume: false,
    };

    await runRestartOrchestrator(deps as any, event);
    expect(calls).toEqual(['admit', 'prepare', 'stop', 'recover']);
    expect(agentMgrMock.ensureRunning).not.toHaveBeenCalled();
    expect(deps.nativeDelivery.reconcileAfterAgentRestart).not.toHaveBeenCalled();
    expect(auditLog.filter((entry) => entry.phase === 'failed')).toHaveLength(1);
    expect(auditLog.some((entry) => entry.type === 'agent.restartCompleted')).toBe(false);

    await runRestartOrchestrator(deps as any, { ...event, correlationId: 'release-retry-2' });
    expect(calls).toEqual([
      'admit',
      'prepare',
      'stop',
      'recover',
      'admit',
      'prepare',
      'stop',
      'recover',
      'start',
      'reconcile',
    ]);
    expect(agentMgrMock.ensureRunning).toHaveBeenCalledTimes(1);
    expect(deps.nativeDelivery.reconcileAfterAgentRestart).toHaveBeenCalledTimes(1);
  });

  test('failure path logs restartPhase failed exactly once', async () => {
    const { deps, auditLog } = createMockDeps({ spawnSuccess: false });

    await runRestartOrchestrator(deps as any, {
      chatroomId: 'test-chatroom',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      correlationId: 'test-correlation',
      wantResume: false,
    });

    const failedPhases = auditLog.filter(
      (event) => event.type === 'agent.restartPhase' && event.phase === 'failed'
    );
    expect(failedPhases).toHaveLength(1);

    expect(deps.nativeDelivery.reconcileAfterAgentRestart).not.toHaveBeenCalled();

    const restartCompleted = auditLog.filter((event) => event.type === 'agent.restartCompleted');
    expect(restartCompleted).toHaveLength(0);
  });
});
