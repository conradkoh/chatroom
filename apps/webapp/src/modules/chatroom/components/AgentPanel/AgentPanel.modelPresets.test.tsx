import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TeamConfigEntry } from '../../hooks/use-team-configs';
import { AgentPanel } from '../AgentPanel';

const mocks = vi.hoisted(() => ({
  list: undefined as unknown,
  plan: undefined as unknown,
  seeds: undefined as unknown,
  seedsArgs: undefined as Record<string, unknown> | undefined,
  mutation: vi.fn(),
  workspaceId: 'ws-1',
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.mutation,
  useSessionQuery: () => undefined,
}));

vi.mock('convex/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexReact>();
  return {
    ...actual,
    useQueries: (
      queries: Record<string, { query?: unknown; args?: Record<string, unknown> } | undefined>
    ) => {
      if (queries.seeds) mocks.seedsArgs = queries.seeds.args;
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(queries)) {
        if (!entry) continue;
        if (entry.query === 'agentModelPresets:listAgentModelPresets') result[key] = mocks.list;
        else if (entry.query === 'agentModelPresets:getAgentModelPresetApplyPlan')
          result[key] = mocks.plan;
        else if (entry.query === 'agentModelPresets:getAgentModelPresetEditorSeeds')
          result[key] = mocks.seeds;
      }
      return result;
    },
  };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agentModelPresets: {
      listAgentModelPresets: 'agentModelPresets:listAgentModelPresets',
      getAgentModelPresetApplyPlan: 'agentModelPresets:getAgentModelPresetApplyPlan',
      getAgentModelPresetEditorSeeds: 'agentModelPresets:getAgentModelPresetEditorSeeds',
      writeAgentModelPreset: 'agentModelPresets:writeAgentModelPreset',
      applyAgentModelPreset: 'agentModelPresets:applyAgentModelPreset',
      deleteAgentModelPreset: 'agentModelPresets:deleteAgentModelPreset',
    },
    machines: {
      getMachineModels: 'machines:getMachineModels',
      getMachineCapabilities: 'machines:getMachineCapabilities',
    },
    applyToMachine: {
      start: 'applyToMachine:start',
      cancel: 'applyToMachine:cancel',
      dismiss: 'applyToMachine:dismiss',
      getCurrentRun: 'applyToMachine:getCurrentRun',
      listTargets: 'applyToMachine:listTargets',
    },
  },
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({
    chatroomId: 'room-1',
    workspaces: [],
    activeWorkspace: { _registryId: mocks.workspaceId },
    isLoading: false,
    setPrimaryWorkspace: vi.fn(),
    removeWorkspace: vi.fn(),
    switchWorkspace: vi.fn(),
  }),
}));

vi.mock('./TeamSelectorDropdown', () => ({
  TeamSelectorDropdown: () => <div data-testid="team-selector" />,
}));

vi.mock('./RemoteAgentQuickActions', () => ({
  RemoteAgentQuickActions: () => <div data-testid="quick-actions" />,
}));

vi.mock('../../features/machine-config/components/ApplyTopFavoriteModelsButton', () => ({
  ApplyTopFavoriteModelsButton: () => <div data-testid="apply-top-favorites" />,
  ApplyTopFavoritesFeedbackLine: () => null,
}));

vi.mock('./CommandQueuePanel', () => ({
  CommandQueuePanel: () => <div data-testid="command-queue-panel" />,
}));

// jsdom has no matchMedia. Report a desktop viewport so the picker uses a popover.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const duoStructure = getTeamStructure({ teamId: 'duo' });

const TEAMS: readonly TeamConfigEntry[] = [
  { id: 'duo', name: 'Duo', description: '', roles: ['planner', 'builder'], entryPoint: 'planner' },
];

const PRESET = { presetId: 'preset-deep', name: 'Deep work' };

function listResult(overrides: Record<string, unknown> = {}) {
  return {
    activeTeam: { teamStructureId: 'duo@1', updatedAt: 3 },
    limits: { nameMaxLength: 40, presetLimit: 20 },
    presets: [PRESET],
    activePreset: { ...PRESET, modified: false },
    hasSavedConfiguration: true,
    ...overrides,
  };
}

const PLAN = {
  activeTeam: { teamStructureId: 'duo@1', updatedAt: 3 },
  preset: { presetId: 'preset-deep', name: 'Deep work', updatedAt: 9 },
  workspace: { workspaceId: 'ws-1', workspaceLabel: 'host:/repo' },
  slots: [
    {
      role: 'planner',
      entry: { role: 'planner', agentHarness: 'opencode-sdk', model: 'claude-opus-4-8' },
      previous: { agentHarness: 'pi-sdk', model: 'gpt-5.6' },
      kind: 'change' as const,
    },
  ],
};

const COMPLETE = {
  outcome: 'complete' as const,
  presetId: 'preset-deep',
  appliedCount: 1,
  slots: [{ role: 'planner', outcome: 'requested' as const }],
};

const baseProps = {
  chatroomId: 'room-1' as Id<'chatroom_rooms'>,
  machineId: null,
  lifecycle: {
    teamId: 'duo',
    teamName: 'Duo',
    expectedRoles: [],
    participants: [],
    hasHistory: false,
  },
  statusReadModel: [],
  teamName: 'Duo',
  teamId: 'duo',
  defaultTeamId: 'duo',
  teams: TEAMS,
  onTeamChange: () => {},
  teamStructure: duoStructure,
  agentConfigs: [],
  onOpenAgent: vi.fn(),
  onOpenAgents: vi.fn(),
  hasRunningRemoteAgents: false,
  canStopRemoteAgents: false,
  onStartAllRemoteAgents: undefined,
  onStopAllRemoteAgents: undefined,
  onRestartAllRemoteAgents: undefined,
  isStoppingAgents: false,
  isStartingAllAgents: false,
};

describe('AgentPanel model presets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceId = 'ws-1';
    mocks.seedsArgs = undefined;
  });

  it('renders the preset row between the team toolbar and the agent rows', () => {
    mocks.list = listResult();
    render(<AgentPanel {...baseProps} />);

    const teamRow = screen.getByTestId('team-selector');
    const presetRow = screen.getByTestId('preset-trigger');
    const firstAgentRow = screen.getByTestId('agent-sidebar-row-planner');

    expect(
      teamRow.compareDocumentPosition(presetRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      presetRow.compareDocumentPosition(firstAgentRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('renders no preset row in the read-only team branch', () => {
    mocks.list = listResult();
    render(<AgentPanel {...baseProps} teamName="Duo" onTeamChange={undefined} teams={undefined} />);

    expect(screen.getByTestId('agent-team-read-only')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-trigger')).toBeNull();
  });

  it('disables the preset trigger while the team switch is busy', () => {
    mocks.list = listResult();
    render(<AgentPanel {...baseProps} isTeamSwitchBusy />);

    expect(screen.getByTestId('preset-trigger')).toBeDisabled();
  });

  it('disables the Apply preset deviation action while the team switch is busy', () => {
    mocks.list = listResult({ activePreset: { ...PRESET, modified: true } });
    render(<AgentPanel {...baseProps} isTeamSwitchBusy />);

    expect(screen.getByTestId('preset-apply-active')).toBeDisabled();
  });

  it('shows no deviation action for an unmodified active preset', () => {
    mocks.list = listResult({ activePreset: { ...PRESET, modified: false } });
    render(<AgentPanel {...baseProps} />);

    expect(screen.queryByTestId('preset-apply-active')).toBeNull();
    expect(screen.queryByTestId('preset-save-changes')).toBeNull();
  });

  it('keeps the deviation apply enabled when no current configuration is saved', () => {
    mocks.list = listResult({
      activePreset: { ...PRESET, modified: true },
      hasSavedConfiguration: false,
    });
    render(<AgentPanel {...baseProps} />);

    expect(screen.getByTestId('preset-apply-active')).toBeEnabled();
  });

  it('clears the inline apply summary when the active team token changes', async () => {
    mocks.list = listResult();
    mocks.plan = PLAN;
    mocks.mutation.mockResolvedValue(COMPLETE);
    const view = render(<AgentPanel {...baseProps} />);

    await userEvent.click(screen.getByTestId('preset-trigger'));
    await userEvent.click(await screen.findByRole('option', { name: /Deep work/ }));
    await userEvent.click(await screen.findByTestId('preset-apply-confirm'));

    expect(await screen.findByTestId('preset-apply-summary')).toBeInTheDocument();

    mocks.list = listResult({ activeTeam: { teamStructureId: 'duo@1', updatedAt: 4 } });
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);

    await waitFor(() => expect(screen.queryByTestId('preset-apply-summary')).toBeNull());
  });

  it('clears the inline apply summary when the active workspace changes', async () => {
    mocks.list = listResult();
    mocks.plan = PLAN;
    mocks.mutation.mockResolvedValue(COMPLETE);
    const view = render(<AgentPanel {...baseProps} />);

    await userEvent.click(screen.getByTestId('preset-trigger'));
    await userEvent.click(await screen.findByRole('option', { name: /Deep work/ }));
    await userEvent.click(await screen.findByTestId('preset-apply-confirm'));

    expect(await screen.findByTestId('preset-apply-summary')).toBeInTheDocument();

    mocks.workspaceId = 'ws-2';
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);

    await waitFor(() => expect(screen.queryByTestId('preset-apply-summary')).toBeNull());
  });

  it('opens the apply preview from the deviation action and applies the active preset', async () => {
    mocks.list = listResult({ activePreset: { ...PRESET, modified: true } });
    mocks.plan = PLAN;
    mocks.mutation.mockResolvedValue(COMPLETE);
    render(<AgentPanel {...baseProps} />);

    const applyActive = screen.getByTestId('preset-apply-active');
    expect(applyActive).toHaveTextContent('Apply preset');
    await userEvent.click(applyActive);

    expect(await screen.findByTestId('preset-apply-dialog')).toBeInTheDocument();
    expect(screen.getByText('Apply preset “Deep work”?')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-editor-dialog')).toBeNull();

    await userEvent.click(await screen.findByTestId('preset-apply-confirm'));

    expect(await screen.findByTestId('preset-apply-summary')).toBeInTheDocument();
    expect(mocks.mutation).toHaveBeenCalledWith(
      expect.objectContaining({ presetId: 'preset-deep' })
    );
    // A successful apply clears `modified`, so the deviation button unmounts
    // in the real panel. Focus must land on the picker trigger, not the
    // unmounting button.
    await waitFor(() => expect(screen.getByTestId('preset-trigger')).toHaveFocus());
  });

  it('returns focus to the deviation action when the deviation apply is cancelled', async () => {
    mocks.list = listResult({ activePreset: { ...PRESET, modified: true } });
    mocks.plan = PLAN;
    render(<AgentPanel {...baseProps} />);

    await userEvent.click(screen.getByTestId('preset-apply-active'));
    await userEvent.click(await screen.findByTestId('preset-apply-cancel'));

    await waitFor(() => expect(screen.getByTestId('preset-apply-active')).toHaveFocus());
  });

  it('seeds the update-from-current editor from the current configuration and the pencil from the preset', async () => {
    mocks.list = listResult({
      presets: [PRESET, { presetId: 'preset-fast', name: 'Fast' }],
      activePreset: { ...PRESET, modified: true },
    });
    mocks.seeds = {
      machineId: 'machine-1',
      preset: { presetId: 'preset-deep', name: 'Deep work', updatedAt: 9 },
      seeds: [
        {
          role: 'planner',
          agentType: 'remote',
          agentHarness: 'opencode-sdk',
          model: 'claude-opus-4-8',
          optional: false,
        },
        {
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'opencode-sdk',
          model: 'claude-opus-4-8',
          optional: false,
        },
      ],
    };
    mocks.mutation.mockResolvedValue({
      outcome: 'saved',
      presetId: 'preset-deep',
      name: 'Deep work',
      replaced: false,
    });
    render(<AgentPanel {...baseProps} />);

    await userEvent.click(screen.getByTestId('preset-trigger'));
    const updateButton = await screen.findByTestId('preset-update-from-current-Deep work');
    // The save action appears only on the active preset row.
    expect(screen.queryByTestId('preset-update-from-current-Fast')).toBeNull();
    expect(updateButton.querySelector('svg')).toHaveClass('lucide-save');
    await userEvent.click(updateButton);
    await waitFor(() =>
      expect(mocks.seedsArgs).toMatchObject({ presetId: 'preset-deep', seedFromCurrent: true })
    );
    expect(await screen.findByTestId('preset-editor-dialog')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('preset-save-submit'));
    await waitFor(() =>
      expect(mocks.mutation).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Deep work',
          edit: { presetId: 'preset-deep', expectedUpdatedAt: 9 },
        })
      )
    );

    await userEvent.click(screen.getByTestId('preset-trigger'));
    await userEvent.click(await screen.findByTestId('preset-edit-Deep work'));
    await waitFor(() => expect(mocks.seedsArgs).not.toHaveProperty('seedFromCurrent'));
  });
});
