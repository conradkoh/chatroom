import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RoomHarnessContract } from './agent-controls/harnessSource';
import { RemoteTabContent, useAgentControls } from './AgentControls';
import type { AgentConfig, AgentHarness, MachineInfo, SendCommandFn } from '../types/machine';

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-a';
const ROOM_HARNESSES: AgentHarness[] = ['claude-sdk', 'opencode-sdk', 'pi-sdk'];

// The machine catalog for each test. Empty by default, so a harness has no main-room models.
const machineModels = vi.hoisted(() => ({
  availableModels: {} as Record<string, string[]>,
}));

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
    availableModels: machineModels.availableModels,
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => true,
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

interface PanelSetup {
  /** The harnesses the host machine reports. */
  hostHarnesses: AgentHarness[];
  /** The room image's contract; `null` for a main room. */
  roomSupportedHarnesses: RoomHarnessContract;
  /** The harness the role was last configured with, seeded on the machine. */
  seedHarness: AgentHarness;
}

function mkMachine(availableHarnesses: AgentHarness[]): MachineInfo {
  return {
    machineId: MACHINE_ID,
    hostname: 'host-a',
    os: 'linux',
    availableHarnesses,
    harnessVersions: {},
  };
}

/** A saved configuration, so initialization picks MACHINE_ID and the seeded harness. */
function mkConfig(agentType: AgentHarness): AgentConfig {
  return {
    machineId: MACHINE_ID,
    hostname: 'host-a',
    role: 'builder',
    agentType,
    workingDir: '/workspace',
    availableHarnesses: [agentType],
    updatedAt: Date.now(),
  };
}

function RoomHarnessPanel({
  machines,
  agentConfigs,
  roomSupportedHarnesses,
}: {
  machines: MachineInfo[];
  agentConfigs: AgentConfig[];
  roomSupportedHarnesses: RoomHarnessContract;
}) {
  const controls = useAgentControls({
    role: 'builder',
    chatroomId: CHATROOM_ID as Id<'chatroom_rooms'>,
    workspaceId: 'workspace-1',
    connectedMachines: machines,
    agentConfigs,
    sendCommand: vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn,
    teamConfigHarness: agentConfigs[0]?.agentType,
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

async function renderPanel({ hostHarnesses, roomSupportedHarnesses, seedHarness }: PanelSetup) {
  render(
    <RoomHarnessPanel
      machines={[mkMachine(hostHarnesses)]}
      agentConfigs={[mkConfig(seedHarness)]}
      roomSupportedHarnesses={roomSupportedHarnesses}
    />
  );
  await waitFor(() => expect(screen.getByTitle('Select Harness')).toBeInTheDocument());
}

/** Opens the harness picker and returns the labels of the harnesses it offers. */
function openHarnessOptions(): string[] {
  fireEvent.click(screen.getByTitle('Select Harness'));
  return screen.getAllByRole('option').map((option) => option.textContent ?? '');
}

describe('AgentControls harness list inside a breakout room', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    machineModels.availableModels = {};
  });

  it('offers the room image harnesses in a breakout room, not only the host report', async () => {
    await renderPanel({
      hostHarnesses: ['claude-sdk'],
      roomSupportedHarnesses: ROOM_HARNESSES,
      seedHarness: 'claude-sdk',
    });
    expect(openHarnessOptions()).toEqual(['Claude (SDK)', 'OpenCode (SDK)', 'Pi (SDK)']);
  });

  it('offers only the host report in a main room', async () => {
    await renderPanel({
      hostHarnesses: ['claude-sdk'],
      roomSupportedHarnesses: null,
      seedHarness: 'claude-sdk',
    });
    expect(openHarnessOptions()).toEqual(['Claude (SDK)']);
  });

  it('never offers a host harness the room image cannot run', async () => {
    await renderPanel({
      hostHarnesses: ['cursor-sdk', 'claude-sdk'],
      roomSupportedHarnesses: ROOM_HARNESSES,
      seedHarness: 'claude-sdk',
    });
    const options = openHarnessOptions();
    expect(options).not.toContain('Cursor (SDK)');
    expect(options).toEqual(['Claude (SDK)', 'OpenCode (SDK)', 'Pi (SDK)']);
  });

  it('offers no harness while the room context is still loading', async () => {
    render(
      <RoomHarnessPanel
        machines={[mkMachine(['claude-sdk'])]}
        agentConfigs={[]}
        roomSupportedHarnesses={undefined}
      />
    );
    // The picker is disabled while there is no harness to offer, so the host report never leaks.
    expect(await screen.findByTitle('Select Harness')).toBeDisabled();
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('defaults a fresh role to the room image first harness when the room lacks claude-sdk', async () => {
    render(
      <RoomHarnessPanel
        machines={[mkMachine(['claude-sdk'])]}
        agentConfigs={[]}
        roomSupportedHarnesses={['opencode-sdk', 'pi-sdk']}
      />
    );

    await waitFor(() =>
      expect(screen.getByTitle('Select Harness')).toHaveTextContent('OpenCode (SDK)')
    );
  });
});

describe('AgentControls room-only harness hint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    machineModels.availableModels = {};
  });

  it.each([
    [
      'opencode-sdk' as const,
      'OpenCode (SDK) runs in breakout rooms on this machine. A main-room turn needs the `opencode` CLI installed here.',
    ],
    [
      'pi-sdk' as const,
      'Pi (SDK) runs in breakout rooms on this machine. A main-room turn needs a Pi provider signed in here: run `pi auth login <provider>`.',
    ],
  ])('explains %s in a main room when the machine has no models for it', async (harness, text) => {
    await renderPanel({
      hostHarnesses: [harness],
      roomSupportedHarnesses: null,
      seedHarness: harness,
    });
    expect(await screen.findByTestId('room-only-harness-hint')).toHaveTextContent(text);
  });

  it('hides the hint inside a room, where the harness runs from the image', async () => {
    await renderPanel({
      hostHarnesses: ['claude-sdk'],
      roomSupportedHarnesses: ROOM_HARNESSES,
      seedHarness: 'opencode-sdk',
    });
    expect(screen.queryByTestId('room-only-harness-hint')).toBeNull();
    expect(openHarnessOptions()).toContain('OpenCode (SDK)');
    expect(screen.getByLabelText('Start Agent')).not.toBeDisabled();
  });
});
