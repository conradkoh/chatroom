import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  commandInboundReadiness,
  registerCommandInboundHandler,
  unregisterCommandInboundHandler,
} from './command-inbound-registry.js';
import { createDaemonRuntime } from './daemon-runtime.js';
import { startDaemon } from './start-daemon.js';
import type * as LogServerModule from '../../infrastructure/log-server/index.js';
import type { TaskHandoffRecord } from '../services/task-service/index.js';

const {
  getConvexWsClient,
  getConvexUrl,
  initDaemon,
  startAllSubscribers,
  startLocalWebServer,
  ingestChatroomEvent,
  createPersistenceStore,
  createDaemonDeps,
  runFork,
  runPromise,
  createFleetOwnership,
  fleetStart,
  fleetStop,
  createAIGateway,
  setActiveAIGatewayRouting,
  aiGatewayStart,
  aiGatewayStop,
  aiGatewayGetRouting,
  aiGatewayGetPiModelsPath,
  aiGatewayGetOpencodeModels,
  aiGatewayRuntime,
  cleanupLegacyCredentials,
  order,
} = vi.hoisted(() => {
  const order: string[] = [];
  const aiGatewayRuntime = { marker: 'ai-gateway-runtime' };
  return {
    getConvexWsClient: vi.fn(),
    getConvexUrl: vi.fn(),
    initDaemon: vi.fn(),
    startAllSubscribers: vi.fn(),
    startLocalWebServer: vi.fn(),
    ingestChatroomEvent: vi.fn(async () => undefined),
    createPersistenceStore: vi.fn(),
    createDaemonDeps: vi.fn(),
    runFork: vi.fn(),
    runPromise: vi.fn().mockResolvedValue(undefined),
    createFleetOwnership: vi.fn(),
    fleetStart: vi.fn(),
    fleetStop: vi.fn(),
    createAIGateway: vi.fn(),
    setActiveAIGatewayRouting: vi.fn(),
    aiGatewayStart: vi.fn(),
    aiGatewayStop: vi.fn(),
    aiGatewayGetRouting: vi.fn(),
    aiGatewayGetPiModelsPath: vi.fn(),
    aiGatewayGetOpencodeModels: vi.fn(),
    aiGatewayRuntime,
    cleanupLegacyCredentials: vi.fn(),
    order,
  };
});

vi.mock('effect', async (importOriginal) => {
  const actual = (await importOriginal()) as { Effect: object };
  return {
    ...(actual as object),
    Effect: {
      ...actual.Effect,
      runFork,
      runPromise,
    },
  };
});

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexWsClient,
  getConvexUrl,
}));

const recordedStartupEntries = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../../infrastructure/log-server/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LogServerModule>();
  return {
    ...actual,
    createLogServer: vi.fn(() => ({
      write: (entry: Record<string, unknown>) => {
        recordedStartupEntries.push(entry);
      },
      flush: vi.fn(),
      close: vi.fn(),
      db: {},
    })),
  };
});

vi.mock('./init-daemon.js', () => ({
  initDaemon,
}));

vi.mock('./daemon-runtime.js', () => ({
  createDaemonRuntime: vi.fn(() => ({
    run: vi.fn(async () => {
      order.push('run');
    }),
    shutdown: vi.fn(async () => {
      order.push('shutdown');
    }),
  })),
}));

vi.mock('./fleet-ownership.js', () => ({
  createFleetOwnership,
}));

vi.mock('./daemon-layers.js', async () => {
  const { Layer } = await import('effect');
  return {
    daemonSessionToLayers: vi.fn(() => Layer.empty),
  };
});

vi.mock('./subscriber-registry.js', () => ({
  startAllSubscribers,
}));

vi.mock('../local-web/server/create-local-web-server.js', () => ({
  startLocalWebServer,
}));

vi.mock('../local-web/client/lib/socket.js', () => ({
  ingestChatroomEvent,
}));

vi.mock('../infrastructure/persistence/index.js', () => ({
  createPersistenceStore,
}));

vi.mock('./deps.js', () => ({
  createDaemonDeps,
}));

vi.mock('../ai-gateway/index.js', () => ({
  createAIGateway,
  setActiveAIGatewayRouting,
}));

vi.mock('../ephemeral/application/legacy-credentials-cleanup.js', () => ({
  cleanupLegacyEphemeralCredentials: cleanupLegacyCredentials,
}));

describe('startDaemon', () => {
  const originalConvexUrl = process.env.CHATROOM_CONVEX_URL;
  const originalLocalWebPort = process.env.CHATROOM_LOCAL_WEB_PORT;
  const originalLocalHandoffWake = process.env.CHATROOM_LOCAL_HANDOFF_WAKE;
  const stopAll = vi.fn().mockResolvedValue(undefined);
  const localWebStop = vi.fn().mockResolvedValue(undefined);
  const persistenceClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    recordedStartupEntries.length = 0;
    runPromise.mockResolvedValue(undefined);
    cleanupLegacyCredentials.mockResolvedValue({
      removedFiles: [],
      removedDirectories: [],
      warnings: [],
    });
    getConvexUrl.mockReturnValue('https://chatroom-cloud.duskfare.com');
    delete process.env.CHATROOM_CONVEX_URL;
    delete process.env.CHATROOM_LOCAL_WEB_PORT;
    delete process.env.CHATROOM_LOCAL_HANDOFF_WAKE;

    fleetStart.mockImplementation(async () => {
      order.push('fleet-start');
    });
    fleetStop.mockImplementation(async () => {
      order.push('fleet-stop');
      return { wasRunning: true };
    });
    createFleetOwnership.mockReturnValue({ start: fleetStart, stop: fleetStop });

    const mockWsClient = { onUpdate: vi.fn() };
    getConvexWsClient.mockResolvedValue(mockWsClient);

    initDaemon.mockResolvedValue({
      client: {},
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'https://chatroom-cloud.duskfare.com',
      agentProcessManagerService: {
        startProcessing: vi.fn(),
        stopProcessing: vi.fn().mockResolvedValue(undefined),
      },
    });

    createPersistenceStore.mockReturnValue({ close: persistenceClose });
    createDaemonDeps.mockReturnValue({ streamHub: { publish: vi.fn(), subscribe: vi.fn() } });

    aiGatewayStart.mockResolvedValue(undefined);
    aiGatewayStop.mockResolvedValue(undefined);
    aiGatewayGetRouting.mockReturnValue({
      baseUrl: 'http://127.0.0.1:49999',
      token: 'gateway-token',
    });
    aiGatewayGetPiModelsPath.mockReturnValue('/tmp/machine-1/ai-gateway/pi-models.json');
    aiGatewayGetOpencodeModels.mockReturnValue([
      {
        id: 'deepseek-v4.1-flash',
        modelID: 'deepseek-v4.1-flash',
        providerID: 'opencode-go',
        name: 'DeepSeek V4.1 Flash',
      },
    ]);
    createAIGateway.mockReturnValue({
      ...aiGatewayRuntime,
      start: aiGatewayStart,
      stop: aiGatewayStop,
      getRouting: aiGatewayGetRouting,
      getPiModelsPath: aiGatewayGetPiModelsPath,
      getOpencodeModels: aiGatewayGetOpencodeModels,
    });

    startLocalWebServer.mockResolvedValue({
      port: 18765,
      streamHub: {},
      stop: localWebStop,
    });

    startAllSubscribers.mockReturnValue({ stopAll });
  });

  afterEach(() => {
    unregisterCommandInboundHandler();
    if (originalConvexUrl === undefined) {
      delete process.env.CHATROOM_CONVEX_URL;
    } else {
      process.env.CHATROOM_CONVEX_URL = originalConvexUrl;
    }
    if (originalLocalWebPort === undefined) {
      delete process.env.CHATROOM_LOCAL_WEB_PORT;
    } else {
      process.env.CHATROOM_LOCAL_WEB_PORT = originalLocalWebPort;
    }
    if (originalLocalHandoffWake === undefined) {
      delete process.env.CHATROOM_LOCAL_HANDOFF_WAKE;
    } else {
      process.env.CHATROOM_LOCAL_HANDOFF_WAKE = originalLocalHandoffWake;
    }
  });

  it('starts subscribers with ws client, session, and machine ids', async () => {
    await startDaemon();

    expect(getConvexWsClient).toHaveBeenCalledOnce();
    expect(startAllSubscribers).toHaveBeenCalledWith(
      expect.objectContaining({
        wsClient: expect.objectContaining({ onUpdate: expect.any(Function) }),
        sessionId: 'session-1',
        machineId: 'machine-1',
        router: expect.objectContaining({
          command: expect.objectContaining({
            deliverInbound: expect.any(Function),
          }),
          workspaceGit: expect.objectContaining({
            deliverInbound: expect.any(Function),
          }),
          file: expect.objectContaining({
            deliverInbound: expect.any(Function),
          }),
          agenticQuery: expect.objectContaining({
            deliverInbound: expect.any(Function),
          }),
        }),
      })
    );
  });

  it('cleans up subscribers, local web, and persistence on exit', async () => {
    await startDaemon();

    expect(stopAll).toHaveBeenCalledOnce();
    expect(localWebStop).toHaveBeenCalledOnce();
    expect(persistenceClose).toHaveBeenCalledOnce();
  });

  it('starts the scoped fleet without blocking the runtime and stops it in the finally', async () => {
    await startDaemon();

    expect(createFleetOwnership).toHaveBeenCalledWith(
      expect.objectContaining({ convexUrl: 'https://chatroom-cloud.duskfare.com' })
    );
    expect(order).toEqual(['fleet-start', 'run', 'shutdown', 'fleet-stop']);
  });

  it('runs the runtime and becomes command-ready while the workspace host start never resolves', async () => {
    fleetStart.mockImplementation(() => {
      order.push('fleet-start');
      return new Promise(() => {});
    });
    vi.mocked(createDaemonRuntime).mockReturnValueOnce({
      run: vi.fn(async () => {
        order.push('run');
        expect(commandInboundReadiness.isReady()).toBe(false);
        registerCommandInboundHandler(async () => {});
        expect(commandInboundReadiness.isReady()).toBe(true);
      }),
      shutdown: vi.fn(async () => {
        order.push('shutdown');
      }),
    });

    await startDaemon();

    expect(order).toEqual(['fleet-start', 'run', 'shutdown', 'fleet-stop']);
    expect(commandInboundReadiness.isReady()).toBe(true);
  });

  it('cleans legacy ephemeral credentials before initializing the daemon', async () => {
    await startDaemon();

    expect(cleanupLegacyCredentials).toHaveBeenCalledWith({
      warn: expect.any(Function),
    });
    expect(initDaemon).toHaveBeenCalledOnce();
    expect(cleanupLegacyCredentials.mock.invocationCallOrder[0]).toBeLessThan(
      initDaemon.mock.invocationCallOrder[0] as number
    );
    expect(cleanupLegacyCredentials.mock.invocationCallOrder[0]).toBeLessThan(
      fleetStart.mock.invocationCallOrder[0] as number
    );
  });

  it('uses the fleet home directory for legacy credential cleanup', async () => {
    await startDaemon({ fleetOwnership: { homeDir: '/tmp/daemon-test-home' } });

    expect(cleanupLegacyCredentials).toHaveBeenCalledWith({
      homeDir: '/tmp/daemon-test-home',
      warn: expect.any(Function),
    });
  });

  it('warns and keeps starting when legacy credential cleanup fails', async () => {
    cleanupLegacyCredentials.mockRejectedValueOnce(new Error('disk error'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(startDaemon()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith('[daemon] Legacy credential cleanup failed: disk error');
      expect(initDaemon).toHaveBeenCalledOnce();
      expect(startLocalWebServer).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the daemon running when the fleet supervisor throws', async () => {
    fleetStart.mockImplementation(async () => {
      order.push('fleet-start');
      throw new Error('supervisor exploded');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await startDaemon();

      // The fleet is auxiliary: a supervisor defect must not block the runtime or
      // skip the shutdown that stops it.
      expect(order).toEqual(['fleet-start', 'run', 'shutdown', 'fleet-stop']);
      expect(warn).toHaveBeenCalledWith(
        '[daemon] The workspace host supervisor did not start: supervisor exploded'
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('tells the supervisor how to detect a successor main daemon', async () => {
    await startDaemon();

    const options = createFleetOwnership.mock.calls[0]?.[0] as
      { hasNewOwner?: () => boolean } | undefined;
    expect(options?.hasNewOwner).toBeTypeOf('function');
  });

  it('resolves persistence path from machine id', async () => {
    await startDaemon();

    expect(createPersistenceStore).toHaveBeenCalledWith(
      expect.stringContaining('machine-1/events.sqlite')
    );
  });

  it('uses the production local-web port by default', async () => {
    await startDaemon();

    expect(startLocalWebServer).toHaveBeenCalledWith(
      { host: '127.0.0.1', port: 18765 },
      expect.any(Object)
    );
  });

  it('uses the non-production local-web port for a non-production Convex URL', async () => {
    getConvexUrl.mockReturnValue('http://127.0.0.1:3210');

    await startDaemon();

    expect(startLocalWebServer).toHaveBeenCalledWith(
      { host: '127.0.0.1', port: 28765 },
      expect.any(Object)
    );
  });

  it('prefers the explicit local-web port override', async () => {
    getConvexUrl.mockReturnValue('http://127.0.0.1:3210');
    process.env.CHATROOM_LOCAL_WEB_PORT = '12345';

    await startDaemon();

    expect(startLocalWebServer).toHaveBeenCalledWith(
      { host: '127.0.0.1', port: 12345 },
      expect.any(Object)
    );
  });

  it('starts local web without a token and prints the fragmentless URL', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await startDaemon();

      expect(startLocalWebServer.mock.calls[0]?.[1]).not.toHaveProperty('token');
      expect(log).toHaveBeenCalledWith('[daemon] Local web UI: http://127.0.0.1:18765/');
      expect(log.mock.calls.flat().join('\n')).not.toContain('#token=');
      const initOptions = initDaemon.mock.calls[0]?.[0] as
        { logEvent?: (event: Record<string, unknown>) => Promise<void> } | undefined;
      const event = { type: 'harness.stream' };
      await initOptions?.logEvent?.(event);
      expect(ingestChatroomEvent).toHaveBeenCalledWith(event, 18765);
      expect(ingestChatroomEvent.mock.calls[0]).toHaveLength(2);
    } finally {
      log.mockRestore();
    }
  });

  it('starts the AI gateway, leaves activation to the runtime, passes it to local web, and stops it before local web', async () => {
    await startDaemon();

    expect(createAIGateway).toHaveBeenCalledWith({ machineId: 'machine-1' });
    expect(aiGatewayStart).toHaveBeenCalledOnce();
    // The runtime is the sole publisher of active routing and availability.
    expect(aiGatewayGetRouting).not.toHaveBeenCalled();
    expect(aiGatewayGetPiModelsPath).not.toHaveBeenCalled();
    expect(aiGatewayGetOpencodeModels).not.toHaveBeenCalled();
    expect(
      setActiveAIGatewayRouting.mock.calls.some(
        (call) => typeof call[0] === 'object' && call[0] !== null
      )
    ).toBe(false);
    expect(startLocalWebServer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aiGateway: expect.objectContaining({
          start: aiGatewayStart,
          stop: aiGatewayStop,
        }),
      })
    );
    expect(aiGatewayStop).toHaveBeenCalledOnce();
    expect(setActiveAIGatewayRouting).toHaveBeenLastCalledWith(undefined);
    expect(aiGatewayStop.mock.invocationCallOrder[0]).toBeLessThan(
      localWebStop.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
  });

  it('keeps the daemon running when the AI gateway fails to start', async () => {
    aiGatewayStart.mockRejectedValueOnce(new Error('bind failed'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(startDaemon()).resolves.toBeUndefined();
      expect(startLocalWebServer).toHaveBeenCalledOnce();
      expect(startAllSubscribers).toHaveBeenCalledOnce();
      expect(setActiveAIGatewayRouting).toHaveBeenCalledWith(undefined);
      expect(
        setActiveAIGatewayRouting.mock.calls.some(
          (call) => typeof call[0] === 'object' && call[0] !== null
        )
      ).toBe(false);
      expect(warn).toHaveBeenCalledWith('[daemon] AI gateway did not start: bind failed');
      expect(aiGatewayStop).toHaveBeenCalledOnce();
      expect(recordedStartupEntries).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          source: 'daemon.startup',
          message: 'AI gateway did not start: bind failed',
          metadata: expect.objectContaining({ phase: 'ai-gateway', machineId: 'machine-1' }),
        })
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('clears routing and stops the AI gateway when a later startup step fails', async () => {
    startLocalWebServer.mockRejectedValueOnce(new Error('bind failed'));

    await expect(startDaemon()).rejects.toThrow('bind failed');

    expect(aiGatewayStop).toHaveBeenCalledOnce();
    expect(setActiveAIGatewayRouting).toHaveBeenLastCalledWith(undefined);
    expect(startAllSubscribers).not.toHaveBeenCalled();
    expect(localWebStop).not.toHaveBeenCalled();
    expect(persistenceClose).toHaveBeenCalledOnce();
    expect(recordedStartupEntries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        source: 'daemon.startup',
        message: 'local web server failed to bind: bind failed',
        metadata: expect.objectContaining({ phase: 'local-web', machineId: 'machine-1' }),
      })
    );
  });

  function mockHandoffInit() {
    const notifyHandoffCommitted = vi.fn(async () => ({
      status: 'delivered' as const,
      deliveredTaskIds: ['task-next'],
    }));
    const targetTask = {
      taskId: 'task-next',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2,
      createdAt: 1,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
      taskContent: 'next task',
    };
    const snapshots = {
      put: vi.fn(),
      get: vi.fn(),
      peek: vi.fn(),
      evict: vi.fn(),
      stats: vi.fn(() => ({ hits: 0, misses: 0, evictions: 0, size: 0 })),
    };
    initDaemon.mockResolvedValue({
      client: {},
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'https://chatroom-cloud.duskfare.com',
      backend: {
        mutation: vi.fn(async () => ({
          success: true,
          newTaskId: 'task-next',
          targetDelivery: { task: targetTask, prompt: { fullCliOutput: 'STAGED PROMPT' } },
        })),
        query: vi.fn(),
      },
      snapshots,
      taskService: {
        recordHandoffOutcome: vi.fn(async () => undefined),
        loadAssignedTaskForAction: vi.fn(),
        notifyHandoffCommitted,
      },
      agentProcessManager: { getSlot: vi.fn(() => undefined) },
      agentProcessManagerService: {
        startProcessing: vi.fn(),
        stopProcessing: vi.fn().mockResolvedValue(undefined),
      },
    });
    return { notifyHandoffCommitted };
  }

  async function runGatewayHandoff(): Promise<void> {
    const options = startLocalWebServer.mock.calls.at(-1)?.[1] as {
      cliGateway: {
        handoff: (args: Record<string, unknown>) => Promise<unknown>;
      };
    };
    await options.cliGateway.handoff({
      sessionId: 'session-1',
      chatroomId: 'room-1',
      senderRole: 'planner',
      targetRole: 'builder',
      content: 'handoff content',
    });
  }

  it('keeps the local handoff wake off by default', async () => {
    const { notifyHandoffCommitted } = mockHandoffInit();

    await startDaemon();
    await runGatewayHandoff();

    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
  });

  it('enables the local handoff wake when CHATROOM_LOCAL_HANDOFF_WAKE is set', async () => {
    process.env.CHATROOM_LOCAL_HANDOFF_WAKE = '1';
    const { notifyHandoffCommitted } = mockHandoffInit();

    await startDaemon();
    await runGatewayHandoff();

    expect(notifyHandoffCommitted).toHaveBeenCalledWith({
      task: expect.objectContaining({ taskId: 'task-next', chatroomId: 'room-1' }),
    });
  });

  it('shows the stored daemon-local task handoff rows in the chatroom debug payload', async () => {
    const handoffRow: TaskHandoffRecord = {
      chatroomId: 'room-1',
      role: 'planner',
      taskIds: ['task-1'],
      targetRole: 'builder',
      handedOffAt: 42,
    };
    const listChatroomHandoffs = vi.fn(async () => [handoffRow]);
    mockDebugInit({ listChatroomHandoffs });

    await startDaemon();
    const payload = await captureDebugState()('room-1');

    expect(listChatroomHandoffs).toHaveBeenCalledWith('room-1');
    expect(payload.localState.taskHandoffs).toEqual([handoffRow]);
  });

  it('reports an empty handoff list when the debug handoff read fails', async () => {
    mockDebugInit({
      listChatroomHandoffs: vi.fn(async () => {
        throw new Error('handoff read failed');
      }),
    });

    await startDaemon();
    const payload = await captureDebugState()('room-1');

    expect(payload.localState.taskHandoffs).toEqual([]);
  });

  function mockDebugInit(taskService: {
    listChatroomHandoffs: (chatroomId: string) => Promise<readonly TaskHandoffRecord[]>;
  }): void {
    initDaemon.mockResolvedValue({
      client: {},
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'https://chatroom-cloud.duskfare.com',
      backend: { mutation: vi.fn(), query: vi.fn(async () => ({})) },
      taskService: { debugState: vi.fn(() => ({ tasks: [] })), ...taskService },
      agentProcessManager: { getDebugState: vi.fn(() => null) },
      agentProcessManagerService: {
        startProcessing: vi.fn(),
        stopProcessing: vi.fn().mockResolvedValue(undefined),
      },
    });
  }

  function captureDebugState(): (chatroomId: string) => Promise<{
    localState: { taskHandoffs: readonly TaskHandoffRecord[] };
  }> {
    const options = startLocalWebServer.mock.calls.at(-1)?.[1] as {
      debugState: (
        chatroomId: string
      ) => Promise<{ localState: { taskHandoffs: readonly TaskHandoffRecord[] } }>;
    };
    return options.debugState;
  }
});
