import { act, render, renderHook, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteTabContent, useAgentControls } from './AgentControls';
import type { AgentConfig, MachineInfo, SendCommandFn } from '../types/machine';

vi.mock('../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({
    workspaces: [],
    isLoading: false,
    removeWorkspace: vi.fn(),
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionQuery: () => undefined,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      requestStop: 'agents:requestStop',
      requestStopAll: 'agents:requestStopAll',
      saveConfig: 'agents:saveConfig',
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

vi.mock('../../../hooks/useMachineModels', () => ({
  useMachineModels: () => ({
    availableModels: { 'cursor-sdk': ['openai/gpt-4o', 'anthropic/claude-sonnet-4'] },
    isLoading: false,
  }),
}));

const mockUseIsDesktop = vi.fn(() => true);
vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => mockUseIsDesktop(),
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

function mkMachine(): MachineInfo {
  return {
    machineId: 'machine-a',
    hostname: 'host-a',
    os: 'linux',
    availableHarnesses: ['cursor-sdk'],
    harnessVersions: {},
  };
}

function ModelPickerHarness({
  ephemeral = false,
  withoutWorkspace = false,
}: {
  ephemeral?: boolean;
  withoutWorkspace?: boolean;
}) {
  const machines = [mkMachine()];
  const role = ephemeral ? 'architect' : 'builder';
  // Seeding config matching the machine so initialization picks machine-a + cursor-sdk
  const seedingConfig: AgentConfig = {
    machineId: 'machine-a',
    hostname: 'host-a',
    role,
    agentType: 'cursor-sdk',
    workingDir: '/workspace',
    availableHarnesses: ['cursor-sdk'],
    updatedAt: Date.now(),
  };
  const controls = useAgentControls({
    roomSupportedHarnesses: null,
    role: 'builder',
    chatroomId: 'jd7testchatroom0000000000000001' as Id<'chatroom_rooms'>,
    workspaceId: withoutWorkspace ? undefined : 'workspace-1',
    connectedMachines: machines,
    agentConfigs: [seedingConfig],
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigHarness: 'cursor-sdk',
    teamConfigMachineId: 'machine-a',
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

describe('AgentControls model picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders popover on desktop when model trigger clicked', async () => {
    mockUseIsDesktop.mockReturnValue(true);
    render(<ModelPickerHarness />);
    // Wait for initialization + isClient effects to settle
    await waitFor(() => {
      expect(screen.getByTitle('Select model')).toBeInTheDocument();
    });
    await act(async () => {});
    fireEvent.click(screen.getByTitle('Select model'));
    await waitFor(() => {
      expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull();
    });
    expect(document.querySelector('[data-slot="drawer-content"]')).toBeNull();
  });

  it.each([false, true])(
    'hydrates the offline %s role form from its last configuration',
    async (ephemeral) => {
      const { result, rerender } = renderHook(
        ({ configurationLoading }) =>
          useAgentControls({
            roomSupportedHarnesses: null,
            role: ephemeral ? 'architect' : 'builder',
            chatroomId: 'jd7testchatroom0000000000000001' as Id<'chatroom_rooms'>,
            workspaceId: 'workspace-1',
            connectedMachines: [mkMachine()],
            agentConfigs: [
              {
                machineId: 'machine-a',
                hostname: 'host-a',
                role: ephemeral ? 'architect' : 'builder',
                agentType: 'cursor-sdk',
                workingDir: '/workspace',
                model: 'openai/gpt-4o',
                availableHarnesses: ['cursor-sdk'],
                updatedAt: 123,
              },
            ],
            sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
            configurationLoading,
          }),
        { initialProps: { configurationLoading: true } }
      );

      expect(result.current.selectedMachineId).toBeNull();
      rerender({ configurationLoading: false });

      await waitFor(() => {
        expect(result.current.selectedMachineId).toBe('machine-a');
        expect(result.current.selectedHarness).toBe('cursor-sdk');
        expect(result.current.workingDir).toBe('/workspace');
      });
    }
  );

  it('shows the stopped control row and opens model visibility from its filter button', async () => {
    render(<ModelPickerHarness ephemeral withoutWorkspace />);

    const save = await screen.findByRole('button', { name: 'Save Configuration' });
    const start = screen.getByRole('button', { name: 'Start Agent' });
    const model = await screen.findByTitle('Select model');
    const favorite = await screen.findByRole('button', { name: 'Add current config to favorites' });
    const filter = screen.getByRole('button', { name: 'Configure visible models' });

    expect(save).toBeDisabled();
    expect(save.textContent).toBe('');
    expect(model.compareDocumentPosition(favorite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      favorite.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(filter.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(save.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(filter);
    expect(await screen.findByText('Model Visibility')).toBeInTheDocument();
  });

  it('renders drawer on mobile when model trigger clicked', async () => {
    mockUseIsDesktop.mockReturnValue(false);
    render(<ModelPickerHarness />);
    await waitFor(() => {
      expect(screen.getByTitle('Select model')).toBeInTheDocument();
    });
    await act(async () => {});
    fireEvent.click(screen.getByTitle('Select model'));
    await waitFor(() => {
      expect(document.querySelector('[data-slot="drawer-content"]')).not.toBeNull();
    });
  });
});
