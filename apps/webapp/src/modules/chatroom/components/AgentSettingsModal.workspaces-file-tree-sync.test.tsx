import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentSettingsModal } from './AgentSettingsModal';
import type { Workspace } from '../types/workspace';

const mocks = vi.hoisted(() => ({
  useAgentPanelData: vi.fn(),
  useChatroomWorkspace: vi.fn(),
  setFileTreeSyncEnabled: vi.fn(),
  setPrimaryWorkspace: vi.fn(),
  removeWorkspace: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => undefined,
  useSessionMutation: (mutation: unknown) => {
    const name = String(mutation).split('.').pop();
    if (name === 'setFileTreeSyncEnabled') return mocks.setFileTreeSyncEnabled;
    return vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    workspaces: {
      setFileTreeSyncEnabled: 'workspaces.setFileTreeSyncEnabled',
      setPrimaryWorkspaceForChatroom: 'workspaces.setPrimaryWorkspaceForChatroom',
      removeWorkspace: 'workspaces.removeWorkspace',
      purgeFullDiffV2: 'workspaces.purgeFullDiffV2',
      purgeCommitDetailV2: 'workspaces.purgeCommitDetailV2',
    },
    workspaceFiles: {
      purgeFileTreeV2: 'workspaceFiles.purgeFileTreeV2',
      purgeFileContentV2: 'workspaceFiles.purgeFileContentV2',
      requestFileTree: 'workspaceFiles.requestFileTree',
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

// Light mocks for tab content that is out of scope for these tests.
vi.mock('./AgentPanel/WorkspaceInlineAgentListPanel', () => ({
  WorkspaceInlineAgentListPanel: () => null,
}));
vi.mock('./CopyButton', () => ({ CopyButton: () => null }));
vi.mock('./IntegrationsTab', () => ({ IntegrationsTab: () => null }));
vi.mock('./LifecycleConfirmDialog', () => ({ LifecycleConfirmDialog: () => null }));
vi.mock('./SkillsTab', () => ({ SkillsTab: () => null }));
vi.mock('@/modules/chatroom/features/file-attachments/components/FileStoragePanel', () => ({
  FileStoragePanel: ({ scope }: { scope: { kind: string; chatroomId?: string } }) => (
    <div
      data-testid="file-storage-panel"
      data-scope={scope.kind}
      data-chatroom-id={scope.chatroomId}
    />
  ),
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
  Switch: ({
    checked,
    onCheckedChange,
    disabled,
    id,
    'aria-label': ariaLabel,
  }: {
    checked: boolean;
    onCheckedChange?: (checked: boolean) => void;
    disabled?: boolean;
    id?: string;
    'aria-label'?: string;
  }) => (
    <input
      type="checkbox"
      role="switch"
      id={id}
      aria-label={ariaLabel}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onCheckedChange?.(e.target.checked)}
    />
  ),
}));

const CHATROOM_ID = 'jd7testchatroom0000000000000001';

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'm1::/repo',
    machineId: 'm1',
    hostname: 'host-a',
    workingDir: '/repo',
    agentRoles: [],
    registeredAt: 1,
    _registryId: 'registry-1',
    fileTreeSyncEnabled: false,
    ...overrides,
  };
}

function renderModal() {
  return render(
    <AgentSettingsModal
      isOpen
      onClose={vi.fn()}
      chatroomId={CHATROOM_ID}
      currentTeam={{ id: null, name: null, entryPoint: null, roles: [] }}
      initialTab="workspaces"
    />
  );
}

function mockWorkspaces(workspaces: Workspace[], activeWorkspace: Workspace | null = null) {
  mocks.useChatroomWorkspace.mockReturnValue({
    workspaces,
    isLoading: false,
    activeWorkspace,
    setPrimaryWorkspace: mocks.setPrimaryWorkspace,
    removeWorkspace: mocks.removeWorkspace,
  });
}

describe('AgentSettingsModal workspaces file-tree sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setFileTreeSyncEnabled.mockResolvedValue(undefined);
    mocks.setPrimaryWorkspace.mockResolvedValue(undefined);
    mocks.removeWorkspace.mockResolvedValue(undefined);
    mocks.useAgentPanelData.mockReturnValue({ machineConfigs: [] });
  });

  it('marks the active workspace and offers activation for the others', () => {
    const active = makeWorkspace();
    mockWorkspaces(
      [
        active,
        makeWorkspace({
          id: 'm2::/repo-b',
          _registryId: 'registry-2',
          hostname: 'host-b',
          workingDir: '/repo-b',
        }),
      ],
      active
    );

    renderModal();

    expect(screen.getByText('Active workspace')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set as active' })).toBeInTheDocument();
  });

  it('sets the selected workspace as active by registry id', async () => {
    const nextActive = makeWorkspace({
      id: 'm2::/repo-b',
      _registryId: 'registry-2',
      hostname: 'host-b',
      workingDir: '/repo-b',
    });
    mockWorkspaces([makeWorkspace(), nextActive]);

    renderModal();
    fireEvent.click(screen.getAllByRole('button', { name: 'Set as active' })[1]);

    await waitFor(() => {
      expect(mocks.setPrimaryWorkspace).toHaveBeenCalledWith('registry-2');
    });
  });

  it('renders the sync switch unchecked when fileTreeSyncEnabled is false', () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: false })]);

    renderModal();

    const sw = screen.getByRole('switch', { name: 'Sync file tree for host-a' });
    expect(sw).not.toBeChecked();
  });

  it('renders the sync switch checked when fileTreeSyncEnabled is true', () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: true })]);

    renderModal();

    const sw = screen.getByRole('switch', { name: 'Sync file tree for host-a' });
    expect(sw).toBeChecked();
  });

  it('renders an independent switch per workspace card', () => {
    mockWorkspaces([
      makeWorkspace({
        id: 'm1::/a',
        workingDir: '/a',
        hostname: 'host-a',
        fileTreeSyncEnabled: false,
      }),
      makeWorkspace({
        id: 'm1::/b',
        workingDir: '/b',
        hostname: 'host-b',
        fileTreeSyncEnabled: true,
      }),
    ]);

    renderModal();

    expect(screen.getByRole('switch', { name: 'Sync file tree for host-a' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Sync file tree for host-b' })).toBeChecked();
  });

  it('calls setFileTreeSyncEnabled with the workspace registry id when enabling', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: false })]);

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-a' }));

    await waitFor(() => {
      expect(mocks.setFileTreeSyncEnabled).toHaveBeenCalledWith({
        workspaceId: 'registry-1',
        enabled: true,
      });
    });
  });

  it('calls setFileTreeSyncEnabled with the workspace registry id when disabling', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: true })]);

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-a' }));

    await waitFor(() => {
      expect(mocks.setFileTreeSyncEnabled).toHaveBeenCalledWith({
        workspaceId: 'registry-1',
        enabled: false,
      });
    });
  });

  it('shows an inline alert in the row when enabling fails', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: false })]);
    mocks.setFileTreeSyncEnabled.mockRejectedValueOnce(new Error('boom'));

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-a' }));

    const row = screen.getByTestId('file-tree-sync-row-registry-1');
    expect(await within(row).findByRole('alert')).toHaveTextContent(
      'Failed to enable workspace file tree sync'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows an inline alert in the row when disabling fails', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: true })]);
    mocks.setFileTreeSyncEnabled.mockRejectedValueOnce(new Error('boom'));

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-a' }));

    const row = screen.getByTestId('file-tree-sync-row-registry-1');
    expect(await within(row).findByRole('alert')).toHaveTextContent(
      'Failed to disable workspace file tree sync'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows the failure only in the workspace row that failed', async () => {
    mockWorkspaces([
      makeWorkspace({
        id: 'm1::/a',
        workingDir: '/a',
        hostname: 'host-a',
        _registryId: 'registry-1',
        fileTreeSyncEnabled: false,
      }),
      makeWorkspace({
        id: 'm1::/b',
        workingDir: '/b',
        hostname: 'host-b',
        _registryId: 'registry-2',
        fileTreeSyncEnabled: false,
      }),
    ]);
    mocks.setFileTreeSyncEnabled.mockRejectedValueOnce(new Error('boom'));

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-b' }));

    const rowB = screen.getByTestId('file-tree-sync-row-registry-2');
    expect(await within(rowB).findByRole('alert')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('file-tree-sync-row-registry-1')).queryByRole('alert')
    ).toBeNull();
  });

  it('clears the failure when the next toggle attempt on that workspace starts', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: false })]);
    mocks.setFileTreeSyncEnabled.mockRejectedValueOnce(new Error('boom'));

    renderModal();

    const sw = screen.getByRole('switch', { name: 'Sync file tree for host-a' });
    fireEvent.click(sw);
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    fireEvent.click(sw); // second attempt succeeds (default mock resolves)

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(mocks.setFileTreeSyncEnabled).toHaveBeenCalledTimes(2);
  });

  it('disables the switch and shows Enabling… text while the mutation is pending', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: false })]);
    mocks.setFileTreeSyncEnabled.mockReturnValueOnce(new Promise(() => {}));

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-a' }));

    expect(await screen.findByText('Enabling…')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Sync file tree for host-a' })).toBeDisabled();
  });

  it('disables the switch and shows Disabling… text while the mutation is pending', async () => {
    mockWorkspaces([makeWorkspace({ fileTreeSyncEnabled: true })]);
    mocks.setFileTreeSyncEnabled.mockReturnValueOnce(new Promise(() => {}));

    renderModal();

    fireEvent.click(screen.getByRole('switch', { name: 'Sync file tree for host-a' }));

    expect(await screen.findByText('Disabling…')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Sync file tree for host-a' })).toBeDisabled();
  });

  it('renders the Files tab after Integrations with the chatroom-scope panel', () => {
    mockWorkspaces([]);

    renderModal();

    const integrationsTab = screen.getByRole('button', { name: 'Integrations' });
    const filesTab = screen.getByRole('button', { name: 'Files' });
    expect(
      integrationsTab.compareDocumentPosition(filesTab) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(filesTab);

    const panel = screen.getByTestId('file-storage-panel');
    expect(panel).toHaveAttribute('data-scope', 'chatroom');
    expect(panel).toHaveAttribute('data-chatroom-id', CHATROOM_ID);
    expect(
      screen.getByText(/Files agents attached to handoffs in this chatroom/)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage account storage →' })).toHaveAttribute(
      'href',
      '/app/profile'
    );
  });
});
