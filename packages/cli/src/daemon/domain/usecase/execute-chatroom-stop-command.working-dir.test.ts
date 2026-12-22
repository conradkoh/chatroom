/**
 * Regression: "Stop agents" (chatroom-wide stop) leaves agents running when
 * the agent was started with a working directory that has a trailing slash.
 *
 * The backend enqueues one workspace-scoped `agent.stop` per workspace and
 * sends `chatroom_workspaces.workingDir`, which `registerWorkspace` stores
 * normalized (no trailing slash). The daemon slot keeps the raw
 * `agent.requestStart.workingDir` from the launch request (which may end
 * with `/`). The daemon must treat both spellings as the same workspace.
 *
 * Only ports are substituted here: the agent process manager surface, the
 * OS process table, the harness service, and the lifecycle outbox. The real
 * `runRoleScopedStop` and `stopAgentTargets` pipeline runs.
 */
import { describe, expect, it, vi } from 'vitest';

import { executeChatroomStopCommand } from './execute-chatroom-stop-command.js';
import {
  AgentProcessManager,
  buildStopTargetDescriptor,
  createChatroomScopeBarrier,
  isProcessAliveStrict,
  runRoleScopedStop,
} from '../../services/agent-process-service/index.js';

const ROOM = 'room-1';
const SLOT_WORKING_DIR = '/Users/me/project/';
const WORKSPACE_WORKING_DIR = '/Users/me/project';
const OTHER_WORKING_DIR = '/Users/me/other-project';

function defaultTargets() {
  return [
    buildStopTargetDescriptor({
      machineId: 'machine-1',
      chatroomId: ROOM,
      role: 'coordinator',
      pid: 101,
      agentHarness: 'claude-sdk',
      workingDir: SLOT_WORKING_DIR,
    }),
    buildStopTargetDescriptor({
      machineId: 'machine-1',
      chatroomId: ROOM,
      role: 'architect',
      pid: 102,
      agentHarness: 'claude-sdk',
      workingDir: SLOT_WORKING_DIR,
    }),
  ];
}

function setup(
  options: { targets?: ReturnType<typeof defaultTargets>; alivePids?: number[] } = {}
) {
  const targets = options.targets ?? defaultTargets();
  const alive = new Set<number>(options.alivePids ?? targets.map((target) => target.pid));
  const harnessService = {
    stop: vi.fn(async (pid: number) => {
      alive.delete(pid);
    }),
    untrack: vi.fn(),
  };
  const processes = {
    kill: (pid: number, signal?: number | string) => {
      if (signal === 0 && !alive.has(pid)) {
        const error = new Error('ESRCH') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
    },
  };
  const lifecycleEnqueue = vi.fn(async (_fact: unknown) => ({ success: true as const }));
  // Real discovery: the persisted rows are the only target source, so a failing
  // persistence read is a genuine discovery failure rather than a stub result.
  const persistence = {
    persistAgentPid: vi.fn(async () => {}),
    clearAgentPid: vi.fn(async () => {}),
    listAgentEntries: vi.fn(async () =>
      targets
        .filter((target) => alive.has(target.pid))
        .map((target) => ({
          chatroomId: target.chatroomId,
          role: target.role,
          entry: {
            pid: target.pid,
            harness: target.agentHarness,
            ...(target.workingDir ? { workingDir: target.workingDir } : {}),
          },
        }))
    ),
  };
  const apm = new AgentProcessManager({
    lifecycleOutbox: { enqueue: lifecycleEnqueue },
    logEvent: vi.fn(async () => {}),
    agentServices: new Map([['claude-sdk', harnessService]]) as never,
    backend: { query: vi.fn(), mutation: vi.fn() },
    sessionId: 'session-1',
    machineId: 'machine-1',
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
  const markStopIntent = vi.spyOn(apm, 'markStopIntent');
  vi.spyOn(apm, 'markChatroomStopIntent');
  const awaitRoomLifecycleSettled = vi.spyOn(apm, 'awaitRoomLifecycleSettled');
  const events: string[] = [];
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
        events.push(`daemon-stop:${role}`);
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
  };
  const taskService = { listMachineTaskRolesForChatroom: vi.fn(async () => []) };
  const agentStop = {
    stopRole: vi.fn(async ({ role }: { chatroomId: string; role: string }) => {
      events.push(`backend-stop:${role}`);
      return { released: 0, cancelledCommands: 0 };
    }),
  };
  const liveness = {
    isAlive: (pid: number) =>
      isProcessAliveStrict(apm.getConfirmedStopAdapterDeps().processes.kill, pid),
  };
  return {
    alive,
    apm,
    harnessService,
    lifecycleEnqueue,
    markStopIntent,
    awaitRoomLifecycleSettled,
    events,
    nativeDelivery,
    taskService,
    agentStop,
    run: (workingDir: string) =>
      executeChatroomStopCommand({
        apm,
        command: { kind: 'ordinary', chatroomId: ROOM, commandId: 'command-1', workingDir },
        nativeDelivery,
        taskService,
        agentStop,
        barrier: createChatroomScopeBarrier(),
        liveness,
      }),
    runTeamSwitch: (commandId = 'command-1') =>
      executeChatroomStopCommand({
        apm,
        command: { kind: 'team-switch', chatroomId: ROOM, commandId },
        nativeDelivery,
        taskService,
        agentStop,
        barrier: createChatroomScopeBarrier(),
        liveness,
      }),
  };
}

describe('executeChatroomStopCommand working-directory matching', () => {
  it('control: stops every agent when the stop command uses the slot spelling', async () => {
    const state = setup();
    await state.run(SLOT_WORKING_DIR);
    expect(state.harnessService.stop).toHaveBeenCalledTimes(2);
    expect([...state.alive]).toEqual([]);
  });

  it('stops every agent when the workspace path lacks the slot trailing slash', async () => {
    const state = setup();
    await state.run(WORKSPACE_WORKING_DIR);
    expect(state.harnessService.stop).toHaveBeenCalledTimes(2);
    expect([...state.alive]).toEqual([]);
  });

  it('does not stop agents in another workspace', async () => {
    const state = setup();
    await state.run(OTHER_WORKING_DIR);
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect([...state.alive]).toEqual([101, 102]);
  });

  it('stops each matched role through stopRole and acknowledges the stop command', async () => {
    const state = setup();
    await expect(state.run(WORKSPACE_WORKING_DIR)).resolves.toBeUndefined();
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'coordinator',
      reason: 'user.stop',
      mode: 'explicit',
    });
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'architect',
      reason: 'user.stop',
      mode: 'explicit',
    });
    expect(state.agentStop.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'coordinator',
    });
    expect(state.agentStop.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'architect',
    });
    const shutdownCalls = state.lifecycleEnqueue.mock.calls.filter(
      ([fact]) =>
        typeof fact === 'object' &&
        fact !== null &&
        'kind' in fact &&
        fact.kind === 'chatroom_shutdown_complete'
    );
    expect(shutdownCalls).toHaveLength(1);
    expect(state.lifecycleEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'chatroom_shutdown_complete', commandId: 'command-1' })
    );
  });

  it('records the backend stop after each daemon role stop and never calls it for an empty scope', async () => {
    const state = setup();
    await state.run(WORKSPACE_WORKING_DIR);
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledTimes(2);
    expect(state.agentStop.stopRole).toHaveBeenCalledTimes(2);
    for (const role of ['coordinator', 'architect']) {
      const daemonIndex = state.events.indexOf(`daemon-stop:${role}`);
      expect(daemonIndex, role).toBeGreaterThanOrEqual(0);
      expect(state.events.indexOf(`backend-stop:${role}`), role).toBeGreaterThan(daemonIndex);
    }

    const empty = setup();
    await empty.run(OTHER_WORKING_DIR);
    expect(empty.nativeDelivery.stopRole).not.toHaveBeenCalled();
    expect(empty.agentStop.stopRole).not.toHaveBeenCalled();
  });

  it('stops both spellings when one role has two slot spellings', async () => {
    const state = setup({
      targets: [
        buildStopTargetDescriptor({
          machineId: 'machine-1',
          chatroomId: ROOM,
          role: 'coordinator',
          pid: 101,
          agentHarness: 'claude-sdk',
          workingDir: '/Users/me/project/',
        }),
        buildStopTargetDescriptor({
          machineId: 'machine-1',
          chatroomId: ROOM,
          role: 'coordinator',
          pid: 103,
          agentHarness: 'claude-sdk',
          workingDir: '/Users/me/project',
        }),
      ],
      alivePids: [101, 103],
    });
    await state.run('/Users/me/project');
    expect(state.harnessService.stop).toHaveBeenCalledTimes(2);
    expect([...state.alive]).toEqual([]);
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledTimes(1);
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'coordinator',
      reason: 'user.stop',
      mode: 'explicit',
    });
  });

  it('still throws when a live process remains outside the requested scope', async () => {
    const state = setup({
      targets: [
        buildStopTargetDescriptor({
          machineId: 'machine-1',
          chatroomId: ROOM,
          role: 'coordinator',
          pid: 101,
          agentHarness: 'claude-sdk',
          workingDir: '/Users/me/project/',
        }),
        buildStopTargetDescriptor({
          machineId: 'machine-1',
          chatroomId: ROOM,
          role: 'coordinator',
          pid: 104,
          agentHarness: 'claude-sdk',
          workingDir: '/Users/me/other-project',
        }),
      ],
      alivePids: [101, 104],
    });
    await expect(state.run('/Users/me/project')).rejects.toThrow('chatroom stop failed');
    expect(state.alive.has(104)).toBe(true);
    expect(state.harnessService.stop).not.toHaveBeenCalled();
    expect(state.nativeDelivery.stopRole).not.toHaveBeenCalled();
  });

  it('a marked team switch stops the same role in every directory', async () => {
    const state = setup({
      targets: [
        buildStopTargetDescriptor({
          machineId: 'machine-1',
          chatroomId: ROOM,
          role: 'builder',
          pid: 201,
          agentHarness: 'claude-sdk',
          workingDir: '/Users/me/project-a',
        }),
        buildStopTargetDescriptor({
          machineId: 'machine-1',
          chatroomId: ROOM,
          role: 'builder',
          pid: 202,
          agentHarness: 'claude-sdk',
          workingDir: '/Users/me/project-b',
        }),
      ],
      alivePids: [201, 202],
    });

    await state.runTeamSwitch();

    // The fence drains admitted local work before discovery.
    expect(state.awaitRoomLifecycleSettled).toHaveBeenCalledWith(ROOM);
    expect(state.harnessService.stop).toHaveBeenCalledTimes(2);
    expect([...state.alive]).toEqual([]);
    // One stopRole per affected role stops both directories and stays silent.
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledTimes(1);
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith({
      chatroomId: ROOM,
      role: 'builder',
      reason: 'user.stop',
      mode: 'explicit',
      reconcile: false,
    });
    expect(state.agentStop.stopRole).toHaveBeenCalledTimes(1);
    expect(state.agentStop.stopRole).toHaveBeenCalledWith({ chatroomId: ROOM, role: 'builder' });
  });

  it('a marked team switch does not reconcile after a successful stop and carries the proof', async () => {
    const state = setup();
    await state.runTeamSwitch('command-switch');
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: ROOM,
        role: 'coordinator',
        mode: 'explicit',
        reconcile: false,
      })
    );
    expect(state.nativeDelivery.stopRole).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: ROOM,
        role: 'architect',
        mode: 'explicit',
        reconcile: false,
      })
    );
    expect(state.lifecycleEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'chatroom_shutdown_complete',
        commandId: 'command-switch',
        stopProof: 'verified-targets',
      })
    );
  });

  it('a failed strict verification read stops the captured PID but acknowledges nothing until retry', async () => {
    const lifecycleEnqueue = vi.fn(async (_fact: unknown) => ({ success: true as const }));
    const alive = new Set<number>([55]);
    const harnessService = {
      stop: vi.fn(async (pid: number) => {
        alive.delete(pid);
      }),
      untrack: vi.fn(),
    };
    const processes = {
      kill: (pid: number, signal?: number | string) => {
        if (signal === 0 && !alive.has(pid)) {
          const error = new Error('ESRCH') as NodeJS.ErrnoException;
          error.code = 'ESRCH';
          throw error;
        }
      },
    };
    const persistedOnly = [
      {
        chatroomId: ROOM,
        role: 'builder',
        entry: { pid: 55, harness: 'claude-sdk' as const, workingDir: '/Users/me/p' },
      },
    ];
    // Strict capture and the role stop both see the persisted-only PID; the
    // strict final verification read fails. The captured PID must still be handled.
    const listAgentEntries = vi
      .fn()
      .mockResolvedValueOnce(persistedOnly)
      .mockResolvedValueOnce(persistedOnly)
      .mockRejectedValueOnce(new Error('verification read failed'));
    const persistence = {
      persistAgentPid: vi.fn(async () => {}),
      clearAgentPid: vi.fn(async () => {}),
      listAgentEntries,
    };
    const apm = new AgentProcessManager({
      lifecycleOutbox: { enqueue: lifecycleEnqueue },
      logEvent: vi.fn(async () => {}),
      agentServices: new Map([['claude-sdk', harnessService]]) as never,
      backend: { query: vi.fn(), mutation: vi.fn() },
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
    };
    const taskService = { listMachineTaskRolesForChatroom: vi.fn(async () => []) };
    const agentStop = { stopRole: vi.fn(async () => ({ released: 0, cancelledCommands: 0 })) };
    const run = () =>
      executeChatroomStopCommand({
        apm,
        command: { kind: 'team-switch', chatroomId: ROOM, commandId: 'switch-command' },
        nativeDelivery,
        taskService,
        agentStop,
        barrier: createChatroomScopeBarrier(),
        liveness: {
          isAlive: (pid: number) =>
            isProcessAliveStrict(apm.getConfirmedStopAdapterDeps().processes.kill, pid),
        },
      });

    await expect(run()).rejects.toThrow('verification read failed');
    // The captured PID was physically stopped, but no completion was emitted.
    expect(harnessService.stop).toHaveBeenCalledWith(55);
    expect([...alive]).toEqual([]);
    // The exited fact may be persisted, but no shutdown completion is emitted.
    expect(
      lifecycleEnqueue.mock.calls.some(
        ([fact]) =>
          typeof fact === 'object' &&
          fact !== null &&
          (fact as { kind?: string }).kind === 'chatroom_shutdown_complete'
      )
    ).toBe(false);

    // Repaired read: a retry emits exactly one completion.
    listAgentEntries.mockResolvedValue([]);
    await run();
    const completions = lifecycleEnqueue.mock.calls.filter(
      ([fact]) =>
        typeof fact === 'object' &&
        fact !== null &&
        'kind' in fact &&
        (fact as { kind: string }).kind === 'chatroom_shutdown_complete'
    );
    expect(completions).toHaveLength(1);
    expect(completions[0][0]).toEqual(
      expect.objectContaining({ commandId: 'switch-command', stopProof: 'verified-targets' })
    );
  });

  it('an EPERM liveness probe fails the proof and emits no completion', async () => {
    const state = setup();
    const deps = state.apm.getConfirmedStopAdapterDeps();
    // After the harness reports the stop, the confirmation probe throws EPERM
    // instead of ESRCH: absence is not established.
    const eperm = Object.assign(new Error('EPERM'), { code: 'EPERM' });
    const originalKill = deps.processes.kill;
    state.apm.getConfirmedStopAdapterDeps = () => ({
      ...deps,
      processes: {
        kill: (pid: number, signal?: number | string) => {
          if (signal === 0) throw eperm;
          originalKill(pid, signal as never);
        },
      },
    });
    // The probe is the proof: no stop attempt is required for the uncertain
    // liveness read to fail the marked completion.
    state.nativeDelivery.stopRole.mockImplementation(async () => ({ released: 0 }));
    state.harnessService.stop.mockImplementation(async () => {});

    await expect(state.runTeamSwitch('eperm-command')).rejects.toThrow(/marked agent stop failed/);
    expect(state.lifecycleEnqueue).not.toHaveBeenCalled();
  });

  it('fails the marked proof when a role stop resolves but leaves a captured target alive', async () => {
    const state = setup();
    // The role stop reports success without touching the process: the proof
    // must fail closed and emit no completion.
    state.nativeDelivery.stopRole.mockResolvedValue({ released: 0 });

    await expect(state.runTeamSwitch('alive-command')).rejects.toThrow(
      /residual live agent after marked stop room=room-1 role=coordinator pid=101/
    );
    expect(state.lifecycleEnqueue).not.toHaveBeenCalled();
    expect([...state.alive]).toEqual([101, 102]);
  });

  it('a failed marked stop throws so the same command can be retried', async () => {
    const state = setup();
    const deps = state.apm.getConfirmedStopAdapterDeps();
    state.apm.getConfirmedStopAdapterDeps = () => ({
      ...deps,
      // The force-kill fallback also fails, so the process stays alive.
      killProcessWithFallback: async () => {},
    });
    state.harnessService.stop.mockRejectedValue(new Error('kill failed'));

    await expect(state.runTeamSwitch('retry-command')).rejects.toThrow();
    expect(state.lifecycleEnqueue).not.toHaveBeenCalled();
  });
});
