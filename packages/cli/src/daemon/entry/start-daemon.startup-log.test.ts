/**
 * Daemon startup progress end-to-end test.
 *
 * Runs the real composition root (`startDaemon`), initialization (`initDaemon`)
 * and runtime (`createDaemonRuntime`) against fake external ports, and captures
 * startup entries at the recording log sink.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startDaemon } from './start-daemon.js';
import { type DaemonStartupPhase } from './startup-progress.js';
import { api } from '../../api.js';
import type { FleetStartResult } from '../../commands/ephemeral/daemon-start.js';
import type * as AuthStorageModule from '../../infrastructure/auth/storage.js';
import type * as ConvexClientModule from '../../infrastructure/convex/client.js';
import type * as MachineModule from '../../infrastructure/machine/index.js';
import type * as AIGatewayModule from '../ai-gateway/index.js';
import type { CommandInboundEvent } from '../domain/entities/claimed-machine-command.js';
import type * as RefreshCapabilitiesModule from '../domain/usecase/refresh-machine-capabilities.js';
import { createInboundHandlerSlot, type InboundHandlerSlot } from '../inbound/handler-slot.js';
import type * as HarnessRegistryModule from '../infrastructure/local/harness/registry.js';
import type * as ClaudeSdkPackageModule from '../infrastructure/local/harness/services/claude-sdk/claude-sdk-package.js';
import type * as HarnessServicesModule from '../infrastructure/local/harness/services/index.js';
import type * as OutputStoreModule from '../infrastructure/local/process/output-store.js';
import type * as LogServerModule from '../infrastructure/repository/log/index.js';

const DAEMON_STARTUP_LOG_SOURCE = 'daemon.startup';

/** Signals the daemon runtime listens for; the runtime never removes these. */
const DAEMON_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Result the mocked workspace host start port reports for an adopted child. */
const FLEET_STARTED: FleetStartResult = {
  status: 'started',
  pid: 123,
  convexUrl: 'https://chatroom-cloud.duskfare.com',
  stateDir: '/tmp/fleet',
  log: '/tmp/fleet.log',
};

interface RecordedEntry {
  timestamp: number;
  level: string;
  source: string;
  message: string;
  metadata?: Record<string, unknown> | undefined;
}

const fixture = vi.hoisted(() => ({
  machineId: 'machine-startup-log',
  /** Per-test directory that holds the durable daemon state for this machine. */
  daemonStateDir: '',
  machineConfig: {
    machineId: 'machine-startup-log',
    hostname: 'test-host',
    os: 'darwin',
    registeredAt: '2026-01-01T00:00:00Z',
    lastSyncedAt: '2026-01-01T00:00:00Z',
    availableHarnesses: [] as string[],
    harnessVersions: {},
  },
}));

const mocks = vi.hoisted(() => ({
  entries: [] as RecordedEntry[],
  httpQuery: vi.fn(),
  httpMutation: vi.fn(),
  wsOnUpdate: vi.fn(),
  wsMutation: vi.fn(),
  wsQuery: vi.fn(),
  fleetStart: vi.fn(),
  fleetStop: vi.fn(),
  startLocalWebServer: vi.fn(),
  aiGatewayStart: vi.fn(),
  aiGatewayStop: vi.fn(),
  logServerFlush: vi.fn(),
  logServerClose: vi.fn(),
  /** Called as the last step of a runtime shutdown, before it resolves the run. */
  releaseLock: vi.fn(),
  /** Run-scoped stop marker writer (supervisor state file port). */
  writeStopRequest: vi.fn(),
  clearSupervisorState: vi.fn(),
  /** Endpoints whose subscription was unsubscribed. */
  unsubscribed: [] as unknown[],
}));

vi.mock('../infrastructure/repository/log/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LogServerModule>();
  return {
    ...actual,
    createLogServer: vi.fn(() => ({
      write: (entry: RecordedEntry) => {
        mocks.entries.push(entry);
      },
      flush: mocks.logServerFlush,
      close: mocks.logServerClose,
      repository: {},
    })),
    resolveLogsDbPath: vi.fn(() => '/tmp/chatroom-startup-log-test.sqlite'),
  };
});

vi.mock('../infrastructure/repository/persistence/index.js', () => ({
  createPersistenceStore: vi.fn(() => ({ close: vi.fn() })),
}));

vi.mock('../ai-gateway/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AIGatewayModule>();
  return {
    ...actual,
    createAIGateway: vi.fn(() => ({
      start: mocks.aiGatewayStart,
      stop: mocks.aiGatewayStop,
      refreshModelCatalog: vi.fn(async () => undefined),
      getRouting: vi.fn(() => ({ baseUrl: 'http://127.0.0.1:49999', token: 'gateway-token' })),
      getPiModelsPath: vi.fn(() => '/tmp/ai-gateway/pi-models.json'),
      getOpencodeModels: vi.fn(() => []),
    })),
    setActiveAIGatewayRouting: vi.fn(),
  };
});

vi.mock('../local-web/server/create-local-web-server.js', () => ({
  startLocalWebServer: mocks.startLocalWebServer,
}));

vi.mock('../local-web/client/lib/socket.js', () => ({
  ingestChatroomEvent: vi.fn(async () => undefined),
}));

vi.mock('../ephemeral/application/legacy-credentials-cleanup.js', () => ({
  cleanupLegacyEphemeralCredentials: vi.fn(async () => ({
    removedFiles: [],
    removedDirectories: [],
    warnings: [],
  })),
}));

vi.mock('../domain/usecase/refresh-machine-capabilities.js', async (importOriginal) => {
  const actual = await importOriginal<typeof RefreshCapabilitiesModule>();
  return {
    ...actual,
    startBackgroundMachineCapabilitiesDiscovery: vi.fn(),
  };
});

vi.mock(
  '../infrastructure/local/harness/services/claude-sdk/claude-sdk-package.js',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ClaudeSdkPackageModule>();
    return {
      ...actual,
      resolvePathToClaudeCodeExecutable: vi.fn(async () => '/tmp/claude'),
    };
  }
);

vi.mock('../infrastructure/local/harness/registry.js', async (importOriginal) => {
  const actual = await importOriginal<typeof HarnessRegistryModule>();
  return { ...actual, initHarnessRegistry: vi.fn() };
});

vi.mock('../infrastructure/local/harness/services/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof HarnessServicesModule>();
  return { ...actual, getAllHarnesses: vi.fn(() => []) };
});

vi.mock('../../commands/machine/pid.js', () => ({
  acquireLockWithRetry: vi.fn(async () => true),
  releaseLock: mocks.releaseLock,
  isDaemonRunning: vi.fn(() => ({ running: false, pid: null })),
}));

vi.mock('../../infrastructure/machine/daemon-supervisor-state.js', () => ({
  clearSupervisorState: mocks.clearSupervisorState,
  writeStopRequest: mocks.writeStopRequest,
}));

vi.mock('../../infrastructure/auth/storage.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthStorageModule>();
  return {
    ...actual,
    getSessionId: vi.fn(async () => 'session-123'),
    getOtherSessionUrls: vi.fn(async () => []),
  };
});

vi.mock('../../infrastructure/convex/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexClientModule>();
  return {
    ...actual,
    getConvexUrl: vi.fn(() => 'https://chatroom-cloud.duskfare.com'),
    getConvexClient: vi.fn(async () => ({
      query: mocks.httpQuery,
      mutation: mocks.httpMutation,
    })),
    getConvexWsClient: vi.fn(async () => ({
      onUpdate: mocks.wsOnUpdate,
      mutation: mocks.wsMutation,
      query: mocks.wsQuery,
    })),
  };
});

vi.mock('../../infrastructure/machine/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof MachineModule>();
  const { machineConfig } = fixture;
  return {
    ...actual,
    ensureMachineRegistered: vi.fn(async () => ({
      machineId: machineConfig.machineId,
      hostname: machineConfig.hostname,
      os: machineConfig.os,
      availableHarnesses: machineConfig.availableHarnesses,
      harnessVersions: machineConfig.harnessVersions,
    })),
    loadMachineConfig: vi.fn(async () => machineConfig),
    clearAgentPid: vi.fn(),
    clearChatroomAgentPids: vi.fn(),
    persistAgentPid: vi.fn(),
    listAgentEntries: vi.fn(async () => []),
    persistEventCursor: vi.fn(),
    loadEventCursor: vi.fn(async () => null),
    rotateMachineIdentity: vi.fn(),
  };
});

vi.mock('./agent-lifecycle-outbox-runtime.js', () => ({
  createAgentLifecycleOutboxForSession: vi.fn(() => ({
    enqueue: vi.fn(async () => ({ success: true })),
    stopAll: vi.fn(async () => undefined),
  })),
  enqueueAgentLifecycleFact: vi.fn(),
}));

vi.mock('../services/service-interfaces.js', async (importOriginal) => {
  const { Effect } = await import('effect');
  return {
    ...(await importOriginal<object>()),
    reapOrphanedProcessGroupsEffect: Effect.succeed({ reaped: 0, checked: 0 }),
    forceKillAllTrackedProcessGroupsEffect: Effect.void,
    clearTrackedPidsEffect: Effect.void,
    reapOrphanedProcessGroups: vi.fn(async () => ({ reaped: 0, checked: 0 })),
    forceKillAllTrackedProcessGroups: vi.fn(),
    clearTrackedPids: vi.fn(),
    getChildPidsFilePath: vi.fn(() => '/tmp/child-pids.json'),
    trackChildPid: vi.fn(),
    untrackChildPid: vi.fn(),
  };
});

vi.mock('../infrastructure/local/process/output-store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof OutputStoreModule>();
  return { ...actual, cleanOrphanTempFiles: vi.fn(async () => 0) };
});

vi.mock('../infrastructure/outbox/workspace-state-outbox.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createWorkspaceStateOutboxRegistry: () => ({
    enqueue: async () => undefined,
    enqueueAndWait: async () => ({ applied: true }),
    flushNow: async () => undefined,
    stop: async () => undefined,
    stopAll: async () => undefined,
  }),
}));

vi.mock('./task-handoff-repository-path.js', async () => {
  const { join } = await import('node:path');
  return {
    resolveTaskHandoffRepositoryPath: (machineId: string) =>
      join(fixture.daemonStateDir, `${machineId}-task-handoffs.sqlite`),
  };
});

vi.mock('./task-state-repository-path.js', async () => {
  const { join } = await import('node:path');
  return {
    resolveTaskStateRepositoryPath: (machineId: string) =>
      join(fixture.daemonStateDir, `${machineId}-task-state.sqlite`),
  };
});

// Each case starts with no durable state for its machine, and the real home
// directory holds no daemon state from this file.
vi.mock('../infrastructure/repository/inbox-state/inbox-db-path.js', async () => {
  const { join } = await import('node:path');
  return {
    resolveInboxDbPath: (machineId: string) =>
      join(fixture.daemonStateDir, machineId, 'inboxes.sqlite'),
  };
});

vi.mock('../infrastructure/outbox/outbox-db-path.js', async () => {
  const { join } = await import('node:path');
  return {
    resolveOutboxDbPath: (machineId: string, kind: string) =>
      join(fixture.daemonStateDir, machineId, `outbox-${kind}.sqlite`),
  };
});

vi.mock('../domain/usecase/repository-ledger-service.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createRepositoryLedgerService: () => ({
    refresh: vi.fn(async () => ({ kind: 'noop' })),
  }),
}));

vi.mock('../../events/lifecycle/on-daemon-shutdown.js', async () => {
  const { Effect } = await import('effect');
  return { onDaemonShutdownEffect: () => Effect.void };
});

function endpointIs(fn: unknown, reference: unknown): boolean {
  return getFunctionName(fn as never) === getFunctionName(reference as never);
}

function defaultHttpQuery(fn: unknown): unknown {
  if (endpointIs(fn, api.cliAuth.validateSession)) {
    return { valid: true, userId: 'user-1', userName: 'Test User' };
  }
  if (endpointIs(fn, api.machines.getMachineModels)) return { availableModels: {} };
  if (endpointIs(fn, api.machineProjectRoots.list)) return { roots: [] };
  if (endpointIs(fn, api.daemon.machineActionStream.getHead)) {
    return { streamId: null, seq: 0, acknowledgedSeq: 0 };
  }
  if (endpointIs(fn, api.daemon.machineActionStream.listAfterSeq)) {
    return { streamId: null, entries: [], hasMore: false };
  }
  return [];
}

function setupHttpBackend(): void {
  mocks.httpQuery.mockImplementation(async (fn: unknown) => defaultHttpQuery(fn));
  mocks.httpMutation.mockImplementation(async (fn: unknown) => {
    if (endpointIs(fn, api.commands.reapOrphansForDaemonRestart)) return { reapedCount: 0 };
    if (endpointIs(fn, api.daemon.machineActionStream.acknowledge)) {
      return { streamId: null, acknowledgedSeq: 0 };
    }
    return undefined;
  });
}

/**
 * Fails with a clear message when `promise` does not settle in time. A daemon
 * stop that never resolves must fail the test, not hit the suite timeout.
 */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`did not settle within ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Ports for the workspace host process: the only external dependency here. */
const fleetPorts = { start: mocks.fleetStart, stop: mocks.fleetStop };

describe('daemon startup progress log', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let claimReadiness: boolean[];
  let commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent>;
  /** Process listeners that existed before the test started. */
  let signalListenersBefore: Map<string, Function[]>;

  beforeEach(() => {
    vi.clearAllMocks();
    fixture.daemonStateDir = mkdtempSync(join(tmpdir(), 'chatroom-startup-log-'));
    mocks.entries.length = 0;
    mocks.unsubscribed.length = 0;
    claimReadiness = [];
    commandHandlerSlot = createInboundHandlerSlot<CommandInboundEvent>();
    // The runtime adds process-global signal handlers and never removes them.
    signalListenersBefore = new Map(
      DAEMON_SIGNALS.map((signal) => [signal, process.listeners(signal)])
    );

    setupHttpBackend();
    mocks.wsOnUpdate.mockImplementation((fn: unknown) => () => {
      mocks.unsubscribed.push(fn);
    });
    mocks.wsMutation.mockImplementation(async (fn: unknown) => {
      if (endpointIs(fn, api.daemon.machineCommandInbox.claimNextBatch)) {
        claimReadiness.push(commandHandlerSlot.readiness.isReady());
        return [];
      }
      return null;
    });
    mocks.wsQuery.mockResolvedValue(null);
    mocks.fleetStart.mockResolvedValue(FLEET_STARTED);
    mocks.fleetStop.mockResolvedValue({ wasRunning: true });
    mocks.aiGatewayStart.mockResolvedValue(undefined);
    mocks.aiGatewayStop.mockResolvedValue(undefined);
    mocks.startLocalWebServer.mockImplementation(async () => ({
      port: 18765,
      streamHub: {},
      stop: vi.fn(async () => undefined),
    }));
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const signal of DAEMON_SIGNALS) {
      for (const listener of process.listeners(signal)) {
        if (!signalListenersBefore.get(signal)?.includes(listener)) {
          process.removeListener(signal, listener as NodeJS.SignalsListener);
        }
      }
    }
    consoleLogSpy.mockRestore();
    vi.restoreAllMocks();
    if (fixture.daemonStateDir !== '') {
      rmSync(fixture.daemonStateDir, { recursive: true, force: true });
    }
  });

  it('records one entry per startup phase in order and becomes ready', async () => {
    const daemonPromise = startDaemon({
      ownerUserId: 'user-1',
      fleetOwnership: fleetPorts,
      commandHandlerSlot,
    });

    await vi.waitFor(
      () => {
        const phases = mocks.entries
          .filter((entry) => entry.source === DAEMON_STARTUP_LOG_SOURCE)
          .map((entry) => entry.metadata?.phase);
        expect(phases).toContain('command-ready');
      },
      { timeout: 5_000 }
    );

    const startupEntries = mocks.entries.filter(
      (entry) => entry.source === DAEMON_STARTUP_LOG_SOURCE
    );
    const phases = startupEntries.map((entry) => entry.metadata?.phase);
    expect(phases).toEqual([
      'lock-cleanup',
      'auth-machine',
      'ai-gateway',
      'local-web',
      'subscribers',
      'task-inbox',
      'workspace-service',
      'agent-config-start',
      'agent-config-end',
      'command-ready',
    ] satisfies DaemonStartupPhase[]);

    for (const entry of startupEntries) {
      expect(entry.metadata?.machineId).toBe(fixture.machineId);
      expect(entry.metadata).not.toHaveProperty('chatroomId');
      expect(entry.message.length).toBeGreaterThan(0);
    }
    for (let index = 1; index < startupEntries.length; index += 1) {
      expect(startupEntries[index]!.timestamp).toBeGreaterThan(
        startupEntries[index - 1]!.timestamp
      );
    }

    const finalEntry = startupEntries.at(-1)!;
    expect(finalEntry.message).toContain('command processing ready');
    expect(finalEntry.message).toMatch(/\d+ ms/);
    expect(finalEntry.metadata?.elapsedMs).toBeTypeOf('number');

    // Existing startup stdout lines remain.
    expect(consoleLogSpy.mock.calls.flat().join('\n')).toContain('🚀 Daemon started');

    // No machine command is claimed before command readiness; the first claim
    // runs after the handler is registered.
    expect(claimReadiness.length).toBeGreaterThanOrEqual(1);
    expect(claimReadiness.every((ready) => ready)).toBe(true);

    process.emit('SIGTERM', 'SIGTERM');
    await daemonPromise;
  });

  it('stops everything when a stop signal arrives before command readiness', async () => {
    let releaseGetHead!: () => void;
    const getHeadHeld = new Promise<unknown>((resolve) => {
      releaseGetHead = () => resolve({ streamId: null, seq: 0, acknowledgedSeq: 0 });
    });
    let enteredGetHead!: () => void;
    const getHeadEntered = new Promise<void>((resolve) => {
      enteredGetHead = resolve;
    });
    mocks.httpQuery.mockImplementation(async (fn: unknown) => {
      if (endpointIs(fn, api.daemon.machineActionStream.getHead)) {
        enteredGetHead();
        return getHeadHeld;
      }
      return defaultHttpQuery(fn);
    });
    const localWebStop = vi.fn(async () => undefined);
    mocks.startLocalWebServer.mockImplementationOnce(async () => ({
      port: 18765,
      streamHub: {},
      stop: localWebStop,
    }));

    const daemonPromise = startDaemon({
      ownerUserId: 'user-1',
      fleetOwnership: fleetPorts,
      commandHandlerSlot,
    });
    // The runtime's signal handlers exist by now: startup is inside the
    // agent-config bootstrap step, before command readiness.
    await getHeadEntered;

    process.emit('SIGTERM', 'SIGTERM');
    // Let the signal path finish shutdown while the effect is still awaiting.
    // `releaseLock` is shutdown's last step before it resolves the run.
    await vi.waitFor(() => expect(mocks.releaseLock).toHaveBeenCalled(), { timeout: 5_000 });
    releaseGetHead();

    await settlesWithin(daemonPromise, 2_000);

    expect(mocks.fleetStop).toHaveBeenCalledOnce();
    // subscribers.stopAll() ran: the machine command inbox watch was unsubscribed.
    expect(
      mocks.unsubscribed.some((fn) => endpointIs(fn, api.daemon.machineCommandInbox.watchNext))
    ).toBe(true);
    expect(localWebStop).toHaveBeenCalledOnce();
    expect(mocks.logServerClose).toHaveBeenCalledOnce();
    // The stop arrived inside the agent-config bootstrap step.
    const phases = mocks.entries
      .filter((entry) => entry.source === DAEMON_STARTUP_LOG_SOURCE)
      .map((entry) => entry.metadata?.phase);
    expect(phases).toContain('agent-config-start');
    // The stop won the race: command readiness never turned on.
    expect(phases).not.toContain('command-ready');
    expect(commandHandlerSlot.readiness.isReady()).toBe(false);
  });

  it('writes the run-scoped stop marker on a clean signal for a supervised worker', async () => {
    vi.stubEnv('CHATROOM_DAEMON_RUN_ID', 'run-123');
    try {
      const daemonPromise = startDaemon({
        ownerUserId: 'user-1',
        fleetOwnership: fleetPorts,
        commandHandlerSlot,
      });

      await vi.waitFor(
        () => {
          expect(mocks.entries.some((entry) => entry.metadata?.phase === 'command-ready')).toBe(
            true
          );
        },
        { timeout: 5_000 }
      );

      process.emit('SIGTERM', 'SIGTERM');
      await settlesWithin(daemonPromise, 2_000);

      expect(mocks.writeStopRequest).toHaveBeenCalledWith('run-123');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('bounds the fleet stop when the first workspace host start attempt never resolves', async () => {
    mocks.fleetStart.mockImplementation(() => new Promise<FleetStartResult>(() => undefined));
    const daemonPromise = startDaemon({
      ownerUserId: 'user-1',
      fleetOwnership: { ...fleetPorts, stopInFlightTimeoutMs: 20 },
      commandHandlerSlot,
    });

    await vi.waitFor(
      () => {
        expect(mocks.entries.some((entry) => entry.metadata?.phase === 'command-ready')).toBe(true);
      },
      { timeout: 5_000 }
    );

    process.emit('SIGTERM', 'SIGTERM');

    await settlesWithin(daemonPromise, 2_000);
    expect(mocks.fleetStop).toHaveBeenCalledOnce();
  });
});
