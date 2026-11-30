import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RoomHarnessContract } from './agent-controls/harnessSource';
import { RemoteTabContent, useAgentControls } from './AgentControls';
import { CAPABILITIES_REFRESH_HINT } from '../direct-harness/components/harness-selectors/select-empty-states';
import type { AgentHarness, MachineInfo, SendCommandFn } from '../types/machine';

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-a';

/** The machine catalog and its pending flag. */
const machineModels = vi.hoisted(() => ({
  current: { availableModels: {} as Record<string, string[]>, isLoading: false },
}));

vi.mock('../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({ workspaces: [], isLoading: false, removeWorkspace: vi.fn() }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionQuery: () => null,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: { requestStop: 'agents:requestStop', requestStopAll: 'agents:requestStopAll' },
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

vi.mock('../../../hooks/useMachineModels', () => ({
  useMachineModels: () => machineModels.current,
}));

vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => true }));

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

function mkMachine(availableHarnesses: AgentHarness[]): MachineInfo {
  return {
    machineId: MACHINE_ID,
    hostname: 'host-a',
    os: 'linux',
    availableHarnesses,
    harnessVersions: {},
  };
}

function PendingPanel({
  harnesses,
  roomSupportedHarnesses,
}: {
  harnesses: AgentHarness[];
  roomSupportedHarnesses: RoomHarnessContract;
}) {
  const machines = [mkMachine(harnesses)];
  const controls = useAgentControls({
    role: 'builder',
    chatroomId: CHATROOM_ID as never,
    connectedMachines: machines,
    agentConfigs: [],
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigMachineId: MACHINE_ID,
    roomSupportedHarnesses,
  });
  return (
    <RemoteTabContent
      controls={controls}
      connectedMachines={machines}
      isLoadingMachines={false}
      daemonStartCommand="chatroom daemon"
      chatroomId={CHATROOM_ID}
      role="builder"
    />
  );
}

describe('AgentControls pending field labels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    machineModels.current = { availableModels: {}, isLoading: false };
  });

  it('shows a pending harness label until the room contract resolves', async () => {
    render(<PendingPanel harnesses={['claude-sdk']} roomSupportedHarnesses={undefined} />);

    const trigger = await screen.findByTitle('Select Harness');
    expect(trigger).toHaveTextContent('Loading harnesses…');
    expect(trigger).toBeDisabled();
  });

  it('shows a pending model label until the catalog resolves', async () => {
    machineModels.current = { availableModels: {}, isLoading: true };
    render(<PendingPanel harnesses={['claude-sdk']} roomSupportedHarnesses={null} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Claude (SDK)')
    );
    expect(screen.getByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText('No models available')).toBeNull();
  });

  it('shows No models available once the catalog settles empty', async () => {
    render(<PendingPanel harnesses={['claude-sdk']} roomSupportedHarnesses={null} />);

    expect(await screen.findByText('No models available', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('explains a settled machine with no harnesses on the disabled picker', async () => {
    render(<PendingPanel harnesses={[]} roomSupportedHarnesses={null} />);

    const trigger = await screen.findByRole('button', { name: 'No harnesses available' });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute('title', CAPABILITIES_REFRESH_HINT);
  });
});
