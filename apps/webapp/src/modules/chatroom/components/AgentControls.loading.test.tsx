import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteTabContent, useAgentControls } from './AgentControls';
import { CAPABILITIES_REFRESH_HINT } from '../direct-harness/components/harness-selectors/select-empty-states';
import type { AgentConfig, AgentHarness, MachineInfo, SendCommandFn } from '../types/machine';

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-a';
const MACHINE_B_ID = 'machine-b';
const GATEWAY_MODEL = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';
const UNAVAILABLE_MODEL_LABEL =
  'Selected model is unavailable — check the AI Gateway or choose another model';
const GATEWAY_WARNING =
  'AI Gateway is not available for chatroom-local-ai-gateway/deepseek-v4.1-flash. Open the AI Gateway app to check its status, or choose an opencode-go model.';
const DIRECT_MODEL = 'opencode-go/deepseek-v4.1-flash[thinking=high]';

type MachineModelsSnapshot = {
  availableModels: Record<string, string[]>;
  isLoading: boolean;
};

/** The machine catalog and its pending flag, keyed by machineId. */
const machineModels = vi.hoisted(() => ({
  byMachine: {} as Record<string, MachineModelsSnapshot>,
  fallback: { availableModels: {} as Record<string, string[]>, isLoading: false },
}));

function setMachineModels(machineId: string, snapshot: Partial<MachineModelsSnapshot>): void {
  machineModels.byMachine[machineId] = {
    availableModels: snapshot.availableModels ?? {},
    isLoading: snapshot.isLoading ?? false,
  };
}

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
  useMachineModels: (machineId?: string) =>
    (machineId && machineModels.byMachine[machineId]) || machineModels.fallback,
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

function mkMachine(
  availableHarnesses: AgentHarness[],
  machineId = MACHINE_ID,
  hostname = 'host-a'
): MachineInfo {
  return {
    machineId,
    hostname,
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
  harnesses = ['claude-sdk'],
  machines,
  agentConfigs = [],
  configurationLoading = false,
  harnessesLoading = false,
}: {
  harnesses?: AgentHarness[];
  machines?: MachineInfo[];
  agentConfigs?: AgentConfig[];
  configurationLoading?: boolean;
  harnessesLoading?: boolean;
}) {
  const resolvedMachines = machines ?? [mkMachine(harnesses)];
  const controls = useAgentControls({
    role: 'builder',
    chatroomId: CHATROOM_ID as never,
    connectedMachines: resolvedMachines,
    agentConfigs,
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigMachineId: MACHINE_ID,
    configurationLoading,
    harnessesLoading,
  });
  return (
    <RemoteTabContent
      controls={controls}
      connectedMachines={resolvedMachines}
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
    machineModels.byMachine = {};
  });

  it('shows a pending model label until the catalog resolves', async () => {
    setMachineModels(MACHINE_ID, { isLoading: true });
    render(<PendingPanel harnesses={['claude-sdk']} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Claude (SDK)')
    );
    expect(screen.getByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText('No models available')).toBeNull();
  });

  it('shows the model loading state while initialization is pending', async () => {
    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [DIRECT_MODEL] },
    });
    const { rerender } = render(<PendingPanel harnesses={['claude-sdk']} harnessesLoading />);

    expect(screen.getByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText('No models available')).toBeNull();

    rerender(<PendingPanel harnesses={['claude-sdk']} />);

    await waitFor(() => expect(screen.getByTitle(/^Select model/)).toBeInTheDocument());
    expect(screen.queryByText('Loading models…')).toBeNull();
    expect(screen.queryByText('No models available')).toBeNull();
  });

  it('transitions from loading to No models available on the same tree', async () => {
    setMachineModels(MACHINE_ID, { isLoading: true });
    const { rerender } = render(<PendingPanel harnesses={['claude-sdk']} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Claude (SDK)')
    );
    expect(screen.getByText('Loading models…')).toBeInTheDocument();

    setMachineModels(MACHINE_ID, { availableModels: {}, isLoading: false });
    rerender(<PendingPanel harnesses={['claude-sdk']} />);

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
    setMachineModels(MACHINE_ID, { isLoading: true });
    const agentConfigs = [mkSavedGatewayConfig({ spawnedAgentPid: 4242 })];
    const { rerender } = render(
      <PendingPanel harnesses={['claude-sdk']} agentConfigs={agentConfigs} />
    );

    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();
    expect(screen.queryByText('No models available')).toBeNull();
    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();

    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [DIRECT_MODEL] },
      isLoading: false,
    });
    rerender(<PendingPanel harnesses={['claude-sdk']} agentConfigs={agentConfigs} />);

    expect(await screen.findByText(GATEWAY_WARNING)).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('shows the gateway warning and unavailable indicator once a pending catalog settles without it', async () => {
    setMachineModels(MACHINE_ID, { isLoading: true });
    const agentConfigs = [mkSavedGatewayConfig()];
    const { rerender } = render(
      <PendingPanel harnesses={['claude-sdk']} agentConfigs={agentConfigs} />
    );

    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();

    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [DIRECT_MODEL] },
      isLoading: false,
    });
    rerender(<PendingPanel harnesses={['claude-sdk']} agentConfigs={agentConfigs} />);

    expect(await screen.findByText(GATEWAY_WARNING)).toBeInTheDocument();
    expect(screen.getByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('transitions from loading to a settled catalog that includes the saved gateway model', async () => {
    setMachineModels(MACHINE_ID, { isLoading: true });
    const agentConfigs = [mkSavedGatewayConfig()];
    const { rerender } = render(
      <PendingPanel harnesses={['claude-sdk']} agentConfigs={agentConfigs} />
    );

    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();

    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [DIRECT_MODEL, GATEWAY_MODEL] },
      isLoading: false,
    });
    rerender(<PendingPanel harnesses={['claude-sdk']} agentConfigs={agentConfigs} />);

    expect(
      await screen.findByTitle(
        'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
      )
    ).toHaveTextContent('Deepseek V4.1 Flash / Chatroom Local AI Gateway');
    expect(screen.queryByText(GATEWAY_WARNING)).toBeNull();
    expect(screen.queryByLabelText(UNAVAILABLE_MODEL_LABEL)).toBeNull();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('shows the running saved gateway model without a warning once the settled catalog includes it', async () => {
    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [GATEWAY_MODEL] },
      isLoading: false,
    });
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

  it('shows loading again when the machine selection changes', async () => {
    const machines = [
      mkMachine(['claude-sdk'], MACHINE_ID, 'host-a'),
      mkMachine(['claude-sdk'], MACHINE_B_ID, 'host-b'),
    ];
    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [DIRECT_MODEL] },
      isLoading: false,
    });
    setMachineModels(MACHINE_B_ID, { isLoading: true });

    render(<PendingPanel machines={machines} />);

    expect(await screen.findByTitle(/^Select model/)).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();

    fireEvent.click(screen.getByTitle('Select Machine'));
    fireEvent.click(await screen.findByRole('option', { name: 'host-b' }));

    expect(await screen.findByText('Loading models…')).toBeInTheDocument();
  });

  it('uses the running machine catalog when it differs from the form selection', async () => {
    const machines = [
      mkMachine(['claude-sdk'], MACHINE_ID, 'host-a'),
      mkMachine(['claude-sdk'], MACHINE_B_ID, 'host-b'),
    ];
    // The form machine has the gateway model, but the running machine does not.
    setMachineModels(MACHINE_ID, {
      availableModels: { 'claude-sdk': [GATEWAY_MODEL] },
      isLoading: false,
    });
    setMachineModels(MACHINE_B_ID, {
      availableModels: { 'claude-sdk': [DIRECT_MODEL] },
      isLoading: false,
    });
    const runningOnB = [
      mkSavedGatewayConfig({
        machineId: MACHINE_B_ID,
        hostname: 'host-b',
        spawnedAgentPid: 4242,
      }),
    ];
    const { rerender } = render(<PendingPanel machines={machines} />);

    await waitFor(() => expect(screen.getByTitle(/^Select model/)).toBeInTheDocument());
    expect(screen.queryByText('Loading models…')).toBeNull();

    rerender(<PendingPanel machines={machines} agentConfigs={runningOnB} />);

    expect(await screen.findByText(GATEWAY_WARNING)).toBeInTheDocument();
    expect(screen.queryByText('Loading models…')).toBeNull();
  });

  it('does not claim the harness has no models while the catalog loads', async () => {
    setMachineModels(MACHINE_ID, { isLoading: true });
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

  it('lists deepseek-sdk as an enabled option beside cursor-sdk', async () => {
    setMachineModels(MACHINE_ID, {
      availableModels: {
        'cursor-sdk': ['cursor-sdk/claude-sonnet'],
        'deepseek-sdk': ['deepseek-official/deepseek-flash'],
      },
    });
    render(<PendingPanel harnesses={['deepseek-sdk', 'cursor-sdk']} />);

    const trigger = await screen.findByTitle('Select Harness');
    await waitFor(() => expect(trigger).toHaveTextContent('DeepSeek (SDK)'));
    expect(screen.queryByTestId('direct-harness-only-notice')).toBeNull();
    fireEvent.click(trigger);

    expect(await screen.findByRole('option', { name: /DeepSeek \(SDK\)/ })).toBeEnabled();
    const cursor = screen.getByRole('option', { name: 'Cursor (SDK)' });
    expect(cursor).toBeEnabled();
    fireEvent.click(cursor);
    expect(trigger).toHaveTextContent('Cursor (SDK)');

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: /DeepSeek \(SDK\)/ }));
    expect(trigger).toHaveTextContent('DeepSeek (SDK)');
    expect(screen.queryByText('No harnesses found.')).toBeNull();
  });

  it('selects DeepSeek (SDK) when it is the only reported harness', async () => {
    render(<PendingPanel harnesses={['deepseek-sdk']} />);

    const trigger = await screen.findByRole('button', { name: 'Select Harness' });
    await waitFor(() => expect(trigger).toHaveTextContent('DeepSeek (SDK)'));
    expect(trigger).toBeEnabled();
    fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: /DeepSeek \(SDK\)/ })).toBeEnabled();
    expect(screen.queryByTestId('direct-harness-only-notice')).toBeNull();
  });

  it('keeps the empty state when no harness is reported', async () => {
    render(<PendingPanel harnesses={[]} />);

    const trigger = await screen.findByRole('button', { name: 'No harnesses available' });
    expect(trigger).toBeDisabled();
  });

  it('shows loading while deepseek-sdk is reported and capabilities load', async () => {
    render(<PendingPanel harnesses={['deepseek-sdk']} harnessesLoading />);

    const trigger = await screen.findByRole('button', { name: 'Select Harness' });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveTextContent('Loading harnesses…');
    expect(screen.queryByRole('button', { name: 'No harnesses available' })).toBeNull();
  });
});
