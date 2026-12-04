/**
 * Regression: a marked team-switch stop stops a live in-memory slot, then runs
 * strict discovery again. Before the fix, `resetSlotAfterStop` left `harness` on
 * the idle slot, so strict discovery threw `invalid in-memory stop descriptor`
 * and the `chatroom_shutdown_complete` proof was never enqueued.
 *
 * This is the end-to-end seam: the daemon stop integration through the real
 * process manager and the real stop pipeline, with fakes only at ports
 * (harness service, OS process table, persistence, lifecycle outbox, native
 * delivery).
 */
import type { LaunchBinding } from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';
import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, it, vi } from 'vitest';

import { executeChatroomStopCommand } from './execute-chatroom-stop-command.js';
import type { Id } from '../../api.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';
import {
  AgentProcessManager,
  type AgentProcessManagerDeps,
  type AgentProcessManagerService,
  type AgentWorkManager,
} from '../services/agent-process-service/index.js';
import type { TaskService } from '../services/service-interfaces.js';

const ROOM = 'room-1';
const ROLE = 'builder';
const PID = 4242;
const LAUNCH_BINDING: LaunchBinding = {
  snapshotId: 'snapshot-team-switch' as Id<'chatroom_agentLastSentLaunchRequests'>,
  requestId: 'request-team-switch',
  workspaceId: 'workspace-team-switch' as Id<'chatroom_workspaces'>,
};

function isShutdownCompleteFact(fact: unknown): fact is { kind: 'chatroom_shutdown_complete' } {
  return (
    typeof fact === 'object' &&
    fact !== null &&
    'kind' in fact &&
    fact.kind === 'chatroom_shutdown_complete'
  );
}

function setup() {
  const alive = new Set<number>([PID]);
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
    kill: (pid: number, signal?: number | string) => {
      if (signal === 0 && !alive.has(pid)) {
        const error = new Error('ESRCH') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
    },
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
    listAgentEntries: vi.fn(async () => []),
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
    spawning: { shouldAllowSpawn: () => ({ allowed: true }) },
    convexUrl: 'http://test:3210',
  } satisfies AgentProcessManagerDeps;
  const apm = new AgentProcessManager(deps);

  const nativeDelivery = {
    prepareRoleRecovery: vi.fn(async () => {}),
    recoverStoppedRole: vi.fn(async () => ({ released: 0 })),
  } satisfies Pick<AgentWorkManager, 'prepareRoleRecovery' | 'recoverStoppedRole'>;

  const taskService = {
    listMachineTaskRolesForChatroom: vi.fn(async () => []),
  } satisfies Pick<TaskService, 'listMachineTaskRolesForChatroom'>;

  // Marked team-switch stops use the room fence and exact-target stop pipeline.
  const runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'] = async () => {
    throw new Error('Marked team-switch stop unexpectedly used the per-agent serializer');
  };

  return {
    alive,
    events,
    completionStates,
    apm,
    harnessService,
    lifecycleEnqueue,
    setAuthorizeStart: (allowed: boolean) => {
      authorizeStart = allowed;
    },
    run: () =>
      executeChatroomStopCommand({
        apm,
        chatroomId: ROOM,
        commandId: 'switch-command',
        teamSwitch: true,
        runSerializedForAgent,
        nativeDelivery,
        taskService,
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

describe('executeChatroomStopCommand marked team-switch verification', () => {
  it('emits verified-targets after stopping a live in-memory slot', async () => {
    const state = setup();
    await state.apm.ensureRunning(startInput());
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });

    await state.run();

    expect(state.harnessService.stop).toHaveBeenCalledWith(PID);
    expect([...state.alive]).toEqual([]);
    const completions = shutdownCompletions(state.lifecycleEnqueue);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toEqual(
      expect.objectContaining({
        commandId: 'switch-command',
        stopProof: 'verified-targets',
      })
    );
  });

  it('captures and stops a live idle pid held only in memory before proving completion', async () => {
    const state = setup();
    await state.apm.ensureRunning(startInput());
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });

    // A failed stop leaves the slot STOPPING while the process is still alive.
    state.harnessService.stop.mockRejectedValueOnce(new Error('harness stop failed'));
    await state.apm.stop({ chatroomId: ROOM, role: ROLE, reason: 'user.stop', pid: PID });
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'stopping', pid: PID });

    // A start that the backend denies resets the slot to idle without clearing
    // the live pid or harness — the descriptor strict discovery must capture.
    state.setAuthorizeStart(false);
    const denied = await state.apm.ensureRunning(startInput());
    expect(denied).toEqual({ success: false, error: 'stop_in_progress' });
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({
      state: 'idle',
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
      })
    );
  });
});
