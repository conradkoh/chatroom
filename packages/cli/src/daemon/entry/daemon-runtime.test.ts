import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createFakeWorkspaceService } from './testing/index.js';
import { api } from '../../api.js';
import type { HostPowerProbePort } from '../domain/entities/host-power.js';
import { DEFAULT_WORKSPACE_SYNC_POLICY } from '../domain/usecase/workspace-sync-policy.js';

const drainPendingFileTreeReleaseRequests = vi.fn().mockResolvedValue(undefined);
const taskInboxStop = vi.fn();
const workspaceStateOutboxFlush = vi.fn().mockResolvedValue(undefined);
const workspaceStateOutboxStop = vi.fn().mockResolvedValue(undefined);
const shutdownEffectStarted = vi.fn();
const livenessSweepStart = vi.fn();
const livenessSweepStop = vi.fn();
const nativeDelivery = {
  dispose: vi.fn(),
  agentTaskState: { clearAll: vi.fn() },
};

vi.mock('./task-inbox-runtime.js', async () => {
  const { Effect } = await import('effect');
  return {
    startTaskInboxEffect: () => Effect.succeed({ stop: taskInboxStop, nativeDelivery }),
  };
});

vi.mock('./workspace-git/git-subscription.js', async () => {
  const { Effect } = await import('effect');
  return {
    startGitRequestSubscriptionEffect: () =>
      Effect.succeed({ stop: vi.fn(), drainPendingGitRequests: vi.fn() }),
  };
});
vi.mock('./files/file-tree-subscription.js', async () => {
  const { Effect } = await import('effect');
  return {
    startFileTreeSubscriptionEffect: () =>
      Effect.succeed({
        stop: vi.fn(),
        drainPendingFileTreeRequests: vi.fn(),
        drainPendingFileTreeReleaseRequests,
      }),
  };
});
vi.mock('../domain/usecase/observe-command-runs.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  observeCommandRuns: () => ({ stop: vi.fn() }),
}));
const folderBrowseStop = vi.fn();
const startFolderBrowse = vi.fn(() => ({ stop: folderBrowseStop }));
vi.mock('./folder-browse/start-folder-browse.js', () => ({ startFolderBrowse }));
vi.mock('../../commands/machine/pid.js', () => ({
  releaseLock: vi.fn(),
}));

const mockRefresh = vi.hoisted(() => vi.fn());
const mockGetRepositoryLedgerService = vi.hoisted(() => vi.fn());
const mockDrainAgenticQueryMessages = vi.hoisted(() => vi.fn(async () => {}));
const mockProcessAgenticQuerySessions = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../domain/usecase/repository-ledger-service.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  createRepositoryLedgerService: () => mockGetRepositoryLedgerService(),
}));
vi.mock('./agentic-query/prompt-drain.js', () => ({
  drainPendingAgenticQueryMessages: mockDrainAgenticQueryMessages,
}));
vi.mock('./agentic-query/session-processor.js', () => ({
  processPendingAgenticQuerySessions: mockProcessAgenticQuerySessions,
}));
vi.mock('../../events/lifecycle/on-daemon-shutdown.js', async () => {
  const { Effect } = await import('effect');
  return { onDaemonShutdownEffect: () => Effect.sync(shutdownEffectStarted) };
});

/** Fake composition-root slot; the runtime tests assert the set and clear calls only. */
function createFakeSlot() {
  return {
    set: vi.fn(),
    clear: vi.fn(),
    dispatch: vi.fn(async () => {}),
    readiness: { isReady: () => false, onReady: () => () => {} },
  };
}

function createPendingRowSlotsFixture() {
  return {
    gitRequest: createFakeSlot(),
    fileTreeRequest: createFakeSlot(),
    fileTreeRelease: createFakeSlot(),
    fileContentRequest: createFakeSlot(),
    fileWriteRequest: createFakeSlot(),
    agenticQuerySession: createFakeSlot(),
    agenticQueryPrompt: createFakeSlot(),
  };
}

describe('createDaemonRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A test may leave a pending stop behind; each test sets the stop it needs.
    taskInboxStop.mockReset();
    mockRefresh.mockReset();
    mockRefresh.mockResolvedValue(undefined);
    mockGetRepositoryLedgerService.mockReset();
    mockGetRepositoryLedgerService.mockReturnValue({ refresh: mockRefresh });
  });

  /** Builds the runtime, starts it, and resolves once the inbound handlers are registered. */
  async function startRuntime(
    options: {
      hostPowerProbe?: HostPowerProbePort;
      backendMutation?: ReturnType<typeof vi.fn>;
    } = {}
  ) {
    const { Effect, Layer } = await import('effect');
    const {
      AgentLifecycleOutboxService,
      DaemonSessionService,
      DaemonAgentProcessManagerCommandService,
      DaemonAgentProcessManagerService,
    } = await import('./daemon-services.js');
    const { ModelRefreshEnv } = await import('../domain/usecase/refresh-models.js');
    const { createDaemonRuntime } = await import('./daemon-runtime.js');

    const workspaceService = createFakeWorkspaceService();
    const commandStreamHandlerSlot = createFakeSlot();
    const session = {
      sessionId: 's1' as const,
      machineId: 'm1',
      backend: { mutation: options.backendMutation ?? vi.fn(), query: vi.fn() },
      convexUrl: 'https://example.com',
      agentServices: new Map(),
      workspaceService,
      commandStreamHandlerSlot,
    };

    const layers = Layer.mergeAll(
      Layer.succeed(DaemonSessionService, session as never),
      Layer.succeed(ModelRefreshEnv, {} as never),
      Layer.succeed(DaemonAgentProcessManagerService, {
        startLivenessSweep: livenessSweepStart,
        stopLivenessSweep: livenessSweepStop,
      } as never),
      Layer.succeed(DaemonAgentProcessManagerCommandService, {
        runSerializedForAgent: vi.fn(),
      } as never),
      Layer.succeed(AgentLifecycleOutboxService, {
        enqueue: () => Effect.succeed({ success: true }),
        stopAll: () => Effect.void,
      })
    );

    const onNativeDeliveryReady = vi.fn();
    const commandHandlerSlot = createFakeSlot();
    const pendingRowSlots = createPendingRowSlotsFixture();
    const runtime = createDaemonRuntime({
      wsClient: { onUpdate: vi.fn() } as never,
      machineActionStreamFeed: { subscribe: vi.fn(() => () => undefined) },
      agentLifecycleOutbox: {
        stopAll: vi.fn().mockResolvedValue(undefined),
      } as never,
      workspaceStateOutbox: {
        flushNow: workspaceStateOutboxFlush,
        stopAll: workspaceStateOutboxStop,
      } as never,
      agentProcessManagerService: {
        stopProcessing: vi.fn().mockResolvedValue(undefined),
      } as never,
      layers,
      commandHandlerSlot,
      pendingRowSlots,
      hostPowerProbe: options.hostPowerProbe ?? {
        read: async () => ({ batteryPercent: null, onAcPower: null }),
      },
      onNativeDeliveryReady,
    });

    const runPromise = runtime.run();
    await new Promise((r) => setTimeout(r, 50));
    return {
      runtime,
      runPromise,
      workspaceService,
      onNativeDeliveryReady,
      commandHandlerSlot,
      commandStreamHandlerSlot,
      pendingRowSlots,
    };
  }

  it('sets pending-row and command handlers on run and clears them on shutdown', async () => {
    const {
      runtime,
      runPromise,
      workspaceService,
      onNativeDeliveryReady,
      commandHandlerSlot,
      commandStreamHandlerSlot,
      pendingRowSlots,
    } = await startRuntime();

    expect(commandHandlerSlot.set).toHaveBeenCalled();
    expect(commandStreamHandlerSlot.set).toHaveBeenCalled();
    expect(pendingRowSlots.fileTreeRequest.set).toHaveBeenCalled();
    expect(pendingRowSlots.fileTreeRelease.set).toHaveBeenCalled();
    expect(pendingRowSlots.fileContentRequest.set).toHaveBeenCalled();
    expect(pendingRowSlots.fileWriteRequest.set).toHaveBeenCalled();
    expect(pendingRowSlots.gitRequest.set).toHaveBeenCalled();
    expect(pendingRowSlots.agenticQuerySession.set).toHaveBeenCalled();
    expect(pendingRowSlots.agenticQueryPrompt.set).toHaveBeenCalled();
    expect(onNativeDeliveryReady).toHaveBeenCalledWith(nativeDelivery);
    expect(commandHandlerSlot.set).toHaveBeenCalledAfter(onNativeDeliveryReady);
    expect(startFolderBrowse).toHaveBeenCalledOnce();
    expect(startFolderBrowse).toHaveBeenCalledWith(
      expect.objectContaining({
        wsClient: expect.anything(),
        sessionId: 's1',
        machineId: 'm1',
        backend: expect.anything(),
      })
    );
    expect(pendingRowSlots.fileTreeRelease.set).toHaveBeenCalledBefore(
      drainPendingFileTreeReleaseRequests
    );
    expect(drainPendingFileTreeReleaseRequests).toHaveBeenCalledTimes(1);
    expect(workspaceService.start).toHaveBeenCalledTimes(1);

    let resolveTaskInboxStop!: () => void;
    taskInboxStop.mockImplementation(
      () => new Promise<void>((resolve) => (resolveTaskInboxStop = resolve))
    );
    const shutdownPromise = runtime.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Native delivery fences its backoff timers before the shutdown effect
    // releases local tasks and flushes projections while the task store and
    // publisher are still open.
    expect(shutdownEffectStarted).toHaveBeenCalledOnce();
    expect(nativeDelivery.dispose).toHaveBeenCalledOnce();
    expect(nativeDelivery.dispose.mock.invocationCallOrder[0]).toBeLessThan(
      shutdownEffectStarted.mock.invocationCallOrder[0]
    );
    expect(commandHandlerSlot.clear).toHaveBeenCalledBefore(shutdownEffectStarted);
    expect(taskInboxStop).toHaveBeenCalledOnce();
    expect(shutdownEffectStarted.mock.invocationCallOrder[0]).toBeLessThan(
      taskInboxStop.mock.invocationCallOrder[0]
    );
    resolveTaskInboxStop();
    await shutdownPromise;
    await runPromise;

    // Monitors stop before the workspace-state outbox is flushed and stopped.
    expect(workspaceService.stopAll).toHaveBeenCalledBefore(workspaceStateOutboxFlush);
    expect(workspaceStateOutboxFlush).toHaveBeenCalledBefore(workspaceStateOutboxStop);
    expect(commandHandlerSlot.clear).toHaveBeenCalled();
    expect(pendingRowSlots.fileTreeRequest.clear).toHaveBeenCalled();
    expect(pendingRowSlots.gitRequest.clear).toHaveBeenCalled();
    expect(pendingRowSlots.fileTreeRelease.clear).toHaveBeenCalled();
    expect(pendingRowSlots.fileContentRequest.clear).toHaveBeenCalled();
    expect(pendingRowSlots.fileWriteRequest.clear).toHaveBeenCalled();
    expect(pendingRowSlots.agenticQuerySession.clear).toHaveBeenCalled();
    expect(pendingRowSlots.agenticQueryPrompt.clear).toHaveBeenCalled();
    expect(onNativeDeliveryReady).toHaveBeenLastCalledWith(null);
    expect(folderBrowseStop).toHaveBeenCalledOnce();
    expect(shutdownEffectStarted).toHaveBeenCalledOnce();
  });

  it('drains agentic-query sessions before prompts, and prompts alone on a prompt nudge', async () => {
    const { runtime, runPromise, pendingRowSlots } = await startRuntime();
    const order: string[] = [];
    mockProcessAgenticQuerySessions.mockImplementationOnce(async () => {
      order.push('process');
    });
    mockDrainAgenticQueryMessages.mockImplementationOnce(async () => {
      order.push('drain');
    });

    const sessionHandler = pendingRowSlots.agenticQuerySession.set.mock
      .calls[0]?.[0] as () => Promise<void>;
    const promptHandler = pendingRowSlots.agenticQueryPrompt.set.mock
      .calls[0]?.[0] as () => Promise<void>;
    await sessionHandler();

    expect(order).toEqual(['process', 'drain']);
    expect(mockProcessAgenticQuerySessions).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', machineId: 'm1' }),
      expect.objectContaining({
        sessionRepository: expect.anything(),
        journalFactory: expect.anything(),
      })
    );

    mockProcessAgenticQuerySessions.mockClear();
    mockDrainAgenticQueryMessages.mockClear();
    await promptHandler();

    expect(mockProcessAgenticQuerySessions).not.toHaveBeenCalled();
    expect(mockDrainAgenticQueryMessages).toHaveBeenCalledTimes(1);
    await runtime.shutdown();
    await runPromise;
  });

  it('reports the host battery reading to the backend on start', async () => {
    const backendMutation = vi.fn().mockResolvedValue({ success: true });
    const { runtime, runPromise } = await startRuntime({
      hostPowerProbe: {
        read: async () => ({ batteryPercent: 80, onAcPower: true }),
      },
      backendMutation,
    });

    await vi.waitFor(() =>
      expect(backendMutation).toHaveBeenCalledWith(api.machines.reportHostPower, {
        sessionId: 's1',
        machineId: 'm1',
        batteryPercent: 80,
        onAcPower: true,
      })
    );

    await runtime.shutdown();
    await runPromise;
  });

  it('starts the liveness sweep before the workspace service and stops it before the monitors', async () => {
    const { runtime, runPromise, workspaceService } = await startRuntime();

    expect(livenessSweepStart).toHaveBeenCalledTimes(1);
    expect(livenessSweepStart).toHaveBeenCalledBefore(vi.mocked(workspaceService.start));

    await runtime.shutdown();
    await runPromise;

    expect(livenessSweepStop).toHaveBeenCalledTimes(1);
    expect(livenessSweepStop).toHaveBeenCalledBefore(vi.mocked(workspaceService.stopAll));
  });

  it('refreshes the repository ledger once at boot without delaying startup', async () => {
    const { runtime, runPromise, workspaceService, commandHandlerSlot } = await startRuntime();

    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockRefresh).toHaveBeenCalledWith('boot');
    expect(vi.mocked(workspaceService.start)).toHaveBeenCalledBefore(mockRefresh);
    expect(commandHandlerSlot.set).toHaveBeenCalled();

    await runtime.shutdown();
    await runPromise;
  });

  it('does not delay startup when the boot refresh never settles', async () => {
    mockRefresh.mockReturnValue(new Promise(() => {}));

    const { runtime, runPromise, commandHandlerSlot } = await startRuntime();

    expect(mockRefresh).toHaveBeenCalledWith('boot');
    expect(commandHandlerSlot.set).toHaveBeenCalled();

    await runtime.shutdown();
    await runPromise;
  });

  it('only logs a warning when the boot refresh rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockRefresh.mockRejectedValue(new Error('refresh failed'));

    const { runtime, runPromise, commandHandlerSlot } = await startRuntime();

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Repository ledger boot refresh failed: refresh failed')
      )
    );
    expect(commandHandlerSlot.set).toHaveBeenCalled();

    await runtime.shutdown();
    await runPromise;
  });

  it('gives up on a flush that never settles after shutdownFlushTimeoutMs, then stops the outbox', async () => {
    const { runtime, runPromise } = await startRuntime();
    workspaceStateOutboxFlush.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const flushTimeoutMs = DEFAULT_WORKSPACE_SYNC_POLICY.outbox.shutdownFlushTimeoutMs;

    // Only the timers are faked, so the shutdown's promise chain still runs for real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const shutdownPromise = runtime.shutdown();
      await vi.advanceTimersByTimeAsync(flushTimeoutMs - 1);
      expect(workspaceStateOutboxFlush).toHaveBeenCalledOnce();
      expect(workspaceStateOutboxStop).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(workspaceStateOutboxStop).toHaveBeenCalledOnce();

      await shutdownPromise;
    } finally {
      vi.useRealTimers();
    }
    await runPromise;
  });
});
