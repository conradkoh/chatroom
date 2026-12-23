import {
  AgentStartReasonCode,
  isAgentStartReason,
} from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, test, vi } from 'vitest';

import {
  requestStartAgent,
  type RequestStartAgentDeps,
  type RequestStartAgentEvent,
} from './request-start-agent.js';
import { AGENT_SLOT_STATE, type AgentSlotState } from '../entities/agent-slot.js';

// ─── Helper ──────────────────────────────────────────────────────────────────

function createEvent(overrides?: Partial<RequestStartAgentEvent>): RequestStartAgentEvent {
  return {
    _id: 'test-id-123',
    chatroomId: 'test-chatroom',
    role: 'builder',
    agentHarness: 'opencode-sdk',
    model: 'gpt-4',
    workingDir: '/tmp/test',
    reason: AgentStartReasonCode.USER_START,
    deadline: Date.now() + 60_000,
    wantResume: true,
    ...overrides,
  };
}

function createDeps(
  startAgent: ReturnType<typeof vi.fn>,
  options: {
    emitAgentStartFailed?: (args: {
      chatroomId: string;
      role: string;
      error: string;
    }) => Promise<void>;
    slot?: { state: AgentSlotState; pid?: number | undefined } | undefined;
    restart?: (event: RequestStartAgentEvent) => Promise<void>;
  } = {}
): {
  deps: RequestStartAgentDeps;
  emitAgentStartFailed: ReturnType<typeof vi.fn>;
  restart: ReturnType<typeof vi.fn>;
} {
  const emitAgentStartFailed = vi.fn(options.emitAgentStartFailed ?? (async () => undefined));
  const restart = vi.fn(options.restart ?? (async () => undefined));
  return {
    deps: {
      agentProcessManager: {
        startAgent: startAgent as RequestStartAgentDeps['agentProcessManager']['startAgent'],
      },
      session: {
        sessionId: 'test-session',
        machineId: 'test-machine',
        hostname: 'test-host',
        emitAgentStartFailed,
        registerWorkspace: vi.fn(async () => undefined),
      },
      slot: {
        getSlot: () => options.slot,
      },
      restart,
      isValidStartReason: isAgentStartReason,
    },
    emitAgentStartFailed,
    restart,
  };
}

describe('requestStartAgent', () => {
  test('skips expired events without calling startAgent', async () => {
    const startSpy = vi.fn().mockResolvedValue({ status: 'succeeded' });
    const { deps } = createDeps(startSpy);
    const event = createEvent({ deadline: Date.now() - 1000 });

    await requestStartAgent(deps, event);

    expect(startSpy).not.toHaveBeenCalled();
  });

  test('calls startAgent for valid (non-expired) events', async () => {
    const startSpy = vi.fn().mockResolvedValue({ status: 'succeeded' });
    const { deps } = createDeps(startSpy);
    const event = createEvent();

    await requestStartAgent(deps, event);

    expect(startSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: event.chatroomId,
        role: event.role,
        wantResume: true,
      })
    );
  });

  test('rejects an unknown wire reason before startAgent and reports the failure', async () => {
    const startSpy = vi.fn().mockResolvedValue({ status: 'succeeded' });
    const { deps, emitAgentStartFailed } = createDeps(startSpy);
    const event = createEvent({ reason: 'unknown.reason' });

    await requestStartAgent(deps, event);

    expect(startSpy).not.toHaveBeenCalled();
    expect(emitAgentStartFailed).toHaveBeenCalledTimes(1);
    expect(emitAgentStartFailed).toHaveBeenCalledWith({
      chatroomId: event.chatroomId,
      role: event.role,
      error: 'Invalid agent start reason: unknown.reason',
    });
  });

  test('reports the failure when startAgent rejects', async () => {
    const startSpy = vi.fn().mockRejectedValue(new Error('rate_limited'));
    const { deps, emitAgentStartFailed } = createDeps(startSpy);
    const event = createEvent();

    await requestStartAgent(deps, event);

    expect(emitAgentStartFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: event.chatroomId,
        role: event.role,
        error: 'rate_limited',
      })
    );
  });

  test('restarts a running slot for a user restart reason without a plain start', async () => {
    const startSpy = vi.fn().mockResolvedValue({ status: 'succeeded' });
    const { deps, restart } = createDeps(startSpy, {
      slot: { state: AGENT_SLOT_STATE.RUNNING, pid: 4242 },
    });
    const event = createEvent({ reason: AgentStartReasonCode.USER_RESTART });

    await requestStartAgent(deps, event);

    expect(restart).toHaveBeenCalledWith(event);
    expect(startSpy).not.toHaveBeenCalled();
  });

  test.each<[string, { state: AgentSlotState; pid?: number | undefined } | undefined]>([
    ['no slot', undefined],
    ['idle', { state: AGENT_SLOT_STATE.IDLE }],
    ['spawning', { state: AGENT_SLOT_STATE.SPAWNING }],
    ['stopping', { state: AGENT_SLOT_STATE.STOPPING, pid: 4242 }],
    ['running without a pid', { state: AGENT_SLOT_STATE.RUNNING }],
  ])('no-ops a user restart for a slot that is not started (%s)', async (_label, slot) => {
    const startSpy = vi.fn().mockResolvedValue({ status: 'succeeded' });
    const { deps, restart } = createDeps(startSpy, { slot });
    const event = createEvent({ reason: AgentStartReasonCode.USER_RESTART });

    await requestStartAgent(deps, event);

    expect(restart).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();
  });

  test('delegates a user start on a running slot to the process manager no-op', async () => {
    const startSpy = vi.fn().mockResolvedValue({ status: 'succeeded' });
    const { deps, restart } = createDeps(startSpy, {
      slot: { state: AGENT_SLOT_STATE.RUNNING, pid: 4242 },
    });
    const event = createEvent({ reason: AgentStartReasonCode.USER_START });

    await requestStartAgent(deps, event);

    expect(restart).not.toHaveBeenCalled();
    expect(startSpy).toHaveBeenCalledOnce();
  });
});
