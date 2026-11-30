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

const lifecycle = {
  teamId: 'duo',
  teamName: 'Duo',
  expectedRoles: getTeamStructure({ teamId: 'duo' }).roles.map(({ role }) => role),
  participants: [],
  hasHistory: false,
};

const duoStructure = getTeamStructure({ teamId: 'duo' });

/** Four permanent custom roles in one class, so the per-class preview cap actually bites. */
const classOverflowStructure = {
  ...duoStructure,
  roles: [
    { role: 'planner', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'builder', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'analyst', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'tester', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'auditor', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'docsmith', lifecycle: AgentRoleLifecycleTag.Permanent, optional: false },
    { role: 'architect', lifecycle: AgentRoleLifecycleTag.Ephemeral, optional: true },
  ],
};
const pinnedTeamFacts = [
  {
    teamId: 'duo',
    classHeaders: ['Coordination', 'Exploration', 'Planning', 'Review', 'Work'],
    collapsedRoles: ['planner', 'builder'],
    expandedOrder: [
      'planner',
      'researcher',
      'triage',
      'product-manager',
      'architect',
      'uiux-engineer',
      'reviewer',
      'verifier',
      'builder',
      'prompt-engineer',
      'game-asset-designer',
    ],
  },
  {
    teamId: 'solo',
    classHeaders: ['Exploration', 'Planning', 'Review', 'Work'],
    collapsedRoles: ['solo'],
    expandedOrder: [
      'triage',
      'product-manager',
      'architect',
      'uiux-engineer',
      'verifier',
      'solo',
      'prompt-engineer',
    ],
  },
] as const;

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

const classSection = (key: string) => screen.getByTestId(`agent-class-${key}`);
const classToggle = (key: string) =>
  within(classSection(key)).getByTestId('ephemeral-agent-group-toggle');
const expandClass = (key: string) => fireEvent.click(classToggle(key));
const CLASS_KEYS = ['coordination', 'exploration', 'planning', 'review', 'work'] as const;
/** Clicks every present class disclosure, so expansion order is not assumed per team. */
const expandAllPresentClasses = () => {
  for (const key of CLASS_KEYS) {
    const toggle = within(
      screen.queryByTestId(`agent-class-${key}`) ?? document.createElement('div')
    ).queryByTestId('ephemeral-agent-group-toggle');
    if (toggle) fireEvent.click(toggle);
  }
};
const roleOrder = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('[role="button"][aria-label]')).map(
    (row) => row.getAttribute('aria-label')?.split(':')[0]
  );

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

  it.each(pinnedTeamFacts)(
    'renders each canonical $teamId role once, grouped by class in class order',
    ({ teamId, classHeaders, collapsedRoles, expandedOrder }) => {
      const structure = getTeamStructure({ teamId });
      const { container } = render(
        <AgentPanel
          {...panelProps}
          lifecycle={{
            ...lifecycle,
            teamId,
            teamName: teamId === 'duo' ? 'Duo' : 'Solo',
            expectedRoles: structure.roles.map(({ role }) => role),
          }}
          teamStructure={structure}
        />
      );

      expect(screen.getByText(`Agents (${structure.roles.length})`)).toBeInTheDocument();
      expect(screen.getAllByTestId(/^agent-class-header-/).map((el) => el.textContent)).toEqual([
        ...classHeaders,
      ]);
      // Collapsed by default: only permanent rows are role buttons, in class order.
      expect(roleOrder(container)).toEqual([...collapsedRoles]);

      expandAllPresentClasses();

      expect(roleOrder(container)).toEqual([...expandedOrder]);
      for (const role of expandedOrder) {
        const rows = screen.getAllByLabelText(new RegExp(`^${role}:`, 'i'));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent(/OFFLINE/i);
      }
      expect(screen.queryByLabelText(/enhancer:/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/View More/)).not.toBeInTheDocument();
    }
  );

  it('renders one section per non-empty class, in class order, each with a label', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    const sections = CLASS_KEYS.map((key) => classSection(key));
    for (let index = 1; index < sections.length; index += 1) {
      expect(
        sections[index - 1].compareDocumentPosition(sections[index]) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
    for (const [key, label] of [
      ['coordination', 'Coordination'],
      ['exploration', 'Exploration'],
      ['planning', 'Planning'],
      ['review', 'Review'],
      ['work', 'Work'],
    ] as const) {
      expect(screen.getByTestId(`agent-class-header-${key}`)).toHaveTextContent(label);
    }
  });

  it('omits an empty class group', () => {
    render(<AgentPanel {...panelProps} teamStructure={getTeamStructure({ teamId: 'solo' })} />);
    expect(screen.queryByTestId('agent-class-coordination')).toBeNull();
    expect(screen.queryByTestId('agent-class-header-coordination')).toBeNull();
    expect(classSection('exploration')).toBeInTheDocument();
  });

  it('gives the class labels no tab stop and orders the disclosures by class', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    for (const key of CLASS_KEYS) {
      const header = screen.getByTestId(`agent-class-header-${key}`);
      expect(header.tagName).toBe('DIV');
      expect(header).not.toHaveAttribute('role');
      expect(header).not.toHaveAttribute('tabindex');
    }
    expect(
      screen
        .getAllByTestId('ephemeral-agent-group-toggle')
        .map((el) => el.getAttribute('aria-label')?.split(':')[0])
    ).toEqual(['Ephemeral (2)', 'Ephemeral (3)', 'Ephemeral (2)', 'Ephemeral (2)']);
  });

  it('collapses each class independently and keeps permanent rows visible while collapsed', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    expect(
      within(classSection('coordination')).getByTestId('agent-sidebar-row-planner')
    ).toBeInTheDocument();
    expect(
      within(classSection('work')).getByTestId('agent-sidebar-row-builder')
    ).toBeInTheDocument();
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
    expandClass('planning');
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(classSection('planning')).getByTestId('agent-sidebar-row-architect')
    ).toBeInTheDocument();
    expect(classToggle('review')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText(/^reviewer:/i)).toBeNull();
  });

  it('opens the single-agent config callback from the triage row', () => {
    const onOpenAgent = vi.fn();
    const onOpenAgents = vi.fn();
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        onOpenAgent={onOpenAgent}
        onOpenAgents={onOpenAgents}
      />
    );
    expandClass('exploration');
    const triage = screen.getByLabelText(/triage:/i);
    fireEvent.click(triage);
    fireEvent.keyDown(triage, { key: 'Enter' });
    fireEvent.keyDown(triage, { key: ' ' });
    expect(onOpenAgent).toHaveBeenCalledTimes(3);
    for (const call of onOpenAgent.mock.calls) {
      expect(call).toEqual(['triage']);
    }
    expect(onOpenAgents).not.toHaveBeenCalled();
  });

  it('opens the single-agent config callback from a permanent row', () => {
    const onOpenAgent = vi.fn();
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} onOpenAgent={onOpenAgent} />);
    fireEvent.click(screen.getByTestId('agent-sidebar-row-planner'));
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
    expect(onOpenAgent).toHaveBeenCalledWith('planner');
  });

  it('shows the loading line once per class disclosure while statuses load', () => {
    render(<AgentPanel {...panelProps} teamStructure={duoStructure} statusReadModel={undefined} />);
    expect(screen.getByText('Agents (11)')).toBeInTheDocument();
    // duo has four classes with an ephemeral role: exploration, planning, review, work.
    expect(screen.getAllByText('Loading statuses…')).toHaveLength(4);
    expandClass('exploration');
    const triage = screen.getByLabelText(/triage: Loading/i);
    expect(within(triage).getByLabelText('Status: Loading...')).toBeInTheDocument();
  });

  it('shows the loading panel while the team structure is unresolved', () => {
    render(<AgentPanel {...panelProps} lifecycle={undefined} teamStructure={undefined} />);

    expect(screen.getByText('Agents (0)')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/triage:/i)).not.toBeInTheDocument();
  });

  it('shows each class its own resolved counts', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('triage', 'error'), statusRow('architect', 'working')]}
      />
    );
    const exploration = classSection('exploration');
    expect(within(exploration).getByText('0 online')).toBeInTheDocument();
    expect(within(exploration).getByText('1 offline')).toBeInTheDocument();
    expect(within(exploration).getByText('1 errored')).toBeInTheDocument();
    expect(
      within(exploration).getByRole('button', {
        name: 'Ephemeral (2): 0 online, 1 offline, 1 errored. Show group.',
      })
    ).toHaveAttribute('aria-expanded', 'false');
    const planning = classSection('planning');
    expect(within(planning).getByText('1 online')).toBeInTheDocument();
    expect(within(planning).getByText('2 offline')).toBeInTheDocument();
    expect(within(planning).getByText('0 errored')).toBeInTheDocument();
  });

  it('keeps an errored assigned agent below its own class disclosure', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('triage', 'error', true)]}
      />
    );
    const exploration = classSection('exploration');
    const triageRow = within(exploration).getByTestId('agent-sidebar-row-triage');
    expect(triageRow).toHaveTextContent('OFFLINE (ERROR)');
    expect(
      within(exploration)
        .getByTestId('ephemeral-agent-group-toggle')
        .compareDocumentPosition(triageRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^architect:/i)).toBeNull();
    expandClass('planning');
    expect(screen.getByLabelText(/^architect:/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^uiux-engineer:/i)).toBeInTheDocument();
  });

  it('keeps a working agent without an assigned task inside its own class disclosure', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working')]}
      />
    );
    expect(screen.queryByLabelText(/^architect:/i)).toBeNull();
    expect(within(classSection('planning')).getByText('1 online')).toBeInTheDocument();
    expandClass('planning');
    expect(screen.getByLabelText(/^architect:/i)).toBeInTheDocument();
  });

  it.each([
    ['starting', 'STARTING'],
    ['offline', 'OFFLINE'],
    ['error', 'OFFLINE (ERROR)'],
    ['waiting', 'WAITING'],
    ['working', 'WORKING'],
  ] as const)(
    'keeps an assigned %s agent below the collapsed class disclosure',
    (status, label) => {
      render(
        <AgentPanel
          {...panelProps}
          teamStructure={duoStructure}
          statusReadModel={[statusRow('architect', status, true)]}
        />
      );
      expect(
        within(classSection('planning')).getByTestId('agent-sidebar-row-architect')
      ).toHaveTextContent(label);
      expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
    }
  );

  it('omits a class disclosure when every ephemeral role in it is assigned', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={['product-manager', 'architect', 'uiux-engineer'].map((role) =>
          statusRow(role, 'working', true)
        )}
      />
    );
    const planning = classSection('planning');
    expect(within(planning).queryByTestId('ephemeral-agent-group-toggle')).toBeNull();
    for (const role of ['product-manager', 'architect', 'uiux-engineer']) {
      expect(within(planning).getByTestId(`agent-sidebar-row-${role}`)).toHaveTextContent(
        'WORKING'
      );
    }
    expect(screen.queryByText('No agents in group')).toBeNull();
    expect(classToggle('exploration')).toBeInTheDocument();
  });

  it('places each assigned agent below its own class disclosure', () => {
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[
          statusRow('architect', 'working', true),
          statusRow('triage', 'error', true),
        ]}
      />
    );
    const exploration = classSection('exploration');
    const planning = classSection('planning');
    const triageRow = within(exploration).getByTestId('agent-sidebar-row-triage');
    const architectRow = within(planning).getByTestId('agent-sidebar-row-architect');
    expect(
      within(exploration)
        .getByTestId('ephemeral-agent-group-toggle')
        .compareDocumentPosition(triageRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      within(planning)
        .getByTestId('ephemeral-agent-group-toggle')
        .compareDocumentPosition(architectRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^product-manager:/i)).toBeNull();
    expect(triageRow).toHaveTextContent('OFFLINE (ERROR)');
    expect(within(exploration).getByText('1 errored')).toBeInTheDocument();
    expect(within(planning).getByText('1 online')).toBeInTheDocument();
  });

  it('returns an agent to its class disclosure when the assignment clears', () => {
    const { rerender } = render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working', true)]}
      />
    );
    expect(
      within(classSection('planning')).getByTestId('agent-sidebar-row-architect')
    ).toBeInTheDocument();

    rerender(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working', false)]}
      />
    );

    expect(screen.queryByLabelText(/^architect:/i)).toBeNull();
    expect(within(classSection('planning')).getByText('1 online')).toBeInTheDocument();
    expect(within(classSection('planning')).getByText('2 offline')).toBeInTheDocument();
    expect(within(classSection('planning')).getByText('0 errored')).toBeInTheDocument();
    expandClass('planning');
    expect(
      within(classSection('planning')).getByTestId('agent-sidebar-row-architect')
    ).toBeInTheDocument();
  });

  it('caps permanent rows per class and sums the hidden count into one View More', () => {
    const onOpenAgents = vi.fn();
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={classOverflowStructure}
        onOpenAgents={onOpenAgents}
      />
    );
    expect(screen.getByText('Agents (7)')).toBeInTheDocument();
    expect(screen.getByTestId('agent-class-header-unclassified')).toHaveTextContent('Unclassified');
    const unclassified = classSection('unclassified');
    for (const role of ['analyst', 'tester', 'auditor']) {
      expect(within(unclassified).getByTestId(`agent-sidebar-row-${role}`)).toBeInTheDocument();
    }
    expect(within(unclassified).queryByTestId('agent-sidebar-row-docsmith')).toBeNull();
    expect(screen.getByText('View More (1 more items)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('View More (1 more items)'));
    expect(onOpenAgents).toHaveBeenCalledTimes(1);
  });

  it('renders no class disclosure when a team has no ephemeral roles', () => {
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
    expect(classSection('coordination')).toBeInTheDocument();
    expect(classSection('work')).toBeInTheDocument();
  });

  it('keeps class expansion across rerenders and a team change in the same room', () => {
    const { rerender } = render(<AgentPanel {...panelProps} teamStructure={duoStructure} />);
    expandClass('planning');
    rerender(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working')]}
      />
    );
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'true');
    rerender(
      <AgentPanel
        {...panelProps}
        teamStructure={getTeamStructure({ teamId: 'trio' })}
        statusReadModel={[]}
      />
    );
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'true');
    expect(classToggle('exploration')).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps class expansion in session and writes no storage key', () => {
    const roomProps = {
      ...panelProps,
      chatroomId: 'room-1' as Id<'chatroom_rooms'>,
      teamStructure: duoStructure,
    };
    const ephemeralStorageKeys = () =>
      Object.keys(localStorage).filter((key) => key.includes('ephemeralAgentsExpanded'));

    const first = render(<AgentPanel {...roomProps} />);
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
    expandClass('planning');
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(classSection('planning')).getByTestId('ephemeral-agent-group-body')
    ).toBeInTheDocument();
    expect(ephemeralStorageKeys()).toEqual([]);
    first.unmount();

    // A remount starts collapsed again and still wrote nothing.
    render(<AgentPanel {...roomProps} />);
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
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
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
  });

  it('collapses every class when the chatroom changes', () => {
    const { rerender } = render(
      <AgentPanel
        {...panelProps}
        chatroomId={'room-1' as Id<'chatroom_rooms'>}
        teamStructure={duoStructure}
      />
    );
    expandClass('planning');
    expandClass('work');
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'true');
    expect(classToggle('work')).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <AgentPanel
        {...panelProps}
        chatroomId={'room-2' as Id<'chatroom_rooms'>}
        teamStructure={duoStructure}
      />
    );
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
    expect(classToggle('work')).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens config for an assigned agent without expanding its class', () => {
    const onOpenAgent = vi.fn();
    render(
      <AgentPanel
        {...panelProps}
        teamStructure={duoStructure}
        statusReadModel={[statusRow('architect', 'working', true)]}
        onOpenAgent={onOpenAgent}
      />
    );
    fireEvent.click(within(classSection('planning')).getByTestId('agent-sidebar-row-architect'));
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
    expect(onOpenAgent).toHaveBeenCalledWith('architect');
    expect(classToggle('planning')).toHaveAttribute('aria-expanded', 'false');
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
