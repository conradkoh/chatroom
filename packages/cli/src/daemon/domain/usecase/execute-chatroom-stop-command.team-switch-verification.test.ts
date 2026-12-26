/**
 * Regression: a marked team-switch stop stops a live in-memory slot, then runs
 * strict discovery again. Before the fix, `resetSlotAfterStop` left `harness` on
 * the idle slot, so strict discovery threw `invalid in-memory stop descriptor`
 * and the `chatroom_shutdown_complete` proof was never enqueued.
 *
 * This is the end-to-end seam: the claimed stop adapter drives the real process
 * manager and the real stop pipeline, with fakes only at ports (harness service,
 * OS process table, persistence, lifecycle outbox, native delivery).
 */
import type { LaunchBinding } from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';
import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executeClaimedChatroomStopCommand } from './execute-chatroom-stop-command.js';
import type { Id } from '../../../api.js';
import type { RemoteAgentService } from '../../infrastructure/local/harness/services/remote-agent-service.js';
import {
  AgentProcessManager,
  type AgentProcessManagerDeps,
  type AgentWorkManager,
  createChatroomScopeBarrier,
  isChatroomStopScopeActive,
  isProcessAliveStrict,
  resetChatroomScopeBarrierForTests,
  runRoleScopedStop,
} from '../../services/agent-process-service/index.js';
import type { TaskService } from '../../services/service-interfaces.js';
import type { ClaimedStopCommand } from '../entities/claimed-machine-command.js';

const ROOM = 'room-1';
const ROOM_ID = ROOM as Id<'chatroom_rooms'>;
const ROLE = 'builder';
const PID = 4242;
const LAUNCH_BINDING: LaunchBinding = {
  snapshotId: 'snapshot-team-switch' as Id<'chatroom_agentLastSentLaunchRequests'>,
  requestId: 'request-team-switch',
  workspaceId: 'workspace-team-switch' as Id<'chatroom_workspaces'>,
};

type PersistedProcess = { role: string; pid: number; workingDir: string };

function markedClaim(overrides: Partial<ClaimedStopCommand> = {}): ClaimedStopCommand {
  return {
    commandId: 'switch-command',
    machineId: 'machine-1',
    deadline: Date.now() + 60_000,
    timestamp: Date.now(),
    type: 'agent.stop',
    chatroomId: ROOM_ID,
    teamSwitchChatroomId: ROOM_ID,
    ...overrides,
  } as ClaimedStopCommand;
}

function isShutdownCompleteFact(fact: unknown): fact is { kind: 'chatroom_shutdown_complete' } {
  return (
    typeof fact === 'object' &&
    fact !== null &&
    'kind' in fact &&
    fact.kind === 'chatroom_shutdown_complete'
  );
}

function setup(options: { persisted?: PersistedProcess[]; taskRoles?: readonly string[] } = {}) {
  const persisted = options.persisted ?? [];
  const alive = new Set<number>([PID, ...persisted.map((entry) => entry.pid)]);
  const events: string[] = [];
  const completionStates: number[][] = [];
  let authorizeStart = true;

  const harnessService = {
    id: 'opencode-sdk',
    displayName: 'OpenCode',
    command: 'opencode',
    isInstalled: vi.fn(async () => true),
    getVersion: vi.fn(async () => ({ version: '1.0.0', major: 1 })),
    listModels: vi.fn(async () => []),
    spawn: vi.fn(async () => {
      alive.add(PID);
      return { pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() };
    }),
    stop: vi.fn(async (pid: number) => {
      alive.delete(pid);
      events.push(`stopped:${pid}`);
    }),
    isAlive: vi.fn((pid: number) => alive.has(pid)),
    getTrackedProcesses: vi.fn(() => []),
    untrack: vi.fn(),
  } satisfies RemoteAgentService;

  const processes = {
    kill: vi.fn((pid: number, signal?: number | string) => {
      if (signal === 0 && !alive.has(pid)) {
        const error = new Error('ESRCH') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
    }),
  } satisfies AgentProcessManagerDeps['processes'];

  const lifecycleEnqueue = vi.fn(async (fact: unknown) => {
    if (isShutdownCompleteFact(fact)) {
      events.push('completed');
      completionStates.push([...alive]);
    }
    return { success: true as const };
  });

  const persistence = {
    persistAgentPid: vi.fn(async () => {}),
    clearAgentPid: vi.fn(async () => {}),
    listAgentEntries: vi.fn(async () =>
      persisted
        .filter((entry) => alive.has(entry.pid))
        .map((entry) => ({
          chatroomId: ROOM,
          role: entry.role,
          entry: { pid: entry.pid, harness: 'opencode-sdk' as const, workingDir: entry.workingDir },
        }))
    ),
  } satisfies AgentProcessManagerDeps['persistence'];

  const deps = {
    lifecycleOutbox: { enqueue: lifecycleEnqueue },
    logEvent: vi.fn(async () => {}),
    agentServices: new Map([['opencode-sdk', harnessService]]),
    backend: {
      query: vi.fn(async () => ({
        prompt: true,
        rolePrompt: 'You are a builder',
        initialMessage: 'Start working',
      })),
      mutation: vi.fn(async () =>
        authorizeStart
          ? { allowed: true, binding: LAUNCH_BINDING }
          : { allowed: false, reason: 'stop_in_progress' }
      ),
    },
    sessionId: 'session-1',
    machineId: 'machine-1',
    processes,
    clock: { delay: vi.fn(async () => {}), now: () => 1 },
    fs: { stat: vi.fn(async () => ({ isDirectory: () => true })) },
    persistence,
    spawning: {
      shouldAllowSpawn: () => ({ allowed: true }),
      wouldAllowSpawn: () => ({ allowed: true }),
    },
    convexUrl: 'http://test:3210',
  } satisfies AgentProcessManagerDeps;
  const apm = new AgentProcessManager(deps);

  const nativeDelivery = {
    stopRole: vi.fn(
      async ({
        chatroomId,
        role,
        reason,
      }: {
        chatroomId: string;
        role: string;
        reason: 'user.stop';
        mode: 'explicit';
        reconcile?: boolean | undefined;
      }) => {
        const result = await runRoleScopedStop({
          apm,
          confirmedDeps: apm.getConfirmedStopAdapterDeps(),
          chatroomId,
          role,
          reason,
        });
        if (result.failures.length > 0) {
          throw new AggregateError(
            result.failures.map((failure) => failure.error),
            `agent stop failed room=${chatroomId} role=${role}`
          );
        }
        return { released: 0 };
      }
    ),
  } satisfies Pick<AgentWorkManager, 'stopRole'>;

  const taskService = {
    listMachineTaskRolesForChatroom: vi.fn(async () => options.taskRoles ?? []),
  } satisfies Pick<TaskService, 'listMachineTaskRolesForChatroom'>;

  const agentStop = {
    stopRole: vi.fn(async () => ({ released: 0, cancelledCommands: 0 })),
  };

  const localState = {
    clearChatroomAgentPids: vi.fn(async () => undefined),
  };

  return {
    alive,
    events,
    completionStates,
    apm,
    harnessService,
    lifecycleEnqueue,
    nativeDelivery,
    agentStop,
    localState,
    processes,
    setAuthorizeStart: (allowed: boolean) => {
      authorizeStart = allowed;
    },
    run: (claim: ClaimedStopCommand = markedClaim()) =>
      executeClaimedChatroomStopCommand({
        apm,
        claim,
        nativeDelivery,
        taskService,
        agentStop,
        barrier: createChatroomScopeBarrier(),
        liveness: {
          isAlive: (pid: number) =>
            isProcessAliveStrict(apm.getConfirmedStopAdapterDeps().processes.kill, pid),
        },
        localState,
      }),
  };
}

function startInput() {
  return {
    chatroomId: ROOM,
    role: ROLE,
    agentHarness: 'opencode-sdk' as const,
    model: 'gpt-4',
    workingDir: '/tmp/test',
    reason: AgentStartReasonCode.USER_START,
    wantResume: true,
  };
}

function shutdownCompletions(lifecycleEnqueue: ReturnType<typeof setup>['lifecycleEnqueue']) {
  return lifecycleEnqueue.mock.calls.map(([fact]) => fact).filter(isShutdownCompleteFact);
}

/** The reported stopped scope of the one enqueued marked completion. */
function stoppedTargetsOf(lifecycleEnqueue: ReturnType<typeof setup>['lifecycleEnqueue']) {
  const completions = shutdownCompletions(lifecycleEnqueue) as { stoppedTargets?: unknown }[];
  expect(completions).toHaveLength(1);
  return completions[0]?.stoppedTargets;
}

beforeEach(() => {
  resetChatroomScopeBarrierForTests();
});

describe('executeChatroomStopCommand marked team-switch verification', () => {
  it('emits verified-targets after stopping a live in-memory slot', async () => {
    const state = setup();
    await state.apm.ensureRunning(startInput());
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });

    const running = state.run();
    expect(isChatroomStopScopeActive(ROOM)).toBe(true);
    await running;

    expect(state.harnessService.stop).toHaveBeenCalledWith(PID);
    expect([...state.alive]).toEqual([]);
    const completions = shutdownCompletions(state.lifecycleEnqueue);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toEqual(
      expect.objectContaining({
        commandId: 'switch-command',
        stopProof: 'verified-targets',
        stoppedTargets: [{ role: 'builder', workingDir: '/tmp/test' }],
      })
    );
    expect(isChatroomStopScopeActive(ROOM)).toBe(false);
    expect(state.localState.clearChatroomAgentPids).toHaveBeenCalledTimes(1);
    expect(state.localState.clearChatroomAgentPids).toHaveBeenCalledWith(ROOM);
  });

  it('captures and stops a live idle pid held only in memory before proving completion', async () => {
    const state = setup();
    await state.apm.ensureRunning(startInput());
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });

    // A failed stop leaves the slot STOPPING while the process is still alive.
    state.harnessService.stop.mockRejectedValueOnce(new Error('harness stop failed'));
    await state.apm.stop({ chatroomId: ROOM, role: ROLE, reason: 'user.stop', pid: PID });
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'stopping', pid: PID });

    // A denied start restores the stopping state without clearing the live pid or harness.
    state.setAuthorizeStart(false);
    const denied = await state.apm.ensureRunning(startInput());
    expect(denied).toEqual({ success: false, error: 'stop_in_progress' });
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({
      state: 'stopping',
      pid: PID,
      harness: 'opencode-sdk',
    });
    expect([...state.alive]).toEqual([PID]);

    await state.run();

    expect(state.harnessService.stop).toHaveBeenCalledWith(PID);
    expect([...state.alive]).toEqual([]);
    expect(state.completionStates).toEqual([[]]);
    expect(state.events).toEqual([`stopped:${PID}`, 'completed']);

    const completions = shutdownCompletions(state.lifecycleEnqueue);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toEqual(
      expect.objectContaining({
        commandId: 'switch-command',
        stopProof: 'verified-targets',
        stoppedTargets: [{ role: 'builder', workingDir: '/tmp/test' }],
      })
    );
  });

  it('captures and stops two pids across directories before proving completion', async () => {
    const state = setup({
      persisted: [{ role: 'reviewer', pid: 4343, workingDir: '/tmp/second' }],
    });
    await state.apm.ensureRunning(startInput());
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });

    await state.run();

    expect(state.harnessService.stop).toHaveBeenCalledWith(PID);
    expect(state.harnessService.stop).toHaveBeenCalledWith(4343);
    expect([...state.alive]).toEqual([]);
    expect(state.completionStates).toEqual([[]]);
    const completions = shutdownCompletions(state.lifecycleEnqueue);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toEqual(
      expect.objectContaining({ commandId: 'switch-command', stopProof: 'verified-targets' })
    );
    expect(stoppedTargetsOf(state.lifecycleEnqueue)).toEqual([
      { role: 'builder', workingDir: '/tmp/test' },
      { role: 'reviewer', workingDir: '/tmp/second' },
    ]);
  });

  it('reports a task-only role with no captured process as a stopped target', async () => {
    const state = setup({ taskRoles: ['reviewer'] });

    await state.run();

    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith(
      expect.objectContaining({ chatroomId: ROOM, role: 'reviewer', reconcile: false })
    );
    expect(stoppedTargetsOf(state.lifecycleEnqueue)).toEqual([{ role: 'reviewer' }]);
  });

  it('reports a stop-intent slot with no process as a stopped target', async () => {
    const state = setup();
    state.apm.markStopIntent(ROOM, 'reviewer', 'user.stop', undefined, '/tmp/reviewer');

    await state.run();

    expect(stoppedTargetsOf(state.lifecycleEnqueue)).toEqual([
      { role: 'reviewer', workingDir: '/tmp/reviewer' },
    ]);
  });

  it('drops the user role and a blank role from the reported targets', async () => {
    const state = setup({ taskRoles: ['user', '  '] });
    state.apm.markStopIntent(ROOM, 'user', 'user.stop', undefined, '/tmp/user');

    await state.run();

    expect(stoppedTargetsOf(state.lifecycleEnqueue)).toEqual([]);
  });

  it.each([
    ['a different marker room', { teamSwitchChatroomId: 'other-room' as Id<'chatroom_rooms'> }],
    ['a populated role', { role: 'builder' }],
    ['a populated working directory', { workingDir: '/tmp/test' }],
    [
      'a populated workspace id',
      { workspaceId: 'workspace-team-switch' as Id<'chatroom_workspaces'> },
    ],
  ])(
    'rejects a malformed historical claim with %s before any stop side effect',
    async (_name, mutation) => {
      const state = setup();
      await state.apm.ensureRunning(startInput());
      expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });
      state.harnessService.stop.mockClear();
      state.lifecycleEnqueue.mockClear();
      state.nativeDelivery.stopRole.mockClear();
      state.processes.kill.mockClear();
      state.agentStop.stopRole.mockClear();

      const rejected = state.run(markedClaim(mutation));
      // Validation precedes the fence: acquisition never starts for a malformed claim.
      expect(isChatroomStopScopeActive(ROOM)).toBe(false);
      await expect(rejected).rejects.toThrow(
        'teamSwitchChatroomId is only valid on a room-wide agent.stop for the same room'
      );
      expect(state.harnessService.stop).not.toHaveBeenCalled();
      expect(state.nativeDelivery.stopRole).not.toHaveBeenCalled();
      expect(state.agentStop.stopRole).not.toHaveBeenCalled();
      expect(state.lifecycleEnqueue).not.toHaveBeenCalled();
      expect(state.processes.kill).not.toHaveBeenCalled();
      expect(state.localState.clearChatroomAgentPids).not.toHaveBeenCalled();
      expect(state.alive.has(PID)).toBe(true);
    }
  );
});
