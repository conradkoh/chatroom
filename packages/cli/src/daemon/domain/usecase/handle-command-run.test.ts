/**
 * handle-command-run Unit Tests
 *
 * Tests the command-run use case and its process host:
 *   - replace-on-rerun: prior running process killed when same command re-dispatched
 *   - pending-stop race: runOnCommandStop registers + runOnCommandRun consumes
 *   - evictStalePendingStops: TTL-based eviction of stale pending-stop entries
 *   - 24h soft timeout: process killed after 24-hour soft timeout
 *
 * Note: reapOrphansForDaemonRestart is a Convex mutation and is OUT OF SCOPE for unit
 * tests here — there is no convex-test infrastructure for backend mutations in
 * this CLI package. It is tested via convex-test integration tests in the backend package.
 */

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import type { ConvexClient } from 'convex/browser';
import type { FunctionReturnType } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import {
  createCommandRunDispatcher,
  forceKillAllCommands,
  runOnCommandRun,
  runOnCommandStop,
  shutdownAllCommands,
  type CommandRunDeps,
} from './handle-command-run.js';
import { createObservedRunsState } from './observe-command-runs.js';
import type { api, Id } from '../../../api.js';
import { createCommandRunDeps } from '../../entry/bridge/command-run-bridge.js';
import { startCommandRunSubscriber } from '../../inbound/pending-rows/command-run.js';
import { ProcessManager } from '../../infrastructure/local/process/manager.js';
import {
  deriveTerminalStatus,
  SIGTERM_GRACE_PERIOD_MS,
  SOFT_TIMEOUT_MS,
} from '../../infrastructure/local/process/state.js';
import { clearTrackedPids } from '../../services/service-interfaces.js';

// ---------------------------------------------------------------------------
// Module mocks — must be declared before any imports that use them
// ---------------------------------------------------------------------------

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

// The orphan pid registry writes the real machine pids file; tests keep it untouched.
vi.mock('../../services/service-interfaces.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  trackChildPid: vi.fn(),
  untrackChildPid: vi.fn(),
  clearTrackedPids: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  access: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
}));

// Mock the convex api — mutation/query refs are just opaque tokens for the mock
vi.mock('../../../api.js', () => ({
  api: {
    commands: {
      updateRunStatus: 'mock-updateRunStatus',
      appendOutput: 'mock-appendOutput',
      updateRunTail: 'mock-updateRunTail',
      getRunStatus: 'mock-getRunStatus',
    },
    daemon: { commands: { listActionableCommandRuns: 'mock-listActionableCommandRuns' } },
  },
}));

// Mock the output-store module (needed by the process host)
vi.mock('../../infrastructure/local/process/output-store.js', () => ({
  createOutputStore: vi.fn(() => ({
    append: vi.fn().mockResolvedValue(undefined),
    getTail: vi.fn().mockReturnValue({ content: '', totalBytes: 0 }),
    getLastNLines: vi.fn().mockResolvedValue({ content: '', totalBytes: 0, lineCount: 0 }),
    getFullOutput: vi.fn().mockResolvedValue(''),
    destroy: vi.fn().mockResolvedValue(undefined),
  })),
  ensureTempDir: vi.fn().mockResolvedValue(undefined),
  cleanOrphanTempFiles: vi.fn().mockResolvedValue(undefined),
  TAIL_WINDOW_BYTES: 32 * 1024,
  MAX_TAIL_LINES_V2: 50,
}));

// Mock output-encoding (needed by the process host)
vi.mock('@workspace/backend/src/output-encoding.js', () => ({
  encodeOutput: vi.fn((plain: string) => ({
    compression: 'gzip',
    content: `gzip:${plain}`,
  })),
}));

// ---------------------------------------------------------------------------

// Test helpers
// ---------------------------------------------------------------------------

/** The one process registry for the current test; a fresh instance per test. */
let processManager: ProcessManager;
/** The backend double the command-run ports write to. */
let backendMock: { mutation: ReturnType<typeof vi.fn>; query: ReturnType<typeof vi.fn> };

/** Command-run deps over one tracked-process registry and one observed-run state. */
function createRunnerDeps(): CommandRunDeps {
  return createCommandRunDeps({
    session: {
      sessionId: 'test-session',
      machineId: 'test-machine',
      convexUrl: 'http://test-convex-url',
      backend: backendMock as never,
    },
    processManager,
    observedRuns: createObservedRunsState(),
  });
}

/**
 * Create a fake ChildProcess with pid, kill(), stdout, stderr, and event emitter
 * methods (on/emit). Returned object can be used as argument to vi.mocked(spawn).
 */
function createFakeChild(pid = 9999) {
  const exitEmitter = new EventEmitter();
  const child = {
    pid,
    kill: vi.fn(() => true),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    on: exitEmitter.on.bind(exitEmitter),
    once: exitEmitter.once.bind(exitEmitter),
    emit: exitEmitter.emit.bind(exitEmitter),
    _emitter: exitEmitter, // test access
  };
  return child;
}

/** Clears the 3s output flush interval so advancing 24h does not run thousands of callbacks. */
function stopOutputFlushTimer(runId: string): void {
  const tracked = processManager.get(runId);
  if (tracked) {
    clearInterval(tracked.flushTimer);
  }
}

/** Flush microtasks after an async fake-timer callback (e.g. soft-timeout handler). */
async function flushAsyncWork(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

let deps: CommandRunDeps;
// Captured in beforeEach so integration tests can selectively restore just this spy

let processKillSpy: { mockRestore: () => void };

beforeEach(() => {
  processManager = new ProcessManager();
  backendMock = {
    mutation: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue(undefined),
  };
  deps = createRunnerDeps();
  // Clear tracked-process state between tests
  processManager.clear();
  // Reset all mock call counts and implementations
  vi.clearAllMocks();
  // Default spawn implementation — returns a new fake child per call
  vi.mocked(spawn).mockImplementation((): any =>
    createFakeChild(Math.floor(Math.random() * 90000) + 10000)
  );
  // Mock process.kill so negative-PID group kills don't target real processes
  processKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Re-configure the backend mock (cleared above) to default resolve
  backendMock.mutation.mockResolvedValue(undefined);
  backendMock.query.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  // Ensure no leftover state leaks between tests
  processManager.clear();
});

// ---------------------------------------------------------------------------
// A2. forceKillAllCommands — synchronous force-exit path (second Ctrl+C)
// ---------------------------------------------------------------------------

describe('forceKillAllCommands', () => {
  it('is a no-op when no processes are running', () => {
    expect(() => forceKillAllCommands(deps.process)).not.toThrow();
    expect(process.kill).not.toHaveBeenCalled();
  });

  it('synchronously SIGKILLs every tracked process group without awaiting', async () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild(5151);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    await runOnCommandRun(deps, {
      runId: 'run-force' as any,
      commandName: 'test',
      script: 'sleep 60',
      workingDir: '/tmp',
    });
    expect(processManager.size).toBe(1);

    forceKillAllCommands(deps.process);

    // Immediate SIGKILL to the process group — no SIGTERM, no grace period.
    expect(process.kill).toHaveBeenCalledWith(-5151, 'SIGKILL');
  });
});

// ---------------------------------------------------------------------------
// B. Replace-on-rerun
// ---------------------------------------------------------------------------

describe('replace-on-rerun', () => {
  it('kills prior tracked process when same (machineId, workingDir, commandName) re-dispatched', async () => {
    vi.useFakeTimers();
    const firstChild = createFakeChild(1111);
    const secondChild = createFakeChild(2222);
    vi.mocked(spawn)
      .mockReturnValueOnce(firstChild as any)
      .mockReturnValueOnce(secondChild as any);

    // First run
    await runOnCommandRun(deps, {
      runId: 'run-first' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp/project',
    });
    expect(processManager.has('run-first')).toBe(true);
    expect(processManager.getByCommand('test-machine|/tmp/project|dev')?.runId).toBe('run-first');

    // Second run — should kill first
    const secondRunPromise = runOnCommandRun(deps, {
      runId: 'run-second' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp/project',
    });

    // Advance past SIGTERM grace period
    await vi.advanceTimersByTimeAsync(6_000);
    // Simulate first process exiting after kill
    firstChild._emitter.emit('exit', null, 'SIGTERM');
    await Promise.resolve();
    await secondRunPromise;

    expect(process.kill).toHaveBeenCalledWith(-1111, 'SIGTERM');
    expect(processManager.has('run-second')).toBe(true);
    expect(processManager.getByCommand('test-machine|/tmp/project|dev')?.runId).toBe('run-second');
  });

  it('does NOT kill prior run if commandName differs', async () => {
    vi.useFakeTimers();
    const devChild = createFakeChild(3333);
    const buildChild = createFakeChild(4444);
    vi.mocked(spawn)
      .mockReturnValueOnce(devChild as any)
      .mockReturnValueOnce(buildChild as any);

    await runOnCommandRun(deps, {
      runId: 'run-dev' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp/project',
    });

    await runOnCommandRun(deps, {
      runId: 'run-build' as any,
      commandName: 'build',
      script: 'pnpm build',
      workingDir: '/tmp/project',
    });

    // 'dev' process should NOT have been killed
    expect(process.kill).not.toHaveBeenCalledWith(-3333, expect.anything());
    expect(processManager.has('run-dev')).toBe(true);
    expect(processManager.has('run-build')).toBe(true);
  });

  it('spawn args include detached:true so the child leads its own process group', async () => {
    const fakeChild = createFakeChild(5555);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    await runOnCommandRun(deps, {
      runId: 'run-spawn-opts' as any,
      commandName: 'test',
      script: 'echo hi',
      workingDir: '/tmp',
    });

    expect(spawn).toHaveBeenCalledTimes(1);
    const spawnOpts = vi.mocked(spawn).mock.calls[0][2] as any;
    expect(spawnOpts.detached).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// C. Pending-stop race
// ---------------------------------------------------------------------------

describe('pending-stop race (stop-before-run)', () => {
  it('registers a pending stop when no process is found for the runId', async () => {
    await runOnCommandStop(deps, { runId: 'run-orphan' as any });
    expect(processManager.hasPendingStop('run-orphan')).toBe(true);
  });

  it('skips spawning when a pending stop exists for the runId', async () => {
    // Simulate stop arriving before run
    await runOnCommandStop(deps, { runId: 'run-race' as any });
    expect(processManager.hasPendingStop('run-race')).toBe(true);

    // Now the run event arrives — should be skipped
    await runOnCommandRun(deps, {
      runId: 'run-race' as any,
      commandName: 'should-not-spawn',
      script: 'echo hi',
      workingDir: '/tmp',
    });

    // spawn must NOT have been called
    expect(spawn).not.toHaveBeenCalled();
    // Pending stop entry consumed
    expect(processManager.hasPendingStop('run-race')).toBe(false);
    // Backend should have been called with 'stopped' (both from runOnCommandStop AND runOnCommandRun skip)
    const mutationCalls = vi.mocked(backendMock.mutation).mock.calls;
    const statusArgs = mutationCalls.map((c) => (c[1] as any)?.status);
    expect(statusArgs.filter((s) => s === 'stopped').length).toBeGreaterThanOrEqual(2);
  });

  it('proceeds with spawn when no pending stop exists for the runId', async () => {
    const fakeChild = createFakeChild(7777);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    await runOnCommandRun(deps, {
      runId: 'run-normal' as any,
      commandName: 'normal',
      script: 'sleep 1',
      workingDir: '/tmp',
    });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(processManager.has('run-normal')).toBe(true);
  });

  it('throws when backend mutation fails so dispatchCommandEvent can retry', async () => {
    vi.mocked(backendMock.mutation).mockRejectedValueOnce(new Error('Convex disconnect'));

    await expect(runOnCommandStop(deps, { runId: 'run-orphan-fail' as any })).rejects.toThrow(
      'Convex disconnect'
    );

    expect(processManager.hasPendingStop('run-orphan-fail')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// D. Pre-spawn DB status check (skip spawn when row already terminal)
// ---------------------------------------------------------------------------

describe('pre-spawn DB status check', () => {
  it('skips spawn when backend reports run is already stopped', async () => {
    // Mock getRunStatus to return 'stopped'
    vi.mocked(backendMock.query).mockResolvedValue({ status: 'stopped' });

    await runOnCommandRun(deps, {
      runId: 'run-already-stopped' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp',
    });

    // spawn must NOT have been called
    expect(spawn).not.toHaveBeenCalled();
    // No updateRunStatus write should occur
    expect(vi.mocked(backendMock.mutation)).not.toHaveBeenCalled();
    // Not registered in process manager
    expect(processManager.has('run-already-stopped')).toBe(false);
  });

  it('skips spawn when run is killed, completed, or failed', async () => {
    for (const status of ['killed', 'completed', 'failed']) {
      vi.mocked(backendMock.query).mockResolvedValue({ status });

      await runOnCommandRun(deps, {
        runId: `run-${status}` as any,
        commandName: 'test',
        script: 'echo hi',
        workingDir: '/tmp',
      });

      expect(spawn).not.toHaveBeenCalled();
      // Reset for next iteration
      vi.mocked(spawn).mockClear();
    }
  });

  it('proceeds with spawn when backend reports pending', async () => {
    vi.mocked(backendMock.query).mockResolvedValue({ status: 'pending' });
    const fakeChild = createFakeChild(6666);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    await runOnCommandRun(deps, {
      runId: 'run-pending-ok' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp',
    });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(processManager.has('run-pending-ok')).toBe(true);
  });

  it('proceeds with spawn when run is running (replace case)', async () => {
    vi.mocked(backendMock.query).mockResolvedValue({ status: 'running' });
    const fakeChild = createFakeChild(7777);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    await runOnCommandRun(deps, {
      runId: 'run-running-replace' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp',
    });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(processManager.has('run-running-replace')).toBe(true);
  });

  it('proceeds with spawn when backend query fails (recoverable error)', async () => {
    const fakeChild = createFakeChild(8888);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);
    // Backend query throws
    vi.mocked(backendMock.query).mockRejectedValueOnce(new Error('Convex disconnect'));

    await runOnCommandRun(deps, {
      runId: 'run-query-fail' as any,
      commandName: 'dev',
      script: 'pnpm dev',
      workingDir: '/tmp',
    });

    // Should still spawn (error is non-fatal)
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(processManager.has('run-query-fail')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// E. evictStalePendingStops
// ---------------------------------------------------------------------------

describe('evictStalePendingStops', () => {
  it('evicts entries older than 60 seconds', () => {
    vi.useFakeTimers();
    processManager.markPendingStop('old-run');
    vi.advanceTimersByTime(61_000);
    processManager.markPendingStop('fresh-run');

    processManager.evictStalePendingStops();

    expect(processManager.hasPendingStop('old-run')).toBe(false);
    expect(processManager.hasPendingStop('fresh-run')).toBe(true);
  });

  it('keeps entries younger than 60 seconds', () => {
    vi.useFakeTimers();
    processManager.markPendingStop('young-run');

    processManager.evictStalePendingStops();

    expect(processManager.hasPendingStop('young-run')).toBe(true);
  });

  it('is a no-op when pendingStops is empty', () => {
    expect(() => processManager.evictStalePendingStops()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// F. 24-hour soft timeout
// ---------------------------------------------------------------------------

describe('24-hour soft timeout', () => {
  it('calls updateRunStatus with killed + timeout-24h after 24h', async () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild(5555);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    const runId = 'run-timeout-24h';
    await runOnCommandRun(deps, {
      runId: runId as any,
      commandName: 'long-runner',
      script: 'sleep 9999',
      workingDir: '/tmp',
    });

    stopOutputFlushTimer(runId);
    await vi.advanceTimersByTimeAsync(SOFT_TIMEOUT_MS + 1_000);
    await flushAsyncWork();

    const mutationCalls = vi.mocked(backendMock.mutation).mock.calls;
    const killedCall = mutationCalls.find((c) => (c[1] as any)?.status === 'killed');
    expect(killedCall).toBeDefined();
    expect((killedCall?.[1] as any).terminationReason).toBe('timeout-24h');

    // SIGTERM sent to the entire process group (negative PID)
    expect(process.kill).toHaveBeenCalledWith(-5555, 'SIGTERM');
  });

  it('force-kills with SIGKILL 5s after SIGTERM if process has not exited', async () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild(4444);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    const runId = 'run-forcekill-24h';
    await runOnCommandRun(deps, {
      runId: runId as any,
      commandName: 'unkillable',
      script: 'sleep 9999',
      workingDir: '/tmp',
    });

    stopOutputFlushTimer(runId);
    await vi.advanceTimersByTimeAsync(SOFT_TIMEOUT_MS + 1_000);
    await flushAsyncWork();
    expect(process.kill).toHaveBeenCalledWith(-4444, 'SIGTERM');

    // Advance past the SIGTERM grace period (process still in processManager
    // because no 'exit' event was emitted by the fake child)
    await vi.advanceTimersByTimeAsync(SIGTERM_GRACE_PERIOD_MS + 1_000);

    expect(process.kill).toHaveBeenCalledWith(-4444, 'SIGKILL');
  });

  it('does NOT fire soft timeout after process exits normally', async () => {
    vi.useFakeTimers();
    const fakeChild = createFakeChild(3333);
    vi.mocked(spawn).mockReturnValueOnce(fakeChild as any);

    const runId = 'run-exits-early';
    await runOnCommandRun(deps, {
      runId: runId as any,
      commandName: 'short',
      script: 'echo done',
      workingDir: '/tmp',
    });

    // Simulate process exit (triggers the 'exit' handler which clears timers)
    (fakeChild as any)._emitter.emit('exit', 0, null);
    await flushAsyncWork();

    // Clear any mutation calls from the exit handler
    vi.mocked(backendMock.mutation).mockClear();

    stopOutputFlushTimer(runId);
    // Advance past soft timeout threshold — timer should have been cleared on exit
    await vi.advanceTimersByTimeAsync(SOFT_TIMEOUT_MS + 60 * 60 * 1000);

    // No 'killed' call should have happened
    const killedCalls = vi
      .mocked(backendMock.mutation)
      .mock.calls.filter((c) => (c[1] as any)?.status === 'killed');
    expect(killedCalls).toHaveLength(0);
    expect(process.kill).not.toHaveBeenCalledWith(-3333, expect.anything());
  });
});

// ---------------------------------------------------------------------------
// G. Real-process-tree regression test (integration)
//
// Routes a pending and later stop update through the subscriber, actionable-run
// drain, and real command effects. Verifies process-group termination end to end.
// ---------------------------------------------------------------------------

type ActionableCommandRuns = FunctionReturnType<
  typeof api.daemon.commands.listActionableCommandRuns
>;
type WatchCallback = (result: ActionableCommandRuns | null | undefined) => void;

describe('process-group kill (real process tree)', () => {
  it('stops the same run through subscriber updates and kills all descendants', async () => {
    if (process.platform === 'win32') return;

    processKillSpy.mockRestore();
    const actual = (await vi.importActual('node:child_process')) as {
      spawn: typeof spawn;
      execSync: (command: string) => Buffer;
    };
    const { spawn: realSpawn, execSync } = actual;
    vi.mocked(spawn).mockImplementation(realSpawn as typeof spawn);

    const runId = 'run-real-tree' as Id<'chatroom_commandRunsV2'>;
    const row = {
      _id: runId,
      workingDir: '/tmp',
      commandName: 'test',
      script: 'sleep 30 & sleep 30 & sleep 30 & wait',
    } as ActionableCommandRuns['pendingRuns'][number];
    let actionable: ActionableCommandRuns = { pendingRuns: [row], stopRequestedRuns: [] };
    let update!: WatchCallback;
    const unsubscribe = vi.fn();
    const wsClient = {
      onUpdate: vi.fn((_query, _args, callback: WatchCallback) => {
        update = callback;
        return unsubscribe;
      }),
    } as unknown as ConvexClient;
    const mutation = vi.fn(async (_reference: unknown, _args: { status?: string }) => undefined);
    const query = vi.fn(async (reference: unknown) =>
      reference === 'mock-listActionableCommandRuns' ? actionable : { status: 'pending' }
    );
    const commandRuns = createCommandRunDeps({
      session: {
        sessionId: 'test-session',
        machineId: 'test-machine',
        convexUrl: 'http://test-convex-url',
        backend: { query, mutation } as never,
      },
      processManager,
      observedRuns: createObservedRunsState(),
    });
    const dispatcher = createCommandRunDispatcher(commandRuns);
    const subscriber = startCommandRunSubscriber(
      { wsClient, sessionId: 'test-session', machineId: 'test-machine' },
      () => {
        void dispatcher.drainActionableRuns();
      }
    );

    let pid: number | undefined;
    let children: number[] = [];
    try {
      update(actionable);
      await vi.waitFor(() => {
        expect(processManager.get(String(runId))).toBeDefined();
        expect(mutation).toHaveBeenCalledWith(
          'mock-updateRunStatus',
          expect.objectContaining({ runId, status: 'running' })
        );
      });

      const tracked = processManager.get(String(runId));
      expect(tracked).toBeDefined();
      pid = tracked?.process.pid;
      if (pid === undefined) throw new Error('expected tracked process to have a pid');
      const leaderPid = pid;
      expect(() => process.kill(leaderPid, 0)).not.toThrow();

      const childrenOutput = execSync(`pgrep -P ${pid}`).toString().trim();
      children = childrenOutput.split('\n').map(Number).filter(Boolean);
      expect(children.length).toBeGreaterThanOrEqual(3);
      for (const childPid of children) expect(() => process.kill(childPid, 0)).not.toThrow();

      actionable = { pendingRuns: [], stopRequestedRuns: [] };
      update(actionable);
      actionable = { pendingRuns: [], stopRequestedRuns: [row] };
      update(actionable);

      await vi.waitFor(
        () => {
          expect(mutation).toHaveBeenCalledWith(
            'mock-updateRunStatus',
            expect.objectContaining({ runId, status: 'stopped' })
          );
        },
        { timeout: 15_000 }
      );
      await vi.waitFor(
        () => {
          expect(processManager.get(String(runId))).toBeUndefined();
        },
        { timeout: 15_000 }
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 300));

      for (const childPid of children) expect(() => process.kill(childPid, 0)).toThrow();
      expect(() => process.kill(leaderPid, 0)).toThrow();
      expect(processManager.has(String(runId))).toBe(false);
    } finally {
      await subscriber.stop();
      dispatcher.reset();
      const tracked = processManager.get(String(runId));
      if (tracked) {
        clearInterval(tracked.flushTimer);
        if (tracked.softTimeoutTimer) clearTimeout(tracked.softTimeoutTimer);
      }
      const cleanupPid = pid ?? tracked?.process.pid;
      if (cleanupPid !== undefined) {
        try {
          process.kill(-cleanupPid, 'SIGKILL');
        } catch {
          // Process group already exited.
        }
      }
      processManager.clear();
    }
  }, 40_000);
});

// ---------------------------------------------------------------------------
// H. deriveTerminalStatus — pure function
// ---------------------------------------------------------------------------

describe('deriveTerminalStatus', () => {
  // No intent — infer from exit code/signal

  it('no intent + code=0 → completed', () => {
    expect(deriveTerminalStatus(0, null, null)).toBe('completed');
  });

  it('no intent + code=1 (non-zero) + no signal → failed', () => {
    expect(deriveTerminalStatus(1, null, null)).toBe('failed');
  });

  it('no intent + SIGTERM signal → stopped (external termination)', () => {
    expect(deriveTerminalStatus(null, 'SIGTERM', null)).toBe('stopped');
  });

  it('no intent + SIGKILL signal → stopped', () => {
    expect(deriveTerminalStatus(null, 'SIGKILL', null)).toBe('stopped');
  });

  // Intent overrides signal

  it('intent=killed + SIGTERM → killed (replace/timeout overrides signal)', () => {
    expect(deriveTerminalStatus(null, 'SIGTERM', 'killed')).toBe('killed');
  });

  it('intent=killed + SIGKILL → killed (intent overrides SIGKILL)', () => {
    expect(deriveTerminalStatus(null, 'SIGKILL', 'killed')).toBe('killed');
  });

  it('intent=stopped + SIGTERM → stopped (user-stop intent matches, no ambiguity)', () => {
    expect(deriveTerminalStatus(null, 'SIGTERM', 'stopped')).toBe('stopped');
  });

  it('intent=stopped + non-zero exit code → stopped (intent overrides exit code)', () => {
    expect(deriveTerminalStatus(1, null, 'stopped')).toBe('stopped');
  });

  // Edge case: intent overrides even a clean exit (daemon killed process just as it exited 0)
  it('intent=killed + code=0 → killed (intent takes priority over clean exit)', () => {
    expect(deriveTerminalStatus(0, null, 'killed')).toBe('killed');
  });
});

// ---------------------------------------------------------------------------
// I. Session identity on the backend port
// ---------------------------------------------------------------------------

describe('command-run backend port identity', () => {
  /** Command-run deps for a session with the given identity, over the current test doubles. */
  function depsFor(identity: { sessionId?: string; machineId?: string }): CommandRunDeps {
    return createCommandRunDeps({
      session: {
        sessionId: identity.sessionId ?? 'test-session',
        machineId: identity.machineId ?? 'test-machine',
        convexUrl: 'http://test-convex-url',
        backend: backendMock as never,
      },
      processManager,
      observedRuns: createObservedRunsState(),
    });
  }

  it('marks pending stop and calls backend.mutation when no process is tracked', async () => {
    await runOnCommandStop(deps, { runId: 'd2-stop-test-1' });

    expect(processManager.hasPendingStop('d2-stop-test-1')).toBe(true);
    expect(backendMock.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ machineId: 'test-machine', status: 'stopped' })
    );
  });

  it('uses sessionId from the session when calling backend.mutation', async () => {
    await runOnCommandStop(depsFor({ sessionId: 'custom-session-id' }), {
      runId: 'd2-stop-test-2',
    });

    expect(backendMock.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sessionId: 'custom-session-id', status: 'stopped' })
    );
  });

  it('skips spawn and calls backend.mutation(stopped) when a pending stop exists', async () => {
    processManager.markPendingStop('d2-run-test-1');

    await runOnCommandRun(deps, {
      workingDir: '/tmp',
      commandName: 'test-cmd',
      script: 'echo hello',
      runId: 'd2-run-test-1',
    });

    expect(processManager.has('d2-run-test-1')).toBe(false);
    expect(backendMock.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'stopped' })
    );
  });

  it('uses machineId from the session when calling backend.mutation', async () => {
    processManager.markPendingStop('d2-run-test-2');

    await runOnCommandRun(depsFor({ machineId: 'machine-from-ctx' }), {
      workingDir: '/tmp',
      commandName: 'check-machine-id',
      script: 'echo hello',
      runId: 'd2-run-test-2',
    });

    expect(backendMock.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ machineId: 'machine-from-ctx' })
    );
  });
});

// ---------------------------------------------------------------------------
// J. shutdownAllCommands — SIGTERM, grace period, SIGKILL survivors
// ---------------------------------------------------------------------------

describe('shutdownAllCommands', () => {
  async function startTrackedRun(runId: string, commandName: string, pid: number): Promise<void> {
    vi.mocked(spawn).mockReturnValueOnce(createFakeChild(pid) as any);
    await runOnCommandRun(deps, {
      workingDir: '/tmp/project',
      commandName,
      script: 'sleep 60',
      runId,
    });
  }

  it('does nothing when no command is tracked', async () => {
    const sleep = vi.fn(async () => {});
    await shutdownAllCommands({ ...deps, sleep });

    expect(sleep).not.toHaveBeenCalled();
    expect(process.kill).not.toHaveBeenCalled();
    expect(backendMock.mutation).not.toHaveBeenCalled();
  });

  it('sends SIGTERM, reports every run killed, and SIGKILLs survivors after the grace', async () => {
    vi.useFakeTimers();
    await startTrackedRun('run-a', 'dev', 8101);
    await startTrackedRun('run-b', 'build', 8102);
    expect(processManager.size).toBe(2);
    vi.mocked(process.kill).mockClear();
    vi.mocked(backendMock.mutation).mockClear();
    vi.mocked(clearTrackedPids).mockClear();

    const sleptFor: number[] = [];
    await shutdownAllCommands({
      ...deps,
      sleep: async (ms: number) => {
        sleptFor.push(ms);
      },
    });

    expect(sleptFor[0]).toBe(3_000);
    expect(process.kill).toHaveBeenCalledWith(-8101, 'SIGTERM');
    expect(process.kill).toHaveBeenCalledWith(-8102, 'SIGTERM');
    expect(process.kill).toHaveBeenCalledWith(-8101, 'SIGKILL');
    expect(process.kill).toHaveBeenCalledWith(-8102, 'SIGKILL');
    for (const runId of ['run-a', 'run-b']) {
      expect(backendMock.mutation).toHaveBeenCalledWith(
        'mock-updateRunStatus',
        expect.objectContaining({
          runId,
          status: 'killed',
          terminationReason: 'daemon-shutdown',
        })
      );
    }
    expect(processManager.size).toBe(0);
    expect(clearTrackedPids).toHaveBeenCalledOnce();
  });

  it('does not SIGKILL a run that exits during the grace period', async () => {
    vi.useFakeTimers();
    await startTrackedRun('run-exit', 'dev', 8103);
    await startTrackedRun('run-stay', 'build', 8104);
    vi.mocked(process.kill).mockClear();

    await shutdownAllCommands({
      ...deps,
      sleep: async (ms: number) => {
        if (ms === 3_000) {
          // A run that exits removes itself from the registry, as its exit handler does.
          processManager.unregister('run-exit', 'test-machine|/tmp/project|dev');
        }
      },
    });

    expect(process.kill).toHaveBeenCalledWith(-8103, 'SIGTERM');
    expect(process.kill).toHaveBeenCalledWith(-8104, 'SIGTERM');
    expect(process.kill).not.toHaveBeenCalledWith(-8103, 'SIGKILL');
    expect(process.kill).toHaveBeenCalledWith(-8104, 'SIGKILL');
  });
});
