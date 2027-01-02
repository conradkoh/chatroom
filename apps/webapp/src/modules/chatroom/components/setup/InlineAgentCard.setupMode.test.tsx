import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SetupPresetOverride } from './setupPresetApply';
import type { AgentConfig, MachineInfo, SendCommandFn } from '../../types/machine';
import { AgentControlDataProvider } from '../AgentPanel/AgentControlDataContext';
import { InlineAgentCard } from '../AgentPanel/InlineAgentCard';

vi.mock('../../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({
    workspaces: [],
    isLoading: false,
    removeWorkspace: vi.fn(),
  }),
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({
    chatroomId: 'jd7testchatroom0000000000000001',
    workspaces: [],
    activeWorkspace: {
      _registryId: 'workspace-setup-test',
      machineId: 'machine-setup-test',
      workingDir: '/tmp/workspace',
    },
    isLoading: false,
    setPrimaryWorkspace: vi.fn(),
    removeWorkspace: vi.fn(),
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionQuery: () => null,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agentWorkspaces: {
      getAgentConfigForWorkspaceRole: 'agentWorkspaces:getAgentConfigForWorkspaceRole',
      getAgentStatusForWorkspaceRole: 'agentWorkspaces:getAgentStatusForWorkspaceRole',
    },
    agents: {
      requestStop: 'agents:requestStop',
      requestStopAll: 'agents:requestStopAll',
      getLastSentLaunchRequest: 'agents:getLastSentLaunchRequest',
      getStatus: 'agents:getStatus',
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
      getAgentRestartSummaryByRole: 'machines:getAgentRestartSummaryByRole',
    },
  },
}));

vi.mock('../../../../hooks/useMachineModels', () => ({
  useMachineModels: () => ({
    availableModels: {
      'cursor-sdk': ['cursor-sdk/claude-sonnet', 'cursor-sdk/gpt-4o'],
      'opencode-sdk': ['opencode/claude-sonnet'],
    },
    isLoading: false,
  }),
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

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-setup-test';
const WORKING_DIR = '/tmp/workspace';

function mkMachine(): MachineInfo {
  return {
    machineId: MACHINE_ID,
    hostname: 'dev-mac',
    os: 'darwin',
    availableHarnesses: ['cursor-sdk', 'opencode-sdk'],
    harnessVersions: {},
  };
}

/** Mirrors SetupAgentTeamStep's pre-fix inline callback pattern. */
function UnstableCallbackHarness({ onConfigChange }: { onConfigChange: (calls: number) => void }) {
  const [, setConfigs] = useState(new Map<string, { harness: string; model: string }>());
  const renderCount = useRef(0);
  renderCount.current += 1;
  if (renderCount.current > 30) {
    throw new Error('Too many renders — setup config sync loop detected');
  }

  return (
    <AgentControlDataProvider
      value={{
        machines: [mkMachine()],
        daemonConnectivity: new Map(),
        isLoadingMachines: false,
        agentConfigs: [] as AgentConfig[],
        sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
      }}
    >
      <InlineAgentCard
        role="builder"
        allRoles={['builder']}
        statusLabel="OFFLINE"
        statusVariant="offline"
        prompt=""
        chatroomId={CHATROOM_ID}
        setupMode
        lockedMachineId={MACHINE_ID}
        lockedWorkingDir={WORKING_DIR}
        onSetupConfigChange={(harness, model) => {
          onConfigChange(1);
          if (!harness || !model) return;
          setConfigs((prev) => {
            const next = new Map(prev);
            next.set('builder', { harness, model });
            return next;
          });
        }}
      />
    </AgentControlDataProvider>
  );
}

describe('InlineAgentCard setup mode config sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not re-sync setup config on every parent render when harness/model are stable', async () => {
    let syncCalls = 0;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<UnstableCallbackHarness onConfigChange={() => syncCalls++} />);

    await waitFor(() => {
      expect(syncCalls).toBeGreaterThan(0);
    });

    const callsAfterSettle = syncCalls;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(syncCalls).toBe(callsAfterSettle);

    const depthErrors = consoleError.mock.calls.filter(([msg]) =>
      String(msg).includes('Maximum update depth exceeded')
    );
    expect(depthErrors).toHaveLength(0);

    consoleError.mockRestore();
  });
});

/** Renders one setup-mode card for `role` on a machine that offers only cursor-sdk. */
function SetupCard({
  role,
  onConfig,
}: {
  role: string;
  onConfig?: (harness: string | null, model: string | null) => void;
}) {
  return (
    <AgentControlDataProvider
      value={{
        machines: [mkMachine()],
        daemonConnectivity: new Map(),
        isLoadingMachines: false,
        agentConfigs: [] as AgentConfig[],
        sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
      }}
    >
      <InlineAgentCard
        role={role}
        allRoles={[role]}
        statusLabel="OFFLINE"
        statusVariant="offline"
        prompt=""
        chatroomId={CHATROOM_ID}
        setupMode
        lockedMachineId={MACHINE_ID}
        lockedWorkingDir={WORKING_DIR}
        onSetupConfigChange={(harness, model) => onConfig?.(harness, model)}
      />
    </AgentControlDataProvider>
  );
}

describe('InlineAgentCard setup mode default', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('fills a permanent role from the default harness', async () => {
    render(<SetupCard role="builder" />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Cursor (SDK)')
    );
  });

  it('leaves an opt-in role unconfigured so it is not started', async () => {
    const onConfig = vi.fn();
    render(<SetupCard role="architect" onConfig={onConfig} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Harness...')
    );
    expect(onConfig).toHaveBeenCalledWith(null, null);
    expect(onConfig).not.toHaveBeenCalledWith('cursor-sdk', expect.anything());
  });
});

/** Renders one setup-mode card with a preset override prop the test can change. */
function OverrideSetupCard({
  override,
  onConfig,
}: {
  override?: SetupPresetOverride;
  onConfig?: (harness: string | null, model: string | null) => void;
}) {
  return (
    <AgentControlDataProvider
      value={{
        machines: [mkMachine()],
        daemonConnectivity: new Map(),
        isLoadingMachines: false,
        agentConfigs: [] as AgentConfig[],
        sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
      }}
    >
      <InlineAgentCard
        role="builder"
        allRoles={['builder']}
        statusLabel="OFFLINE"
        statusVariant="offline"
        prompt=""
        chatroomId={CHATROOM_ID}
        setupMode
        lockedMachineId={MACHINE_ID}
        lockedWorkingDir={WORKING_DIR}
        setupPresetOverride={override}
        onSetupConfigChange={(harness, model) => onConfig?.(harness, model)}
      />
    </AgentControlDataProvider>
  );
}

describe('InlineAgentCard setup preset override', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('applies the preset harness and model when setupPresetOverride arrives with a new nonce', async () => {
    const onConfig = vi.fn();
    render(
      <OverrideSetupCard
        override={{ agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet', nonce: 1 }}
        onConfig={onConfig}
      />
    );

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('OpenCode (SDK)')
    );
    expect(onConfig).toHaveBeenCalledWith('opencode-sdk', 'opencode/claude-sonnet');
  });

  it('keeps a manual harness change after the override when the same nonce re-renders, and reapplies when the nonce increments', async () => {
    const onConfig = vi.fn();
    const override: SetupPresetOverride = {
      agentHarness: 'opencode-sdk',
      model: 'opencode/claude-sonnet',
      nonce: 1,
    };
    const { rerender } = render(<OverrideSetupCard override={override} onConfig={onConfig} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('OpenCode (SDK)')
    );

    // Manual change to another harness.
    await userEvent.click(screen.getByTitle('Select Harness'));
    const harnessOption = await screen.findByRole('option', { name: 'Cursor (SDK)' });
    await userEvent.click(harnessOption);
    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Cursor (SDK)')
    );

    // Same nonce with a fresh object identity must not clobber the manual change.
    rerender(<OverrideSetupCard override={{ ...override }} onConfig={onConfig} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTitle('Select Harness')).toHaveTextContent('Cursor (SDK)');

    // A new nonce reapplies the preset over the manual change.
    rerender(<OverrideSetupCard override={{ ...override, nonce: 2 }} onConfig={onConfig} />);
    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('OpenCode (SDK)')
    );
    expect(onConfig).toHaveBeenCalledWith('opencode-sdk', 'opencode/claude-sonnet');
  });
});
