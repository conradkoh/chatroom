/**
 * Command-run dispatcher unit tests.
 *
 * Verifies createCommandRunDispatcher processes actionable-run snapshots and drains while
 * deduplicating runs already dispatched. Drives one tracked-process registry and one backend double.
 */

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import type { FunctionReturnType } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createCommandRunDispatcher,
  type CommandRunDeps,
  type CommandRunDispatcher,
} from './handle-command-run.js';
import { createObservedRunsState } from './observe-command-runs.js';
import type { api, Id } from '../../../api.js';
import { createCommandRunDeps } from '../../entry/bridge/command-run-bridge.js';
import { ProcessManager } from '../../infrastructure/local/process/manager.js';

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

vi.mock('../../../api.js', () => ({
  api: {
    commands: {
      updateRunStatus: 'mock-updateRunStatus',
      getRunStatus: 'mock-getRunStatus',
    },
    daemon: {
      commands: {
        listActionableCommandRuns: 'mock-listActionableCommandRuns',
      },
    },
  },
}));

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

vi.mock('@workspace/backend/src/output-encoding.js', () => ({
  encodeOutput: vi.fn((plain: string) => ({ compression: 'gzip', content: `gzip:${plain}` })),
}));

type ActionableCommandRuns = FunctionReturnType<
  typeof api.daemon.commands.listActionableCommandRuns
>;

/** Flushes the fired-and-forgotten dispatch work the dispatcher starts. */
const FLUSH = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

const rid = (id: string): Id<'chatroom_commandRunsV2'> => id as Id<'chatroom_commandRunsV2'>;

/** Fake child process: the spawner only reads the streams and listens for exit. */
function fakeChild(pid = 4242) {
  const emitter = new EventEmitter();
  return {
    pid,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    on: emitter.on.bind(emitter),
    emit: emitter.emit.bind(emitter),
  };
}

let processManager: ProcessManager;
let backendMock: { mutation: ReturnType<typeof vi.fn>; query: ReturnType<typeof vi.fn> };
let deps: CommandRunDeps;
let dispatcher: CommandRunDispatcher;

beforeEach(() => {
  vi.clearAllMocks();
  processManager = new ProcessManager();
  backendMock = {
    mutation: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue(undefined),
  };
  deps = createCommandRunDeps({
    session: {
      sessionId: 'test-session-id',
      machineId: 'test-machine-id',
      convexUrl: 'http://test-convex-url',
      backend: backendMock as never,
    },
    processManager,
    observedRuns: createObservedRunsState(),
  });
  dispatcher = createCommandRunDispatcher(deps);
  vi.mocked(spawn).mockImplementation((() => fakeChild()) as never);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  processManager.clear();
});

describe('processActionableRuns', () => {
  it('starts a run for a new pending run and reports it running', async () => {
    dispatcher.processActionableRuns({
      pendingRuns: [
        { _id: rid('run-1'), workingDir: '/tmp/ws', commandName: 'dev', script: 'echo hi' },
      ],
      stopRequestedRuns: [],
    });
    await FLUSH();

    expect(processManager.has('run-1')).toBe(true);
    expect(backendMock.mutation).toHaveBeenCalledWith(
      'mock-updateRunStatus',
      expect.objectContaining({ runId: 'run-1', status: 'running' })
    );
    expect(backendMock.mutation).not.toHaveBeenCalledWith(
      'mock-updateRunStatus',
      expect.objectContaining({ status: 'stopped' })
    );
  });

  it('stops a stop-requested running run', async () => {
    dispatcher.processActionableRuns({
      pendingRuns: [],
      stopRequestedRuns: [{ _id: rid('run-9') }],
    });
    await FLUSH();

    expect(processManager.hasPendingStop('run-9')).toBe(true);
    expect(backendMock.mutation).toHaveBeenCalledWith(
      'mock-updateRunStatus',
      expect.objectContaining({ runId: 'run-9', status: 'stopped' })
    );
  });

  it('deduplicates the same pending run on subsequent updates', async () => {
    const result: ActionableCommandRuns = {
      pendingRuns: [
        { _id: rid('run-1'), workingDir: '/tmp/ws', commandName: 'dev', script: 'echo hi' },
      ],
      stopRequestedRuns: [],
    };

    dispatcher.processActionableRuns(result);
    await FLUSH();
    dispatcher.processActionableRuns(result);
    await FLUSH();

    expect(
      backendMock.mutation.mock.calls.filter(
        (c) => (c[1] as { status?: string })?.status === 'running'
      )
    ).toHaveLength(1);

    dispatcher.processActionableRuns({
      pendingRuns: [
        { _id: rid('run-2'), workingDir: '/tmp/ws', commandName: 'build', script: 'echo build' },
      ],
      stopRequestedRuns: [],
    });
    await FLUSH();

    expect(
      backendMock.mutation.mock.calls.filter(
        (c) => (c[1] as { status?: string })?.status === 'running'
      )
    ).toHaveLength(2);
  });

  it('deduplicates pending runs and stop nudges independently', async () => {
    const result: ActionableCommandRuns = {
      pendingRuns: [
        { _id: rid('run-pending'), workingDir: '/tmp/ws', commandName: 'dev', script: 'echo hi' },
      ],
      stopRequestedRuns: [{ _id: rid('run-stopping') }],
    };

    dispatcher.processActionableRuns(result);
    dispatcher.processActionableRuns(result);
    await FLUSH();

    expect(
      backendMock.mutation.mock.calls.filter(
        (c) => (c[1] as { status?: string; runId?: string })?.status === 'running'
      )
    ).toHaveLength(1);
    expect(
      backendMock.mutation.mock.calls.filter(
        (c) => (c[1] as { status?: string; runId?: string })?.status === 'stopped'
      )
    ).toHaveLength(1);
  });
});

describe('drainActionableRuns', () => {
  it('queries backend and dispatches actionable runs', async () => {
    backendMock.query.mockResolvedValue({
      pendingRuns: [
        { _id: rid('run-1'), workingDir: '/tmp/ws', commandName: 'dev', script: 'echo hi' },
      ],
      stopRequestedRuns: [],
    });

    await dispatcher.drainActionableRuns();
    await FLUSH();

    expect(backendMock.query).toHaveBeenCalledWith('mock-listActionableCommandRuns', {
      sessionId: 'test-session-id',
      machineId: 'test-machine-id',
    });
    expect(processManager.has('run-1')).toBe(true);
  });
});
