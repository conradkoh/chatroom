import { fireEvent, render, screen, within } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { AgentRoleLifecycleTag } from '@workspace/shared/domain/agent-role';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentRoleStatusReadModel } from '../../hooks/useAgentPanelData';
import type { AgentConfig } from '../../types/machine';
import { AgentPanel } from '../AgentPanel';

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
vi.mock('./TeamSelectorDropdown', () => ({
  TeamSelectorDropdown: () => <div data-testid="team-selector" />,
}));
vi.mock('../../features/model-presets/components/AgentModelPresetControls', () => ({
  AgentModelPresetControls: () => <div data-testid="model-preset-controls" />,
}));

const lifecycle = {
  teamId: 'duo',
  teamName: 'Duo',
  expectedRoles: getTeamStructure({ teamId: 'duo' }).roles.map(({ role }) => role),
  participants: [],
  hasHistory: false,
};

const duoStructure = getTeamStructure({ teamId: 'duo' });

/** Six permanent roles, so the section-level preview cap of three actually bites. */
const permanentOverflowStructure = {
  ...duoStructure,
  roles: [
    { role: 'planner', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'builder', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'analyst', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'tester', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'auditor', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'docsmith', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
  ],
};

/** Canonical duo ephemerals in render order: planning, exploration, review, work — then by name. */
const DUO_EPHEMERAL_RENDER_ORDER = [
  'architect',
  'product-manager',
  'uiux-engineer',
  'researcher',
  'triage',
  'reviewer',
  'game-asset-designer',
  'prompt-engineer',
];

const panelProps = {
  chatroomId: 'room-1' as Id<'chatroom_rooms'>,
  machineId: null,
  lifecycle,
  statusReadModel: [],
  teamName: undefined,
  teamId: undefined,
  defaultTeamId: undefined,
  teams: undefined,
  onTeamChange: undefined,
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

type StatusValue = NonNullable<AgentRoleStatusReadModel['status']>;

/** Builds one projected role-status row, shaped like a `listStatus` row. */
function statusRow(
  role: string,
  status: StatusValue,
  hasAssignedTask = false
): AgentRoleStatusReadModel {
  return { role, roleKind: 'ephemeral', status, hasAssignedTask, projectedAt: Date.now() };
}

const ephemeralToggle = () => screen.getByTestId('ephemeral-agent-group-toggle');
const expandEphemerals = () => fireEvent.click(ephemeralToggle());

/** Roles in DOM order, read off the row test ids so the aria-label shape is free to change. */
const roleOrder = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll<HTMLElement>('[data-testid^="agent-sidebar-row-"][role="button"]')
  ).map((row) => row.getAttribute('data-testid')?.replace('agent-sidebar-row-', ''));

describe('AgentPanel', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps the team selector available when no team is currently assigned', () => {
    render(
      <AgentPanel
        {...panelProps}
        lifecycle={null}
        teamStructure={null}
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
      />
    );

    expect(screen.getByTestId('team-selector')).toBeInTheDocument();
    expect(screen.getByText('No team configured')).toBeInTheDocument();
  });

  it('shows the read-only team label when no team change handler is supplied', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} teamName="Duo" />);
    expect(screen.getByTestId('agent-team-read-only')).toHaveTextContent('Duo');
    expect(screen.getByTestId('agent-team-read-only')).toHaveAttribute(
      'aria-label',
      'Team Duo (read-only)'
    );
    expect(screen.queryByTestId('team-selector')).toBeNull();
  });

  it('renders the agent-action feedback directly under the toolbar and dismisses it', () => {
    const onDismiss = vi.fn();
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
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
        onTeamChange={() => {}}
        agentActionFeedback={{
          id: 1,
          tone: 'warning',
          title: 'Started 2 of 3 agents',
          items: ['builder: No favourite for this team on this machine'],
        }}
        onDismissAgentActionFeedback={onDismiss}
      />
    );

    const slot = screen.getByTestId('agent-action-feedback');
    expect(slot).toHaveTextContent('Started 2 of 3 agents');
    expect(slot).toHaveClass('text-[10px]', 'leading-4', 'mx-3', 'my-2');

    fireEvent.click(within(slot).getByRole('button', { name: 'Dismiss' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders the agent-action slot in a read-only panel when a draft exists', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        teamName="Duo"
        agentActionFeedback={{ id: 2, tone: 'info', message: 'Team switched to Duo.' }}
      />
    );

    expect(screen.getByTestId('agent-team-read-only')).toBeInTheDocument();
    expect(screen.getByTestId('agent-action-feedback')).toHaveTextContent('Team switched to Duo.');
  });

  it('groups the apply-top-favourites button with the quick actions in the team toolbar', () => {
    render(
      <AgentPanel
        {...panelProps}
        lifecycle={null}
        teamStructure={duoStructure}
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
      />
    );

    expect(
      within(screen.getByTestId('agent-team-actions')).getByTestId('quick-actions')
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('agent-team-actions')).getByTestId('apply-top-favorites')
    ).toBeInTheDocument();
  });

  it('renders the permanent roles as one team-ordered list, not split by class', () => {
    const { container } = render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    expect(roleOrder(container)).toEqual(['planner', 'builder']);
    expect(screen.queryByTestId(/^agent-class-header-/)).toBeNull();
  });

  it('renders trio permanents in team order, which is not class order', () => {
    const trio = getTeamStructure({ teamId: 'trio' });
    const { container } = render(<AgentPanel {...panelProps} teamStructure={trio} />);
    expect(roleOrder(container)).toEqual(['coordinator', 'specifier', 'builder']);
  });

  it('renders trio-v2 permanents in team order: coordinator, prime, refine', () => {
    const { container } = render(
      <AgentPanel {...panelProps} teamStructure={getTeamStructure({ teamId: 'trio-v2' })} />
    );
    expect(roleOrder(container)).toEqual(['coordinator', 'prime', 'refine']);
  });

  it.each([
    ['duo', DUO_EPHEMERAL_RENDER_ORDER],
    ['trio-v2', DUO_EPHEMERAL_RENDER_ORDER],
    ['trio', DUO_EPHEMERAL_RENDER_ORDER],
    [
      'solo',
      ['architect', 'product-manager', 'uiux-engineer', 'triage', 'reviewer', 'prompt-engineer'],
    ],
  ] as const)(
    'renders every %s role exactly once, ephemerals in class order then by name',
    (teamId, expectedEphemeralOrder) => {
      const structure = getTeamStructure({ teamId });
      const { container } = render(<AgentPanel {...panelProps} teamStructure={structure} />);
      const permanentOrder = roleOrder(container);
      expect(permanentOrder).toEqual(
        structure.roles
          .filter(
            ({ lifecycle: roleLifecycle }) => roleLifecycle === AgentRoleLifecycleTag.Permanent
          )
          .map(({ role }) => role)
      );

      expandEphemerals();

      const rendered = roleOrder(container);
      expect(rendered).toHaveLength(structure.roles.length);
      expect(new Set(rendered).size).toBe(structure.roles.length);
      expect(rendered.slice(permanentOrder.length)).toEqual([...expectedEphemeralOrder]);
      for (const role of rendered) {
        const rows = screen.getAllByLabelText(new RegExp(`^${role} \\(`, 'i'));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent(/OFFLINE/i);
      }
      expect(screen.queryByLabelText(/^enhancer/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId('agent-sidebar-row-verifier')).toBeNull();
      expect(screen.queryByText(/View More/)).not.toBeInTheDocument();
    }
  );

  it('collapses every ephemeral agent into one disclosure and expands them all at once', () => {
    const { container } = render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    expect(screen.getAllByTestId('ephemeral-agent-group-toggle')).toHaveLength(1);
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(roleOrder(container)).toEqual(['planner', 'builder']);

    expandEphemerals();

    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByTestId('ephemeral-agent-group-toggle')).toHaveLength(1);
    expect(roleOrder(container)).toEqual(['planner', 'builder', ...DUO_EPHEMERAL_RENDER_ORDER]);
  });

  it('shows the section-wide counts on the single disclosure', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('triage', 'error'), statusRow('architect', 'working')]}
      />
    );
    expect(screen.getByText('1 online')).toBeInTheDocument();
    expect(screen.getByText('6 offline')).toBeInTheDocument();
    expect(screen.getByText('1 errored')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Ephemeral (8): 1 online, 6 offline, 1 errored. Show group.',
      })
    ).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([
    ['starting', 'STARTING'],
    ['offline', 'OFFLINE'],
    ['error', 'OFFLINE (ERROR)'],
    ['waiting', 'WAITING'],
    ['working', 'WORKING'],
  ] as const)('keeps an assigned %s agent visible below the disclosure', (status, label) => {
    const { container } = render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', status, true)]}
      />
    );
    expect(screen.getByTestId('agent-sidebar-row-architect')).toHaveTextContent(label);
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
    // Assigned rows render after the disclosure, before nothing else is expanded.
    expect(roleOrder(container)).toEqual(['planner', 'builder', 'architect']);
  });

  it('orders assigned ephemeral rows by class too', () => {
    const { container } = render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[
          statusRow('prompt-engineer', 'working', true),
          statusRow('reviewer', 'working', true),
          statusRow('architect', 'working', true),
        ]}
      />
    );
    expect(roleOrder(container)).toEqual([
      'planner',
      'builder',
      'architect',
      'reviewer',
      'prompt-engineer',
    ]);
  });

  it('returns an agent to the disclosure when the assignment clears', () => {
    const { rerender } = render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working', true)]}
      />
    );
    expect(screen.getByTestId('agent-sidebar-row-architect')).toHaveTextContent('WORKING');

    rerender(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working', false)]}
      />
    );

    expect(screen.queryByTestId('agent-sidebar-row-architect')).toBeNull();
    expect(screen.getByText('1 online')).toBeInTheDocument();
    expect(screen.getByText('7 offline')).toBeInTheDocument();
    expandEphemerals();
    expect(screen.getByTestId('agent-sidebar-row-architect')).toHaveTextContent('WORKING');
  });

  it('renders status, last seen and model for every row, with — when no model is saved', () => {
    const config: AgentConfig = {
      machineId: 'machine-1',
      hostname: 'test-host',
      role: 'architect',
      agentType: 'cursor-sdk',
      workingDir: '/Users/alice/chatroom',
      model: 'opencode/big-pickle',
      availableHarnesses: ['cursor-sdk'],
      updatedAt: 1,
    };
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        agentConfigs={[config]}
        statusReadModel={[statusRow('architect', 'working')]}
      />
    );
    expandEphemerals();

    const architect = screen.getByTestId('agent-sidebar-row-architect');
    expect(architect).toHaveTextContent(/WORKING/);
    expect(architect).toHaveTextContent(/never/);
    expect(architect).toHaveTextContent(/big pickle/i);

    // Every other row with no saved config still carries all three lines.
    const triage = screen.getByTestId('agent-sidebar-row-triage');
    expect(triage).toHaveTextContent(/OFFLINE/);
    expect(triage).toHaveTextContent(/never/);
    expect(triage).toHaveTextContent('—');
  });

  it('marks each row with its class, without adding a tab stop', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    expect(screen.getByTestId('agent-sidebar-row-planner')).toHaveAttribute(
      'data-agent-class',
      'coordination'
    );
    expect(screen.getByTestId('agent-sidebar-row-builder')).toHaveAttribute(
      'data-agent-class',
      'work'
    );
    expect(screen.getByTestId('agent-class-glyph-planner')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByLabelText(/^planner \(Coordination\):/i)).toBeInTheDocument();

    expandEphemerals();
    expect(screen.getByTestId('agent-sidebar-row-architect')).toHaveAttribute(
      'data-agent-class',
      'planning'
    );
    expect(screen.getByTestId('agent-sidebar-row-triage')).toHaveAttribute(
      'data-agent-class',
      'exploration'
    );
    expect(screen.getByTestId('agent-sidebar-row-reviewer')).toHaveAttribute(
      'data-agent-class',
      'review'
    );
  });

  it('marks the coordinator row as work', () => {
    render(<AgentPanel {...panelProps} teamStructure={getTeamStructure({ teamId: 'trio-v2' })} />);
    expect(screen.getByTestId('agent-sidebar-row-coordinator')).toHaveAttribute(
      'data-agent-class',
      'work'
    );
    expect(screen.getByLabelText(/^coordinator \(Work\):/i)).toBeInTheDocument();
  });

  it('renders no class glyph for an unclassified role', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={{
          ...duoStructure,
          roles: [
            { role: 'analyst', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
            { role: 'architect', lifecycle: AgentRoleLifecycleTag.Ephemeral, optional: true },
          ],
        }}
      />
    );
    expect(screen.getByTestId('agent-sidebar-row-analyst')).toHaveAttribute('data-agent-class', '');
    expect(screen.queryByTestId('agent-class-glyph-analyst')).toBeNull();
  });

  it('caps permanent rows at the section preview limit and reports one hidden count', () => {
    const onOpenAgents = vi.fn();
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={permanentOverflowStructure}
        onOpenAgents={onOpenAgents}
      />
    );
    expect(screen.getByText('Agents (6)')).toBeInTheDocument();
    for (const role of ['planner', 'builder', 'analyst']) {
      expect(screen.getByTestId(`agent-sidebar-row-${role}`)).toBeInTheDocument();
    }
    for (const role of ['tester', 'auditor', 'docsmith']) {
      expect(screen.queryByTestId(`agent-sidebar-row-${role}`)).toBeNull();
    }
    expect(screen.getByText('View More (3 more items)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('View More (3 more items)'));
    expect(onOpenAgents).toHaveBeenCalledTimes(1);
  });

  it('renders no disclosure when a team has no ephemeral roles', () => {
    render(
      <AgentPanel
        {...panelProps}
        lifecycle={{ ...lifecycle, expectedRoles: ['planner', 'builder'] }}
        teamStructure={{
          ...duoStructure,
          roles: duoStructure.roles.filter(
            ({ lifecycle: roleLifecycle }) => roleLifecycle === AgentRoleLifecycleTag.Permanent
          ),
        }}
      />
    );
    expect(screen.queryByTestId('ephemeral-agent-group-toggle')).toBeNull();
    expect(screen.queryByText(/Ephemeral/)).toBeNull();
  });

  it('keeps the disclosure shell when every ephemeral role is assigned', () => {
    const { container } = render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={DUO_EPHEMERAL_RENDER_ORDER.map((role) => statusRow(role, 'working', true))}
      />
    );
    // The disclosure is the only control that can show the group, so it stays rendered
    // and its body reports that no members are left inside.
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(roleOrder(container)).toEqual(['planner', 'builder', ...DUO_EPHEMERAL_RENDER_ORDER]);
    expandEphemerals();
    expect(screen.getByText('No agents in group')).toBeInTheDocument();
  });

  it('shows the loading line once while statuses load, then resolves', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} statusReadModel={undefined} />);
    expect(screen.getByText('Agents (10)')).toBeInTheDocument();
    expect(screen.getAllByText('Loading statuses…')).toHaveLength(1);
    expandEphemerals();
    const triage = screen.getByLabelText(/^triage \(Exploration\): Loading\.\.\./i);
    expect(within(triage).getByLabelText('Status: Loading...')).toBeInTheDocument();
  });

  it('keeps the disclosure expanded across rerenders and a team change in the same room', () => {
    const { rerender } = render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    expandEphemerals();
    rerender(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working')]}
      />
    );
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'true');
    rerender(<AgentPanel {...panelProps} teamStructure={getTeamStructure({ teamId: 'trio' })} />);
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps expansion in session and writes no storage key', () => {
    const roomProps = {
      ...panelProps,
      chatroomId: 'room-1' as Id<'chatroom_rooms'>,
      teamStructure: duoStructure,
    };
    const ephemeralStorageKeys = () =>
      Object.keys(localStorage).filter((key) => key.includes('ephemeralAgentsExpanded'));

    const first = render(<AgentPanel {...roomProps} />);
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
    expandEphemerals();
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('ephemeral-agent-group-body').children).toHaveLength(
      DUO_EPHEMERAL_RENDER_ORDER.length
    );
    expect(ephemeralStorageKeys()).toEqual([]);
    first.unmount();

    // A remount starts collapsed again and still wrote nothing.
    render(<AgentPanel {...roomProps} />);
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(ephemeralStorageKeys()).toEqual([]);
  });

  it('ignores a legacy persisted expansion value', () => {
    localStorage.setItem('chatroom:room-3:ephemeralAgentsExpanded', 'true');
    render(
      <AgentPanel
        {...panelProps}
        chatroomId={'room-3' as Id<'chatroom_rooms'>}
        teamStructure={duoStructure}
      />
    );
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
  });

  it('collapses the disclosure when the chatroom changes', () => {
    const { rerender } = render(
      <AgentPanel
        {...panelProps}
        chatroomId={'room-1' as Id<'chatroom_rooms'>}
        teamStructure={duoStructure}
      />
    );
    expandEphemerals();
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <AgentPanel
        {...panelProps}
        chatroomId={'room-2' as Id<'chatroom_rooms'>}
        teamStructure={duoStructure}
      />
    );
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens config for an assigned agent without expanding the disclosure', () => {
    const onOpenAgent = vi.fn();
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working', true)]}
        onOpenAgent={onOpenAgent}
      />
    );
    fireEvent.click(screen.getByTestId('agent-sidebar-row-architect'));
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
    expect(onOpenAgent).toHaveBeenCalledWith('architect');
    expect(ephemeralToggle()).toHaveAttribute('aria-expanded', 'false');
  });

  it('renders normalized effort suffix from agent config model variant', () => {
    const plannerConfig: AgentConfig = {
      machineId: 'machine-1',
      hostname: 'test-host',
      role: 'planner',
      agentType: 'cursor-sdk',
      workingDir: '/Users/alice/chatroom',
      model: 'gpt-5.6-terra[reasoning=high]',
      availableHarnesses: ['cursor-sdk'],
      updatedAt: Date.now(),
    };

    render(
      <AgentPanel {...panelProps} teamStructure={duoStructure} agentConfigs={[plannerConfig]} />
    );

    expect(screen.getByText('Gpt 5.6 Terra [high]')).toBeInTheDocument();
  });

  it('renders the dotted, title-cased model label in the sidebar for Claude haiku 5.5', () => {
    const haikuConfig: AgentConfig = {
      machineId: 'machine-1',
      hostname: 'test-host',
      role: 'planner',
      agentType: 'claude-sdk',
      workingDir: '/Users/alice/chatroom',
      model: 'anthropic/claude-haiku-5-5[effort=high]',
      availableHarnesses: ['claude-sdk'],
      updatedAt: Date.now(),
    };

    render(
      <AgentPanel {...panelProps} teamStructure={duoStructure} agentConfigs={[haikuConfig]} />
    );

    expect(screen.getByText('Claude Haiku 5.5 [high]')).toBeInTheDocument();
    expect(screen.queryByText('claude-haiku-5-5 [high]')).not.toBeInTheDocument();
  });

  it('shows the newest configuration snapshot for each role', () => {
    const baseConfig: AgentConfig = {
      machineId: 'machine-1',
      hostname: 'test-host',
      role: 'planner',
      agentType: 'cursor-sdk',
      workingDir: '/Users/alice/chatroom',
      model: 'opencode/big-pickle',
      availableHarnesses: ['cursor-sdk'],
      updatedAt: 100,
    };
    const newerConfig: AgentConfig = {
      ...baseConfig,
      model: 'openai/gpt-5.6-luna[reasoning=low]',
      updatedAt: 200,
    };

    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        agentConfigs={[newerConfig, baseConfig]}
      />
    );

    expect(screen.getByText('Gpt 5.6 Luna [low]')).toBeInTheDocument();
    expect(screen.queryByText('big-pickle')).not.toBeInTheDocument();
  });
});
