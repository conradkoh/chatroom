import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getTeamStructure } from '@workspace/shared/domain/team-presets';
import type * as ConvexReact from 'convex/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentSettingsModal } from './AgentSettingsModal';

const mocks = vi.hoisted(() => ({
  plan: undefined as unknown,
  applyFavorites: vi.fn(),
  genericMutation: vi.fn(),
  teamStructure: undefined as unknown,
  workspaceContext: null as unknown,
  useAgentPanelData: vi.fn(),
  useChatroomWorkspace: vi.fn(),
  setPrimaryWorkspace: vi.fn(),
  removeWorkspace: vi.fn(),
  onClose: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionQuery: (ref: unknown) => {
    if (String(ref).includes('getTeamStructureForChatroom')) return mocks.teamStructure;
    if (String(ref).includes('getAgentFavoritePlan')) return mocks.plan;
    return undefined;
  },
  useSessionMutation: (ref: unknown) =>
    String(ref).includes('applyTopAgentFavorites') ? mocks.applyFavorites : mocks.genericMutation,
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
    machineConfigFavorites: {
      getMachineConfigFavorites: 'machineConfigFavorites:getMachineConfigFavorites',
    },
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
    chatrooms: {
      getTeamStructureForChatroom: 'chatrooms:getTeamStructureForChatroom',
      updateTeam: 'chatrooms:updateTeam',
    },
    machines: {
      listMachines: 'machines:listMachines',
      setMachineAlias: 'machines:setMachineAlias',
    },
    workspaces: {
      setFileTreeSyncEnabled: 'workspaces:setFileTreeSyncEnabled',
      setPrimaryWorkspaceForChatroom: 'workspaces:setPrimaryWorkspaceForChatroom',
      removeWorkspace: 'workspaces:removeWorkspace',
      purgeFullDiffV2: 'workspaces:purgeFullDiffV2',
      purgeCommitDetailV2: 'workspaces:purgeCommitDetailV2',
      getPrimaryWorkspaceForChatroom: 'workspaces:getPrimaryWorkspaceForChatroom',
    },
    workspaceFiles: {
      purgeFileTreeV2: 'workspaceFiles:purgeFileTreeV2',
      purgeFileContentV2: 'workspaceFiles:purgeFileContentV2',
      requestFileTree: 'workspaceFiles:requestFileTree',
    },
    daemon: {
      machineCommandInbox: {
        list: 'daemon:machineCommandInbox:list',
        deleteCommand: 'daemon:machineCommandInbox:deleteCommand',
        deleteAll: 'daemon:machineCommandInbox:deleteAll',
      },
    },
    agentWorkspaces: {
      getAgentStatusForWorkspaceRole: 'agentWorkspaces:getAgentStatusForWorkspaceRole',
      getAgentConfigForWorkspaceRole: 'agentWorkspaces:getAgentConfigForWorkspaceRole',
    },
  },
}));

vi.mock('../hooks/useAgentPanelData', () => ({
  useAgentPanelData: (...args: unknown[]) => mocks.useAgentPanelData(...args),
}));

vi.mock('../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: (...args: unknown[]) => mocks.useChatroomWorkspace(...args),
}));

vi.mock('../workspace/hooks/useClearWorkspaceFileTree', () => ({
  useClearWorkspaceFileTree: () => vi.fn(),
}));

vi.mock('../hooks/use-team-configs', () => ({
  useTeamConfigs: () => ({ teams: [], defaultTeamId: undefined, getById: () => undefined }),
}));

vi.mock('./AgentPanel/WorkspaceInlineAgentListPanel', () => ({
  WorkspaceInlineAgentListPanel: () => null,
}));
vi.mock('./CopyButton', () => ({ CopyButton: () => null }));
vi.mock('./IntegrationsTab', () => ({ IntegrationsTab: () => null }));
vi.mock('./LifecycleConfirmDialog', () => ({ LifecycleConfirmDialog: () => null }));
vi.mock('./SkillsTab', () => ({ SkillsTab: () => null }));
vi.mock('@/modules/chatroom/features/file-attachments/components/FileStoragePanel', () => ({
  FileStoragePanel: () => null,
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./picker', () => ({
  ResponsivePickerShell: () => null,
  PickerScrollBody: () => null,
  PickerOptionRow: () => null,
}));
vi.mock('@/components/ui/fixed-modal', () => ({
  FixedModal: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? <div data-testid="fixed-modal">{children}</div> : null,
  FixedModalContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  FixedModalSidebar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FixedModalBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/ui/switch', () => ({
  Switch: () => null,
}));

const activeWorkspace = {
  id: 'm1::/repo',
  machineId: 'm1',
  hostname: 'host-a',
  workingDir: '/repo',
  agentRoles: [],
  _registryId: 'ws-1',
  registeredAt: 1,
  fileTreeSyncEnabled: false,
};

const NO_FAVORITES_REASON =
  "No favourite models for this team on this machine. Star a model in an agent's model picker first.";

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

function mockContexts() {
  mocks.useChatroomWorkspace.mockReturnValue({
    chatroomId: 'room-1',
    workspaces: [activeWorkspace],
    activeWorkspace,
    isLoading: false,
    setPrimaryWorkspace: mocks.setPrimaryWorkspace,
    removeWorkspace: mocks.removeWorkspace,
  });
  mocks.useAgentPanelData.mockReturnValue({ machineConfigs: [] });
}

function renderAgentsTab(onClose: (...args: unknown[]) => void) {
  return render(
    <AgentSettingsModal
      isOpen
      onClose={onClose as () => void}
      chatroomId="room-1"
      currentTeam={{ id: null, name: null, entryPoint: null, roles: [] }}
      initialTab="agents"
    />
  );
}

describe('AgentSettingsModal agents apply top favourites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.applyFavorites.mockReset();
    mocks.applyFavorites.mockImplementation(({ reviewed }: { reviewed: { role: string }[] }) =>
      Promise.resolve({
        outcome: 'complete',
        appliedCount: reviewed.length,
        slots: reviewed.map((entry) => ({
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          role: entry.role,
          outcome: 'restarted' as const,
        })),
      })
    );
    mocks.genericMutation.mockReset();
    mocks.genericMutation.mockResolvedValue(undefined);
    mocks.teamStructure = getTeamStructure({ teamId: 'duo' });
    mocks.onClose = vi.fn();
    mockContexts();
  });

  it('applies both roles top favourites from the Agents tab', async () => {
    mocks.teamStructure = seedTeam('duo', {
      planner: [{ agentHarness: 'claude-sdk', model: 'opus' }],
      builder: [{ agentHarness: 'opencode-sdk', model: 'gpt-5' }],
    });

    renderAgentsTab(mocks.onClose);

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
    const feedback = await screen.findByText(
      'Applied top favourite model to 2 agent(s): 2 restarted.'
    );
    expect(feedback).toHaveAttribute('role', 'status');
  });

  it('disables the button and shows the empty reason when no role has a favourite', () => {
    seedTeam('duo', {});

    renderAgentsTab(mocks.onClose);

    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeDisabled();
    expect(screen.getByText(NO_FAVORITES_REASON)).toBeInTheDocument();
  });

  it('re-keys to the solo team after a team switch', async () => {
    mocks.teamStructure = seedTeam('duo', {
      planner: [{ agentHarness: 'claude-sdk', model: 'opus' }],
      builder: [{ agentHarness: 'opencode-sdk', model: 'gpt-5' }],
    });

    const { rerender } = renderAgentsTab(mocks.onClose);
    expect(screen.getByRole('button', { name: 'Apply top favourites' })).toBeEnabled();

    mocks.teamStructure = seedTeam('solo', {
      solo: [{ agentHarness: 'claude-sdk', model: 'sonnet' }],
    });
    const nextOnClose = vi.fn();
    // AgentSettingsModal is memo'd AND the inner AgentsContent is memo'd on
    // chatroomId only, so a re-render with identical props bails out twice and
    // keeps the stale duo directory. Remount with a new key (plus a new onClose)
    // so the team switch is picked up; this documents the double-memo behaviour.
    rerender(
      <AgentSettingsModal
        key="solo-team"
        isOpen
        onClose={nextOnClose}
        chatroomId="room-1"
        currentTeam={{ id: null, name: null, entryPoint: null, roles: [] }}
        initialTab="agents"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Apply top favourites' }));

    await waitFor(() => expect(mocks.applyFavorites).toHaveBeenCalledTimes(1));
    expect(mocks.applyFavorites.mock.calls[0][0].reviewed).toEqual([
      {
        role: 'solo',
        workspaceId: 'ws-1',
        favourite: { agentHarness: 'claude-sdk', model: 'sonnet' },
        expectedRequestId: 'req-solo',
      },
    ]);
  });
});
