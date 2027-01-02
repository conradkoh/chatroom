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
  seeds: undefined as unknown,
  currentRun: undefined as unknown,
  mutation: vi.fn(),
  workspaceId: 'ws-1' as string | null,
  paginated: {
    results: [] as unknown[],
    status: 'Exhausted' as 'LoadingFirstPage' | 'LoadingMore' | 'CanLoadMore' | 'Exhausted',
    loadMore: vi.fn(),
  },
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
    useQueries: (queries: Record<string, { query?: unknown } | undefined>) => {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(queries)) {
        if (!entry) continue;
        if (entry.query === 'agentModelPresets:listAgentModelPresets') result[key] = mocks.list;
        else if (entry.query === 'agentModelPresets:getAgentModelPresetEditorSeeds')
          result[key] = mocks.seeds;
        else if (entry.query === 'applyToMachine:getCurrentRun') result[key] = mocks.currentRun;
      }
      return result;
    },
    usePaginatedQuery: (query: unknown) => {
      if (query === 'applyToMachine:listTargets') return mocks.paginated;
      return { results: [], status: 'Exhausted', loadMore: vi.fn() };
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
      getCurrentRun: 'applyToMachine:getCurrentRun',
      listTargets: 'applyToMachine:listTargets',
      start: 'applyToMachine:start',
      cancel: 'applyToMachine:cancel',
      dismiss: 'applyToMachine:dismiss',
    },
  },
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => ({
    chatroomId: 'room-1',
    workspaces: [],
    activeWorkspace:
      mocks.workspaceId === null
        ? null
        : { _registryId: mocks.workspaceId, hostname: 'host-a', workingDir: '/repo' },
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

const EMPTY_COUNTS = { total: 0, pending: 0, changed: 0, unchanged: 0, skipped: 0, failed: 0 };

const SOURCE = {
  teamStructureId: 'duo@1',
  teamName: 'Duo',
  workspaceLabel: 'host-a:/repo',
  hasSavedSettings: true,
};

const ACTIVE_RUN = {
  runId: 'run-1',
  status: 'running' as const,
  source: SOURCE,
  counts: { ...EMPTY_COUNTS, total: 2, pending: 2 },
  canCancel: true,
  createdAt: 1,
  updatedAt: 2,
};

const CANCELLED_RUN = {
  ...ACTIVE_RUN,
  status: 'cancelled' as const,
  counts: { ...EMPTY_COUNTS, total: 2, pending: 1, changed: 1 },
  canCancel: false,
  completedAt: 3,
};

const COMPLETE_RUN = {
  ...ACTIVE_RUN,
  status: 'complete' as const,
  counts: { ...EMPTY_COUNTS, total: 2, changed: 2 },
  canCancel: false,
  completedAt: 3,
};

const TARGET_JOBS = [
  {
    chatroomId: 'room-alpha',
    displayName: 'Alpha',
    status: 'done',
    outcome: 'team_switched',
  },
  { chatroomId: 'room-beta', displayName: 'Beta', status: 'done', outcome: 'updated' },
];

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

describe('AgentPanel apply to machine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceId = 'ws-1';
    mocks.list = listResult();
    mocks.currentRun = undefined;
    mocks.paginated = { results: [], status: 'Exhausted', loadMore: vi.fn() };
    mocks.mutation.mockReset();
    mocks.mutation.mockResolvedValue({ outcome: 'started', runId: 'run-1' });
  });

  it('places the trigger immediately after the preset trigger and before Apply preset', () => {
    mocks.list = listResult({ activePreset: { ...PRESET, modified: true } });
    render(<AgentPanel {...baseProps} />);

    const presetTrigger = screen.getByTestId('preset-trigger');
    const trigger = applyTrigger();
    const applyActive = screen.getByTestId('preset-apply-active');

    expect(
      presetTrigger.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      trigger.compareDocumentPosition(applyActive) & Node.DOCUMENT_POSITION_FOLLOWING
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

  it('renders no unavailable line and disables the trigger when there is no active workspace', () => {
    mocks.workspaceId = null;
    render(<AgentPanel {...baseProps} />);

    expect(screen.queryByTestId('apply-to-machine-unavailable')).toBeNull();
    expect(screen.queryByTestId('apply-to-machine-run')).toBeNull();
    expect(applyTrigger()).toBeDisabled();
  });

  it('maps a current-run query error to no panel and no sidebar error line', () => {
    mocks.currentRun = new Error('transport');
    render(<AgentPanel {...baseProps} />);

    expect(screen.queryByTestId('apply-to-machine-run')).toBeNull();
    expect(screen.queryByTestId('apply-to-machine-unavailable')).toBeNull();
    expect(applyTrigger()).toBeEnabled();
  });

  it('renders no run panel while the current-run read is loading', () => {
    render(<AgentPanel {...baseProps} />);

    expect(screen.queryByTestId('apply-to-machine-run')).toBeNull();
  });

  it('starts a run from the confirmation dialog and renders the active panel below the preset row', async () => {
    const view = render(<AgentPanel {...baseProps} />);

    await openDialog();
    expect(screen.queryByTestId('apply-to-machine-counts')).toBeNull();
    expect(screen.getByTestId('apply-to-machine-confirm')).toHaveTextContent(
      'Apply to chatrooms on this machine'
    );
    await userEvent.click(screen.getByTestId('apply-to-machine-confirm'));

    await waitFor(() =>
      expect(mocks.mutation).toHaveBeenCalledWith({ chatroomId: 'room-1', workspaceId: 'ws-1' })
    );
    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-dialog')).toBeNull());

    mocks.currentRun = ACTIVE_RUN;
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);

    const panel = await screen.findByTestId('apply-to-machine-run');
    expect(panel).toHaveTextContent('Applying to chatrooms… 0 of 2 done');
    const presetTrigger = screen.getByTestId('preset-trigger');
    expect(
      presetTrigger.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('cancels an active run and moves focus to the terminal dismiss button', async () => {
    mocks.currentRun = ACTIVE_RUN;
    const view = render(<AgentPanel {...baseProps} />);

    await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));
    await userEvent.click(screen.getByTestId('apply-to-machine-stop-confirm-button'));

    await waitFor(() => expect(mocks.mutation).toHaveBeenCalledWith({ runId: 'run-1' }));

    mocks.currentRun = CANCELLED_RUN;
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);

    await waitFor(() =>
      expect(screen.getByTestId('apply-to-machine-run')).toHaveAttribute('data-status', 'cancelled')
    );
    await waitFor(() =>
      expect(screen.getByTestId('apply-to-machine-summary-dismiss')).toHaveFocus()
    );
  });

  it('renders a terminal complete run on mount from listTargets and loads more rows', async () => {
    mocks.currentRun = COMPLETE_RUN;
    mocks.paginated = {
      results: TARGET_JOBS,
      status: 'CanLoadMore',
      loadMore: vi.fn(),
    };
    render(<AgentPanel {...baseProps} />);

    expect(await screen.findByTestId('apply-to-machine-run-counts')).toHaveTextContent(
      '2 chatrooms changed'
    );
    expect(screen.getByTestId('apply-to-machine-summary-row-room-alpha')).toHaveTextContent(
      'TEAM SWITCHED'
    );
    expect(screen.getByTestId('apply-to-machine-summary-row-room-beta')).toHaveTextContent(
      'UPDATED'
    );

    await userEvent.click(screen.getByTestId('apply-to-machine-load-more'));
    expect(mocks.paginated.loadMore).toHaveBeenCalledWith(50);
  });

  it('dismisses a terminal run and returns focus to the apply trigger', async () => {
    mocks.currentRun = COMPLETE_RUN;
    mocks.mutation.mockResolvedValue({ outcome: 'dismissed' });
    render(<AgentPanel {...baseProps} />);
    await screen.findByTestId('apply-to-machine-run');

    await userEvent.click(screen.getByTestId('apply-to-machine-summary-dismiss'));

    await waitFor(() => expect(mocks.mutation).toHaveBeenCalledWith({ runId: 'run-1' }));
    await waitFor(() => expect(applyTrigger()).toHaveFocus());
  });

  it('supports a keyboard-only path from the trigger through the dialog to the run panel', async () => {
    const view = render(<AgentPanel {...baseProps} />);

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

    await waitFor(() => expect(screen.queryByTestId('apply-to-machine-dialog')).toBeNull());
    await waitFor(() => expect(applyTrigger()).toHaveFocus());

    mocks.currentRun = ACTIVE_RUN;
    view.rerender(<AgentPanel {...baseProps} agentConfigs={[]} />);
    expect(await screen.findByTestId('apply-to-machine-run')).toBeInTheDocument();
  });
});
