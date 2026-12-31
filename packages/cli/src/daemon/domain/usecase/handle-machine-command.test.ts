/**
 * Machine command dispatch tests.
 *
 * Ports are substituted: the command use cases run with fake ports and fake logging.
 * Dedup, non-blocking job starts, and the no-ack-on-throw contract are observed through
 * those ports.
 */
import { isAgentStartReason } from '@workspace/backend/src/domain/entities/agent.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LocalActionOutcome } from './execute-local-action.js';
import {
  createMachineCommandHandler,
  type MachineCommandHandlerDeps,
} from './handle-machine-command.js';
import type { AgentConfigState } from './reconcile-agent-config-inbox.js';
import type { GitCloneJobDeps } from './run-git-clone-job.js';
import type {
  ClaimedMachineCommand,
  CommandInboundEvent,
} from '../entities/claimed-machine-command.js';
import type { PromotionRequestOutcome } from '../entities/promotion-request-outcome.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NATIVE_DELIVERY = {
  stopRole: vi.fn(async () => ({ released: 0 })),
  reconcileAfterAgentRestart: vi.fn(async () => []),
};

type Handler = (event: CommandInboundEvent) => Promise<void>;

/** Builds one handler with fake ports; every port spy is returned for assertions. */
function createHandler(overrides: Partial<MachineCommandHandlerDeps> = {}) {
  const logEvent = vi.fn(async (_event: Record<string, unknown>) => undefined);
  const respond = vi.fn();
  const workspaceRefresh = vi.fn(async () => undefined);
  const localActionExecute = vi.fn(async (): Promise<LocalActionOutcome> => ({ success: true }));
  const reportCapabilitiesRefreshResult = vi.fn(
    async (_args: {
      batchId: string;
      status: string;
      errorMessage?: string | undefined;
      modelCounts?: Record<string, number> | undefined;
    }) => undefined
  );
  const capabilitiesRefresh = vi.fn(async () => ({
    kind: 'pushed' as const,
    modelCounts: { 'codex-sdk': 61 },
  }));
  const ledgerRefresh = vi.fn(async (_reason: string) => undefined);
  const ledgerServeSnapshot = vi.fn((_input: { requestId: string; rescan: boolean }) => 'started');
  const serveInventory = vi.fn((_input: { requestId: string }) => 'started');
  const serveUpload = vi.fn((_input: { requestId: string; filename: string }) => 'started');
  const getLedger = vi.fn(() => ({ refresh: ledgerRefresh }));
  const getLedgerSnapshot = vi.fn(() => ({ serveSnapshot: ledgerServeSnapshot }));
  const getMachineBackup = vi.fn(() => ({ serveInventory }));
  const getMachineBackupUpload = vi.fn(() => ({ serveUpload }));
  const drainCommandRuns = vi.fn(async () => undefined);
  const evictStalePendingStops = vi.fn();
  const completeTask = vi.fn(() => true);
  const reconcileTasksFromBackend = vi.fn(async () => undefined);
  const requestPromotion = vi.fn(async (): Promise<PromotionRequestOutcome> => ({
    requested: true,
    promoted: true,
    reason: 'success',
  }));
  const reassignTasksOnTeamSwitch = vi.fn(() => ['task-1']);
  const wakeStartAgent = vi.fn(async () => undefined);
  const wakeRegisterWorkspace = vi.fn(async () => undefined);
  const wakeConfigGet = vi.fn((_chatroomId: string, _role: string, workingDir?: string) => ({
    agentHarness: 'opencode-sdk',
    model: 'wake-model',
    workingDir: workingDir ?? '/repo/wake',
  }));
  const wakeConfigState = vi.fn((): AgentConfigState => 'ready');
  const wakeGetSlot = vi.fn(() => undefined);
  const startAgent = vi.fn(async () => undefined);
  const emitAgentStartFailed = vi.fn(async () => undefined);
  const runRestart = vi.fn(async () => undefined);
  const reportProgress = vi.fn(async () => undefined);
  const reportResult = vi.fn(async (_result: unknown) => undefined);
  const runClone = vi.fn(() => new Promise<never>(() => undefined));

  const deps: MachineCommandHandlerDeps = {
    dedupWindowMs: 60_000,
    getNativeDelivery: () => NATIVE_DELIVERY,
    drainCommandRuns,
    evictStalePendingStops,
    requestStartAgent: {
      agentProcessManager: { startAgent },
      session: {
        sessionId: 'test-session',
        machineId: 'test-machine-id',
        hostname: 'test-host',
        emitAgentStartFailed,
        registerWorkspace: vi.fn(async () => undefined),
      },
      slot: { getSlot: () => undefined },
      restart: vi.fn(async () => undefined),
      isValidStartReason: isAgentStartReason,
    },
    createRequestRestartAgentDeps: () => ({
      restartOrchestrator: { runRestart },
    }),
    ping: { machineId: 'test-machine-id', logEvent, respond },
    taskComplete: { completeTask, reconcileTasksFromBackend, log: () => undefined },
    taskPromote: { requestPromotion, log: () => undefined },
    teamSwitch: { reassignTasksOnTeamSwitch, log: () => undefined },
    agentWake: {
      config: { get: wakeConfigGet, state: wakeConfigState },
      slots: { getSlot: wakeGetSlot },
      start: {
        agentProcessManager: { startAgent: wakeStartAgent },
        session: {
          sessionId: 'test-session',
          machineId: 'test-machine-id',
          hostname: 'test-host',
          emitAgentStartFailed,
          registerWorkspace: wakeRegisterWorkspace,
        },
      },
      log: () => undefined,
    },
    workspace: { refresh: workspaceRefresh },
    localAction: { localAction: { execute: localActionExecute } },
    gitClone: {
      createJobDeps: (requestId): GitCloneJobDeps => ({
        reportProgress,
        reportResult: (result) => reportResult({ requestId, ...result }),
        runClone: runClone as unknown as GitCloneJobDeps['runClone'],
      }),
    },
    projectRoots: { ledger: getLedger },
    repositoryLedger: { ledger: getLedgerSnapshot },
    machineBackups: { service: getMachineBackup },
    uploadMachineBackup: { service: getMachineBackupUpload },
    capabilities: {
      capabilities: { refresh: capabilitiesRefresh },
      report: { reportCapabilitiesRefreshResult },
    },
    ...overrides,
  };

  const handler = createMachineCommandHandler(deps);
  return {
    deps,
    handler,
    spies: {
      logEvent,
      respond,
      workspaceRefresh,
      localActionExecute,
      reportCapabilitiesRefreshResult,
      capabilitiesRefresh,
      ledgerRefresh,
      ledgerServeSnapshot,
      serveInventory,
      serveUpload,
      getLedger,
      getLedgerSnapshot,
      getMachineBackup,
      getMachineBackupUpload,
      drainCommandRuns,
      evictStalePendingStops,
      completeTask,
      reconcileTasksFromBackend,
      requestPromotion,
      reassignTasksOnTeamSwitch,
      wakeStartAgent,
      wakeRegisterWorkspace,
      wakeConfigGet,
      wakeConfigState,
      wakeGetSlot,
      startAgent,
      emitAgentStartFailed,
      runRestart,
      reportProgress,
      reportResult,
      runClone,
    },
  };
}

/** Turns a test event (with `_id`) into the claimed command and inbound event the slot sends. */
function commandEvent(event: { _id: string } & Record<string, unknown>): CommandInboundEvent {
  const { _id, ...payload } = event;
  return {
    type: 'command.received',
    commandId: _id,
    claimedCommand: {
      commandId: _id,
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      ...payload,
    } as unknown as ClaimedMachineCommand,
  };
}

async function dispatch(handler: Handler, event: { _id: string } & Record<string, unknown>) {
  await handler(commandEvent(event));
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

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Dispatch basics
// ---------------------------------------------------------------------------

describe('createMachineCommandHandler', () => {
  it('completes the named task for a task_complete stream action once', async () => {
    const { handler, spies } = createHandler();
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-task-complete-1',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'task_complete' as const,
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      },
    };

    await handler(event);
    await handler(event);

    expect(spies.completeTask).toHaveBeenCalledTimes(1);
    expect(spies.completeTask).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
  });

  it('reconciles and retries a task_complete the local store could not complete once', async () => {
    const { handler, spies } = createHandler();
    spies.completeTask.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-task-complete-reconcile-1',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'task_complete' as const,
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      },
    };

    await handler(event);
    await handler(event);

    expect(spies.reconcileTasksFromBackend).toHaveBeenCalledTimes(1);
    expect(spies.completeTask).toHaveBeenCalledTimes(2);
  });

  it('requests one promotion for a task_promote stream action once', async () => {
    const { handler, spies } = createHandler();
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-task-promote-1',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'task_promote' as const,
        chatroomId: 'room-1',
      },
    };

    await handler(event);
    await handler(event);

    expect(spies.requestPromotion).toHaveBeenCalledTimes(1);
    expect(spies.requestPromotion).toHaveBeenCalledWith({ chatroomId: 'room-1' });
  });

  it('reassigns local tasks for a team_switch stream action once', async () => {
    const { handler, spies } = createHandler();
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-team-switch-1',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'team_switch' as const,
        chatroomId: 'room-1',
        entryPointRole: 'planner',
      },
    };

    await handler(event);
    await handler(event);

    expect(spies.reassignTasksOnTeamSwitch).toHaveBeenCalledTimes(1);
    expect(spies.reassignTasksOnTeamSwitch).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      entryPointRole: 'planner',
    });
  });

  it('starts each configured role for an agent_wake stream action once', async () => {
    const { handler, spies } = createHandler();
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-agent-wake-1',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'agent_wake' as const,
        chatroomId: 'room-1',
        workspaceId: 'workspace-1',
        workingDir: '/repo/wake',
        roles: ['builder', 'coordinator'],
      },
    };

    await handler(event);
    await handler(event);

    expect(spies.wakeConfigState).toHaveBeenCalledWith('room-1', 'builder', '/repo/wake');
    expect(spies.wakeStartAgent).toHaveBeenCalledTimes(2);
    expect(spies.wakeStartAgent).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: 'room-1', role: 'builder', model: 'wake-model' })
    );
    expect(spies.wakeStartAgent).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: 'room-1', role: 'coordinator', model: 'wake-model' })
    );
  });

  it('skips an agent_wake role without a ready configuration', async () => {
    const { handler, spies } = createHandler();
    spies.wakeConfigState.mockReturnValue('syncing');
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-agent-wake-2',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'agent_wake' as const,
        chatroomId: 'room-1',
        workspaceId: 'workspace-1',
        workingDir: '/repo/wake',
        roles: ['builder'],
      },
    };

    await handler(event);

    expect(spies.wakeStartAgent).not.toHaveBeenCalled();
  });

  it('processes daemon.ping and logs daemon.pong via the audit port', async () => {
    const { handler, spies } = createHandler();
    const event = { _id: 'evt-d5-ping-1', type: 'daemon.ping' };

    await dispatch(handler, event);

    expect(spies.respond).toHaveBeenCalledTimes(1);
    expect(spies.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'daemon.pong',
        machineId: 'test-machine-id',
        pingEventId: 'evt-d5-ping-1',
      })
    );
  });

  it('passes the injected machine id to the daemon.pong audit event', async () => {
    const logEvent = vi.fn(async () => undefined);
    const { handler } = createHandler({
      ping: { machineId: 'machine-dispatch', logEvent, respond: vi.fn() },
    });
    const event = { _id: 'evt-d5-ping-2', type: 'daemon.ping' };

    await dispatch(handler, event);

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: 'machine-dispatch' })
    );
  });

  it('acknowledges the retired daemon.pickFolder command without touching a port', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-d5-pick-folder-retired',
      type: 'daemon.pickFolder',
      requestId: 'req-pick-folder-retired',
    };

    await dispatch(handler, event);

    expect(spies.reportCapabilitiesRefreshResult).not.toHaveBeenCalled();
    expect(spies.workspaceRefresh).not.toHaveBeenCalled();
    expect(spies.ledgerRefresh).not.toHaveBeenCalled();
  });

  it('ignores an inbox row whose command type is not registered', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-unregistered-command',
      type: 'daemon.notARegisteredCommand',
      generation: 1,
    };

    await dispatch(handler, event);

    expect(spies.reportCapabilitiesRefreshResult).not.toHaveBeenCalled();
    expect(spies.workspaceRefresh).not.toHaveBeenCalled();
  });

  it('ignores a claimed command whose command id differs from the event command id', async () => {
    const { handler, spies } = createHandler();
    const event = { _id: 'evt-mismatch', type: 'daemon.ping' };
    const inbound = commandEvent(event) as Extract<
      CommandInboundEvent,
      { type: 'command.received' }
    >;

    await handler({ ...inbound, commandId: 'other-command-id' });

    expect(spies.logEvent).not.toHaveBeenCalled();
  });

  it('throws when a command arrives before the task inbox has started', async () => {
    const { handler, spies } = createHandler({ getNativeDelivery: () => null });

    await expect(dispatch(handler, { _id: 'evt-early', type: 'daemon.ping' })).rejects.toThrow(
      'command received before task inbox started'
    );
    expect(spies.logEvent).not.toHaveBeenCalled();
  });

  it('runs the command-run drain on a command-run.updated event', async () => {
    const { handler, spies } = createHandler();

    await handler({ type: 'command-run.updated', runId: 'run-1' });

    expect(spies.drainCommandRuns).toHaveBeenCalledTimes(1);
  });

  it('evicts stale pending stops on every dispatch', async () => {
    const { handler, spies } = createHandler();

    await handler({ type: 'command-run.updated', runId: 'run-1' });

    expect(spies.evictStalePendingStops).toHaveBeenCalledTimes(1);
  });

  it('responds once to a redelivered daemon.ping event', async () => {
    const { handler, spies } = createHandler();
    const event = { _id: 'evt-d5-ping-dup', type: 'daemon.ping' };

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.respond).toHaveBeenCalledTimes(1);
    expect(spies.logEvent).toHaveBeenCalledTimes(1);
  });

  it('runs a redelivered command again after the dedup window has elapsed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const { handler, spies } = createHandler({ dedupWindowMs: 60_000 });
    const event = {
      _id: 'evt-dedup-window',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-window',
    };

    await dispatch(handler, event);
    vi.advanceTimersByTime(60_001);
    await dispatch(handler, event);

    expect(spies.workspaceRefresh).toHaveBeenCalledTimes(2);
  });

  it('does not dedup a command whose handler rejects, so the retry runs again', async () => {
    const logEvent = vi.fn(async (_event: Record<string, unknown>) => undefined);
    logEvent.mockRejectedValueOnce(new Error('audit log down'));
    const respond = vi.fn();
    const { handler } = createHandler({
      ping: { machineId: 'test-machine-id', logEvent, respond },
    });
    const event = { _id: 'evt-ping-retry', type: 'daemon.ping' };

    await expect(dispatch(handler, event)).rejects.toThrow('audit log down');
    await dispatch(handler, event);

    expect(logEvent).toHaveBeenCalledTimes(2);
    expect(respond).toHaveBeenCalledTimes(2);
  });

  it('keeps dedup state per handler instance', async () => {
    const sharedRefresh = vi.fn(async () => undefined);
    const first = createHandler({ workspace: { refresh: sharedRefresh } });
    const second = createHandler({ workspace: { refresh: sharedRefresh } });
    const event = {
      _id: 'evt-per-instance-dedup',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-instance',
    };

    await dispatch(first.handler, event);
    await dispatch(second.handler, event);

    expect(sharedRefresh).toHaveBeenCalledTimes(2);
  });

  it('forwards agent.requestStart to the start use case', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-start-1',
      type: 'agent.requestStart',
      requestId: 'req-start-1',
      chatroomId: 'room-1',
      role: 'builder',
      agentHarness: 'claude-sdk',
      model: 'gpt-4',
      workingDir: '/work',
      reason: 'user.start',
      wantResume: true,
      deadline: Date.now() + 60_000,
    };

    await dispatch(handler, event);

    expect(spies.startAgent).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: 'room-1', role: 'builder', wantResume: true })
    );
  });

  it('forwards a stream command start to the start use case once per command id', async () => {
    const { handler, spies } = createHandler();
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-stream-start-1',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'agent.requestStart' as const,
        requestId: 'req-stream-start-1',
        chatroomId: 'room-1',
        role: 'builder',
        agentHarness: 'claude-sdk',
        model: 'gpt-4',
        workingDir: '/work',
        reason: 'user.start',
        wantResume: true,
      },
    };

    await handler(event);
    await handler(event);

    expect(spies.startAgent).toHaveBeenCalledTimes(1);
    expect(spies.startAgent).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: 'room-1', role: 'builder', wantResume: true })
    );
  });

  it('re-dispatches a stream command after a startup throw once native delivery is ready', async () => {
    let nativeDelivery: typeof NATIVE_DELIVERY | null = null;
    const { handler, spies } = createHandler({ getNativeDelivery: () => nativeDelivery });
    const event = {
      type: 'command.stream' as const,
      commandId: 'evt-stream-start-retry',
      machineId: 'test-machine-id',
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      command: {
        type: 'agent.requestStart' as const,
        requestId: 'req-stream-start-retry',
        chatroomId: 'room-1',
        role: 'builder',
        agentHarness: 'claude-sdk',
        model: 'gpt-4',
        workingDir: '/work',
        reason: 'user.start',
        wantResume: true,
      },
    };

    await expect(handler(event)).rejects.toThrow('command received before task inbox started');
    expect(spies.startAgent).not.toHaveBeenCalled();

    nativeDelivery = NATIVE_DELIVERY;
    await handler(event);

    expect(spies.startAgent).toHaveBeenCalledTimes(1);
  });

  it('forwards agent.restart to the restart use case with the ready native delivery', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-restart-1',
      type: 'agent.restart',
      requestId: 'req-restart-1',
      chatroomId: 'room-1',
      role: 'builder',
      agentHarness: 'claude-sdk',
      model: 'gpt-4',
      workingDir: '/work',
      correlationId: 'corr-1',
      wantResume: true,
      deadline: Date.now() + 60_000,
    };

    await dispatch(handler, event);

    expect(spies.runRestart).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: 'room-1', role: 'builder', correlationId: 'corr-1' })
    );
  });
});

// ---------------------------------------------------------------------------
// daemon.gitRefresh
// ---------------------------------------------------------------------------

describe('daemon.gitRefresh', () => {
  it('asks the workspace service to refresh the requested working directory', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-git-refresh-1',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-refresh',
    };

    await dispatch(handler, event);

    expect(spies.workspaceRefresh).toHaveBeenCalledTimes(1);
    expect(spies.workspaceRefresh).toHaveBeenCalledWith('/tmp/repo-refresh', 'command');
  });

  it('refreshes once when the same gitRefresh event is delivered twice', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-git-refresh-dup',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-dup',
    };

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.workspaceRefresh).toHaveBeenCalledTimes(1);
  });

  it('logs a failed refresh, completes the command, and still dedups the event', async () => {
    const { handler, spies } = createHandler();
    spies.workspaceRefresh.mockRejectedValueOnce(new Error('git exploded'));
    const event = {
      _id: 'evt-git-refresh-fail',
      type: 'daemon.gitRefresh',
      workingDir: '/tmp/repo-fail',
    };

    await dispatch(handler, event);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Workspace refresh failed for /tmp/repo-fail: git exploded')
    );

    await dispatch(handler, event);
    expect(spies.workspaceRefresh).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// daemon.localAction
// ---------------------------------------------------------------------------

describe('daemon.localAction', () => {
  it('runs the local action and logs a failure', async () => {
    const { handler, spies } = createHandler();
    spies.localActionExecute.mockResolvedValueOnce({ success: false, error: 'no editor' });
    const event = {
      _id: 'evt-local-action-1',
      type: 'daemon.localAction',
      action: 'open-vscode',
      workingDir: '/tmp/repo',
    };

    await dispatch(handler, event);

    expect(spies.localActionExecute).toHaveBeenCalledWith({
      action: 'open-vscode',
      workingDir: '/tmp/repo',
    });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Local action failed: no editor')
    );
    expect(spies.workspaceRefresh).not.toHaveBeenCalled();
  });

  it('passes filePath through for reveal-in-finder', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-local-action-reveal',
      type: 'daemon.localAction',
      action: 'reveal-in-finder',
      workingDir: '/tmp/repo',
      filePath: 'src/foo.ts',
    };

    await dispatch(handler, event);

    expect(spies.localActionExecute).toHaveBeenCalledWith({
      action: 'reveal-in-finder',
      workingDir: '/tmp/repo',
      filePath: 'src/foo.ts',
    });
  });

  it('warns and runs nothing for a claimed reveal-in-finder without filePath', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-local-action-reveal-missing-path',
      type: 'daemon.localAction',
      action: 'reveal-in-finder',
      workingDir: '/tmp/repo',
    };

    await dispatch(handler, event);

    expect(spies.localActionExecute).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Local action failed: File path is required for reveal-in-finder')
    );
    expect(spies.workspaceRefresh).not.toHaveBeenCalled();
  });

  it('passes chatroomId through only for open-daemon-logs', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-local-action-logs',
      type: 'daemon.localAction',
      action: 'open-daemon-logs',
      workingDir: '/tmp/repo',
      chatroomId: 'room-1',
    };

    await dispatch(handler, event);

    expect(spies.localActionExecute).toHaveBeenCalledWith({
      action: 'open-daemon-logs',
      workingDir: '/tmp/repo',
      chatroomId: 'room-1',
    });
  });

  it('refreshes the workspace after a successful git action', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-local-action-push',
      type: 'daemon.localAction',
      action: 'git-push',
      workingDir: '/tmp/repo',
      chatroomId: 'room-1',
    };

    await dispatch(handler, event);

    // A claimed `chatroomId` on a non-logs action does not reach the port.
    expect(spies.localActionExecute).toHaveBeenCalledWith({
      action: 'git-push',
      workingDir: '/tmp/repo',
    });
    expect(spies.workspaceRefresh).toHaveBeenCalledWith('/tmp/repo', 'local-action');
  });

  it('runs one local action when the same event id is delivered twice', async () => {
    const { handler, spies } = createHandler();
    const event = {
      _id: 'evt-local-action-dup',
      type: 'daemon.localAction',
      action: 'open-finder',
      workingDir: '/tmp/repo',
    };

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.localActionExecute).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// daemon.refreshCapabilities
// ---------------------------------------------------------------------------

describe('daemon.refreshCapabilities', () => {
  const reportEvent = {
    _id: 'evt-refresh-1',
    type: 'daemon.refreshCapabilities',
    batchId: 'batch-1',
  };

  it('re-issues the report without modelCounts when an old backend rejects the field', async () => {
    const { handler, spies } = createHandler();
    const reportCalls: Record<string, unknown>[] = [];
    spies.reportCapabilitiesRefreshResult.mockImplementation(async (args) => {
      reportCalls.push(args);
      if (args.modelCounts !== undefined) {
        // What Convex throws for an argument the deployed validator lacks.
        throw new Error('Object contains extra field `modelCounts` that is not in the validator.');
      }
      return undefined;
    });

    await dispatch(handler, reportEvent);

    expect(reportCalls).toHaveLength(2);
    expect(reportCalls[0]).toMatchObject({ modelCounts: { 'codex-sdk': 61 } });
    expect(reportCalls[1]).toMatchObject({ batchId: 'batch-1', status: 'completed' });
    expect(reportCalls[1]).not.toHaveProperty('modelCounts');
  });

  it('sends the counts once when the backend accepts them', async () => {
    const { handler, spies } = createHandler();
    const reportCalls: Record<string, unknown>[] = [];
    spies.reportCapabilitiesRefreshResult.mockImplementation(async (args) => {
      reportCalls.push(args);
      return undefined;
    });

    await dispatch(handler, reportEvent);

    expect(reportCalls).toHaveLength(1);
    expect(reportCalls[0]).toMatchObject({
      batchId: 'batch-1',
      status: 'completed',
      modelCounts: { 'codex-sdk': 61 },
    });
  });

  it('refreshes once when the same event id is delivered twice', async () => {
    const { handler, spies } = createHandler();

    await dispatch(handler, reportEvent);
    await dispatch(handler, reportEvent);

    expect(spies.capabilitiesRefresh).toHaveBeenCalledTimes(1);
  });

  it('logs a failed report without rejecting the command', async () => {
    const { handler, spies } = createHandler();
    spies.reportCapabilitiesRefreshResult.mockRejectedValue(new Error('report failed'));

    await expect(dispatch(handler, reportEvent)).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Capabilities refresh report failed: report failed')
    );
  });
});

// ---------------------------------------------------------------------------
// daemon.gitClone (background job, never blocks the command chain)
// ---------------------------------------------------------------------------

describe('daemon.gitClone', () => {
  const REPO_URL = 'https://github.com/acme/my-repo.git';

  function gitCloneEvent(id: string, requestId: string, targetPath: string) {
    return { _id: id, type: 'daemon.gitClone', requestId, repoUrl: REPO_URL, targetPath };
  }

  it('resolves while the clone job is still pending, so the command chain is not blocked', async () => {
    const { handler, spies } = createHandler();
    const event = gitCloneEvent('evt-gc-nonblocking', 'req-gc-nonblocking', '/tmp/gc-nonblocking');

    await dispatch(handler, event);

    expect(spies.runClone).toHaveBeenCalledWith(
      expect.objectContaining({ repoUrl: REPO_URL, targetPath: '/tmp/gc-nonblocking' })
    );
  });

  it('starts one job when the same event id is dispatched twice', async () => {
    const { handler, spies } = createHandler();
    const event = gitCloneEvent('evt-gc-dedupe', 'req-gc-dedupe', '/tmp/gc-dedupe');

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.runClone).toHaveBeenCalledTimes(1);
  });

  it('fails a second request for the same target while the first is in flight', async () => {
    const { handler, spies } = createHandler();
    const first = gitCloneEvent('evt-gc-first', 'req-gc-first', '/tmp/gc-inflight');
    const second = gitCloneEvent('evt-gc-second', 'req-gc-second', '/tmp/gc-inflight');

    await dispatch(handler, first);
    await dispatch(handler, second);

    expect(spies.runClone).toHaveBeenCalledTimes(1);
    expect(spies.reportResult).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'req-gc-second',
        status: 'failed',
        errorCode: 'target_not_empty',
      })
    );
    expect(spies.reportResult).not.toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'req-gc-first' })
    );
  });

  it('does not fail a redelivered event for the request whose clone is already running', async () => {
    const { handler, spies } = createHandler();
    const original = gitCloneEvent('evt-gc-orig', 'req-gc-redeliver', '/tmp/gc-redeliver');
    const redelivered = gitCloneEvent('evt-gc-redeliver', 'req-gc-redeliver', '/tmp/gc-redeliver');

    await dispatch(handler, original);
    await dispatch(handler, redelivered);

    expect(spies.reportResult).not.toHaveBeenCalledWith(expect.anything());
  });

  it('keeps the in-flight clone registry per handler instance', async () => {
    const runClone = vi.fn(() => new Promise<never>(() => undefined));
    const gitClone = {
      createJobDeps: (): GitCloneJobDeps => ({
        reportProgress: vi.fn(async () => undefined),
        reportResult: vi.fn(async () => undefined),
        runClone: runClone as unknown as GitCloneJobDeps['runClone'],
      }),
    };
    const first = createHandler({ gitClone });
    const second = createHandler({ gitClone });
    const firstEvent = gitCloneEvent('evt-gc-instance-1', 'req-gc-instance-1', '/tmp/gc-instance');
    const secondEvent = gitCloneEvent('evt-gc-instance-2', 'req-gc-instance-2', '/tmp/gc-instance');

    await dispatch(first.handler, firstEvent);
    await dispatch(second.handler, secondEvent);

    expect(runClone).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// daemon.syncProjectRoots (non-blocking coalesced ledger refresh)
// ---------------------------------------------------------------------------

describe('daemon.syncProjectRoots', () => {
  function syncProjectRootsEvent(id: string) {
    return { _id: id, type: 'daemon.syncProjectRoots' };
  }

  it('starts the refresh without awaiting it', async () => {
    const { handler, spies } = createHandler();
    spies.ledgerRefresh.mockReturnValue(new Promise(() => {}));
    const event = syncProjectRootsEvent('evt-spr-nonblocking');

    await dispatch(handler, event);

    expect(spies.ledgerRefresh).toHaveBeenCalledWith('roots-changed');
  });

  it('refreshes once when the same event id is dispatched twice', async () => {
    const { handler, spies } = createHandler();
    const event = syncProjectRootsEvent('evt-spr-dedupe');

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.ledgerRefresh).toHaveBeenCalledTimes(1);
  });

  it('logs a rejected refresh without rejecting the dispatch', async () => {
    const { handler, spies } = createHandler();
    spies.ledgerRefresh.mockRejectedValue(new Error('scan failed'));
    const event = syncProjectRootsEvent('evt-spr-reject');

    await expect(dispatch(handler, event)).resolves.toBeUndefined();

    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('Repository ledger refresh failed: scan failed')
      )
    );
  });

  it('logs a synchronous service failure without rejecting the dispatch', async () => {
    const { handler, spies } = createHandler();
    spies.getLedger.mockImplementationOnce(() => {
      throw new Error('service init failed');
    });
    const event = syncProjectRootsEvent('evt-spr-throw');

    await expect(dispatch(handler, event)).resolves.toBeUndefined();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Repository ledger refresh failed: service init failed')
    );
  });

  it('ignores unknown daemon command types', async () => {
    const { handler, spies } = createHandler();
    const event = { _id: 'evt-unknown', type: 'daemon.somethingNew' };

    await dispatch(handler, event);

    expect(spies.ledgerRefresh).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// daemon.reportRepositoryLedger (background snapshot, never blocks)
// ---------------------------------------------------------------------------

describe('daemon.reportRepositoryLedger', () => {
  function reportLedgerEvent(id: string) {
    return {
      _id: id,
      type: 'daemon.reportRepositoryLedger',
      requestId: 'req-ledger-1',
      rescan: true,
    };
  }

  it('starts the snapshot without awaiting it', async () => {
    const { handler, spies } = createHandler();
    const event = reportLedgerEvent('evt-rl-nonblocking');

    await dispatch(handler, event);

    expect(spies.ledgerServeSnapshot).toHaveBeenCalledWith({
      requestId: 'req-ledger-1',
      rescan: true,
    });
  });

  it('starts one snapshot when the same event id is dispatched twice', async () => {
    const { handler, spies } = createHandler();
    const event = reportLedgerEvent('evt-rl-dedupe');

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.ledgerServeSnapshot).toHaveBeenCalledTimes(1);
  });

  it('resolves when serveSnapshot reports a duplicate without starting another job', async () => {
    const { handler, spies } = createHandler();
    spies.ledgerServeSnapshot.mockReturnValue('duplicate');
    const event = reportLedgerEvent('evt-rl-duplicate');

    await expect(dispatch(handler, event)).resolves.toBeUndefined();

    await dispatch(handler, event);

    expect(spies.ledgerServeSnapshot).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// daemon.reportMachineBackups (background inventory, never blocks)
// ---------------------------------------------------------------------------

describe('daemon.reportMachineBackups', () => {
  const BACKUP_REQUEST_ID = 'req-backup-1';

  function reportMachineBackupsEvent(id: string) {
    return { _id: id, type: 'daemon.reportMachineBackups', requestId: BACKUP_REQUEST_ID };
  }

  it('starts the inventory job without awaiting it', async () => {
    const { handler, spies } = createHandler();
    const event = reportMachineBackupsEvent('evt-mb-inventory');

    await dispatch(handler, event);

    expect(spies.serveInventory).toHaveBeenCalledWith({ requestId: BACKUP_REQUEST_ID });
  });

  it('starts one inventory when the same event id is dispatched twice', async () => {
    const { handler, spies } = createHandler();
    const event = reportMachineBackupsEvent('evt-mb-inventory-dedupe');

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.serveInventory).toHaveBeenCalledTimes(1);
  });

  it('logs a throwing service and resolves the dispatch', async () => {
    const { handler, spies } = createHandler();
    spies.getMachineBackup.mockImplementationOnce(() => {
      throw new Error('service init failed');
    });
    const event = reportMachineBackupsEvent('evt-mb-inventory-throw');

    await expect(dispatch(handler, event)).resolves.toBeUndefined();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Machine backup command failed to start: service init failed')
    );
  });
});

// ---------------------------------------------------------------------------
// daemon.uploadMachineBackup (background upload, never blocks)
// ---------------------------------------------------------------------------

describe('daemon.uploadMachineBackup', () => {
  const BACKUP_REQUEST_ID = 'req-backup-1';
  const FILENAME = 'backup-20260101-000000.zip';

  function uploadMachineBackupEvent(id: string) {
    return {
      _id: id,
      type: 'daemon.uploadMachineBackup',
      requestId: BACKUP_REQUEST_ID,
      filename: FILENAME,
    };
  }

  it('starts the upload job with the request id and filename', async () => {
    const { handler, spies } = createHandler();
    const event = uploadMachineBackupEvent('evt-mb-upload');

    await dispatch(handler, event);

    expect(spies.serveUpload).toHaveBeenCalledWith({
      requestId: BACKUP_REQUEST_ID,
      filename: FILENAME,
    });
  });

  it('starts one upload when the same event id is dispatched twice', async () => {
    const { handler, spies } = createHandler();
    const event = uploadMachineBackupEvent('evt-mb-upload-dedupe');

    await dispatch(handler, event);
    await dispatch(handler, event);

    expect(spies.serveUpload).toHaveBeenCalledTimes(1);
  });

  it('resolves when the service reports a duplicate without starting another job', async () => {
    const { handler, spies } = createHandler();
    spies.serveUpload.mockReturnValue('duplicate');
    const event = uploadMachineBackupEvent('evt-mb-upload-duplicate');

    await expect(dispatch(handler, event)).resolves.toBeUndefined();

    await dispatch(handler, event);

    expect(spies.serveUpload).toHaveBeenCalledTimes(1);
  });
});
