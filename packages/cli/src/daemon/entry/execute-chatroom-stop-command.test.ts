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
import type { Id } from '../../api.js';
import type { ClaimedStopCommand } from '../infrastructure/convex/subscribers/machine-command-inbox.js';
import {
  AgentProcessManager,
  type AgentProcessManagerDeps,
  type AgentProcessManagerService,
  type SerializedAgentOperations,
} from '../services/agent-process-service/index.js';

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

function isShutdownComplete(fact: unknown): fact is { kind: 'chatroom_shutdown_complete' } {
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
  const serializedScopes: { chatroomId: string; role: string; workingDir?: string | undefined }[] =
    [];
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
    prepareRoleRecovery: vi.fn(async () => {
      events.push('prepare');
    }),
    recoverStoppedRole: vi.fn(async ({ role }: { role: string }) => {
      recoveredRoles.push(role);
      events.push('recover');
      return { released: 0 };
    }),
  };

  const taskService = {
    listMachineTaskRolesForChatroom: vi.fn(async () => options.feedRoles ?? []),
  };

  const runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'] = async (
    key,
    _options,
    operation
  ) => {
    serializedScopes.push(key);
    return operation({} as SerializedAgentOperations, {
      signal: new AbortController().signal,
    });
  };

  return {
    alive,
    events,
    serializedScopes,
    recoveredRoles,
    apm,
    harnessService,
    lifecycleEnqueue,
    nativeDelivery,
    taskService,
    runSerializedForAgent,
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
        runSerializedForAgent,
        nativeDelivery,
        taskService,
      }),
    runClaimed: (claim: ClaimedStopCommand) =>
      executeClaimedChatroomStopCommand({
        apm,
        claim,
        runSerializedForAgent,
        nativeDelivery,
        taskService,
      }),
    shutdownCompletions: () =>
      lifecycleEnqueue.mock.calls.map(([fact]) => fact).filter(isShutdownComplete),
  };
}

describe('executeChatroomStopCommand', () => {
  it('orders preparation, physical stop, explicit recovery and durable acknowledgement', async () => {
    const state = setup({ physical: [process_('Builder', 101, '/work')] });
    await state.run();
    expect(state.events).toEqual(['prepare', 'stop', 'recover', 'ack']);
    expect(state.nativeDelivery.recoverStoppedRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'builder',
      mode: 'explicit',
    });
    expect(state.recoveredRoles).toEqual(['builder']);
    expect(state.harnessService.stop).toHaveBeenCalledWith(101);
    expect([...state.alive]).toEqual([]);
  });

  it('recovers an explicitly requested role with no PID and sends no signal', async () => {
    const state = setup();
    await state.run({ role: 'NoPid' });
    expect(state.nativeDelivery.prepareRoleRecovery).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'nopid',
    });
    expect(state.recoveredRoles).toEqual(['nopid']);
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect(state.taskService.listMachineTaskRolesForChatroom).not.toHaveBeenCalled();
    expect(state.events).toEqual(['prepare', 'recover', 'ack']);
  });

  it('serializes and recovers a task-only role without signalling it', async () => {
    const state = setup({ feedRoles: ['Tester'] });
    await state.run();
    expect(state.serializedScopes).toEqual([
      { chatroomId: ROOM, role: 'tester', workingDir: undefined },
    ]);
    expect(state.recoveredRoles).toEqual(['tester']);
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect(state.shutdownCompletions()).toHaveLength(1);
  });

  it('deduplicates discovered and task-only roles for a full stop', async () => {
    const state = setup({
      physical: [process_('Builder', 111, '/a'), process_('Reviewer', 112, '/b')],
      feedRoles: ['BUILDER', 'tester'],
    });
    await state.run();
    expect(state.recoveredRoles.sort()).toEqual(['builder', 'reviewer', 'tester']);
    for (const role of ['builder', 'reviewer', 'tester'])
      expect(state.nativeDelivery.recoverStoppedRole).toHaveBeenCalledWith({
        chatroomId: ROOM,
        role,
        mode: 'explicit',
      });
    expect(state.harnessService.stop).toHaveBeenCalledTimes(2);
    expect(state.taskService.listMachineTaskRolesForChatroom).toHaveBeenCalledOnce();
    expect(state.shutdownCompletions()).toHaveLength(1);
  });

  it('acknowledges an empty room without recovering anything', async () => {
    const state = setup();
    await state.run();
    expect(state.nativeDelivery.prepareRoleRecovery).not.toHaveBeenCalled();
    expect(state.nativeDelivery.recoverStoppedRole).not.toHaveBeenCalled();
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

  it('stops only the selected role and directory, and blocks recovery while a same-role worker lives outside it', async () => {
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
    expect(state.harnessService.stop).toHaveBeenCalledTimes(1);
    expect(state.harnessService.stop).toHaveBeenCalledWith(121);
    expect([...state.alive].sort()).toEqual([122, 123]);
    expect(state.recoveredRoles).toEqual([]);
    expect(state.shutdownCompletions()).toEqual([]);
    expect(state.serializedScopes).toEqual([
      { chatroomId: ROOM, role: 'builder', workingDir: '/selected' },
    ]);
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

  it('retries a failed recovery from an explicit role without signalling twice', async () => {
    const state = setup({ physical: [process_('Builder', 151, '/selected')] });
    state.nativeDelivery.recoverStoppedRole.mockRejectedValueOnce(
      new Error('backend release failed')
    );
    await expect(state.run({ role: 'Builder', workingDir: '/selected' })).rejects.toThrow(
      'chatroom stop failed'
    );
    expect(state.shutdownCompletions()).toEqual([]);
    expect(state.harnessService.stop).toHaveBeenCalledTimes(1);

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
    expect(state.serializedScopes).toEqual([
      { chatroomId: ROOM, role: 'builder', workingDir: '/selected' },
    ]);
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
});
