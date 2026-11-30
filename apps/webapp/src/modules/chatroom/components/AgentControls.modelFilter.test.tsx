import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { RemoteTabContent, useAgentControls } from './AgentControls';
import type { AgentConfig, MachineInfo, SendCommandFn } from '../types/machine';

vi.mock('../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({
    workspaces: [
      {
        machineId: 'a',
        workingDir: '/wa',
        id: 'a::/wa',
        hostname: '',
        machineAlias: undefined,
        agentRoles: [],
        _registryId: 'r1',
      },
    ],
    isLoading: false,
    removeWorkspace: vi.fn(),
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionQuery: () => undefined,
}));

// The machine's catalog has settled and is empty, so the model field reads "No models available".
vi.mock('../../../hooks/useMachineModels', () => ({
  useMachineModels: () => ({ availableModels: {}, isLoading: false }),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      requestStop: 'agents:requestStop',
      requestStopAll: 'agents:requestStopAll',
    },
    machineConfigFavorites: {
      getMachineConfigFavorites: 'machineConfigFavorites:getMachineConfigFavorites',
      setMachineConfigFavorites: 'machineConfigFavorites:setMachineConfigFavorites',
    },
    machines: {
      getMachineModels: 'machines:getMachineModels',
      getMachineModelFilters: 'machines:getMachineModelFilters',
      upsertMachineModelFilters: 'machines:upsertMachineModelFilters',
      requestCapabilitiesRefresh: 'machines:requestCapabilitiesRefresh',
      getCapabilitiesRefreshBatch: 'machines:getCapabilitiesRefreshBatch',
    },
  },
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

function mkMachine(id: string, hostname: string): MachineInfo {
  return {
    machineId: id,
    hostname,
    os: 'linux',
    availableHarnesses: ['cursor-sdk'],
    harnessVersions: {},
  };
}

function RunningModelFilterHarness({
  runningAgentConfig,
  runtimeIsRunning = false,
}: {
  runningAgentConfig?: AgentConfig;
  runtimeIsRunning?: boolean;
}) {
  const machines = [mkMachine('a', 'host-a')];
  const controls = useAgentControls({
    roomSupportedHarnesses: null,
    role: 'builder',
    chatroomId: 'jd7testchatroom0000000000000001' as Id<'chatroom_rooms'>,
    connectedMachines: machines,
    agentConfigs: runningAgentConfig ? [runningAgentConfig] : [],
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigHarness: 'cursor-sdk',
    teamConfigMachineId: 'a',
    runtimeIsRunning,
  });
  return (
    <RemoteTabContent
      controls={controls}
      connectedMachines={machines}
      isLoadingMachines={false}
      daemonStartCommand="chatroom daemon"
      chatroomId="jd7testchatroom0000000000000001"
      role="builder"
    />
  );
}

describe('ModelFilter visibility while agent is running', () => {
  it('renders the model filter trigger when an agent is running', async () => {
    render(
      <RunningModelFilterHarness
        runningAgentConfig={{
          machineId: 'a',
          hostname: 'host-a',
          role: 'builder',
          agentType: 'cursor-sdk',
          workingDir: '/workspace',
          model: 'openai/gpt-4o',
          spawnedAgentPid: 12345,
          availableHarnesses: ['cursor-sdk'],
          updatedAt: Date.now(),
        }}
      />
    );

    const filterBtn = await waitFor(() => screen.getByTitle('Configure visible models'));
    const stop = screen.getByRole('button', { name: 'Stop Agent' });
    const restart = screen.getByRole('button', { name: 'Restart Agent' });

    expect(filterBtn).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Configuration' })).not.toBeInTheDocument();
    expect(filterBtn.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stop.compareDocumentPosition(restart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the filter button is clickable when agent is running', async () => {
    const user = userEvent.setup();
    render(
      <RunningModelFilterHarness
        runningAgentConfig={{
          machineId: 'a',
          hostname: 'host-a',
          role: 'builder',
          agentType: 'cursor-sdk',
          workingDir: '/workspace',
          model: 'openai/gpt-4o',
          spawnedAgentPid: 12345,
          availableHarnesses: ['cursor-sdk'],
          updatedAt: Date.now(),
        }}
      />
    );

    const filterBtn = await waitFor(() => screen.getByTitle('Configure visible models'));
    // Clicking should not throw — triggers the filter panel
    await expect(user.click(filterBtn)).resolves.not.toThrow();
  });

  it('uses daemon status to show stop controls without a legacy PID field', async () => {
    render(
      <RunningModelFilterHarness
        runtimeIsRunning
        runningAgentConfig={{
          machineId: 'a',
          hostname: 'host-a',
          role: 'builder',
          agentType: 'cursor-sdk',
          workingDir: '/workspace',
          model: 'openai/gpt-4o',
          availableHarnesses: ['cursor-sdk'],
          updatedAt: Date.now(),
        }}
      />
    );

    expect(await waitFor(() => screen.getByTitle('Stop Agent'))).toBeInTheDocument();
  });

  it('keeps an unavailable model selector visible and disabled while stopped', async () => {
    const user = userEvent.setup();
    render(<RunningModelFilterHarness />);

    const modelLabel = await screen.findByText('No models available', { exact: true });
    const selector = modelLabel.closest('button');
    const start = screen.getByRole('button', { name: 'Start Agent' });

    expect(selector).not.toBeNull();
    expect(selector).toBeDisabled();
    expect(
      selector!.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await user.click(selector!);
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  });

  it('keeps an unavailable model slot visible while running', async () => {
    render(
      <RunningModelFilterHarness
        runtimeIsRunning
        runningAgentConfig={{
          machineId: 'a',
          hostname: 'host-a',
          role: 'builder',
          agentType: 'cursor-sdk',
          workingDir: '/workspace',
          model: 'openai/gpt-4o',
          availableHarnesses: ['cursor-sdk'],
          updatedAt: Date.now(),
        }}
      />
    );

    expect(await screen.findByText('No models available', { exact: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop Agent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart Agent' })).toBeInTheDocument();
  });
});
