import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName, type FunctionReference } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStart } from './index.js';
import { api } from '../../../api.js';
import { CONTAINER_ENV } from '../../../daemon/ephemeral/paths.js';

const {
  initDaemon,
  startLocalWebServer,
  localWebStop,
  convexMutations,
  logServerClose,
  persistenceClose,
} = vi.hoisted(() => {
  const convexMutations: { endpoint: string; args: Record<string, unknown> }[] = [];
  const localWebStop = vi.fn(async () => undefined);
  const logServerClose = vi.fn();
  const persistenceClose = vi.fn();
  return {
    initDaemon: vi.fn(),
    startLocalWebServer: vi.fn(),
    localWebStop,
    convexMutations,
    logServerClose,
    persistenceClose,
  };
});

vi.mock('../../../daemon/entry/init-daemon.js', () => ({ initDaemon }));
vi.mock('../../../daemon/entry/daemon-runtime.js', () => ({
  createDaemonRuntime: vi.fn(() => ({ run: vi.fn(async () => undefined), shutdown: vi.fn() })),
}));
vi.mock('../../../daemon/entry/daemon-layers.js', () => ({ daemonSessionToLayers: vi.fn() }));
vi.mock('../../../daemon/entry/subscriber-registry.js', () => ({
  startAllSubscribers: vi.fn(() => ({ stopAll: vi.fn() })),
}));
vi.mock('../../../daemon/entry/fleet-ownership.js', () => ({
  createFleetOwnership: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));
vi.mock('../../../daemon/domain/usecase/refresh-machine-capabilities.js', () => ({
  startBackgroundMachineCapabilitiesDiscovery: vi.fn(),
}));
vi.mock(
  '../../../daemon/infrastructure/local/harness/services/claude-sdk/claude-sdk-package.js',
  () => ({
    resolvePathToClaudeCodeExecutable: vi.fn(async () => undefined),
    formatClaudeSdkLoadError: vi.fn(),
  })
);
vi.mock('../../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn(() => 'https://example.convex.cloud'),
  getConvexWsClient: vi.fn(async () => ({ onUpdate: vi.fn() })),
}));
vi.mock('../../../infrastructure/log-server/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createLogServer: vi.fn(() => ({ db: {}, flush: vi.fn(), close: logServerClose })),
  resolveLogsDbPath: vi.fn(() => '/tmp/daemon-start-test.sqlite'),
}));
vi.mock('../../../infrastructure/machine/daemon-state.js', () => ({
  loadDaemonState: vi.fn(async () => null),
}));
vi.mock('../../../daemon/infrastructure/persistence/index.js', () => ({
  createPersistenceStore: vi.fn(() => ({ close: persistenceClose })),
}));
vi.mock('../../../daemon/infrastructure/repository/log-repository.js', () => ({
  createLogRepository: vi.fn(() => ({})),
}));
vi.mock('../../../daemon/local-web/server/create-local-web-server.js', () => ({
  startLocalWebServer,
}));
vi.mock('../../../daemon/local-web/server/local-web-token.js', () => ({
  rotateLocalWebToken: vi.fn(async () => 'test-token'),
}));
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class TestConvexHttpClient {
    async mutation(
      endpoint: FunctionReference<'mutation'>,
      args: Record<string, unknown>
    ): Promise<void> {
      const endpointName = getFunctionName(endpoint);
      convexMutations.push({ endpoint: endpointName, args });
      if (endpointName === getFunctionName(api.machines.markDaemonOnline)) {
        process.emit('SIGTERM');
      }
    }
  },
}));

describe('daemonStart', () => {
  let tempDir: string;
  const previousEnvironment = new Map<string, string | undefined>();

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'daemon-start-routing-'));
    vi.clearAllMocks();
    convexMutations.length = 0;
    const manager = {
      getSlot: vi.fn(),
      getDebugState: vi.fn(() => []),
      listWorkspacePresences: vi.fn(() => []),
      subscribeAgentPresenceChanged: vi.fn(() => vi.fn()),
    };
    initDaemon.mockResolvedValue({
      sessionId: 'session-test',
      machineId: 'machine-test',
      convexUrl: 'https://example.convex.cloud',
      backend: { query: vi.fn(), mutation: vi.fn() },
      taskService: { debugState: vi.fn(() => []) },
      agentProcessManager: manager,
      agentProcessManagerService: {
        startProcessing: vi.fn(),
        runSerializedForAgent: vi.fn(),
        debugState: vi.fn(() => null),
      },
      config: null,
      agentLifecycleOutbox: {},
      workspaceStateOutbox: {},
    });
    startLocalWebServer.mockResolvedValue({
      port: 18765,
      stop: localWebStop,
    });
  });

  afterEach(async () => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previousEnvironment.clear();
    await rm(tempDir, { recursive: true, force: true });
  });

  function setEnvironment(key: string, value: string | undefined): void {
    if (!previousEnvironment.has(key)) previousEnvironment.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  it('starts the host daemon and its local web adapter without container registration', async () => {
    setEnvironment(CONTAINER_ENV.credentialFile, undefined);

    await daemonStart();

    expect(startLocalWebServer).toHaveBeenCalledOnce();
    expect(localWebStop).toHaveBeenCalledOnce();
    expect(persistenceClose).toHaveBeenCalledOnce();
    expect(logServerClose).toHaveBeenCalledOnce();
    expect(initDaemon).toHaveBeenCalledOnce();
    expect(convexMutations).toEqual([]);
  });

  it('registers and stops the container daemon through the Convex adapter', async () => {
    const credentialFile = join(tempDir, 'machine-credential');
    await writeFile(credentialFile, 'test-session-token');
    setEnvironment(CONTAINER_ENV.credentialFile, credentialFile);
    setEnvironment(CONTAINER_ENV.convexUrl, 'http://127.0.0.1:3210');
    setEnvironment('CHATROOM_MACHINE_ID', 'machine-container');

    await daemonStart();

    expect(convexMutations.map(({ endpoint }) => endpoint)).toEqual([
      getFunctionName(api.machines.register),
      getFunctionName(api.machines.markDaemonOnline),
      getFunctionName(api.machines.refreshCapabilities),
      getFunctionName(api.machines.markDaemonOffline),
    ]);
    expect(convexMutations[0]?.args).toMatchObject({
      machineId: 'machine-container',
      sessionId: 'test-session-token',
    });
    expect(startLocalWebServer).not.toHaveBeenCalled();
    expect(initDaemon).not.toHaveBeenCalled();
  });
});
