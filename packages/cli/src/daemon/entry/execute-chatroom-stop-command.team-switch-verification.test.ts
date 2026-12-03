/**
 * Regression: a marked team-switch stop stops a live in-memory slot, then runs
 * strict discovery again. Before the fix, `resetSlotAfterStop` left `harness` on
 * the idle slot, so strict discovery threw `invalid in-memory stop descriptor`
 * and the `chatroom_shutdown_complete` proof was never enqueued.
 *
 * This is the end-to-end seam: the real `AgentProcessManager`, the real stop
 * pipeline, and fakes only at ports (harness service, OS process table,
 * persistence, lifecycle outbox, native delivery).
 */
import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, it, vi } from 'vitest';

import { executeChatroomStopCommand } from './execute-chatroom-stop-command.js';
import { AgentProcessManager } from '../services/agent-process-service/index.js';

const ROOM = 'room-1';
const ROLE = 'builder';
const PID = 4242;

function setup() {
  const alive = new Set<number>([PID]);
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
    }),
    isAlive: vi.fn((pid: number) => alive.has(pid)),
    getTrackedProcesses: vi.fn(() => []),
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
  const persistence = {
    persistAgentPid: vi.fn(async () => {}),
    clearAgentPid: vi.fn(async () => {}),
    listAgentEntries: vi.fn(async () => []),
  };
  const apm = new AgentProcessManager({
    lifecycleOutbox: { enqueue: lifecycleEnqueue },
    logEvent: vi.fn(async () => {}),
    agentServices: new Map([['opencode-sdk', harnessService]]) as never,
    backend: {
      query: vi.fn(async () => ({
        prompt: true,
        rolePrompt: 'You are a builder',
        initialMessage: 'Start working',
      })),
      mutation: vi.fn(async () => ({ allowed: true })),
    },
    sessionId: 'session-1',
    machineId: 'machine-1',
    processes,
    clock: { delay: vi.fn(async () => {}), now: () => 1 },
    fs: { stat: vi.fn(async () => ({ isDirectory: () => true })) },
    persistence: persistence as never,
    spawning: { shouldAllowSpawn: () => ({ allowed: true }) },
    convexUrl: 'http://test:3210',
  });
  const nativeDelivery = {
    prepareRoleRecovery: vi.fn(async () => {}),
    recoverStoppedRole: vi.fn(async () => {}),
  };
  const taskService = { listMachineTaskRolesForChatroom: vi.fn(async () => []) };
  const runSerializedForAgent = vi.fn(async (_key, _options, operation) =>
    operation({}, { signal: new AbortController().signal })
  );

  return {
    alive,
    apm,
    harnessService,
    lifecycleEnqueue,
    nativeDelivery,
    run: () =>
      executeChatroomStopCommand({
        apm,
        chatroomId: ROOM,
        commandId: 'switch-command',
        teamSwitch: true,
        runSerializedForAgent,
        nativeDelivery,
        taskService,
      } as never),
  };
}

describe('executeChatroomStopCommand marked team-switch verification', () => {
  it('emits verified-targets after stopping a live in-memory slot', async () => {
    const state = setup();
    await state.apm.ensureRunning({
      chatroomId: ROOM,
      role: ROLE,
      agentHarness: 'opencode-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/test',
      reason: AgentStartReasonCode.USER_START,
      wantResume: true,
    } as never);
    expect(state.apm.getSlot(ROOM, ROLE)).toMatchObject({ state: 'running', pid: PID });

    await state.run();

    expect(state.harnessService.stop).toHaveBeenCalledWith(PID);
    expect([...state.alive]).toEqual([]);
    const completions = state.lifecycleEnqueue.mock.calls.filter(
      ([fact]) =>
        typeof fact === 'object' &&
        fact !== null &&
        'kind' in fact &&
        (fact as { kind: string }).kind === 'chatroom_shutdown_complete'
    );
    expect(completions).toHaveLength(1);
    expect(completions[0][0]).toEqual(
      expect.objectContaining({
        commandId: 'switch-command',
        stopProof: 'verified-targets',
      })
    );
  });
});
