import { render, screen, waitFor } from '@testing-library/react';
import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteTabContent, useAgentControls } from './AgentControls';
import type { AgentConfig, AgentHarness, MachineInfo, SendCommandFn } from '../types/machine';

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

/** One card's controls: `setupMode` is the wizard, otherwise it is the room panel's card. */
function Panel({
  role,
  setupMode,
  harnesses = ['opencode-sdk'],
  seed,
}: {
  role: string;
  setupMode: boolean;
  harnesses?: AgentHarness[];
  seed?: { agentType: AgentHarness; model: string };
}) {
  const machines = [mkMachine(harnesses)];
  const agentConfigs: AgentConfig[] = seed
    ? [
        {
          role,
          machineId: MACHINE_ID,
          hostname: 'host-a',
          agentType: seed.agentType,
          model: seed.model,
          workingDir: '/workspace',
          availableHarnesses: [seed.agentType],
          updatedAt: Date.now(),
        },
      ]
    : [];
  const controls = useAgentControls({
    role,
    chatroomId: CHATROOM_ID as never,
    connectedMachines: machines,
    agentConfigs,
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigMachineId: MACHINE_ID,
    roomSupportedHarnesses: null,
    // Mirrors InlineAgentCard: the wizard leaves an opt-in card unconfigured until it is chosen.
    defaultHarnessAllowed: !(setupMode && isEphemeralAgentRole(role)),
  });
  return (
    <RemoteTabContent
      controls={controls}
      connectedMachines={machines}
      isLoadingMachines={false}
      daemonStartCommand="chatroom daemon"
      chatroomId={CHATROOM_ID}
      role={role}
      setupMode={setupMode}
    />
  );
}

describe('optional-role hint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    machineModels.current = { availableModels: {}, isLoading: false };
  });

  it('tells the user an unconfigured optional role must be configured to start', async () => {
    render(<Panel role="architect" setupMode />);

    const hint = await screen.findByTestId('optional-role-hint');
    expect(hint).toHaveTextContent('Optional role: choose a harness and model to start it.');
    expect(hint).toHaveClass('text-[10px]', 'text-chatroom-text-muted');
    // The hint is keyed on the role, not on the field: the picker keeps the ordinary empty label.
    expect(screen.getByTitle('Select Harness')).toHaveTextContent('Harness...');
  });

  it('switches the hint once the card has a harness and model', async () => {
    machineModels.current = {
      availableModels: { 'pi-sdk': ['pi/model'] },
      isLoading: false,
    };
    render(
      <Panel
        role="architect"
        setupMode
        harnesses={['pi-sdk']}
        seed={{ agentType: 'pi-sdk', model: 'pi/model' }}
      />
    );

    expect(await screen.findByTestId('optional-role-hint')).toHaveTextContent(
      'Optional role: will start with the team.'
    );
  });

  it('never marks a permanent role as optional', async () => {
    render(<Panel role="builder" setupMode harnesses={['claude-sdk']} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Claude (SDK)')
    );
    expect(screen.queryByTestId('optional-role-hint')).toBeNull();
  });

  it('never shows the hint outside the setup wizard', async () => {
    // The room panel fills every card, ephemeral included, so "choose … to start it" would be false.
    render(<Panel role="architect" setupMode={false} harnesses={['claude-sdk']} />);

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('Claude (SDK)')
    );
    expect(screen.queryByTestId('optional-role-hint')).toBeNull();
  });

  it('sits after the model picker and before the room-only harness hint', async () => {
    // The room-only hint needs a harness and no models: a configured card that has no catalog.
    render(
      <Panel
        role="architect"
        setupMode
        seed={{ agentType: 'opencode-sdk', model: 'opencode/claude-sonnet' }}
      />
    );

    const hint = await screen.findByTestId('optional-role-hint');
    const modelTrigger = screen.getByText('No models available');
    const roomOnlyHint = await screen.findByTestId('room-only-harness-hint');
    expect(
      modelTrigger.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      hint.compareDocumentPosition(roomOnlyHint) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
