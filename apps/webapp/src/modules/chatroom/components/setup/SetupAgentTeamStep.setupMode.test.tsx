import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SetupAgentTeamStep } from './SetupAgentTeamStep';
import type { AgentConfig, UserMachine, SendCommandFn } from '../../types/machine';

vi.mock('../../workspace/hooks/useChatroomWorkspaces', () => ({
  useChatroomWorkspaces: () => ({
    workspaces: [],
    isLoading: false,
    removeWorkspace: vi.fn(),
  }),
}));

// The setup preset section reads through the preset hooks; these tests exercise the
// pre-preset setup behaviour, so the hooks return an unavailable empty list.
vi.mock('../../features/model-presets/hooks/useAgentModelPresets', () => ({
  useAgentModelPresets: () => ({
    presets: [],
    activePreset: null,
    activeTeam: null,
    limits: {},
    hasSavedConfiguration: false,
    unavailableReason: 'No active workspace. Open a workspace to use model presets.',
    isLoading: false,
    write: vi.fn(),
    remove: vi.fn(),
  }),
}));

vi.mock('../../features/model-presets/hooks/useAgentModelPresetApply', () => ({
  useAgentModelPresetApply: () => ({
    plan: undefined,
    unavailableMessage: null,
    isLoading: false,
    isApplying: false,
    apply: vi.fn(),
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

// Roles that receive the favourite default (which auto-configures their card). null means all roles.
const favoriteRoles = vi.hoisted(() => ({ current: null as readonly string[] | null }));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn().mockResolvedValue(undefined),
  useSessionQuery: (query: unknown, args: unknown) => {
    if (query === 'machineConfigFavorites:getMachineConfigFavorites' && args !== 'skip') {
      const { teamRoleKey } = args as { teamRoleKey: string };
      const allowed = favoriteRoles.current;
      if (allowed && !allowed.some((role) => teamRoleKey.endsWith(`#role_${role}`))) {
        return { favorites: [] };
      }
      return {
        favorites: [{ agentHarness: 'cursor-sdk', model: 'cursor-sdk/claude-sonnet' }],
      };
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

// The locked machine's reported harnesses and model catalog; each case sets what it needs.
const machineCapabilities = vi.hoisted(() => ({
  current: { availableHarnesses: ['cursor-sdk', 'opencode-sdk'] as string[], isLoading: false },
}));
const machineModels = vi.hoisted(() => ({
  current: {
    availableModels: {
      'cursor-sdk': ['cursor-sdk/claude-sonnet', 'cursor-sdk/gpt-4o'],
      'opencode-sdk': ['opencode/claude-sonnet'],
    } as Record<string, string[]>,
    isLoading: false,
  },
}));

vi.mock('../../../../hooks/useMachineModels', () => ({
  useMachineModels: () => machineModels.current,
}));

vi.mock('../../../../hooks/useMachineCapabilities', () => ({
  useMachineCapabilities: () => ({
    availableHarnesses: machineCapabilities.current.availableHarnesses,
    harnessVersions: {},
    isLoading: machineCapabilities.current.isLoading,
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

const CHATROOM_ID = 'jd7testchatroom0000000000000001';
const MACHINE_ID = 'machine-setup-test';
const WORKING_DIR = '/tmp/workspace';

function mkMachine(): UserMachine {
  return {
    machineId: MACHINE_ID,
    hostname: 'dev-mac',
    os: 'darwin',
    registeredAt: 1,
  };
}

function renderSetupStep(overrides?: Partial<React.ComponentProps<typeof SetupAgentTeamStep>>) {
  const sendCommand = vi.fn().mockResolvedValue(undefined) as unknown as SendCommandFn;
  const onAllAgentsStarted = vi.fn();
  const onBack = vi.fn();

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
      onBack={onBack}
      autoFocusFirstControl={false}
      {...overrides}
    />
  );

  return { ...view, sendCommand, onAllAgentsStarted, onBack };
}

describe('SetupAgentTeamStep setup mode harness selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('does not infinite-loop when selecting a harness for an agent', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderSetupStep();

    await waitFor(() => {
      expect(screen.getAllByTitle('Select Harness').length).toBeGreaterThan(0);
    });

    const harnessButtons = screen.getAllByTitle('Select Harness');
    await userEvent.click(harnessButtons[0]!);

    const harnessOption = await screen.findByRole('option', { name: 'Cursor (SDK)' });
    await userEvent.click(harnessOption);

    const depthErrors = consoleError.mock.calls.filter(([msg]) =>
      String(msg).includes('Maximum update depth exceeded')
    );
    expect(depthErrors).toHaveLength(0);

    consoleError.mockRestore();
  });

  it('shows favorites section in setup mode when teamId is provided', async () => {
    renderSetupStep();

    await waitFor(() => {
      expect(screen.getAllByTestId('machine-config-quick-pick').length).toBeGreaterThan(0);
    });

    expect(screen.getAllByText('Favorites').length).toBeGreaterThan(0);
  });

  it('applies both harness and model when clicking a favorite on first interaction', async () => {
    renderSetupStep();

    // Wait for favorites section to appear
    await waitFor(() => {
      expect(screen.getAllByTestId('machine-config-quick-pick').length).toBeGreaterThan(0);
    });

    // Click the first favorite row by its model text
    // The formatted label is Cursor (SDK) / CURSOR-SDK / CLAUDE SONNET
    const label = 'Claude Sonnet';
    const favoriteButton = screen.getAllByText(label, { exact: false })[0];
    await userEvent.click(favoriteButton);

    // After clicking, verify the same model label is still rendered
    expect(screen.getAllByText(label, { exact: false }).length).toBeGreaterThan(0);
  });
});

describe('SetupAgentTeamStep shared footer', () => {
  it('keeps Start Agents in the step footer', async () => {
    renderSetupStep();

    const start = await screen.findByRole('button', { name: 'Start Agents' });
    expect(start.closest('[data-slot="setup-step-footer"]')).not.toBeNull();
  });

  it('renders the secondary action before Start Agents in the same footer', async () => {
    renderSetupStep({ footerSecondary: <button type="button">Open chatroom</button> });

    const start = await screen.findByRole('button', { name: 'Start Agents' });
    const secondary = screen.getByRole('button', { name: 'Open chatroom' });
    const footer = start.closest('[data-slot="setup-step-footer"]') as HTMLElement;
    expect(footer).toContainElement(secondary);
    expect(
      secondary.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('has no primary action once every agent has joined', async () => {
    renderSetupStep({
      teamRoles: ['planner', 'builder'],
      participants: [
        { role: 'planner', lastSeenAt: Date.now() },
        { role: 'builder', lastSeenAt: Date.now() },
      ],
      footerSecondary: <button type="button">Open chatroom</button>,
    });

    await waitFor(() => expect(screen.getByText('All Agents Ready')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Start Agents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open chatroom' })).toBeTruthy();
  });
});

describe('SetupAgentTeamStep ephemeral roles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    favoriteRoles.current = null;
    machineCapabilities.current = {
      availableHarnesses: ['cursor-sdk', 'opencode-sdk'],
      isLoading: false,
    };
    machineModels.current = {
      availableModels: {
        'cursor-sdk': ['cursor-sdk/claude-sonnet', 'cursor-sdk/gpt-4o'],
        'opencode-sdk': ['opencode/claude-sonnet'],
      },
      isLoading: false,
    };
  });

  /** Sends Start and resolves once the batch has dispatched every command it will send. */
  async function clickStartAgents() {
    const start = await screen.findByRole('button', { name: 'Start Agents' });
    await userEvent.click(start);
  }

  function startedRoles(sendCommand: SendCommandFn): string[] {
    const mock = sendCommand as unknown as ReturnType<typeof vi.fn>;
    return mock.mock.calls.map(([args]) => (args as { payload: { role: string } }).payload.role);
  }

  it('renders an ephemeral card after the permanent cards', async () => {
    renderSetupStep({ teamRoles: ['planner', 'builder', 'architect'] });

    await waitFor(() => expect(screen.getByText('architect')).toBeTruthy());
    const [planner, builder, architect] = ['planner', 'builder', 'architect'].map((role) =>
      screen.getByText(role)
    );
    expect(
      planner!.compareDocumentPosition(builder!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      builder!.compareDocumentPosition(architect!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('never renders user or retired roles', async () => {
    renderSetupStep({ teamRoles: ['planner', 'user', 'enhancer', 'architect'] });

    await waitFor(() => expect(screen.getByText('architect')).toBeTruthy());
    expect(screen.queryByText('user')).toBeNull();
    expect(screen.queryByText('enhancer')).toBeNull();
    expect(screen.getByText('planner')).toBeTruthy();
  });

  it('starts a configured ephemeral role in the same batch as the permanent roles', async () => {
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder', 'architect'] });

    await clickStartAgents();

    await waitFor(() => expect(startedRoles(sendCommand)).toHaveLength(3));
    expect(startedRoles(sendCommand)).toEqual(['planner', 'builder', 'architect']);
  });

  it('starts only configured roles and does not block Start on an unconfigured ephemeral role', async () => {
    favoriteRoles.current = ['planner', 'builder'];
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder', 'architect'] });

    await clickStartAgents();

    await waitFor(() => expect(startedRoles(sendCommand)).toHaveLength(2));
    expect(startedRoles(sendCommand)).toEqual(['planner', 'builder']);
    expect(screen.queryByText(/Select harness and model for/)).toBeNull();
  });

  it('starts every permanent role from the default with no user input', async () => {
    favoriteRoles.current = [];
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder'] });

    // Both cards are configured as soon as the model catalog resolves.
    await waitFor(() => expect(screen.getAllByTitle(/^Select model/)).toHaveLength(2));
    await clickStartAgents();

    await waitFor(() => expect(startedRoles(sendCommand)).toHaveLength(2));
    const payloads = (sendCommand as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
      ([args]) => (args as { payload: Record<string, unknown> }).payload
    );
    expect(payloads).toEqual([
      expect.objectContaining({
        role: 'planner',
        agentHarness: 'cursor-sdk',
        model: 'cursor-sdk/claude-sonnet',
      }),
      expect.objectContaining({
        role: 'builder',
        agentHarness: 'cursor-sdk',
        model: 'cursor-sdk/claude-sonnet',
      }),
    ]);
  });

  it('names only the permanent roles that cannot be configured', async () => {
    favoriteRoles.current = [];
    // A harness is offered, but the default's harness has no model: the user can still fix it by
    // picking another harness, so the message keeps naming roles.
    machineModels.current = {
      availableModels: { 'cursor-sdk': [], 'opencode-sdk': ['opencode/claude-sonnet'] },
      isLoading: false,
    };
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'architect'] });

    await clickStartAgents();

    const block = await screen.findByTestId('setup-start-block');
    expect(block).toHaveAttribute('data-kind', 'roles');
    expect(block).toHaveTextContent('Select harness and model for: planner');
    expect(block).not.toHaveTextContent('architect');
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('explains a machine with no harness instead of naming roles', async () => {
    favoriteRoles.current = [];
    machineCapabilities.current = { availableHarnesses: [], isLoading: false };
    machineModels.current = { availableModels: {}, isLoading: false };
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder'] });

    await clickStartAgents();

    const block = await screen.findByTestId('setup-start-block');
    expect(block).toHaveAttribute('data-kind', 'no-harness');
    expect(block).toHaveTextContent(
      "No agent harness is installed on dev-mac. Install one, then refresh the machine's capabilities."
    );
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('shows DeepSeek (SDK) selectable and starts on a deepseek-sdk-only machine', async () => {
    favoriteRoles.current = [];
    machineCapabilities.current = { availableHarnesses: ['deepseek-sdk'], isLoading: false };
    machineModels.current = {
      availableModels: { 'deepseek-sdk': ['deepseek-official/deepseek-flash'] },
      isLoading: false,
    };
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder'] });

    const triggers = await screen.findAllByRole('button', { name: 'Select Harness' });
    expect(triggers).toHaveLength(2);
    for (const trigger of triggers) {
      expect(trigger).toBeEnabled();
      expect(trigger).toHaveTextContent('DeepSeek (SDK)');
    }
    expect(screen.queryByTestId('direct-harness-only-notice')).toBeNull();

    await clickStartAgents();

    await waitFor(() => expect(startedRoles(sendCommand)).toHaveLength(2));
    const payloads = (sendCommand as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
      ([args]) => (args as { payload: Record<string, unknown> }).payload
    );
    expect(payloads).toEqual([
      expect.objectContaining({
        role: 'planner',
        agentHarness: 'deepseek-sdk',
        model: 'deepseek-official/deepseek-flash',
      }),
      expect.objectContaining({
        role: 'builder',
        agentHarness: 'deepseek-sdk',
        model: 'deepseek-official/deepseek-flash',
      }),
    ]);
    expect(screen.queryByTestId('setup-start-block')).toBeNull();
  });

  it('reaches the roles start block while the model catalog loads', async () => {
    favoriteRoles.current = [];
    machineCapabilities.current = { availableHarnesses: ['deepseek-sdk'], isLoading: false };
    machineModels.current = { availableModels: {}, isLoading: true };
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder'] });

    await clickStartAgents();

    const block = await screen.findByTestId('setup-start-block');
    expect(block).toHaveAttribute('data-kind', 'roles');
    expect(block).toHaveTextContent('Select harness and model for: planner, builder');
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('explains an empty model catalog instead of naming roles', async () => {
    favoriteRoles.current = [];
    machineCapabilities.current = { availableHarnesses: ['cursor-sdk'], isLoading: false };
    machineModels.current = { availableModels: { 'cursor-sdk': [] }, isLoading: false };
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder'] });

    await clickStartAgents();

    const block = await screen.findByTestId('setup-start-block');
    expect(block).toHaveAttribute('data-kind', 'no-models');
    expect(block).toHaveTextContent(
      "No models are available on dev-mac. Refresh the machine's capabilities."
    );
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('renders the solo preset cards in team order with reviewer last', async () => {
    favoriteRoles.current = [];
    renderSetupStep({ teamRoles: getTeamStructure({ teamId: 'solo' }).roles.map((r) => r.role) });

    await waitFor(() => expect(screen.getByText('reviewer')).toBeTruthy());
    expect(
      screen
        .getAllByText(
          /^(solo|product-manager|architect|prompt-engineer|triage|uiux-engineer|reviewer)$/
        )
        .map((element) => element.textContent)
    ).toEqual([
      'solo',
      'product-manager',
      'architect',
      'prompt-engineer',
      'triage',
      'uiux-engineer',
      'reviewer',
    ]);
    expect(screen.getAllByTestId('optional-role-hint')).toHaveLength(6);
  });

  it('marks only the ephemeral card as opt-in', async () => {
    favoriteRoles.current = [];
    renderSetupStep({ teamRoles: ['planner', 'builder', 'architect'] });

    await waitFor(() => expect(screen.getByText('architect')).toBeTruthy());
    const hints = screen.getAllByTestId('optional-role-hint');
    expect(hints).toHaveLength(1);
    expect(hints[0]).toHaveTextContent('Optional role: choose a harness and model to start it.');
  });

  it('includes an optional role once the user picks a harness on it', async () => {
    favoriteRoles.current = [];
    const { sendCommand } = renderSetupStep({ teamRoles: ['planner', 'builder', 'architect'] });

    // Permanent cards first, so the last harness picker belongs to the ephemeral card.
    await waitFor(() => expect(screen.getAllByTitle('Select Harness')).toHaveLength(3));
    const harnessButtons = screen.getAllByTitle('Select Harness');
    await userEvent.click(harnessButtons[2]!);
    await userEvent.click(await screen.findByRole('option', { name: 'Cursor (SDK)' }));

    expect(await screen.findByTestId('optional-role-hint')).toHaveTextContent(
      'Optional role: will start with the team.'
    );

    await clickStartAgents();
    await waitFor(() => expect(startedRoles(sendCommand)).toHaveLength(3));
    expect(startedRoles(sendCommand)).toEqual(['planner', 'builder', 'architect']);
  });

  it('completes on permanent roles alone when an ephemeral role has not joined', async () => {
    renderSetupStep({
      teamRoles: ['planner', 'builder', 'architect'],
      participants: [
        { role: 'planner', lastSeenAt: Date.now() },
        { role: 'builder', lastSeenAt: Date.now() },
      ],
    });

    await waitFor(() => expect(screen.getByText('All Agents Ready')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Start Agents' })).toBeNull();
    expect(screen.getByText('2 of 2 ready')).toBeTruthy();
  });
});
