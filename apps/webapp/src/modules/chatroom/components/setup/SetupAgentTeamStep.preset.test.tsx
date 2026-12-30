import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SetupAgentTeamStep } from './SetupAgentTeamStep';
import type { AgentConfig, SendCommandFn, UserMachine } from '../../types/machine';

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-setup-test';
const WORKING_DIR = '/tmp/workspace';

const workspacesState = vi.hoisted(() => ({
  current: {
    workspaces: [
      {
        id: 'machine-setup-test::/tmp/workspace',
        machineId: 'machine-setup-test',
        hostname: 'dev-mac',
        workingDir: '/tmp/workspace',
        agentRoles: [] as string[],
        registeredAt: 1,
        _registryId: 'workspace-setup-test',
      },
    ],
    isLoading: false,
  },
}));

vi.mock('../../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({ ...workspacesState.current, removeWorkspace: vi.fn() }),
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({
    chatroomId: CHATROOM_ID,
    workspaces: [],
    activeWorkspace: {
      _registryId: 'workspace-setup-test',
      machineId: MACHINE_ID,
      workingDir: WORKING_DIR,
    },
    isLoading: false,
    setPrimaryWorkspace: vi.fn(),
    removeWorkspace: vi.fn(),
  }),
}));

const presetWrite = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const presetRemove = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const presetApply = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

const presetListState = vi.hoisted(() => ({
  current: {
    presets: [
      { presetId: 'preset-deep', name: 'Deep work' },
      { presetId: 'preset-fast', name: 'Fast' },
    ] as { presetId: string; name: string }[],
    isLoading: false,
    unavailableReason: null as string | null,
  },
}));

vi.mock('../../features/model-presets/hooks/useAgentModelPresets', () => ({
  useAgentModelPresets: () => ({
    ...presetListState.current,
    activePreset: null,
    activeTeam: null,
    limits: {},
    hasSavedConfiguration: false,
    write: presetWrite,
    remove: presetRemove,
  }),
}));

const presetPlanState = vi.hoisted(() => ({
  current: {
    plan: undefined as unknown,
    unavailableMessage: null as string | null,
    isLoading: false,
  },
}));

vi.mock('../../features/model-presets/hooks/useAgentModelPresetApply', () => ({
  useAgentModelPresetApply: () => ({
    ...presetPlanState.current,
    isApplying: false,
    apply: presetApply,
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionId: () => [null],
  useSessionQuery: (query: unknown, args: unknown) => {
    if (query === 'machineConfigFavorites:getMachineConfigFavorites' && args !== 'skip') {
      return { favorites: [] };
    }
    return null;
  },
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
      getMachineCapabilities: 'machines:getMachineCapabilities',
      getMachineModels: 'machines:getMachineModels',
      getMachineModelFilters: 'machines:getMachineModelFilters',
      upsertMachineModelFilters: 'machines:upsertMachineModelFilters',
      requestCapabilitiesRefresh: 'machines:requestCapabilitiesRefresh',
      getCapabilitiesRefreshBatch: 'machines:getCapabilitiesRefreshBatch',
      getAgentRestartSummaryByRole: 'machines:getAgentRestartSummaryByRole',
    },
  },
}));

vi.mock('@/hooks/useMachineModels', () => ({
  useMachineModels: () => ({
    availableModels: {
      'cursor-sdk': ['cursor-sdk/claude-sonnet', 'cursor-sdk/gpt-4o'],
      'opencode-sdk': ['opencode/claude-sonnet'],
    },
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useMachineCapabilities', () => ({
  useMachineCapabilities: () => ({
    availableHarnesses: ['cursor-sdk', 'opencode-sdk'],
    harnessVersions: {},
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

function mkMachine(): UserMachine {
  return { machineId: MACHINE_ID, hostname: 'dev-mac', os: 'darwin', registeredAt: 1 };
}

function renderSetupStep(overrides?: Partial<React.ComponentProps<typeof SetupAgentTeamStep>>) {
  const sendCommand = vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn;
  const onAllAgentsStarted = vi.fn();
  const view = render(
    <SetupAgentTeamStep
      chatroomId={CHATROOM_ID}
      teamId="duo"
      teamRoles={['planner', 'builder']}
      participants={[]}
      machineId={MACHINE_ID}
      workingDir={WORKING_DIR}
      machines={[mkMachine()]}
      isLoadingMachines={false}
      agentConfigs={[] as AgentConfig[]}
      sendCommand={sendCommand}
      onAllAgentsStarted={onAllAgentsStarted}
      onBack={vi.fn()}
      autoFocusFirstControl={false}
      {...overrides}
    />
  );
  return { ...view, sendCommand };
}

interface PresetEntry {
  role: string;
  agentHarness: string;
  model: string;
}

function planFor(entries: PresetEntry[], presetName = 'Deep work') {
  return {
    activeTeam: { teamStructureId: 'duo', updatedAt: 1 },
    preset: { presetId: 'preset-deep', name: presetName, updatedAt: 1 },
    workspace: { workspaceId: 'workspace-setup-test', workspaceLabel: 'dev-mac' },
    slots: entries.map((entry) => ({ role: entry.role, entry, previous: null, kind: 'configure' })),
  };
}

const DEEP_ENTRIES: PresetEntry[] = [
  { role: 'planner', agentHarness: 'opencode-sdk', model: 'opencode/claude-sonnet' },
  { role: 'builder', agentHarness: 'cursor-sdk', model: 'cursor-sdk/gpt-4o' },
];

function setPlan(plan: unknown, unavailableMessage: string | null = null) {
  presetPlanState.current = { plan, unavailableMessage, isLoading: false };
}

async function pickPreset(name: string) {
  await userEvent.click(screen.getByTestId('preset-trigger'));
  const row = await screen.findByRole('option', { name: new RegExp(name) });
  await userEvent.click(row);
}

async function waitForPresetSettled() {
  await waitFor(() => {
    expect(screen.getByTestId('preset-trigger')).toHaveAttribute('data-modified', 'false');
  });
}

function startedPayloads(sendCommand: SendCommandFn): Record<string, unknown>[] {
  const mock = sendCommand as unknown as ReturnType<typeof vi.fn>;
  return mock.mock.calls.map(([args]) => (args as { payload: Record<string, unknown> }).payload);
}

async function clickStartAgents(sendCommand: SendCommandFn, expectedCount: number) {
  const start = await screen.findByRole('button', { name: 'Start Agents' });
  await userEvent.click(start);
  await waitFor(() => expect(startedPayloads(sendCommand)).toHaveLength(expectedCount));
  return startedPayloads(sendCommand);
}

describe('SetupAgentTeamStep preset picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    presetListState.current = {
      presets: [
        { presetId: 'preset-deep', name: 'Deep work' },
        { presetId: 'preset-fast', name: 'Fast' },
      ],
      isLoading: false,
      unavailableReason: null,
    };
    setPlan(planFor(DEEP_ENTRIES));
  });

  it('applies the picked preset harness and model to every matching card and sends preset values on Start Agents', async () => {
    const { sendCommand } = renderSetupStep();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    await pickPreset('Deep work');

    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Preset "Deep work" applied to all 2 agents.'
      )
    );
    expect(screen.getByTestId('setup-preset-summary')).toHaveAttribute('data-tone', 'success');
    await waitForPresetSettled();
    expect(screen.getByTestId('preset-trigger')).toHaveTextContent('Deep work');

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads).toEqual([
      expect.objectContaining({
        role: 'planner',
        agentHarness: 'opencode-sdk',
        model: 'opencode/claude-sonnet',
      }),
      expect.objectContaining({
        role: 'builder',
        agentHarness: 'cursor-sdk',
        model: 'cursor-sdk/gpt-4o',
      }),
    ]);
  });

  it('keeps manual harness and model edits after a preset pick and Start Agents sends the manual values for the edited role', async () => {
    const { sendCommand } = renderSetupStep();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    await pickPreset('Deep work');
    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'applied to all 2 agents'
      )
    );
    await waitForPresetSettled();

    // Manual edit: planner back to Cursor (SDK).
    const harnessButtons = screen.getAllByTitle('Select Harness');
    await userEvent.click(harnessButtons[0]!);
    const harnessOption = await screen.findByRole('option', { name: 'Cursor (SDK)' });
    await userEvent.click(harnessOption);

    await waitFor(() =>
      expect(screen.getByTestId('preset-trigger')).toHaveAttribute('data-modified', 'true')
    );

    const payloads = await clickStartAgents(sendCommand, 2);
    const planner = payloads.find((p) => p.role === 'planner');
    const builder = payloads.find((p) => p.role === 'builder');
    expect(planner).toMatchObject({ agentHarness: 'cursor-sdk' });
    expect(planner?.model).not.toBe('opencode/claude-sonnet');
    expect(builder).toMatchObject({
      agentHarness: 'cursor-sdk',
      model: 'cursor-sdk/gpt-4o',
    });
  });

  it('keeps the current setup for a role omitted from the preset and names that role in the summary', async () => {
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder', 'specifier'] });
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(3));

    await pickPreset('Deep work');

    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Preset "Deep work" applied to 2 of 3 agents. Agents not in this preset kept their current setup: specifier.'
      )
    );
    await waitForPresetSettled();

    const payloads = await clickStartAgents(sendCommand, 3);
    expect(payloads.find((p) => p.role === 'specifier')).toMatchObject({
      agentHarness: 'cursor-sdk',
      model: 'cursor-sdk/claude-sonnet',
    });
    expect(payloads.find((p) => p.role === 'planner')).toMatchObject({
      agentHarness: 'opencode-sdk',
      model: 'opencode/claude-sonnet',
    });
  });

  it('keeps the current setup for a role whose preset harness is not installed, names it, and never substitutes another harness or model', async () => {
    setPlan(
      planFor([
        { role: 'planner', agentHarness: 'pi-sdk', model: 'pi/some-model' },
        { role: 'builder', agentHarness: 'cursor-sdk', model: 'cursor-sdk/gpt-4o' },
      ])
    );
    const { sendCommand } = renderSetupStep();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    await pickPreset('Deep work');

    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Agents that cannot use this preset on this machine kept their current setup: planner.'
      )
    );
    expect(screen.getByTestId('setup-preset-summary')).toHaveAttribute('data-tone', 'warning');
    await waitForPresetSettled();
    // Planner card still shows its pre-pick default harness.
    expect(screen.getAllByTitle('Select Harness')[0]).toHaveTextContent('Cursor (SDK)');

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads.find((p) => p.role === 'planner')).toMatchObject({
      agentHarness: 'cursor-sdk',
      model: 'cursor-sdk/claude-sonnet',
    });
    expect(payloads.find((p) => p.role === 'builder')).toMatchObject({
      agentHarness: 'cursor-sdk',
      model: 'cursor-sdk/gpt-4o',
    });
  });

  it('keeps ephemeral roles out of Start when the preset omits them', async () => {
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder', 'architect'] });
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(3));

    await pickPreset('Deep work');
    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Agents not in this preset kept their current setup: architect.'
      )
    );
    await waitForPresetSettled();

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads.map((p) => p.role)).toEqual(['planner', 'builder']);
  });

  it('renders the loading section state while manual card configuration and Start Agents still work', async () => {
    presetListState.current = { presets: [], isLoading: true, unavailableReason: null };
    const { sendCommand } = renderSetupStep();

    expect(screen.getByTestId('preset-trigger')).toHaveTextContent('Loading presets...');
    expect(screen.getByTestId('preset-trigger')).toBeDisabled();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads.map((p) => p.role)).toEqual(['planner', 'builder']);
  });

  it('renders the empty section state while Start Agents still works', async () => {
    presetListState.current = { presets: [], isLoading: false, unavailableReason: null };
    const { sendCommand } = renderSetupStep();

    expect(screen.getByTestId('setup-preset-empty')).toHaveTextContent(
      'No presets for this machine and team yet. Set a harness and model for each agent below.'
    );
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads.map((p) => p.role)).toEqual(['planner', 'builder']);
  });

  it('renders the unavailable section state while Start Agents still works', async () => {
    presetListState.current = {
      presets: [],
      isLoading: false,
      unavailableReason: 'No active workspace. Open a workspace to use model presets.',
    };
    const { sendCommand } = renderSetupStep();

    expect(screen.getByTestId('preset-trigger')).toHaveTextContent('Presets unavailable');
    expect(screen.getByTestId('setup-preset-unavailable')).toHaveTextContent(
      'No active workspace. Open a workspace to use model presets.'
    );
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads.map((p) => p.role)).toEqual(['planner', 'builder']);
  });

  it('shows the plan error line, presses Retry, reloads the plan, and applies the preset', async () => {
    setPlan(undefined, 'Plan query failed');
    const { sendCommand } = renderSetupStep();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    await pickPreset('Deep work');

    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Could not load preset "Deep work".'
      )
    );

    // The reloaded plan now succeeds.
    setPlan(planFor(DEEP_ENTRIES));
    await userEvent.click(screen.getByTestId('setup-preset-retry'));

    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Preset "Deep work" applied to all 2 agents.'
      )
    );
    await waitForPresetSettled();

    const payloads = await clickStartAgents(sendCommand, 2);
    expect(payloads.find((p) => p.role === 'planner')).toMatchObject({
      agentHarness: 'opencode-sdk',
      model: 'opencode/claude-sonnet',
    });
  });

  it('shows the plan-gone line and Dismiss returns to the ready trigger', async () => {
    setPlan({
      activeTeam: { teamStructureId: 'duo', updatedAt: 1 },
      preset: null,
      workspace: { workspaceId: 'workspace-setup-test', workspaceLabel: 'dev-mac' },
      slots: [],
    });
    renderSetupStep();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    await pickPreset('Deep work');

    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'Preset "Deep work" is no longer available.'
      )
    );
    await userEvent.click(screen.getByTestId('setup-preset-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('setup-preset-summary')).toBeNull());
    expect(screen.getByTestId('preset-trigger')).toHaveTextContent('No preset');
  });

  it('never calls the list hook write or remove functions and never calls the plan hook apply function', async () => {
    const { sendCommand } = renderSetupStep();
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(2));

    await pickPreset('Deep work');
    await waitFor(() =>
      expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
        'applied to all 2 agents'
      )
    );
    await waitForPresetSettled();
    await clickStartAgents(sendCommand, 2);

    expect(presetWrite).not.toHaveBeenCalled();
    expect(presetRemove).not.toHaveBeenCalled();
    expect(presetApply).not.toHaveBeenCalled();
  });
});
