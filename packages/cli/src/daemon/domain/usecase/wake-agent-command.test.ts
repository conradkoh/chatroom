/**
 * `agent_wake` handler tests.
 *
 * Ports are substituted: the applied configuration map, the local slot view,
 * and the start port. The daemon decides wake or no-op per role.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AgentConfigEntry, AgentConfigState } from './reconcile-agent-config-inbox.js';
import { wakeAgentCommand, type WakeAgentCommandDeps } from './wake-agent-command.js';
import type { AgentSlotState } from '../entities/agent-slot.js';

const EVENT = {
  _id: 'wake-1',
  chatroomId: 'room-1',
  workspaceId: 'workspace-1',
  workingDir: '/repo/wake',
  roles: ['builder', 'coordinator'],
  deadline: Date.now() + 60_000,
};

function createDeps(overrides: Partial<WakeAgentCommandDeps> = {}) {
  const startAgent = vi.fn(async () => undefined);
  const registerWorkspace = vi.fn(async () => undefined);
  const emitAgentStartFailed = vi.fn(async () => undefined);
  const configGet = vi.fn(
    (_chatroomId: string, role: string, workingDir?: string): AgentConfigEntry => ({
      agentHarness: 'opencode-sdk',
      model: `${role}-model`,
      workingDir: workingDir ?? '/repo/wake',
    })
  );
  const configState = vi.fn((): AgentConfigState => 'ready');
  const getSlot = vi.fn((): { readonly state: AgentSlotState } | undefined => ({ state: 'idle' }));
  const deps: WakeAgentCommandDeps = {
    config: { get: configGet, state: configState },
    slots: { getSlot },
    start: {
      agentProcessManager: { startAgent },
      session: {
        sessionId: 'session-1',
        machineId: 'machine-1',
        hostname: 'test-host',
        emitAgentStartFailed,
        registerWorkspace,
      },
    },
    now: () => 1_000,
    log: () => undefined,
    ...overrides,
  };
  return { deps, spies: { startAgent, registerWorkspace, configGet, configState, getSlot } };
}

describe('wakeAgentCommand', () => {
  it('starts every role from its applied configuration', async () => {
    const { deps, spies } = createDeps();

    await wakeAgentCommand(deps, EVENT);

    expect(spies.configState).toHaveBeenCalledWith('room-1', 'builder', '/repo/wake');
    expect(spies.startAgent).toHaveBeenCalledTimes(2);
    expect(spies.startAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'builder',
        agentHarness: 'opencode-sdk',
        model: 'builder-model',
        workingDir: '/repo/wake',
        reason: 'user.start',
      })
    );
    expect(spies.startAgent).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'coordinator', model: 'coordinator-model' })
    );
  });

  it('skips a role whose configuration is not applied yet', async () => {
    const { deps, spies } = createDeps();
    spies.configState.mockReturnValue('syncing');

    await wakeAgentCommand(deps, EVENT);

    expect(spies.startAgent).not.toHaveBeenCalled();
  });

  it('skips a role with no applied configuration', async () => {
    const { deps, spies } = createDeps();
    spies.configState.mockReturnValue('absent');

    await wakeAgentCommand(deps, EVENT);

    expect(spies.startAgent).not.toHaveBeenCalled();
  });

  it('no-ops a slot that is already running', async () => {
    const { deps, spies } = createDeps();
    spies.getSlot.mockReturnValue({ state: 'running' });

    await wakeAgentCommand(deps, EVENT);

    expect(spies.startAgent).not.toHaveBeenCalled();
  });

  it('skips an expired wake action', async () => {
    const { deps, spies } = createDeps();

    await wakeAgentCommand(deps, { ...EVENT, deadline: 500 });

    expect(spies.startAgent).not.toHaveBeenCalled();
  });

  it('never starts the reserved human user role', async () => {
    const { deps, spies } = createDeps();

    await wakeAgentCommand(deps, { ...EVENT, roles: ['user'] });

    expect(spies.startAgent).not.toHaveBeenCalled();
  });

  it.each(['spawning', 'running', 'stopping'] as const)('no-ops a %s slot', async (state) => {
    const { deps, spies } = createDeps();
    spies.getSlot.mockReturnValue({ state });

    await wakeAgentCommand(deps, EVENT);

    expect(spies.startAgent).not.toHaveBeenCalled();
  });

  it('normalizes the role case and surrounding space before the lookup and start', async () => {
    const { deps, spies } = createDeps();

    await wakeAgentCommand(deps, { ...EVENT, roles: [' Builder '] });

    expect(spies.configState).toHaveBeenCalledWith('room-1', 'builder', '/repo/wake');
    expect(spies.startAgent).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'builder', workingDir: '/repo/wake' })
    );
  });
});
