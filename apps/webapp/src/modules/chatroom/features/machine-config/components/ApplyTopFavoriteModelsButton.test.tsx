import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyTopFavoriteModelsButton } from './ApplyTopFavoriteModelsButton';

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

vi.mock('../../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => mocks.workspaceContext,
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

/** Seeds the apply-mode plan for the team from each role's top favourite. */
function seedTeam(
  teamId: string,
  overrides: Record<string, { agentHarness: string; model: string }>
) {
  const structure = getTeamStructure({ teamId });
  const offers = structure.roles.flatMap(({ role }) => {
    const top = overrides[role];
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
  mocks.teamStructure = structure;
  return structure;
}

function defaultApplyResult(reviewed: { role: string; favourite: unknown }[]) {
  const slots = reviewed.map((entry) =>
    mocks.failRoles.includes(entry.role)
      ? {
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          role: entry.role,
          outcome: 'failed' as const,
          reason: { code: 'favourite_harness_unavailable', message: 'harness missing' },
        }
      : {
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          role: entry.role,
          outcome: 'requested' as const,
        }
  );
  return Promise.resolve({
    outcome: 'complete',
    appliedCount: slots.filter((slot) => slot.outcome !== 'failed').length,
    slots,
  });
}

describe('ApplyTopFavoriteModelsButton', () => {
  beforeEach(() => {
    mocks.failRoles = [];
    mocks.applyFavorites.mockReset();
    mocks.applyFavorites.mockImplementation(({ reviewed }: { reviewed: { role: string }[] }) =>
      defaultApplyResult(reviewed as { role: string; favourite: unknown }[])
    );
    mocks.workspaceContext = workspaceContext;
    seedTeam('duo', {});
  });

  it('applies both roles top favourites from the labelled button', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    const button = screen.getByRole('button', { name: 'Apply top favourites' });
    expect(button).toBeEnabled();

    fireEvent.click(button);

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
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Applied top favourite model to 2 agent(s): 2 requested.'
    );
  });

  it('applies the same top favourites from the icon button', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });

    render(<ApplyTopFavoriteModelsButton variant="icon" onFeedbackChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourite models' }));

    await waitFor(() => expect(mocks.applyFavorites).toHaveBeenCalledTimes(1));
    const reviewed = mocks.applyFavorites.mock.calls[0][0].reviewed as {
      role: string;
      favourite: { model: string };
    }[];
    expect(reviewed.map((entry) => entry.role)).toEqual(['planner', 'builder']);
    expect(reviewed.map((entry) => entry.favourite.model)).toEqual(['opus', 'gpt-5']);
  });

  it('publishes an expected plan limit beside the icon control', async () => {
    mocks.plan = new Error(
      'Agent operation exceeded the workspace × role pair limit; nothing was changed.'
    );
    const onFeedbackChange = vi.fn();

    render(<ApplyTopFavoriteModelsButton variant="icon" onFeedbackChange={onFeedbackChange} />);

    await waitFor(() =>
      expect(onFeedbackChange).toHaveBeenCalledWith({
        kind: 'error',
        message: 'Agent operation exceeded the workspace × role pair limit; nothing was changed.',
      })
    );
  });

  it('shows an expected plan limit visibly beside the labelled control', () => {
    mocks.plan = new Error(
      'Agent operation exceeded the workspace × role pair limit; nothing was changed.'
    );

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeDisabled();
    expect(
      screen.getByText(
        'Agent operation exceeded the workspace × role pair limit; nothing was changed.'
      )
    ).toBeInTheDocument();
  });

  it('disables the labelled button with the default hint when no role has a favourite', () => {
    seedTeam('duo', {});

    const { container } = render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    const button = screen.getByRole('button', { name: 'Apply top favourites' });
    expect(button).toBeDisabled();
    expect(
      screen.getByText('Sets each agent to its top favourite model on this machine.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/No favourite models/)).toBeNull();
    expect(container.querySelector('[title]')).toBeNull();

    fireEvent.click(button);

    expect(mocks.applyFavorites).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the default hint and shows the plan tooltip when a role has a favourite', () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });

    const { container } = render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeEnabled();
    expect(
      screen.getByText('Sets each agent to its top favourite model on this machine.')
    ).toBeInTheDocument();
    expect(container.querySelector('[title]')).toHaveAttribute(
      'title',
      'Apply top favourite model: planner → Opus, builder → Gpt 5'
    );
  });

  it('disables the icon button and publishes no error when no role has a favourite', () => {
    seedTeam('duo', {});
    const onFeedbackChange = vi.fn();

    const { container } = render(
      <ApplyTopFavoriteModelsButton variant="icon" onFeedbackChange={onFeedbackChange} />
    );

    expect(screen.getByRole('button', { name: 'Apply top favourite models' })).toBeDisabled();
    expect(container.querySelector('[title]')).toBeNull();
    expect(onFeedbackChange).not.toHaveBeenCalled();
  });

  it('shows the applying state and ignores a second click until the save resolves', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });
    let resolve!: (value: unknown) => void;
    mocks.applyFavorites.mockReturnValue(new Promise((done) => (resolve = done)));

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    const applying = screen.getByRole('button', { name: 'Applying…' });
    expect(applying).toBeDisabled();
    expect(applying).toHaveAttribute('aria-busy', 'true');
    expect(mocks.applyFavorites).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();

    fireEvent.click(applying);
    expect(mocks.applyFavorites).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    resolve({
      outcome: 'complete',
      appliedCount: 2,
      slots: [
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          role: 'planner',
          outcome: 'requested',
        },
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          role: 'builder',
          outcome: 'requested',
        },
      ],
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeEnabled()
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Applied top favourite model to 2 agent(s): 2 requested.'
    );
  });

  it('shows a partial failure as an inline alert that stays until the next apply', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });
    mocks.failRoles = ['planner'];

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to apply top favourite model for planner (harness missing). Applied to 1 other agent(s): 1 requested.'
    );
  });

  it('shows an unexpected mutation failure inline beside the button', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
    });
    mocks.applyFavorites.mockRejectedValue(new Error('network down'));

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('network down');
  });

  it('is disabled and explains an unavailable apply plan', () => {
    mocks.plan = {
      activeTeam: ACTIVE_TEAM,
      workspaceCount: 1,
      offers: [],
      unavailable: {
        code: 'inactive_workspace',
        message: 'The requested workspace is not active in this chatroom',
      },
    };

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeDisabled();
    expect(
      screen.getByText('The requested workspace is not active in this chatroom')
    ).toBeInTheDocument();
    expect(screen.queryByText(/No favourite models/)).toBeNull();
  });

  it('clears the previous outcome when the next apply starts', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Applied top favourite model to 2 agent(s): 2 requested.'
    );

    // The second apply never resolves, so the cleared hint is observable while it is in flight.
    mocks.applyFavorites.mockImplementation(() => new Promise(() => {}));

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('publishes the icon outcome to the caller and renders no inline text', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });
    mocks.failRoles = ['planner'];
    const onFeedbackChange = vi.fn();

    const { container } = render(
      <ApplyTopFavoriteModelsButton variant="icon" onFeedbackChange={onFeedbackChange} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourite models' }));

    await waitFor(() =>
      expect(onFeedbackChange).toHaveBeenLastCalledWith({
        kind: 'error',
        message:
          'Failed to apply top favourite model for planner (harness missing). Applied to 1 other agent(s): 1 requested.',
      })
    );
    expect(onFeedbackChange).toHaveBeenNthCalledWith(1, null);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('is disabled with the no-workspace reason when there is no active workspace', () => {
    mocks.workspaceContext = { ...workspaceContext, activeWorkspace: null, workspaces: [] };

    render(<ApplyTopFavoriteModelsButton variant="labelled" />);

    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeDisabled();
    expect(screen.getByText('No active workspace')).toBeInTheDocument();
  });

  it('re-keys to the new team roles after a team switch', async () => {
    seedTeam('duo', {
      planner: { agentHarness: 'claude-sdk', model: 'opus' },
      builder: { agentHarness: 'opencode-sdk', model: 'gpt-5' },
    });

    const { rerender } = render(<ApplyTopFavoriteModelsButton variant="labelled" />);
    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeEnabled();

    seedTeam('solo', {
      solo: { agentHarness: 'claude-sdk', model: 'sonnet' },
    });
    rerender(<ApplyTopFavoriteModelsButton variant="labelled" />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    await waitFor(() => expect(mocks.applyFavorites).toHaveBeenCalledTimes(1));
    const reviewed = mocks.applyFavorites.mock.calls[0][0].reviewed as {
      role: string;
      favourite: { model: string };
    }[];
    expect(reviewed).toEqual([
      {
        role: 'solo',
        workspaceId: 'ws-1',
        favourite: { agentHarness: 'claude-sdk', model: 'sonnet' },
        expectedRequestId: 'req-solo',
      },
    ]);
  });
});
