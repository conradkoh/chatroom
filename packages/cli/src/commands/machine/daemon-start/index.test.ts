import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStart } from './index.js';
import { api } from '../../../api.js';
import type { FleetStartResult } from '../../../commands/ephemeral/daemon-start.js';
import type { StopFleetResult } from '../../../commands/ephemeral/daemon-stop.js';
import { CONTAINER_ENV } from '../../../daemon/ephemeral/paths.js';

const { backendCalls, containerCalls, localWebStart, localWebStop, logClose, persistenceClose } =
  vi.hoisted(() => ({
    backendCalls: [] as { endpoint: string; args: Record<string, unknown> }[],
    containerCalls: [] as { endpoint: string; args: Record<string, unknown> }[],
    localWebStart: vi.fn(),
    localWebStop: vi.fn(),
    logClose: vi.fn(),
    persistenceClose: vi.fn(),
  }));

vi.mock('../../../infrastructure/auth/storage.js', () => ({
  getSessionId: vi.fn(async () => 'host-session'),
  getOtherSessionUrls: vi.fn(async () => []),
}));

vi.mock('../../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn(() => 'https://daemon-start.test.convex.cloud'),
  getConvexClient: vi.fn(async () => ({
    mutation: async (endpoint: unknown, args: Record<string, unknown>) => {
      backendCalls.push({ endpoint: getFunctionName(endpoint as never), args });
      return undefined;
    },
    query: async (endpoint: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(endpoint as never);
      backendCalls.push({ endpoint: name, args });
      if (name === getFunctionName(api.cliAuth.validateSession)) {
        return { valid: true, userId: 'user-host', userName: 'Host test' };
      }
      if (name === getFunctionName(api.machines.getMachineModels)) {
        return { availableModels: {} };
      }
      return undefined;
    },
  })),
  getConvexWsClient: vi.fn(async () => ({ onUpdate: vi.fn(() => vi.fn()) })),
}));

// The process lock is a host operating-system boundary. Keep daemon startup real.
vi.mock('../../../commands/machine/pid.js', () => ({
  acquireLockWithRetry: vi.fn(async () => true),
  releaseLock: vi.fn(),
  isDaemonRunning: vi.fn(() => ({ running: false, pid: null })),
}));

// Harness discovery and executable calls are external machine dependencies.
vi.mock('../../../infrastructure/machine/detection.js', () => ({
  detectAvailableHarnesses: vi.fn(async () => []),
  detectHarnessVersions: vi.fn(async () => ({})),
}));

function testHarnessAdapter(id: string) {
  return class TestHarnessAdapter {
    id = id;
    isInstalled = async () => false;
    getVersion = async () => null;
    listModels = async () => [];
    spawn = async () => {
      throw new Error('No harness process should start in this routing proof.');
    };
    stop = async () => undefined;
    isAlive = async () => false;
    getTrackedProcesses = () => [];
    untrack = () => undefined;
  };
}

vi.mock('../../../daemon/infrastructure/local/harness/services/opencode-sdk/index.js', () => ({
  OpenCodeSdkAgentService: testHarnessAdapter('opencode-sdk'),
}));
vi.mock('../../../daemon/infrastructure/local/harness/services/pi-sdk/index.js', () => ({
  PiSdkAgentService: testHarnessAdapter('pi-sdk'),
}));
vi.mock('../../../daemon/infrastructure/local/harness/services/cursor-sdk/index.js', () => ({
  CursorSdkAgentService: testHarnessAdapter('cursor-sdk'),
}));
vi.mock('../../../daemon/infrastructure/local/harness/services/claude-sdk/index.js', () => ({
  ClaudeSdkAgentService: testHarnessAdapter('claude-sdk'),
}));
vi.mock('../../../daemon/infrastructure/local/harness/services/codex-sdk/index.js', () => ({
  CodexSdkAgentService: testHarnessAdapter('codex-sdk'),
}));
vi.mock('../../../daemon/infrastructure/local/harness/services/antigravity-sdk/index.js', () => ({
  AntigravitySdkAgentService: testHarnessAdapter('antigravity-sdk'),
}));

vi.mock(
  '../../../daemon/infrastructure/local/harness/services/claude-sdk/claude-sdk-package.js',
  () => ({
    resolvePathToClaudeCodeExecutable: vi.fn(async () => undefined),
    formatClaudeSdkLoadError: vi.fn(() => 'Claude SDK unavailable in test.'),
  })
);

vi.mock(
  '../../../daemon/infrastructure/outbox/workspace-state-outbox.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createWorkspaceStateOutboxRegistry: () => ({
      enqueue: async () => undefined,
      enqueueAndWait: async () => ({ applied: true }),
      flushNow: async () => undefined,
      stop: async () => undefined,
      stopAll: async () => undefined,
    }),
  })
);

vi.mock(
  '../../../daemon/infrastructure/outbox/agent-lifecycle-outbox.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createAgentLifecycleOutboxRegistry: () => ({
      enqueue: async () => undefined,
      stopAll: async () => undefined,
    }),
  })
);

vi.mock('../../../daemon/entry/handlers/process/output-store.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cleanOrphanTempFiles: vi.fn(async () => 0),
}));

vi.mock('../../../infrastructure/log-server/index.js', () => ({
  createLogServer: () => ({ db: {}, flush: vi.fn(), close: logClose }),
  resolveLogsDbPath: () => '/tmp/daemon-start-routing.sqlite',
}));
vi.mock('../../../daemon/infrastructure/persistence/index.js', () => ({
  createPersistenceStore: () => ({ close: persistenceClose }),
}));
vi.mock('../../../daemon/infrastructure/repository/log-repository.js', () => ({
  createLogRepository: () => ({}),
}));
vi.mock('../../../daemon/local-web/server/create-local-web-server.js', () => ({
  startLocalWebServer: localWebStart,
}));
vi.mock('../../../daemon/local-web/server/local-web-token.js', () => ({
  rotateLocalWebToken: vi.fn(async () => 'local-web-test-token'),
}));
vi.mock('dockerode', () => ({
  default: class TestDockerAdapter {
    version = async () => ({ Version: 'test' });
  },
}));
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class TestContainerBackendAdapter {
    async mutation(endpoint: unknown, args: Record<string, unknown>): Promise<void> {
      const endpointName = getFunctionName(endpoint as never);
      containerCalls.push({ endpoint: endpointName, args });
      if (endpointName === getFunctionName(api.machines.markDaemonOnline)) {
        process.emit('SIGTERM');
      }
    }
  },
}));

describe('daemonStart routing', () => {
  let tempDir: string;
  const userDirEnv = ['HO', 'ME'].join('');
  const originalEnvironment = new Map<string, string | undefined>();
  let previousSignalListeners: Map<NodeJS.Signals, Function[]>;
  const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
  const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'daemon-start-routing-'));
    previousSignalListeners = new Map(
      (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((signal) => [
        signal,
        process.listeners(signal),
      ])
    );
    vi.clearAllMocks();
    backendCalls.length = 0;
    containerCalls.length = 0;
    localWebStop.mockResolvedValue(undefined);
    localWebStart.mockResolvedValue({ port: 18765, stop: localWebStop });
    setEnvironment(userDirEnv, tempDir);
    setEnvironment('CHATROOM_LOCAL_WEB_PORT', '18765');
    setEnvironment(CONTAINER_ENV.credentialFile, undefined);
    setEnvironment(CONTAINER_ENV.convexUrl, undefined);
    setEnvironment('CHATROOM_MACHINE_ID', undefined);
  });

  afterEach(async () => {
    for (const [signal, listeners] of previousSignalListeners) {
      process.removeAllListeners(signal);
      for (const listener of listeners) process.on(signal, listener as NodeJS.SignalsListener);
    }
    for (const [key, value] of originalEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    originalEnvironment.clear();
    await rm(tempDir, { recursive: true, force: true });
    consoleLog.mockClear();
    consoleWarn.mockClear();
  });

  function setEnvironment(key: string, value: string | undefined): void {
    if (!originalEnvironment.has(key)) originalEnvironment.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  it('starts and stops the real host daemon through host adapters', async () => {
    const fleetStart = vi.fn(async () => {
      setTimeout(() => process.emit('SIGTERM'), 0);
      return {
        status: 'started',
        pid: 42,
        convexUrl: 'https://daemon-start.test.convex.cloud',
        channel: 'test-channel',
        stateDir: tempDir,
        log: join(tempDir, 'fleet.log'),
      } satisfies FleetStartResult;
    });
    const fleetStop = vi.fn(
      async () => ({ wasRunning: true, stopped: 0 }) satisfies StopFleetResult
    );

    await daemonStart({
      fleetOwnership: { homeDir: tempDir, intervalMs: 60_000, start: fleetStart, stop: fleetStop },
    });

    expect(localWebStart).toHaveBeenCalledOnce();
    expect(localWebStop).toHaveBeenCalledOnce();
    expect(fleetStart).toHaveBeenCalledOnce();
    expect(fleetStop).toHaveBeenCalledOnce();
    expect(
      backendCalls.some(({ endpoint }) => endpoint === getFunctionName(api.machines.register))
    ).toBe(true);
    expect(containerCalls).toEqual([]);
    expect(persistenceClose).toHaveBeenCalledOnce();
    expect(logClose).toHaveBeenCalledOnce();
  });

  it('registers and stops the real container daemon through the Convex adapter', async () => {
    const credentialFile = join(tempDir, 'machine-credential');
    await writeFile(credentialFile, 'container-session-token');
    setEnvironment(CONTAINER_ENV.credentialFile, credentialFile);
    setEnvironment(CONTAINER_ENV.convexUrl, 'http://127.0.0.1:3210');
    setEnvironment('CHATROOM_MACHINE_ID', 'machine-container');

    await daemonStart();

    expect(containerCalls.map(({ endpoint }) => endpoint)).toEqual([
      getFunctionName(api.machines.register),
      getFunctionName(api.machines.markDaemonOnline),
      getFunctionName(api.machines.refreshCapabilities),
      getFunctionName(api.machines.markDaemonOffline),
    ]);
    expect(containerCalls[0]?.args).toMatchObject({
      machineId: 'machine-container',
      sessionId: 'container-session-token',
    });
    expect(localWebStart).not.toHaveBeenCalled();
    expect(backendCalls).toEqual([]);
  });
});
