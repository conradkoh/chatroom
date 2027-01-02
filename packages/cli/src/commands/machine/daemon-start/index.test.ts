import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStart } from './index.js';
import { api } from '../../../api.js';
import type { FleetStartResult } from '../../../commands/ephemeral/daemon-start.js';
import type { StopFleetResult } from '../../../commands/ephemeral/daemon-stop.js';

const { backendCalls, localWebStart, localWebStop, logClose, persistenceClose } = vi.hoisted(
  () => ({
    backendCalls: [] as { endpoint: string; args: Record<string, unknown> }[],
    localWebStart: vi.fn(),
    localWebStop: vi.fn(),
    logClose: vi.fn(),
    persistenceClose: vi.fn(),
  })
);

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

vi.mock('../../../infrastructure/machine/daemon-supervisor-state.js', () => ({
  clearSupervisorState: vi.fn(),
  writeStopRequest: vi.fn(),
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

vi.mock('../../../daemon/infrastructure/local/process/output-store.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cleanOrphanTempFiles: vi.fn(async () => 0),
}));

vi.mock('../../../daemon/infrastructure/repository/log/index.js', () => ({
  createLogServer: () => ({
    repository: {},
    write: vi.fn(),
    flush: vi.fn(),
    close: logClose,
  }),
  resolveLogsDbPath: () => '/tmp/daemon-start-routing.sqlite',
}));
vi.mock('../../../daemon/infrastructure/repository/persistence/index.js', () => ({
  createPersistenceStore: () => ({ close: persistenceClose }),
}));
vi.mock('../../../daemon/local-web/server/create-local-web-server.js', () => ({
  startLocalWebServer: localWebStart,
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
    localWebStop.mockResolvedValue(undefined);
    localWebStart.mockResolvedValue({ port: 18765, stop: localWebStop });
    setEnvironment(userDirEnv, tempDir);
    setEnvironment('CHATROOM_LOCAL_WEB_PORT', '18765');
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
        stateDir: tempDir,
        log: join(tempDir, 'fleet.log'),
      } satisfies FleetStartResult;
    });
    const fleetStop = vi.fn(async () => ({ wasRunning: true }) satisfies StopFleetResult);

    await daemonStart({
      ownerUserId: 'user-host',
      fleetOwnership: { homeDir: tempDir, intervalMs: 60_000, start: fleetStart, stop: fleetStop },
    });

    expect(localWebStart).toHaveBeenCalledOnce();
    expect(localWebStart.mock.calls[0]?.[1]).not.toHaveProperty('token');
    expect(localWebStop).toHaveBeenCalledOnce();
    expect(fleetStart).toHaveBeenCalledOnce();
    expect(fleetStop).toHaveBeenCalledOnce();
    expect(
      backendCalls.some(({ endpoint }) => endpoint === getFunctionName(api.machines.register))
    ).toBe(true);
    expect(persistenceClose).toHaveBeenCalledOnce();
    expect(logClose).toHaveBeenCalledOnce();
  });
});
