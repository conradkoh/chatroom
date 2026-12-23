/**
 * Ordinary (unmarked) chatroom stop execution through the real process manager.
 *
 * Only ports are substituted: the harness service, the OS process table,
 * persistence (the manifest), native delivery and the lifecycle outbox. The real
 * `runRoleScopedStop` / `stopAgentTargets` pipeline runs, so these tests observe
 * the same physical stop, scoping and recovery behavior the daemon uses.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  executeChatroomStopCommand,
  executeClaimedChatroomStopCommand,
} from './execute-chatroom-stop-command.js';
import type { Id } from '../../../api.js';
import {
  AgentProcessManager,
  type AgentProcessManagerDeps,
  createChatroomScopeBarrier,
  isProcessAliveStrict,
  runRoleScopedStop,
} from '../../services/agent-process-service/index.js';
import type { ClaimedStopCommand } from '../entities/claimed-machine-command.js';

const ROOM = 'room-1';
const MACHINE = 'machine-1';
const HARNESS = 'claude-sdk';
const ROOM_ID = 'room-1' as Id<'chatroom_rooms'>;

type PhysicalProcess = {
  role: string;
  pid: number;
  workingDir?: string | undefined;
};

function process_(role: string, pid: number, workingDir?: string): PhysicalProcess {
  return { role, pid, ...(workingDir === undefined ? {} : { workingDir }) };
}

function isShutdownComplete(fact: unknown): fact is {
  kind: 'chatroom_shutdown_complete';
  chatroomId: string;
  commandId: string;
  stoppedTargets?: { role: string; workingDir?: string }[];
} {
  return (
    typeof fact === 'object' &&
    fact !== null &&
    'kind' in fact &&
    (fact as { kind?: string }).kind === 'chatroom_shutdown_complete'
  );
}

type SetupOptions = {
  /** Physical processes known to the fake manifest. */
  physical?: PhysicalProcess[];
  /** Backend task roles with no local process. */
  feedRoles?: readonly string[];
  /** PIDs whose harness stop does not remove them from the live set. */
  nonConfirmingPids?: number[];
};

function setup(options: SetupOptions = {}) {
  const physical = options.physical ?? [];
  const nonConfirming = new Set(options.nonConfirmingPids ?? []);
  const alive = new Set<number>(physical.map((entry) => entry.pid));
  const events: string[] = [];
  const recoveredRoles: string[] = [];

  const harnessService = {
    stop: vi.fn(async (pid: number) => {
      events.push('stop');
      if (!nonConfirming.has(pid)) alive.delete(pid);
    }),
    untrack: vi.fn(),
  };

  const processes: AgentProcessManagerDeps['processes'] = {
    kill: (pid: number, signal?: number | string) => {
      if (signal === 0) {
        if (!alive.has(pid)) {
          const error = new Error('ESRCH') as NodeJS.ErrnoException;
          error.code = 'ESRCH';
          throw error;
        }
        return;
      }
      // Group termination is a no-op: liveness is owned by the `alive` set.
    },
  };

  const lifecycleEnqueue = vi.fn(async (fact: unknown) => {
    if (isShutdownComplete(fact)) events.push('ack');
    return { success: true as const };
  });

  const persistence = {
    persistAgentPid: vi.fn(async () => {}),
    clearAgentPid: vi.fn(async () => {}),
    listAgentEntries: vi.fn(async () =>
      physical
        .filter((entry) => alive.has(entry.pid))
        .map((entry) => ({
          chatroomId: ROOM,
          role: entry.role,
          entry: {
            pid: entry.pid,
            harness: HARNESS,
            ...(entry.workingDir === undefined ? {} : { workingDir: entry.workingDir }),
          },
        }))
    ),
  };

  const apm = new AgentProcessManager({
    lifecycleOutbox: { enqueue: lifecycleEnqueue },
    logEvent: vi.fn(async () => {}),
    agentServices: new Map([[HARNESS, harnessService]]) as never,
    backend: { query: vi.fn(), mutation: vi.fn() },
    sessionId: 'session-1',
    machineId: MACHINE,
    processes,
    clock: { delay: vi.fn(async () => {}), now: () => 1 },
    fs: { stat: vi.fn(async () => ({ isDirectory: () => true })) },
    persistence: persistence as never,
    spawning: {
      shouldAllowSpawn: () => ({ allowed: true }),
      wouldAllowSpawn: () => ({ allowed: true }),
    },
    convexUrl: 'http://test:3210',
  });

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
      }) => {
        events.push('stop');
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
        recoveredRoles.push(role);
        events.push('recover');
        return { released: 0 };
      }
    ),
    prepareRoleRecovery: vi.fn(async () => {}),
    recoverStoppedRole: vi.fn(async () => ({ released: 0 })),
  };

  const taskService = {
    listMachineTaskRolesForChatroom: vi.fn(async () => options.feedRoles ?? []),
  };

  const agentStop = {
    stopRole: vi.fn(async () => {
      events.push('backend-stop');
      return { released: 0, cancelledCommands: 0 };
    }),
  };

  const localState = {
    clearChatroomAgentPids: vi.fn(async () => undefined),
  };

  const liveness = {
    isAlive: (pid: number) =>
      isProcessAliveStrict(apm.getConfirmedStopAdapterDeps().processes.kill, pid),
  };

  return {
    alive,
    events,
    recoveredRoles,
    apm,
    harnessService,
    lifecycleEnqueue,
    nativeDelivery,
    taskService,
    agentStop,
    localState,
    run: (scope: { role?: string; workingDir?: string } = {}) =>
      executeChatroomStopCommand({
        apm,
        command: {
          kind: 'ordinary',
          chatroomId: ROOM,
          commandId: 'command-1',
          ...(scope.role === undefined ? {} : { role: scope.role }),
          ...(scope.workingDir === undefined ? {} : { workingDir: scope.workingDir }),
        },
        nativeDelivery,
        taskService,
        agentStop,
        barrier: createChatroomScopeBarrier(),
        liveness,
        localState,
      }),
    runClaimed: (claim: ClaimedStopCommand) =>
      executeClaimedChatroomStopCommand({
        apm,
        claim,
        nativeDelivery,
        taskService,
        agentStop,
        barrier: createChatroomScopeBarrier(),
        liveness,
        localState,
      }),
    shutdownCompletions: () =>
      lifecycleEnqueue.mock.calls.map(([fact]) => fact).filter(isShutdownComplete),
  };
}

describe('executeChatroomStopCommand', () => {
  it('stops each role through stopRole, records the backend stop and then acknowledges', async () => {
    const state = setup({ physical: [process_('Builder', 101, '/work')] });
    await state.run();
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'builder',
      reason: 'user.stop',
      mode: 'explicit',
    });
    expect(state.agentStop.stopRole).toHaveBeenCalledWith({ chatroomId: ROOM, role: 'builder' });
    // harnessService.stop records its own 'stop' event for the confirmed stop.
    expect(state.events).toEqual(['stop', 'stop', 'recover', 'backend-stop', 'ack']);
    expect(state.recoveredRoles).toEqual(['builder']);
    expect(state.harnessService.stop).toHaveBeenCalledWith(101);
    expect([...state.alive]).toEqual([]);
    expect(state.nativeDelivery.prepareRoleRecovery).not.toHaveBeenCalled();
    expect(state.nativeDelivery.recoverStoppedRole).not.toHaveBeenCalled();
  });

  it('stops and records an explicitly requested role with no PID without signalling it', async () => {
    const state = setup();
    await state.run({ role: 'NoPid' });
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'nopid',
      reason: 'user.stop',
      mode: 'explicit',
    });
    expect(state.agentStop.stopRole).toHaveBeenCalledWith({ chatroomId: ROOM, role: 'nopid' });
    expect(state.recoveredRoles).toEqual(['nopid']);
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect(state.taskService.listMachineTaskRolesForChatroom).not.toHaveBeenCalled();
    expect(state.events).toEqual(['stop', 'recover', 'backend-stop', 'ack']);
  });

  it('stops and recovers a task-only role without signalling it', async () => {
    const state = setup({ feedRoles: ['Tester'] });
    await state.run();
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'tester',
      reason: 'user.stop',
      mode: 'explicit',
    });
    expect(state.recoveredRoles).toEqual(['tester']);
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect(state.shutdownCompletions()).toHaveLength(1);
  });

  it('carries the stopped target scope on the shutdown completion fact', async () => {
    const state = setup({ physical: [process_('Builder', 111, '/a')] });
    await state.run({ workingDir: '/a' });
    const [fact] = state.shutdownCompletions();
    expect(fact).toMatchObject({
      kind: 'chatroom_shutdown_complete',
      chatroomId: ROOM,
      commandId: 'command-1',
      stoppedTargets: [{ role: 'builder', workingDir: '/a' }],
    });
  });

  it('carries the room-wide stopped targets including task-only roles', async () => {
    const state = setup({
      physical: [process_('Builder', 111, '/a')],
      feedRoles: ['Tester'],
    });
    await state.run();
    const [fact] = state.shutdownCompletions();
    expect(fact.stoppedTargets).toEqual(
      expect.arrayContaining([{ role: 'builder' }, { role: 'tester' }])
    );
  });

  it('deduplicates discovered and task-only roles for a full stop', async () => {
    const state = setup({
      physical: [process_('Builder', 111, '/a'), process_('Reviewer', 112, '/b')],
      feedRoles: ['BUILDER', 'tester'],
    });
    await state.run();
    expect(state.recoveredRoles.sort()).toEqual(['builder', 'reviewer', 'tester']);
    for (const role of ['builder', 'reviewer', 'tester']) {
      expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
        chatroomId: ROOM,
        role,
        reason: 'user.stop',
        mode: 'explicit',
      });
      expect(state.agentStop.stopRole).toHaveBeenCalledWith({ chatroomId: ROOM, role });
    }
    expect(state.harnessService.stop).toHaveBeenCalledTimes(2);
    expect(state.taskService.listMachineTaskRolesForChatroom).toHaveBeenCalledOnce();
    expect(state.shutdownCompletions()).toHaveLength(1);
  });

  it('acknowledges an empty room without stopping anything', async () => {
    const state = setup();
    await state.run();
    expect(state.nativeDelivery.stopRole).not.toHaveBeenCalled();
    expect(state.agentStop.stopRole).not.toHaveBeenCalled();
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect(state.shutdownCompletions()).toHaveLength(1);
    expect(state.shutdownCompletions()[0]).toEqual(
      expect.objectContaining({
        kind: 'chatroom_shutdown_complete',
        chatroomId: ROOM,
        commandId: 'command-1',
        revisionKey: 'shutdown:command-1',
      })
    );
  });

  it('refuses a workspace-scoped role stop while a same-role worker lives outside the directory', async () => {
    const state = setup({
      physical: [
        process_('Builder', 121, '/selected'),
        process_('Builder', 122, '/other'),
        process_('Reviewer', 123, '/selected'),
      ],
    });
    await expect(state.run({ role: 'BUILDER', workingDir: '/selected' })).rejects.toThrow(
      'chatroom stop failed'
    );
    // Nothing is stopped or reset when the role-scoped reset would reach the
    // live same-role process outside the requested directory.
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect([...state.alive].sort()).toEqual([121, 122, 123]);
    expect(state.nativeDelivery.stopRole).not.toHaveBeenCalled();
    expect(state.agentStop.stopRole).not.toHaveBeenCalled();
    expect(state.recoveredRoles).toEqual([]);
    expect(state.shutdownCompletions()).toEqual([]);
    expect(state.taskService.listMachineTaskRolesForChatroom).not.toHaveBeenCalled();
  });

  it('suppresses recovery for a PID that a non-confirming harness and probe never report dead', async () => {
    const state = setup({
      physical: [process_('Builder', 131, '/a')],
      nonConfirmingPids: [131],
    });
    await expect(state.run()).rejects.toThrow('chatroom stop failed');
    expect(state.harnessService.stop).toHaveBeenCalledWith(131);
    expect(state.recoveredRoles).toEqual([]);
    expect(state.shutdownCompletions()).toEqual([]);
    expect(state.alive.has(131)).toBe(true);
  });

  it('suppresses only the failing role recovery in a two-role stop and never completes', async () => {
    const state = setup({
      physical: [process_('Builder', 141, '/a'), process_('Reviewer', 142, '/b')],
      nonConfirmingPids: [141],
    });
    await expect(state.run()).rejects.toThrow('chatroom stop failed');
    expect(state.harnessService.stop).toHaveBeenCalledWith(141);
    expect(state.harnessService.stop).toHaveBeenCalledWith(142);
    expect([...state.alive]).toEqual([141]);
    expect(state.recoveredRoles).toEqual(['reviewer']);
    expect(state.shutdownCompletions()).toEqual([]);
  });

  it('retries a failed stopRole from an explicit role without signalling twice', async () => {
    const state = setup({ physical: [process_('Builder', 151, '/selected')] });
    state.nativeDelivery.stopRole.mockRejectedValueOnce(new Error('backend release failed'));
    await expect(state.run({ role: 'Builder', workingDir: '/selected' })).rejects.toThrow(
      'chatroom stop failed'
    );
    expect(state.shutdownCompletions()).toEqual([]);
    expect(state.harnessService.stop).not.toHaveBeenCalled();

    await state.run({ role: 'Builder', workingDir: '/selected' });
    expect(state.harnessService.stop).toHaveBeenCalledTimes(1);
    expect(state.shutdownCompletions()).toHaveLength(1);
  });

  it('forwards a claimed ordinary command through the adapter with its metadata and finalize flag', async () => {
    const state = setup({
      physical: [process_('Builder', 161, '/selected'), process_('Reviewer', 162, '/selected')],
    });
    const claim: ClaimedStopCommand = {
      commandId: 'claimed-command-1',
      machineId: MACHINE,
      deadline: Date.now() + 60_000,
      timestamp: Date.now(),
      type: 'agent.stop',
      chatroomId: ROOM_ID,
      role: 'Builder',
      workingDir: '/selected',
      workspaceId: 'workspace-1' as Id<'chatroom_workspaces'>,
      finalizeChatroom: false,
    };

    await state.runClaimed(claim);

    expect(state.harnessService.stop).toHaveBeenCalledTimes(1);
    expect(state.harnessService.stop).toHaveBeenCalledWith(161);
    expect(state.alive.has(162)).toBe(true);
    expect(state.recoveredRoles).toEqual(['builder']);
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'builder',
      reason: 'user.stop',
      mode: 'explicit',
    });
    expect(state.agentStop.stopRole).toHaveBeenCalledWith({ chatroomId: ROOM, role: 'builder' });
    const completions = state.shutdownCompletions();
    expect(completions).toHaveLength(1);
    expect(completions[0]).toEqual(
      expect.objectContaining({
        commandId: 'claimed-command-1',
        finalizeChatroom: false,
      })
    );
    expect(completions[0]).not.toHaveProperty('stopProof');
  });

  it('clears persisted agent PIDs after a room-wide stop', async () => {
    const state = setup({ physical: [process_('Builder', 171, '/selected')] });

    await state.run();

    expect(state.alive.size).toBe(0);
    expect(state.localState.clearChatroomAgentPids).toHaveBeenCalledTimes(1);
    expect(state.localState.clearChatroomAgentPids).toHaveBeenCalledWith(ROOM);
  });

  it('keeps persisted agent PIDs when workingDir scopes the stop', async () => {
    const state = setup({ physical: [process_('Builder', 172, '/selected')] });

    await state.run({ workingDir: '/selected' });

    expect(state.alive.size).toBe(0);
    expect(state.localState.clearChatroomAgentPids).not.toHaveBeenCalled();
  });

  it('keeps persisted agent PIDs when role scopes the stop', async () => {
    const state = setup({ physical: [process_('Builder', 173, '/selected')] });

    await state.run({ role: 'builder' });

    expect(state.alive.size).toBe(0);
    expect(state.localState.clearChatroomAgentPids).not.toHaveBeenCalled();
  });

  it('does not clear persisted agent PIDs when a role stop fails', async () => {
    const state = setup({
      physical: [process_('Builder', 181, '/a')],
      nonConfirmingPids: [181],
    });

    await expect(state.run()).rejects.toThrow('chatroom stop failed');
    expect(state.localState.clearChatroomAgentPids).not.toHaveBeenCalled();
  });
});
