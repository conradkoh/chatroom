import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentSettingsModal } from './AgentSettingsModal';

const mocks = vi.hoisted(() => ({
  updateTeam: vi.fn(),
  genericMutation: vi.fn(),
  onClose: vi.fn(),
}));

vi.mock('convex/react', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexReact>()),
  useConvex: () => ({ query: vi.fn() }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionQuery: () => null,
  useSessionMutation: (ref: unknown) =>
    String(ref).includes('updateTeam') ? mocks.updateTeam : mocks.genericMutation,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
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
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
  },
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

function renderTeamTab(
  currentTeamId = 'trio',
  overrides: Partial<{
    currentTeamName: string | null;
    currentTeamRoles: string[];
    currentTeamEntryPoint: string | null;
  }> = {}
) {
  return render(
    <AgentSettingsModal
      isOpen
      onClose={mocks.onClose}
      chatroomId="room-1"
      currentTeamId={currentTeamId}
      currentTeamName={overrides.currentTeamName}
      currentTeamRoles={overrides.currentTeamRoles ?? ['coordinator', 'specifier', 'builder']}
      currentTeamEntryPoint={overrides.currentTeamEntryPoint}
      initialTab="team"
    />
  );
}

/** Clicks the Solo team card and then Save Changes. */
function selectSoloAndSave() {
  fireEvent.click(screen.getByRole('button', { name: /Solo/ }));
  const save = screen.getByRole('button', { name: 'Save Changes' });
  expect(save).toBeEnabled();
  fireEvent.click(save);
}

describe('AgentSettingsModal team switch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.genericMutation.mockResolvedValue(undefined);
  });

  it('shows the live Trio name, roles, and entry point while hiding Trio from the picker', () => {
    renderTeamTab('trio', {
      currentTeamName: 'Trio',
      currentTeamRoles: ['coordinator', 'specifier', 'builder'],
      currentTeamEntryPoint: 'coordinator',
    });

    expect(screen.getByText('Trio')).toBeInTheDocument();
    expect(screen.getByText('Roles: coordinator, specifier, builder')).toBeInTheDocument();
    expect(screen.getByText('Entry point: coordinator')).toBeInTheDocument();

    // Only the Current Team card names Trio: the picker offers Duo, Solo, and Trio v2.
    expect(screen.getAllByText('Trio')).toHaveLength(1);
    expect(screen.getByText('Duo')).toBeInTheDocument();
    expect(screen.getByText('Solo')).toBeInTheDocument();
    expect(screen.getByText('Trio v2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('saves Trio v2 from the picker on an existing Trio room', async () => {
    mocks.updateTeam.mockResolvedValue({
      outcome: 'switched',
      activeTeam: { teamStructureId: 'trio-v2', updatedAt: 4 },
      commandIds: [],
      unavailableMachineCount: 0,
      reassignedTaskCount: 0,
      hadRunningOrStarting: false,
      activeAgentCount: 0,
    });

    renderTeamTab('trio', {
      currentTeamName: 'Trio',
      currentTeamRoles: ['coordinator', 'specifier', 'builder'],
      currentTeamEntryPoint: 'coordinator',
    });

    fireEvent.click(screen.getByRole('button', { name: /Trio v2/ }));
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(mocks.updateTeam).toHaveBeenCalledTimes(1));
    expect(mocks.updateTeam).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'trio-v2',
      confirmation: 'if-idle',
    });
  });

  it('describes the switch as a stop, never an automatic reconnect', () => {
    renderTeamTab();

    expect(
      screen.getByText(
        "Switching stops this chatroom's agents. Start the new team when you're ready."
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Solo/ }));
    expect(
      screen.getAllByText(
        "Switching stops this chatroom's agents. Start the new team when you're ready."
      )
    ).toHaveLength(2);
    expect(screen.queryByText(/reconnect/i)).toBeNull();
  });

  it('opens the confirmation with the backend count instead of writing immediately', async () => {
    mocks.updateTeam.mockResolvedValue({
      outcome: 'confirmation_required',
      activeTeam: { teamStructureId: 'trio', updatedAt: 3 },
      hadRunningOrStarting: true,
      activeAgentCount: 2,
    });

    renderTeamTab();
    selectSoloAndSave();

    await waitFor(() => expect(screen.getByTestId('team-switch-dialog')).toBeInTheDocument());
    expect(screen.getByText('Switch to Solo?')).toBeInTheDocument();
    expect(screen.getByText('2 agents are running or starting.')).toBeInTheDocument();
    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
    expect(mocks.updateTeam).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'solo',
      confirmation: 'if-idle',
    });
  });

  it('cancel performs no second write', async () => {
    mocks.updateTeam.mockResolvedValue({
      outcome: 'confirmation_required',
      activeTeam: { teamStructureId: 'trio', updatedAt: 3 },
      hadRunningOrStarting: true,
      activeAgentCount: 1,
    });

    renderTeamTab();
    selectSoloAndSave();
    await waitFor(() => expect(screen.getByTestId('team-switch-dialog')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('team-switch-cancel'));

    await waitFor(() => expect(screen.queryByTestId('team-switch-dialog')).toBeNull());
    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
  });

  it('confirm writes with the captured token and finishes without feedback', async () => {
    mocks.updateTeam.mockResolvedValueOnce({
      outcome: 'confirmation_required',
      activeTeam: { teamStructureId: 'trio', updatedAt: 3 },
      hadRunningOrStarting: true,
      activeAgentCount: 1,
    });
    mocks.updateTeam.mockResolvedValueOnce({
      outcome: 'switched',
      activeTeam: { teamStructureId: 'solo', updatedAt: 4 },
      commandIds: ['stop-1'],
      unavailableMachineCount: 0,
      reassignedTaskCount: 0,
      hadRunningOrStarting: true,
      activeAgentCount: 1,
    });

    renderTeamTab();
    selectSoloAndSave();
    await waitFor(() => expect(screen.getByTestId('team-switch-dialog')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('team-switch-confirm'));

    await waitFor(() => expect(screen.queryByTestId('team-switch-dialog')).toBeNull());
    expect(screen.queryByTestId('team-settings-feedback')).toBeNull();
    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'solo',
      confirmation: 'confirmed',
      expectedTeam: { teamStructureId: 'trio', updatedAt: 3 },
    });
  });

  it('shows an inline Retry when the confirmed call throws, and retries it', async () => {
    mocks.updateTeam.mockResolvedValueOnce({
      outcome: 'confirmation_required',
      activeTeam: { teamStructureId: 'trio', updatedAt: 3 },
      hadRunningOrStarting: true,
      activeAgentCount: 1,
    });
    mocks.updateTeam.mockRejectedValueOnce(new Error('network down'));
    mocks.updateTeam.mockResolvedValueOnce({
      outcome: 'switched',
      activeTeam: { teamStructureId: 'solo', updatedAt: 4 },
      commandIds: ['stop-1'],
      unavailableMachineCount: 0,
      reassignedTaskCount: 0,
      hadRunningOrStarting: true,
      activeAgentCount: 1,
    });

    renderTeamTab();
    selectSoloAndSave();
    await waitFor(() => expect(screen.getByTestId('team-switch-dialog')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('team-switch-confirm'));

    await waitFor(() => expect(screen.getByTestId('team-switch-retry')).toBeInTheDocument());
    expect(screen.getByTestId('team-switch-dialog')).toHaveTextContent("Couldn't switch teams.");

    fireEvent.click(screen.getByTestId('team-switch-retry'));

    await waitFor(() => expect(screen.queryByTestId('team-switch-dialog')).toBeNull());
    expect(screen.queryByTestId('team-settings-feedback')).toBeNull();
    expect(mocks.updateTeam).toHaveBeenCalledTimes(3);
  });

  it('keeps the unavailable-machine warning after a switch', async () => {
    mocks.updateTeam.mockResolvedValue({
      outcome: 'switched',
      activeTeam: { teamStructureId: 'solo', updatedAt: 4 },
      commandIds: [],
      unavailableMachineCount: 1,
      reassignedTaskCount: 0,
      hadRunningOrStarting: false,
      activeAgentCount: 0,
    });

    renderTeamTab();
    selectSoloAndSave();

    const feedback = await screen.findByTestId('team-settings-feedback');
    expect(feedback).toHaveTextContent(
      'Team switched to Solo. 1 machine is unavailable, so no stop was queued for its agents and its status was cleared.'
    );
  });
});
