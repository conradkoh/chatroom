import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDaemon } from './start-daemon.js';

const {
  fleetDaemonStart,
  getConvexWsClient,
  getConvexUrl,
  initDaemon,
  startAllSubscribers,
  startLocalWebServer,
  rotateLocalWebToken,
  createPersistenceStore,
  createDaemonDeps,
  runFork,
  runPromise,
  runtimeRun,
  runtimeShutdown,
} = vi.hoisted(() => ({
  fleetDaemonStart: vi.fn(async () => undefined),
  getConvexWsClient: vi.fn(),
  getConvexUrl: vi.fn(),
  initDaemon: vi.fn(),
  startAllSubscribers: vi.fn(),
  startLocalWebServer: vi.fn(),
  rotateLocalWebToken: vi.fn(async () => 'test-token'),
  createPersistenceStore: vi.fn(),
  createDaemonDeps: vi.fn(),
  runFork: vi.fn(),
  runPromise: vi.fn().mockResolvedValue(undefined),
  runtimeRun: vi.fn(async () => undefined),
  runtimeShutdown: vi.fn(async () => undefined),
}));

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

vi.mock('../../commands/ephemeral/daemon-start.js', () => ({
  fleetDaemonStart,
}));

vi.mock('./init-daemon.js', () => ({
  initDaemon,
}));

vi.mock('./daemon-runtime.js', () => ({
  createDaemonRuntime: vi.fn(() => ({
    run: runtimeRun,
    shutdown: runtimeShutdown,
  })),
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

vi.mock('../local-web/server/local-web-token.js', () => ({
  rotateLocalWebToken,
}));

vi.mock('../infrastructure/persistence/index.js', () => ({
  createPersistenceStore,
}));

vi.mock('./deps.js', () => ({
  createDaemonDeps,
}));

describe('startDaemon', () => {
  const originalConvexUrl = process.env.CHATROOM_CONVEX_URL;
  const originalLocalWebPort = process.env.CHATROOM_LOCAL_WEB_PORT;
  const stopAll = vi.fn().mockResolvedValue(undefined);
  const localWebStop = vi.fn().mockResolvedValue(undefined);
  const persistenceClose = vi.fn();
  const baseInit = {
    client: {},
    sessionId: 'session-1',
    machineId: 'machine-1',
    agentProcessManagerService: {
      startProcessing: vi.fn(),
      stopProcessing: vi.fn().mockResolvedValue(undefined),
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    runPromise.mockResolvedValue(undefined);
    runtimeRun.mockResolvedValue(undefined);
    fleetDaemonStart.mockResolvedValue(undefined);
    getConvexUrl.mockReturnValue('https://chatroom-cloud.duskfare.com');
    delete process.env.CHATROOM_CONVEX_URL;
    delete process.env.CHATROOM_LOCAL_WEB_PORT;

    const mockWsClient = { onUpdate: vi.fn() };
    getConvexWsClient.mockResolvedValue(mockWsClient);

    initDaemon.mockResolvedValue(baseInit);

    createPersistenceStore.mockReturnValue({ close: persistenceClose });
    createDaemonDeps.mockReturnValue({ streamHub: { publish: vi.fn(), subscribe: vi.fn() } });

    startLocalWebServer.mockResolvedValue({
      port: 18765,
      streamHub: {},
      stop: localWebStop,
    });

    startAllSubscribers.mockReturnValue({ stopAll });
  });

  afterEach(() => {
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

  it('rotates a local web token and passes it to the server', async () => {
    await startDaemon();

    expect(rotateLocalWebToken).toHaveBeenCalledWith('machine-1');
    expect(startLocalWebServer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ token: 'test-token' })
    );
  });

  it('starts the fleet after init and before the runtime blocks', async () => {
    const order: string[] = [];
    initDaemon.mockImplementation(async () => {
      order.push('init');
      return baseInit;
    });
    fleetDaemonStart.mockImplementation(async () => {
      order.push('fleet');
    });
    runtimeRun.mockImplementation(async () => {
      order.push('run');
    });

    await startDaemon();

    expect(order).toEqual(['init', 'fleet', 'run']);
    expect(fleetDaemonStart).toHaveBeenCalledWith({ fatal: false });
  });

  it('starts the host daemon when the fleet start throws', async () => {
    fleetDaemonStart.mockRejectedValueOnce(new Error('fleet bind failed'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await startDaemon();

      expect(runtimeRun).toHaveBeenCalledOnce();
      expect(stopAll).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('fleet bind failed'));
    } finally {
      warn.mockRestore();
    }
  });
});
