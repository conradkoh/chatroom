import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentPanel } from '../AgentPanel';

const mocks = vi.hoisted(() => ({
  list: undefined as unknown,
  applyPlan: undefined as unknown,
  mutation: vi.fn(),
  workspaceId: 'ws-1' as string | null,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.mutation,
}));

vi.mock('convex/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexReact>();
  return {
    ...actual,
    useQueries: (queries: Record<string, { query?: unknown } | undefined>) => {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(queries)) {
        if (!entry) continue;
        if (entry.query === 'agentModelPresets:listAgentModelPresets') result[key] = mocks.list;
        else if (entry.query === 'applyToMachine:getApplyToMachinePlan')
          result[key] = mocks.applyPlan;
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
      writeAgentModelPreset: 'agentModelPresets:writeAgentModelPreset',
      applyAgentModelPreset: 'agentModelPresets:applyAgentModelPreset',
      deleteAgentModelPreset: 'agentModelPresets:deleteAgentModelPreset',
    },
    applyToMachine: {
      getApplyToMachinePlan: 'applyToMachine:getApplyToMachinePlan',
      applyToMachine: 'applyToMachine:applyToMachine',
    },
  },
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({
    chatroomId: 'room-1',
    workspaces: [],
    activeWorkspace: mocks.workspaceId === null ? null : { _registryId: mocks.workspaceId },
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

const TEAMS = [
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

const APPLY_PLAN = {
  source: {
    teamStructureId: 'duo@1',
    teamName: 'Duo',
    workspaceLabel: 'host-a:/repo',
    hasSavedSettings: true,
  },
  targets: [
    { chatroomId: 'room-alpha', displayName: 'Alpha', kind: 'team_switch' as const },
    { chatroomId: 'room-beta', displayName: 'Beta', kind: 'update' as const },
  ],
  counts: {
    teamSwitched: 1,
    agentSettingsUpdated: 1,
    alreadyMatching: 0,
    skipped: 0,
    runningAgentsToStop: 1,
    runningAgentsToRestart: 1,
  },
  token: 'review-token',
  unavailable: null,
};

const APPLIED = {
  outcome: 'complete' as const,
  targets: [
    { chatroomId: 'room-alpha', displayName: 'Alpha', outcome: 'team_switched' as const },
    { chatroomId: 'room-beta', displayName: 'Beta', outcome: 'restarted' as const },
  ],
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

const applyTrigger = () => screen.getByTestId('apply-to-machine-trigger');

async function openDialog() {
  await userEvent.click(applyTrigger());
  await userEvent.click(await screen.findByRole('option'));
  return screen.findByTestId('apply-to-machine-dialog');
}

async function applyOnce() {
  await openDialog();
  await userEvent.click(await screen.findByTestId('apply-to-machine-confirm'));
  return screen.findByTestId('apply-to-machine-summary');
}

describe('AgentPanel apply to machine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceId = 'ws-1';
    mocks.list = listResult();
    mocks.applyPlan = APPLY_PLAN;
    mocks.mutation.mockReset();
    mocks.mutation.mockResolvedValue(APPLIED);
  });

  it('places the trigger immediately after the preset trigger and before Save changes', () => {
    mocks.list = listResult({ activePreset: { ...PRESET, modified: true } });
    render(<AgentPanel {...baseProps} />);

    const presetTrigger = screen.getByTestId('preset-trigger');
    const trigger = applyTrigger();
    const saveChanges = screen.getByTestId('preset-save-changes');

    expect(
      presetTrigger.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      trigger.compareDocumentPosition(saveChanges) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    const row = trigger.closest('.flex-wrap');
    expect(row).not.toBeNull();
    expect(row).toContainElement(presetTrigger);
    expect(row).toContainElement(trigger);
  });

  it('disables the trigger while the team switch is busy', () => {
    render(<AgentPanel {...baseProps} isTeamSwitchBusy />);

    expect(applyTrigger()).toBeDisabled();
  });

  it('renders the inline unavailable line as an alert and disables the trigger', () => {
    mocks.applyPlan = {
      ...APPLY_PLAN,
      targets: [],
      counts: {
        teamSwitched: 0,
        agentSettingsUpdated: 0,
        alreadyMatching: 0,
        skipped: 0,
        runningAgentsToStop: 0,
        runningAgentsToRestart: 0,
      },
      token: '',
      unavailable: { code: 'no_team', message: 'Select a team in this chatroom first.' },
    };
    render(<AgentPanel {...baseProps} />);

    const line = screen.getByTestId('apply-to-machine-unavailable');
    expect(line).toHaveAttribute('role', 'alert');
    expect(line).toHaveTextContent('Select a team in this chatroom first.');
    expect(applyTrigger()).toBeDisabled();
  });

  it('renders the no-workspace unavailable line when there is no active workspace', () => {
    mocks.workspaceId = null;
    render(<AgentPanel {...baseProps} />);

    expect(screen.getByTestId('apply-to-machine-unavailable')).toHaveTextContent(
      'This chatroom has no active workspace. Open a workspace on the machine first.'
    );
    expect(applyTrigger()).toBeDisabled();
  });

  it('closes the picker before the dialog opens and shows the reviewed plan', async () => {
    render(<AgentPanel {...baseProps} />);

    await openDialog();

    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByTestId('apply-to-machine-counts')).toHaveTextContent(
      '1 team switched · 1 agent settings updated'
    );
    expect(screen.getAllByTestId('apply-to-machine-target')).toHaveLength(2);
  });

  it('sends the reviewed token and renders the summary below the preset row', async () => {
    render(<AgentPanel {...baseProps} />);

    const summary = await applyOnce();

    expect(mocks.mutation).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      workspaceId: 'ws-1',
      token: 'review-token',
    });
    expect(summary).toHaveAttribute('role', 'status');
    expect(summary).toHaveTextContent('Applied to chatrooms on this machine');
    expect(summary).toHaveTextContent('2 chatrooms changed');

    const presetTrigger = screen.getByTestId('preset-trigger');
    expect(
      presetTrigger.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-dialog')).toBeNull());
  });

  it('keeps the summary until the dismiss button removes it', async () => {
    const view = render(<AgentPanel {...baseProps} />);
    await applyOnce();

    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);
    expect(screen.getByTestId('apply-to-machine-summary')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss apply summary' }));

    expect(screen.queryByTestId('apply-to-machine-summary')).toBeNull();
  });

  it('clears the summary when the active team scope key changes', async () => {
    const view = render(<AgentPanel {...baseProps} />);
    await applyOnce();

    mocks.list = listResult({ activeTeam: { teamStructureId: 'duo@1', updatedAt: 4 } });
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);

    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-summary')).toBeNull());
  });

  it('clears the summary when the active workspace changes', async () => {
    const view = render(<AgentPanel {...baseProps} />);
    await applyOnce();

    mocks.workspaceId = 'ws-2';
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);

    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-summary')).toBeNull());
  });

  it('clears the summary when a new apply starts', async () => {
    render(<AgentPanel {...baseProps} />);
    await applyOnce();

    let resolveApply!: (value: typeof APPLIED) => void;
    mocks.mutation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveApply = resolve;
        })
    );

    await openDialog();
    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));

    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-summary')).toBeNull());

    resolveApply(APPLIED);
    expect(await screen.findByTestId('apply-to-machine-summary')).toBeInTheDocument();
  });

  it('supports a keyboard-only path from the trigger to the summary and back to the trigger', async () => {
    render(<AgentPanel {...baseProps} />);

    await userEvent.tab();
    await userEvent.tab();
    expect(applyTrigger()).toHaveFocus();

    // Enter opens the popover and focuses the option.
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('option')).toHaveFocus());

    // Escape closes the popover and returns focus to the trigger.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    await waitFor(() => expect(applyTrigger()).toHaveFocus());

    // Reopen, select the option with Enter, and land on the dialog Cancel button.
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('option')).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await screen.findByTestId('apply-to-machine-dialog');
    await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel')).toHaveFocus());

    // Tab from Cancel to the primary and confirm with Enter.
    await userEvent.tab();
    expect(screen.getByTestId('apply-to-machine-confirm')).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    expect(await screen.findByTestId('apply-to-machine-summary')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-dialog')).toBeNull());
    await waitFor(() => expect(applyTrigger()).toHaveFocus());
  });
});
