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
  emitAgentStartFailed = vi.fn(async () => undefined)
): { deps: RequestStartAgentDeps; emitAgentStartFailed: ReturnType<typeof vi.fn> } {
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
      isValidStartReason: isAgentStartReason,
    },
    emitAgentStartFailed,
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
});
