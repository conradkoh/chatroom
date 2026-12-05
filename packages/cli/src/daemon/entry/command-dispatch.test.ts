/**
 * Daemon Command Loop Effect Tests (Phase D5)
 *
 * Tests for the Effect twins of command-loop functions:
 *   refreshModelsEffect, dispatchCommandEventEffect, createDaemonRuntime.
 *
 * refreshModelsEffect and dispatchCommandEventEffect use granular services
 * (DaemonSessionService / DaemonAgentProcessManagerService).
 * createDaemonRuntime uses granular services.
 *
 * Because the Effect twins delegate to same-module functions via closure
 * (not module exports), tests verify behavior through observable side effects
 * rather than mock call-count assertions on the wrapped functions.
 */

import type * as ReliabilityConfig from '@workspace/backend/config/reliability.js';
import type { Layer } from 'effect';
import { Effect } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonSessionToLayers } from './daemon-layers.js';
import type {
  DaemonAgentProcessManagerCommandService,
  DaemonAgentProcessManagerService,
  DaemonMutableStateService,
  DaemonSessionService,
} from './daemon-services.js';
import type { DaemonSessionInit } from './daemon-types.js';
import { createFakeWorkspaceService, createMockDaemonSessionInit } from './testing/index.js';
import { createMockDaemonDeps } from './testing/mock-daemon-deps.js';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('../../api.js', () => ({
  api: {
    machines: {
      getCommandEvents: 'mock-getCommandEvents',
      markDaemonOnline: 'mock-markDaemonOnline',
      markDaemonOffline: 'mock-markDaemonOffline',
      register: 'mock-register',
      daemonHeartbeat: 'mock-daemonHeartbeat',
      refreshCapabilities: 'mock-refreshCapabilities',
      reportCapabilitiesRefreshResult: 'mock-reportCapabilitiesRefreshResult',
    },
    gitCloneRequests: {
      reportProgress: 'mock-gitCloneReportProgress',
      reportResult: 'mock-gitCloneReportResult',
    },
    workspaces: {
      upsertRecentCommits: 'mock-upsertRecentCommits',
      getPendingRequests: 'mock-getPendingRequests',
      resetProcessingRequests: 'mock-resetProcessingRequests',
    },
    workspaceFiles: {
      getPendingDirListingRequests: 'mock-getPendingDirListingRequests',
      getPendingFileSearchRequests: 'mock-getPendingFileSearchRequests',
      getPendingFileContentRequests: 'mock-getPendingFileContentRequests',
    },
    commands: {
      syncCommands: 'mock-syncCommands',
    },
    breakoutRooms: {
      writeBreakoutRuntimeReport: 'mock-writeBreakoutRuntimeReport',
    },
  },
}));

// The breakout runtime is the process-wide seam to Docker and the room registry. Its Docker port is
// substituted with a fake that has no binary, so a dispatched ensure can only report NotInstalled.
vi.mock('./breakout-runtime.js', async () => {
  const { createFakeDockerCli } =
    await import('../infrastructure/local/breakout/testing/fake-docker-cli.js');
  const docker = createFakeDockerCli({ binaryPath: null });
  const registry = {
    getRoomSpec: vi.fn(async () => ({
      chatroomId: 'room-1',
      parentChatroomId: 'parent-1',
      lifecycle: 'provisioning',
      generation: 1,
      containerName: 'chatroom-breakout-room-1',
      seed: { workingDir: '/parent/repo', workspaceId: 'ws-1' },
    })),
    ensureSession: vi.fn(),
    clearSession: vi.fn(async () => {}),
  };
  return {
    getDaemonDockerCli: () => docker,
    getBreakoutRuntimeRegistry: () => registry,
    reconcileManagedBreakoutContainers: vi.fn(async () => {}),
  };
});

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: () => 'http://test-convex-url',
  getConvexWsClient: vi.fn().mockResolvedValue({
    onUpdate: vi.fn().mockReturnValue(vi.fn()),
  }),
}));

vi.mock('@workspace/backend/config/reliability.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ReliabilityConfig>();
  return {
    ...actual,
    // Keep short in tests — production DAEMON_HEARTBEAT_INTERVAL_MS is 5 min.
    DAEMON_HEARTBEAT_INTERVAL_MS: 30_000,
    AGENT_REQUEST_DEADLINE_MS: 60_000,
    NATIVE_DELIVERY_RECONCILE_MS: 10_000,
    HARNESS_SESSION_READY_TIMEOUT_MS: 5_000,
  };
});

// The clone never settles, so a dispatch that awaited the job would hang the test. The clone is
// mocked here, not the job module: a module mock cannot intercept the job's own internal calls.
vi.mock('../../infrastructure/local-actions/git-clone.js', () => ({
  runGitClone: vi.fn(() => new Promise(() => {})),
}));

// The ledger runtime is the module boundary to the coalescing service. A never-settling
// refresh proves dispatch does not await it.
const mockRefresh = vi.hoisted(() => vi.fn());
const mockServeSnapshot = vi.hoisted(() => vi.fn());
const mockGetRepositoryLedgerService = vi.hoisted(() => vi.fn());
vi.mock('./repository-ledger-runtime.js', () => ({
  getRepositoryLedgerService: mockGetRepositoryLedgerService,
}));

// The machine backup runtime is the other module boundary; dispatch starts its jobs and returns.
const mockServeInventory = vi.hoisted(() => vi.fn());
const mockServeUpload = vi.hoisted(() => vi.fn());
const mockGetMachineBackupService = vi.hoisted(() => vi.fn());
vi.mock('./machine-backup-runtime.js', () => ({
  getMachineBackupService: mockGetMachineBackupService,
}));

vi.mock('../infrastructure/git/git-reader.js', () => ({
  isGitRepo: vi.fn().mockResolvedValue(false),
  getBranch: vi.fn().mockResolvedValue({ status: 'not_found' }),
  getRecentCommits: vi.fn().mockResolvedValue([]),
}));

// refreshModels internals — intercepted because the Effect twin calls the
// same-module function which uses these via static import bindings.
vi.mock('./init-daemon.js', () => ({
  discoverModels: vi.fn().mockResolvedValue({ opencode: ['opencode/model-a'] }),
}));

vi.mock('../../infrastructure/machine/index.js', () => ({
  ensureMachineRegistered: vi.fn().mockResolvedValue({
    machineId: 'test-machine-id',
    hostname: 'test-host',
    os: 'darwin',
    availableHarnesses: [],
    harnessVersions: {},
  }),
}));

vi.mock('./workspace-git/commit-detail-sync.js', async () => {
  const { Effect } = await import('effect');
  return {
    syncCommitDetails: vi.fn().mockResolvedValue(undefined),
    syncCommitDetailsEffect: () => Effect.void, // factory form — production calls syncCommitDetailsEffect()
  };
});

// startCommandLoop subscription starters — each calls wsClient.onUpdate and
// returns { stop: () => void }. Mocking prevents transitive import issues.
vi.mock('./workspace-git/git-subscription.js', async () => {
  const { Effect } = await import('effect');
  return {
    startGitRequestSubscriptionEffect: () => Effect.succeed({ stop: vi.fn() }),
  };
});

vi.mock('./files/file-content-subscription.js', async () => {
  const { Effect } = await import('effect');
  return {
    startFileContentSubscriptionEffect: () => Effect.succeed({ stop: vi.fn() }),
  };
});

vi.mock('./files/file-tree-subscription.js', async () => {
  const { Effect } = await import('effect');
  return {
    startFileTreeSubscriptionEffect: () => Effect.succeed({ stop: vi.fn() }),
  };
});

vi.mock('./handlers/process/log-observer-sync.js', () => ({
  startLogObserverSubscription: vi.fn().mockReturnValue({ stop: vi.fn() }),
}));

vi.mock('./handlers/process/command-run-subscription.js', () => ({
  startCommandRunSubscription: vi.fn().mockReturnValue({ stop: vi.fn() }),
}));

vi.mock('./handlers/ping.js', () => ({
  handlePing: vi.fn().mockReturnValue({ result: 'pong', failed: false }),
}));

vi.mock('./events/agent/on-request-start-agent.js', async () => {
  const { Effect } = await import('effect');
  return {
    onRequestStartAgent: vi.fn().mockResolvedValue(undefined),
    onRequestStartAgentEffect: vi.fn().mockReturnValue(Effect.void),
  };
});

vi.mock('./events/agent/on-request-stop-agent.js', async () => {
  const { Effect } = await import('effect');
  return {
    onRequestStopAgent: vi.fn().mockResolvedValue(undefined),
    onRequestStopAgentEffect: vi.fn().mockReturnValue(Effect.void),
  };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const nativeDelivery = {
  reconcileAfterAgentRestart: vi.fn(async () => []),
  prepareRoleRecovery: vi.fn(async () => {}),
  recoverStoppedRole: vi.fn(async () => ({ released: 0 })),
};

/** Combined DaemonSessionService + DaemonAgentProcessManagerService + DaemonMutableStateService layers — used by dispatchCommandEventEffect and createDaemonRuntime. */
function makeDispatchLayers(
  overrides?: Partial<DaemonSessionInit>
): Layer.Layer<
  | DaemonSessionService
  | DaemonAgentProcessManagerService
  | DaemonAgentProcessManagerCommandService
  | DaemonMutableStateService
> {
  const init = createMockDaemonSessionInit(overrides);
  return daemonSessionToLayers(init);
}

async function runDispatch<A>(
  effect: Effect.Effect<
    A,
    never,
    | DaemonSessionService
    | DaemonAgentProcessManagerService
    | DaemonAgentProcessManagerCommandService
    | DaemonMutableStateService
  >,
  overrides?: Partial<DaemonSessionInit>
) {
  return Effect.runPromise(effect.pipe(Effect.provide(makeDispatchLayers(overrides))));
}

/** DaemonSessionService layer — used by section A (refreshModelsEffect, E5+). */
function makeSessionLayer(
  overrides?: Partial<DaemonSessionInit>
): Layer.Layer<DaemonSessionService | DaemonMutableStateService> {
  const init = createMockDaemonSessionInit(overrides);
  return daemonSessionToLayers(init);
}

async function runWithSession<A>(
  effect: Effect.Effect<A, never, DaemonSessionService | DaemonMutableStateService>,
  overrides?: Partial<DaemonSessionInit>
) {
  return Effect.runPromise(effect.pipe(Effect.provide(makeSessionLayer(overrides))));
}

function withDeps(
  deps: ReturnType<typeof createMockDaemonDeps>,
  extra?: Partial<DaemonSessionInit>
): Partial<DaemonSessionInit> {
  return {
    backend: deps.backend,
    fs: deps.fs,
    machine: deps.machine,
    spawning: deps.spawning,
    agentProcessManager: deps.agentProcessManager,
    ...extra,
  };
}

/** Build a fresh DedupTracker with all maps empty. */
function createDedupTracker() {
  return {
    commandIds: new Map<string, number>(),
    pingIds: new Map<string, number>(),
    gitRefreshIds: new Map<string, number>(),
    capabilitiesRefreshIds: new Map<string, number>(),
    localActionIds: new Map<string, number>(),
    gitCloneIds: new Map<string, number>(),
    syncProjectRootsIds: new Map<string, number>(),
    reportRepositoryLedgerIds: new Map<string, number>(),
    reportMachineBackupsIds: new Map<string, number>(),
    uploadMachineBackupIds: new Map<string, number>(),
    breakoutEnsureIds: new Map<string, number>(),
    breakoutStopIds: new Map<string, number>(),
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// A. refreshModelsEffect (E5.2 — DaemonSessionService)
// ---------------------------------------------------------------------------

describe('refreshModelsEffect', () => {
  it('returns noop when session.config is null (session injected from DaemonSessionService)', async () => {
    const { refreshModelsEffect } = await import('./models-refresh.js');
    // Default mock context has config: null → refreshModelsEffect short-circuits immediately.
    // Verifies the Effect extracted session from DaemonSessionService and executed correctly.
    const result = await runWithSession(refreshModelsEffect);

    expect(result).toEqual({ kind: 'noop' });
  });

  it('returns pushed when session has a valid config and there is no prior model snapshot', async () => {
    const { refreshModelsEffect } = await import('./models-refresh.js');
    const deps = createMockDaemonDeps();
    // discoverModels mock returns { opencode: ['opencode/model-a'] }.
    // lastPushedModels: null → prev={}, next has models → hasChanges=true → pushed.
    const config = {
      machineId: 'test-machine-id',
      hostname: 'test-host',
      os: 'darwin',
      registeredAt: '2026-01-01T00:00:00Z',
      lastSyncedAt: '2026-01-01T00:00:00Z',
      availableHarnesses: [] as any[],
      harnessVersions: {},
    } as any;

    const result = await runWithSession(
      refreshModelsEffect,
      withDeps(deps, { config, lastPushedModels: null, lastPushedHarnessFingerprint: null })
    );

    expect(result.kind).toBe('pushed');
    expect(deps.backend.mutation).toHaveBeenCalledWith(
      'mock-refreshCapabilities',
      expect.objectContaining({ machineId: 'test-machine-id' })
    );
  });

  it('returns skipped_no_changes when discovered models match the prior snapshot', async () => {
    const { refreshModelsEffect } = await import('./models-refresh.js');
    const deps = createMockDaemonDeps();
    // discoverModels mock returns { opencode: ['opencode/model-a'] }.
    // lastPushedModels already has that exact set → diff is empty → skipped.
    const config = {
      machineId: 'test-machine-id',
      hostname: 'test-host',
      os: 'darwin',
      registeredAt: '2026-01-01T00:00:00Z',
      lastSyncedAt: '2026-01-01T00:00:00Z',
      availableHarnesses: [] as any[],
      harnessVersions: {},
    } as any;

    const result = await runWithSession(
      refreshModelsEffect,
      withDeps(deps, {
        config,
        lastPushedModels: { opencode: ['opencode/model-a'] },
        lastPushedHarnessFingerprint: null,
        logEvent: async () => undefined,
      })
    );

    expect(result).toEqual({ kind: 'skipped_no_changes' });
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B. dispatchCommandEventEffect
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect', () => {
  it('processes daemon.ping and logs daemon.pong via session.logEvent', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const logEvent = vi.fn().mockResolvedValue(undefined);
    const event = { _id: 'evt-d5-ping-1', type: 'daemon.ping' } as any;
    const tracker = createDedupTracker();

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(deps, { logEvent })
    );

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'daemon.pong',
        machineId: 'test-machine-id',
        pingEventId: 'evt-d5-ping-1',
      })
    );
  });

  it('passes machineId from DaemonSessionService to daemon.pong audit event', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const logEvent = vi.fn().mockResolvedValue(undefined);
    const event = { _id: 'evt-d5-ping-2', type: 'daemon.ping' } as any;
    const tracker = createDedupTracker();

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(deps, { machineId: 'machine-dispatch', logEvent })
    );

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: 'machine-dispatch' })
    );
  });

  it('acknowledges the retired daemon.pickFolder command without a backend mutation', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const event = {
      _id: 'evt-d5-pick-folder-retired',
      type: 'daemon.pickFolder',
      requestId: 'req-pick-folder-retired',
    } as any;

    await runDispatch(
      dispatchCommandEventEffect(event, createDedupTracker(), nativeDelivery),
      withDeps(deps)
    );

    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// E. daemon.gitRefresh (S5a — routed to WorkspaceService.refresh)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.gitRefresh', () => {
  it('asks the workspace service to refresh the requested working directory', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const workspaceService = createFakeWorkspaceService();
    const event = {
      _id: 'evt-git-refresh-1',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-refresh',
    } as any;
    const tracker = createDedupTracker();

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(deps, { workspaceService })
    );

    expect(workspaceService.refresh).toHaveBeenCalledTimes(1);
    expect(workspaceService.refresh).toHaveBeenCalledWith('/tmp/repo-refresh', 'command');
    expect(tracker.gitRefreshIds.has('evt-git-refresh-1')).toBe(true);
  });

  it('refreshes once when the same gitRefresh event is delivered twice', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const workspaceService = createFakeWorkspaceService();
    const event = {
      _id: 'evt-git-refresh-dup',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-dup',
    } as any;
    const tracker = createDedupTracker();
    const overrides = withDeps(deps, { workspaceService });

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(workspaceService.refresh).toHaveBeenCalledTimes(1);
  });

  it('logs a failed refresh, completes the command, and still dedups the event', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const workspaceService = createFakeWorkspaceService({
      refresh: vi.fn().mockRejectedValue(new Error('git exploded')),
    });
    const event = {
      _id: 'evt-git-refresh-fail',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-fail',
    } as any;
    const tracker = createDedupTracker();
    const overrides = withDeps(deps, { workspaceService });

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    expect(tracker.gitRefreshIds.has('evt-git-refresh-fail')).toBe(true);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Workspace refresh failed for /tmp/repo-fail: git exploded')
    );

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    expect(workspaceService.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('dispatchCommandEventEffect daemon.refreshCapabilities', () => {
  const REFRESH = 'mock-refreshCapabilities';
  const REPORT = 'mock-reportCapabilitiesRefreshResult';

  const sessionConfig = {
    machineId: 'test-machine-id',
    hostname: 'test-host',
    os: 'darwin',
    registeredAt: '2026-01-01T00:00:00Z',
    lastSyncedAt: '2026-01-01T00:00:00Z',
    availableHarnesses: [] as any[],
    harnessVersions: {},
  } as any;

  const refreshEvent = {
    _id: 'evt-refresh-1',
    type: 'daemon.refreshCapabilities',
    batchId: 'batch-1',
  } as any;

  /** Dispatch one refresh command through the real handler chain. */
  async function dispatchRefresh(mutation: (endpoint: any, args: any) => Promise<any>) {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    await runDispatch(
      dispatchCommandEventEffect(refreshEvent, createDedupTracker(), nativeDelivery),
      withDeps(createMockDaemonDeps({ backend: { mutation, query: vi.fn() } }), {
        config: sessionConfig,
        lastPushedModels: null,
        lastPushedHarnessFingerprint: null,
      })
    );
  }

  it('re-issues the report without modelCounts when an old backend rejects the field', async () => {
    const reportCalls: Record<string, any>[] = [];
    const mutation = vi.fn(async (ref: unknown, args: any) => {
      if (ref === REFRESH) return { modelCounts: { 'codex-sdk': 61 } };
      if (ref === REPORT) {
        reportCalls.push(args);
        if (args.modelCounts !== undefined) {
          // What Convex throws for an argument the deployed validator lacks.
          throw new Error(
            'Object contains extra field `modelCounts` that is not in the validator.'
          );
        }
        return { ok: true, duplicate: false };
      }
      return undefined;
    });

    await dispatchRefresh(mutation);

    expect(reportCalls).toHaveLength(2);
    expect(reportCalls[0]).toMatchObject({ modelCounts: { 'codex-sdk': 61 } });
    expect(reportCalls[1]).toMatchObject({ batchId: 'batch-1', status: 'completed' });
    expect(reportCalls[1]).not.toHaveProperty('modelCounts');
  });

  it('sends the counts once when the backend accepts them', async () => {
    const reportCalls: Record<string, any>[] = [];
    const mutation = vi.fn(async (ref: unknown, args: any) => {
      if (ref === REFRESH) return { modelCounts: { 'codex-sdk': 61 } };
      if (ref === REPORT) {
        reportCalls.push(args);
        return { ok: true, duplicate: false };
      }
      return undefined;
    });

    await dispatchRefresh(mutation);

    expect(reportCalls).toHaveLength(1);
    expect(reportCalls[0]).toMatchObject({
      batchId: 'batch-1',
      status: 'completed',
      modelCounts: { 'codex-sdk': 61 },
    });
  });
});

// ---------------------------------------------------------------------------
// F. daemon.gitClone (background job, never blocks the command chain)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.gitClone', () => {
  const REPO_URL = 'https://github.com/acme/my-repo.git';

  function gitCloneEvent(id: string, requestId: string, targetPath: string) {
    return {
      _id: id,
      type: 'daemon.gitClone',
      requestId,
      repoUrl: REPO_URL,
      targetPath,
    } as any;
  }

  it('resolves while the clone job is still pending, so the command chain is not blocked', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const { runGitClone } = await import('../../infrastructure/local-actions/git-clone.js');
    const deps = createMockDaemonDeps();
    const tracker = createDedupTracker();
    const event = gitCloneEvent('evt-gc-nonblocking', 'req-gc-nonblocking', '/tmp/gc-nonblocking');

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), withDeps(deps));

    expect(runGitClone).toHaveBeenCalledWith(
      expect.objectContaining({ repoUrl: REPO_URL, targetPath: '/tmp/gc-nonblocking' })
    );
    expect(tracker.gitCloneIds.has('evt-gc-nonblocking')).toBe(true);
  });

  it('starts one job when the same event id is dispatched twice', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const { runGitClone } = await import('../../infrastructure/local-actions/git-clone.js');
    const deps = createMockDaemonDeps();
    const tracker = createDedupTracker();
    const event = gitCloneEvent('evt-gc-dedupe', 'req-gc-dedupe', '/tmp/gc-dedupe');

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), withDeps(deps));
    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), withDeps(deps));

    expect(runGitClone).toHaveBeenCalledTimes(1);
  });

  it('fails a second request for the same target while the first is in flight', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const { runGitClone } = await import('../../infrastructure/local-actions/git-clone.js');
    const deps = createMockDaemonDeps();
    const tracker = createDedupTracker();
    const first = gitCloneEvent('evt-gc-first', 'req-gc-first', '/tmp/gc-inflight');
    const second = gitCloneEvent('evt-gc-second', 'req-gc-second', '/tmp/gc-inflight');

    await runDispatch(dispatchCommandEventEffect(first, tracker, nativeDelivery), withDeps(deps));
    await runDispatch(dispatchCommandEventEffect(second, tracker, nativeDelivery), withDeps(deps));

    expect(runGitClone).toHaveBeenCalledTimes(1);
    expect(deps.backend.mutation).toHaveBeenCalledWith(
      'mock-gitCloneReportResult',
      expect.objectContaining({
        requestId: 'req-gc-second',
        status: 'failed',
        errorCode: 'target_not_empty',
      })
    );
    expect(deps.backend.mutation).not.toHaveBeenCalledWith(
      'mock-gitCloneReportResult',
      expect.objectContaining({ requestId: 'req-gc-first' })
    );
  });

  it('does not fail a redelivered event for the request whose clone is already running', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const deps = createMockDaemonDeps();
    const tracker = createDedupTracker();
    const original = gitCloneEvent('evt-gc-orig', 'req-gc-redeliver', '/tmp/gc-redeliver');
    const redelivered = gitCloneEvent('evt-gc-redeliver', 'req-gc-redeliver', '/tmp/gc-redeliver');

    await runDispatch(
      dispatchCommandEventEffect(original, tracker, nativeDelivery),
      withDeps(deps)
    );
    await runDispatch(
      dispatchCommandEventEffect(redelivered, tracker, nativeDelivery),
      withDeps(deps)
    );

    expect(deps.backend.mutation).not.toHaveBeenCalledWith(
      'mock-gitCloneReportResult',
      expect.anything()
    );
  });
});

// ---------------------------------------------------------------------------
// G. daemon.syncProjectRoots (non-blocking coalesced ledger refresh)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.syncProjectRoots', () => {
  function syncProjectRootsEvent(id: string) {
    return { _id: id, type: 'daemon.syncProjectRoots' } as any;
  }

  beforeEach(() => {
    mockRefresh.mockReset();
    mockRefresh.mockResolvedValue(undefined);
    mockServeSnapshot.mockReset();
    mockServeSnapshot.mockReturnValue('started');
    mockGetRepositoryLedgerService.mockReset();
    mockGetRepositoryLedgerService.mockReturnValue({
      refresh: mockRefresh,
      serveSnapshot: mockServeSnapshot,
    });
  });

  it('starts the refresh without awaiting it', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = syncProjectRootsEvent('evt-spr-nonblocking');
    mockRefresh.mockReturnValue(new Promise(() => {}));

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(createMockDaemonDeps())
    );

    expect(mockRefresh).toHaveBeenCalledWith('roots-changed');
    expect(tracker.syncProjectRootsIds.has('evt-spr-nonblocking')).toBe(true);
  });

  it('refreshes once when the same event id is dispatched twice', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = syncProjectRootsEvent('evt-spr-dedupe');
    const overrides = withDeps(createMockDaemonDeps());

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it('logs a rejected refresh without rejecting the dispatch', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = syncProjectRootsEvent('evt-spr-reject');
    mockRefresh.mockRejectedValue(new Error('scan failed'));

    await expect(
      runDispatch(
        dispatchCommandEventEffect(event, tracker, nativeDelivery),
        withDeps(createMockDaemonDeps())
      )
    ).resolves.toBeUndefined();

    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('Repository ledger refresh failed: scan failed')
      )
    );
  });

  it('logs a synchronous service failure without rejecting the dispatch', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = syncProjectRootsEvent('evt-spr-throw');
    mockGetRepositoryLedgerService.mockImplementationOnce(() => {
      throw new Error('service init failed');
    });

    await expect(
      runDispatch(
        dispatchCommandEventEffect(event, tracker, nativeDelivery),
        withDeps(createMockDaemonDeps())
      )
    ).resolves.toBeUndefined();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Repository ledger refresh failed: service init failed')
    );
  });

  it('ignores unknown daemon command types', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = { _id: 'evt-unknown', type: 'daemon.somethingNew' } as any;

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(createMockDaemonDeps())
    );

    expect(mockRefresh).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// H. daemon.reportRepositoryLedger (background snapshot, never blocks)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.reportRepositoryLedger', () => {
  function reportLedgerEvent(id: string) {
    return {
      _id: id,
      type: 'daemon.reportRepositoryLedger',
      requestId: 'req-ledger-1',
      rescan: true,
    } as any;
  }

  beforeEach(() => {
    mockServeSnapshot.mockReset();
    mockServeSnapshot.mockReturnValue('started');
    mockGetRepositoryLedgerService.mockReset();
    mockGetRepositoryLedgerService.mockReturnValue({
      refresh: mockRefresh,
      serveSnapshot: mockServeSnapshot,
    });
  });

  it('starts the snapshot without awaiting it', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = reportLedgerEvent('evt-rl-nonblocking');

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(createMockDaemonDeps())
    );

    expect(mockServeSnapshot).toHaveBeenCalledWith({
      requestId: 'req-ledger-1',
      rescan: true,
    });
    expect(tracker.reportRepositoryLedgerIds.has('evt-rl-nonblocking')).toBe(true);
  });

  it('starts one snapshot when the same event id is dispatched twice', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = reportLedgerEvent('evt-rl-dedupe');
    const overrides = withDeps(createMockDaemonDeps());

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(mockServeSnapshot).toHaveBeenCalledTimes(1);
  });

  it('resolves when serveSnapshot reports a duplicate without starting another job', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = reportLedgerEvent('evt-rl-duplicate');
    mockServeSnapshot.mockReturnValue('duplicate');
    const overrides = withDeps(createMockDaemonDeps());

    await expect(
      runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides)
    ).resolves.toBeUndefined();

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(mockServeSnapshot).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// I. daemon.reportMachineBackups (background inventory, never blocks)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.reportMachineBackups', () => {
  const BACKUP_REQUEST_ID = 'req-backup-1';

  function reportMachineBackupsEvent(id: string) {
    return { _id: id, type: 'daemon.reportMachineBackups', requestId: BACKUP_REQUEST_ID } as any;
  }

  beforeEach(() => {
    mockServeInventory.mockReset();
    mockServeInventory.mockReturnValue('started');
    mockServeUpload.mockReset();
    mockServeUpload.mockReturnValue('started');
    mockGetMachineBackupService.mockReset();
    mockGetMachineBackupService.mockReturnValue({
      serveInventory: mockServeInventory,
      serveUpload: mockServeUpload,
    });
  });

  it('starts the inventory job without awaiting it', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = reportMachineBackupsEvent('evt-mb-inventory');

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(createMockDaemonDeps())
    );

    expect(mockServeInventory).toHaveBeenCalledWith({ requestId: BACKUP_REQUEST_ID });
    expect(tracker.reportMachineBackupsIds.has('evt-mb-inventory')).toBe(true);
  });

  it('starts one inventory when the same event id is dispatched twice', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = reportMachineBackupsEvent('evt-mb-inventory-dedupe');
    const overrides = withDeps(createMockDaemonDeps());

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(mockServeInventory).toHaveBeenCalledTimes(1);
  });

  it('logs a throwing service and resolves the dispatch', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = reportMachineBackupsEvent('evt-mb-inventory-throw');
    mockGetMachineBackupService.mockImplementationOnce(() => {
      throw new Error('service init failed');
    });

    await expect(
      runDispatch(
        dispatchCommandEventEffect(event, tracker, nativeDelivery),
        withDeps(createMockDaemonDeps())
      )
    ).resolves.toBeUndefined();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Machine backup command failed to start: service init failed')
    );
  });
});

// ---------------------------------------------------------------------------
// J. daemon.uploadMachineBackup (background upload, never blocks)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.uploadMachineBackup', () => {
  const BACKUP_REQUEST_ID = 'req-backup-1';
  const FILENAME = 'backup-20260101-000000.zip';

  function uploadMachineBackupEvent(id: string) {
    return {
      _id: id,
      type: 'daemon.uploadMachineBackup',
      requestId: BACKUP_REQUEST_ID,
      filename: FILENAME,
    } as any;
  }

  beforeEach(() => {
    mockServeUpload.mockReset();
    mockServeUpload.mockReturnValue('started');
    mockServeInventory.mockReset();
    mockServeInventory.mockReturnValue('started');
    mockGetMachineBackupService.mockReset();
    mockGetMachineBackupService.mockReturnValue({
      serveInventory: mockServeInventory,
      serveUpload: mockServeUpload,
    });
  });

  it('starts the upload job with the request id and filename', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = uploadMachineBackupEvent('evt-mb-upload');

    await runDispatch(
      dispatchCommandEventEffect(event, tracker, nativeDelivery),
      withDeps(createMockDaemonDeps())
    );

    expect(mockServeUpload).toHaveBeenCalledWith({
      requestId: BACKUP_REQUEST_ID,
      filename: FILENAME,
    });
    expect(tracker.uploadMachineBackupIds.has('evt-mb-upload')).toBe(true);
  });

  it('starts one upload when the same event id is dispatched twice', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = uploadMachineBackupEvent('evt-mb-upload-dedupe');
    const overrides = withDeps(createMockDaemonDeps());

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);
    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(mockServeUpload).toHaveBeenCalledTimes(1);
  });

  it('resolves when the service reports a duplicate without starting another job', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const event = uploadMachineBackupEvent('evt-mb-upload-duplicate');
    mockServeUpload.mockReturnValue('duplicate');
    const overrides = withDeps(createMockDaemonDeps());

    await expect(
      runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides)
    ).resolves.toBeUndefined();

    await runDispatch(dispatchCommandEventEffect(event, tracker, nativeDelivery), overrides);

    expect(mockServeUpload).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// K. daemon.breakoutEnsure / daemon.breakoutStop (dedup by event id)
// ---------------------------------------------------------------------------

describe('dispatchCommandEventEffect daemon.breakoutEnsure and daemon.breakoutStop', () => {
  const REPORT = 'mock-writeBreakoutRuntimeReport';

  function ensureEvent(id: string) {
    return {
      _id: id,
      type: 'daemon.breakoutEnsure',
      breakoutChatroomId: 'room-1',
      generation: 1,
    } as any;
  }

  function stopEvent(id: string) {
    return {
      _id: id,
      type: 'daemon.breakoutStop',
      breakoutChatroomId: 'room-1',
      generation: 1,
      reason: 'retire',
    } as any;
  }

  function reportsOf(mutation: ReturnType<typeof vi.fn>) {
    return mutation.mock.calls
      .filter(([fn]) => fn === REPORT)
      .map(([, args]) => (args as { report: unknown }).report);
  }

  it('reports a Docker refusal for a dispatched ensure, once when the event is redelivered', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const tracker = createDedupTracker();
    const deps = createMockDaemonDeps({
      backend: {
        mutation: vi.fn().mockResolvedValue({ ignored: false }),
        query: vi.fn().mockResolvedValue(null),
      },
    });
    const overrides = withDeps(deps);

    await runDispatch(
      dispatchCommandEventEffect(ensureEvent('evt-ensure'), tracker, nativeDelivery),
      overrides
    );
    await runDispatch(
      dispatchCommandEventEffect(ensureEvent('evt-ensure'), tracker, nativeDelivery),
      overrides
    );

    expect(reportsOf(deps.backend.mutation as ReturnType<typeof vi.fn>)).toEqual([
      expect.objectContaining({ kind: 'failed', code: 'BREAKOUT_DOCKER_NOT_READY' }),
    ]);
    expect(tracker.breakoutEnsureIds.has('evt-ensure')).toBe(true);
  });

  it('stops the room, clears its session, and reports stopped once when the stop is redelivered', async () => {
    const { dispatchCommandEventEffect } = await import('./command-dispatch.js');
    const runtime = await import('./breakout-runtime.js');
    const tracker = createDedupTracker();
    const deps = createMockDaemonDeps({
      backend: {
        mutation: vi.fn().mockResolvedValue({ ignored: false }),
        query: vi.fn().mockResolvedValue(null),
      },
    });
    const overrides = withDeps(deps);

    await runDispatch(
      dispatchCommandEventEffect(stopEvent('evt-stop'), tracker, nativeDelivery),
      overrides
    );
    await runDispatch(
      dispatchCommandEventEffect(stopEvent('evt-stop'), tracker, nativeDelivery),
      overrides
    );

    expect(reportsOf(deps.backend.mutation as ReturnType<typeof vi.fn>)).toEqual([
      { kind: 'stopped' },
    ]);
    const registry = runtime.getBreakoutRuntimeRegistry({} as never) as unknown as {
      clearSession: ReturnType<typeof vi.fn>;
    };
    expect(registry.clearSession).toHaveBeenCalledTimes(1);
    expect(tracker.breakoutStopIds.has('evt-stop')).toBe(true);
  });
});
