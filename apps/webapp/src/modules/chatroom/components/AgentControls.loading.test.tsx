import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteTabContent, useAgentControls } from './AgentControls';
import { CAPABILITIES_REFRESH_HINT } from '../direct-harness/components/harness-selectors/select-empty-states';
import type { AgentConfig, AgentHarness, MachineInfo, SendCommandFn } from '../types/machine';

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-a';
const GATEWAY_MODEL = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';
const UNAVAILABLE_MODEL_LABEL =
  'Selected model is unavailable — check the AI Gateway or choose another model';
const GATEWAY_WARNING =
  'AI Gateway is not available for chatroom-local-ai-gateway/deepseek-v4.1-flash. Open the AI Gateway app to check its status, or choose an opencode-go model.';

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

function mkSavedGatewayConfig(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    machineId: MACHINE_ID,
    hostname: 'host-a',
    role: 'builder',
    agentType: 'claude-sdk',
    workingDir: '/workspace',
    model: GATEWAY_MODEL,
    availableHarnesses: ['claude-sdk'],
    updatedAt: 1,
    ...overrides,
  };
}

function PendingPanel({
  harnesses,
  agentConfigs = [],
}: {
  harnesses: AgentHarness[];
  agentConfigs?: AgentConfig[];
}) {
  const machines = [mkMachine(harnesses)];
  const controls = useAgentControls({
    role: 'builder',
    chatroomId: CHATROOM_ID as never,
    connectedMachines: machines,
    agentConfigs,
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigMachineId: MACHINE_ID,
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

  it('shows a pending model label until the catalog resolves', async () => {
    machineModels.current = { availableModels: {}, isLoading: true };
    render(<PendingPanel harnesses={['claude-sdk']} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Claude (SDK)')
    );
    expect(screen.getByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText('No models available')).toBeNull();
  });

  it('shows No models available once the catalog settles empty', async () => {
    render(<PendingPanel harnesses={['claude-sdk']} />);

    expect(await screen.findByText('No models available', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('explains a settled machine with no harnesses on the disabled picker', async () => {
    render(<PendingPanel harnesses={[]} />);

    const trigger = await screen.findByRole('button', { name: 'No harnesses available' });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute('title', CAPABILITIES_REFRESH_HINT);
  });

  it('shows loading instead of a gateway warning for a running saved gateway model', async () => {
    machineModels.current = { availableModels: {}, isLoading: true };
    render(
      <PendingPanel
        harnesses={['claude-sdk']}
        agentConfigs={[mkSavedGatewayConfig({ spawnedAgentPid: 4242 })]}
      />
    );

    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();
    expect(screen.queryByText('No models available')).toBeNull();
    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();
  });

  it('keeps the picker loading without a gateway warning for a saved gateway model', async () => {
    machineModels.current = { availableModels: {}, isLoading: true };
    render(<PendingPanel harnesses={['claude-sdk']} agentConfigs={[mkSavedGatewayConfig()]} />);

    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();
  });

  it('shows the gateway warning and unavailable indicator once the catalog settles without it', async () => {
    machineModels.current = {
      availableModels: { 'claude-sdk': ['opencode-go/deepseek-v4.1-flash[thinking=high]'] },
      isLoading: false,
    };
    render(<PendingPanel harnesses={['claude-sdk']} agentConfigs={[mkSavedGatewayConfig()]} />);

    expect(await screen.findByText(GATEWAY_WARNING)).toBeInTheDocument();
    expect(screen.getByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('shows no gateway warning or unavailable indicator once the settled catalog includes it', async () => {
    machineModels.current = {
      availableModels: {
        'claude-sdk': ['opencode-go/deepseek-v4.1-flash[thinking=high]', GATEWAY_MODEL],
      },
      isLoading: false,
    };
    render(<PendingPanel harnesses={['claude-sdk']} agentConfigs={[mkSavedGatewayConfig()]} />);

    expect(await screen.findByTitle('Select model')).toHaveTextContent(
      'Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('shows the running saved gateway model without a warning once the settled catalog includes it', async () => {
    machineModels.current = {
      availableModels: { 'claude-sdk': [GATEWAY_MODEL] },
      isLoading: false,
    };
    render(
      <PendingPanel
        harnesses={['claude-sdk']}
        agentConfigs={[mkSavedGatewayConfig({ spawnedAgentPid: 4242 })]}
      />
    );

    expect(
      await screen.findByText('Chatroom Local AI Gateway / Deepseek V4.1 Flash')
    ).toBeInTheDocument();
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('does not claim the harness has no models while the catalog loads', async () => {
    machineModels.current = { availableModels: {}, isLoading: true };
    render(
      <PendingPanel
        harnesses={['opencode-sdk']}
        agentConfigs={[mkSavedGatewayConfig({ agentType: 'opencode-sdk' })]}
      />
    );

    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByTestId('harness-model-hint')).toBeNull();
    expect(screen.queryByText(/has no models on this machine/)).toBeNull();
  });
});
