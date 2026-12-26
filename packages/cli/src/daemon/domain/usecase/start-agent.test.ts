import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { describe, expect, it, vi } from 'vitest';

import { startAgent, type StartAgentDeps, type StartAgentInput } from './start-agent.js';
import { AGENT_START_DISPOSITION } from '../entities/agent-slot.js';

const baseInput: StartAgentInput = {
  commandId: 'cmd-1',
  chatroomId: 'room-1',
  role: 'builder',
  agentHarness: 'cursor-sdk',
  model: 'gpt-4',
  workingDir: '/workspace',
  reason: AgentStartReasonCode.USER_START,
  deadline: Date.now() + 60_000,
  wantResume: true,
};

function makeDeps(overrides?: Partial<StartAgentDeps>): StartAgentDeps {
  return {
    agentProcessManager: {
      startAgent: vi.fn().mockResolvedValue({ disposition: AGENT_START_DISPOSITION.STARTED }),
    },
    session: {
      sessionId: 'sess-1',
      machineId: 'machine-1',
      hostname: 'host-1',
      emitAgentStartFailed: vi.fn().mockResolvedValue(undefined),
      registerWorkspace: vi.fn().mockResolvedValue(undefined),
    },
    now: () => Date.now(),
    log: vi.fn(),
    ...overrides,
  };
}

describe('startAgent', () => {
  it('skips ensureRunning when deadline expired', async () => {
    const deps = makeDeps({ now: () => Date.now() + 1000 });
    const startSpy = vi.fn();
    deps.agentProcessManager.startAgent = startSpy;

    await startAgent(deps, { ...baseInput, deadline: Date.now() - 1 });

    expect(startSpy).not.toHaveBeenCalled();
  });

  it('registers workspace on success', async () => {
    const deps = makeDeps();

    await startAgent(deps, baseInput);

    expect(deps.agentProcessManager.startAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'builder',
        wantResume: true,
      })
    );
    expect(deps.session.registerWorkspace).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      workingDir: '/workspace',
      registeredBy: 'builder',
    });
    expect(deps.session.emitAgentStartFailed).not.toHaveBeenCalled();
  });

  it('skips registerWorkspace when ensureRunning reports already_started', async () => {
    const deps = makeDeps();
    deps.agentProcessManager.startAgent = vi
      .fn()
      .mockResolvedValue({ disposition: AGENT_START_DISPOSITION.ALREADY_STARTED });

    await startAgent(deps, baseInput);

    expect(deps.session.registerWorkspace).not.toHaveBeenCalled();
  });

  it.each([
    ['started', { disposition: AGENT_START_DISPOSITION.STARTED }],
    ['start_in_progress', { disposition: AGENT_START_DISPOSITION.START_IN_PROGRESS }],
    ['absent disposition', {}],
    ['legacy void', undefined],
  ])('registers workspace for a %s outcome', async (_label, outcome) => {
    const deps = makeDeps();
    deps.agentProcessManager.startAgent = vi.fn().mockResolvedValue(outcome);

    await startAgent(deps, baseInput);

    expect(deps.session.registerWorkspace).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      workingDir: '/workspace',
      registeredBy: 'builder',
    });
  });

  it('emits startFailed when startAgent fails', async () => {
    const deps = makeDeps();
    deps.agentProcessManager.startAgent = vi.fn().mockRejectedValue(new Error('rate limited'));

    await startAgent(deps, baseInput);

    expect(deps.session.emitAgentStartFailed).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      error: 'rate limited',
    });
    expect(deps.session.registerWorkspace).not.toHaveBeenCalled();
  });
});
