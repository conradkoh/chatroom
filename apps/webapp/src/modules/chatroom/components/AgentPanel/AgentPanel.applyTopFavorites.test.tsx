import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentPanel } from '../AgentPanel';

const mocks = vi.hoisted(() => ({
  plan: undefined as unknown,
  applyFavorites: vi.fn(),
  failRoles: [] as string[],
  teamStructure: undefined as unknown,
  workspaceContext: null as unknown,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.applyFavorites,
  useSessionQuery: (ref: unknown) => {
    if (ref === 'chatrooms:getTeamStructureForChatroom') return mocks.teamStructure;
    if (ref === 'agents:getAgentFavoritePlan') return mocks.plan;
    return undefined;
  },
}));

vi.mock('convex/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexReact>();
  return {
    ...actual,
    useQueries: (queries: { plan?: unknown }) => ({
      plan: queries.plan ? mocks.plan : undefined,
    }),
  };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
    chatrooms: { getTeamStructureForChatroom: 'chatrooms:getTeamStructureForChatroom' },
    machines: { listMachines: 'machines:listMachines' },
  },
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => mocks.workspaceContext,
}));

vi.mock('./CommandQueuePanel', () => ({
  CommandQueuePanel: () => <div data-testid="command-queue-panel" />,
}));
vi.mock('./TeamSelectorDropdown', () => ({
  TeamSelectorDropdown: () => <div data-testid="team-selector" />,
}));
vi.mock('../../features/model-presets/components/AgentModelPresetControls', () => ({
  AgentModelPresetControls: () => <div data-testid="model-preset-controls" />,
}));

const activeWorkspace = {
  id: 'm1::/repo',
  machineId: 'm1',
  hostname: 'host-a',
  workingDir: '/repo',
  agentRoles: [],
  _registryId: 'ws-1',
  fileTreeSyncEnabled: false,
};

const workspaceContext = {
  chatroomId: 'room-1',
  workspaces: [activeWorkspace],
  activeWorkspace,
  isLoading: false,
  setPrimaryWorkspace: vi.fn(),
  removeWorkspace: vi.fn(),
};

const ACTIVE_TEAM = { teamStructureId: 'duo', updatedAt: 4 };

function seedTeam(
  teamId: string,
  overrides: Record<string, { agentHarness: string; model: string }[]>
) {
  const structure = getTeamStructure({ teamId });
  const offers = structure.roles.flatMap(({ role }) => {
    const top = overrides[role]?.[0];
    return top
      ? [
          {
            workspaceId: 'ws-1',
            workspaceLabel: 'host-a:/repo',
            role,
            kind: 'candidate' as const,
            favourite: top,
            previous: null,
            expectedRequestId: `req-${role}`,
          },
        ]
      : [];
  });
  mocks.plan = { activeTeam: ACTIVE_TEAM, workspaceCount: 1, offers };
  return structure;
}

const baseLifecycle = {
  teamId: 'duo',
  teamName: 'Duo',
  expectedRoles: getTeamStructure({ teamId: 'duo' }).roles.map(({ role }) => role),
  participants: [],
  hasHistory: false,
};

function renderPanel() {
  return render(
    <AgentPanel
      chatroomId={'room-1' as Id<'chatroom_rooms'>}
      machineId={null}
      lifecycle={baseLifecycle}
      teamStructure={getTeamStructure({ teamId: 'duo' })}
      statusReadModel={[]}
      teamName="Duo"
      teamId="duo"
      defaultTeamId="duo"
      teams={[
        {
          id: 'duo',
          name: 'Duo',
          description: '',
          roles: ['planner', 'builder'],
          entryPoint: 'planner',
        },
      ]}
      onTeamChange={async () => {}}
      agentConfigs={[]}
      onOpenAgent={vi.fn()}
      onOpenAgents={vi.fn()}
      hasRunningRemoteAgents={false}
      canStopRemoteAgents={false}
      onStartAllRemoteAgents={vi.fn()}
      onStopAllRemoteAgents={vi.fn()}
      onRestartAllRemoteAgents={vi.fn()}
      isStoppingAgents={false}
      isStartingAllAgents={false}
    />
  );
}

describe('AgentPanel apply top favourites', () => {
  beforeEach(() => {
    mocks.failRoles = [];
    mocks.applyFavorites.mockReset();
    mocks.applyFavorites.mockImplementation(({ reviewed }: { reviewed: { role: string }[] }) =>
      Promise.resolve({
        outcome: 'complete',
        appliedCount: reviewed.length - mocks.failRoles.length,
        slots: reviewed.map((entry) =>
          mocks.failRoles.includes(entry.role)
            ? {
                workspaceId: 'ws-1',
                workspaceLabel: 'host-a:/repo',
                role: entry.role,
                outcome: 'failed' as const,
                reason: {
                  code: 'favourite_harness_unavailable' as const,
                  message: 'harness missing',
                },
              }
            : {
                workspaceId: 'ws-1',
                workspaceLabel: 'host-a:/repo',
                role: entry.role,
                outcome: 'requested' as const,
              }
        ),
      })
    );
    mocks.workspaceContext = workspaceContext;
    mocks.teamStructure = getTeamStructure({ teamId: 'duo' });
  });

  it('applies both roles top favourites from the sidebar toolbar', async () => {
    mocks.teamStructure = seedTeam('duo', {
      planner: [{ agentHarness: 'claude-sdk', model: 'opus' }],
      builder: [{ agentHarness: 'opencode-sdk', model: 'gpt-5' }],
    });

    renderPanel();

    const group = screen.getByTestId('agent-team-actions');
    expect(within(group).getByRole('button', { name: 'Start agents' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Stop agents' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Restart agents' })).toBeInTheDocument();
    const apply = within(group).getByRole('button', { name: 'Apply top favourite models' });
    expect(apply).toBeEnabled();

    fireEvent.click(apply);

    await waitFor(() => expect(mocks.applyFavorites).toHaveBeenCalledTimes(1));
    expect(mocks.applyFavorites).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      mode: 'apply',
      workspaceId: 'ws-1',
      expectedTeam: ACTIVE_TEAM,
      reviewed: [
        {
          role: 'planner',
          workspaceId: 'ws-1',
          favourite: { agentHarness: 'claude-sdk', model: 'opus' },
          expectedRequestId: 'req-planner',
        },
        {
          role: 'builder',
          workspaceId: 'ws-1',
          favourite: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
          expectedRequestId: 'req-builder',
        },
      ],
    });
    // The agent rows' status dots also use role="status", so find this line by its text.
    const feedback = await screen.findByText(
      'Applied top favourite model to 2 agent(s): 2 requested.'
    );
    expect(feedback).toHaveAttribute('role', 'status');
  });

  it('shows a failed apply below the toolbar row, outside the toolbar', async () => {
    seedTeam('duo', {
      planner: [{ agentHarness: 'claude-sdk', model: 'opus' }],
      builder: [{ agentHarness: 'opencode-sdk', model: 'gpt-5' }],
    });
    mocks.failRoles = ['planner'];

    renderPanel();

    const group = screen.getByTestId('agent-team-actions');
    fireEvent.click(within(group).getByRole('button', { name: 'Apply top favourite models' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Failed to apply top favourite model for planner (harness missing). Applied to 1 other agent(s): 1 requested.'
    );
    // The alert sits below the toolbar row. It must not grow the row.
    expect(group.contains(alert)).toBe(false);
    expect(within(group).queryByRole('alert')).toBeNull();
  });

  it('disables the apply button when no role has a favourite but leaves quick actions alone', async () => {
    seedTeam('duo', {});

    renderPanel();

    const group = screen.getByTestId('agent-team-actions');
    expect(
      within(group).getByRole('button', { name: 'Apply top favourite models' })
    ).toBeDisabled();
    expect(within(group).getByRole('button', { name: 'Start agents' })).toBeEnabled();

    fireEvent.click(within(group).getByRole('button', { name: 'Apply top favourite models' }));

    expect(mocks.applyFavorites).not.toHaveBeenCalled();
  });
});
