/**
 * Regression test: a loaded chatroom with no valid workspace must still show
 * the bottom bar with a call to action to link a workspace.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceBottomBar } from './WorkspaceBottomBar';
import type { Workspace } from '../../types/workspace';
import type { WorkspaceGitState } from '../types/git';

const mockUseIsDesktop = vi.fn();
const mockUseChatroomWorkspace = vi.fn();
const mockUseWorkspaceGit = vi.fn<() => WorkspaceGitState>();

vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => mockUseIsDesktop() }));
vi.mock('../../features/switch-workspace/SwitchWorkspaceDialog', () => ({
  SwitchWorkspaceDialog: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="switch-dialog-stub">
      <button type="button" onClick={onClose}>
        close-switch
      </button>
    </div>
  ),
}));
vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => mockUseChatroomWorkspace(),
}));
vi.mock('@/hooks/useDaemonConnected', () => ({
  useDaemonConnected: () => ({ isConnected: true }),
}));
vi.mock('@/hooks/useSendLocalAction', () => ({
  useSendLocalAction: () => vi.fn(),
}));
vi.mock('../hooks/useWorkspaceGit', () => ({
  useWorkspaceGit: () => mockUseWorkspaceGit(),
  useGitRefresh: () => vi.fn(),
}));
vi.mock('@/hooks/useMobileKeyboard', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- Vitest's importOriginal requires module type
  const actual = await importOriginal<typeof import('@/hooks/useMobileKeyboard')>();
  return {
    ...actual,
    useVisualViewportKeyboardInset: () => 0,
    useVisualViewportOffsetTop: () => 0,
    useVisualViewportScale: () => 1,
  };
});

describe('WorkspaceBottomBar with no workspace connected', () => {
  beforeEach(() => {
    mockUseWorkspaceGit.mockReset();
    mockUseWorkspaceGit.mockReturnValue({ status: 'loading' });
    mockUseIsDesktop.mockReturnValue(true);
    mockUseChatroomWorkspace.mockReturnValue({
      chatroomId: 'chatroom-1',
      workspaces: [],
      activeWorkspace: null,
      isLoading: false,
      setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
      removeWorkspace: vi.fn().mockResolvedValue(undefined),
      switchWorkspace: vi.fn(),
    });
  });

  it('shows a connect call to action that opens the machine and folder picker', async () => {
    const user = userEvent.setup();
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('workspace-bottom-bar')).toBeInTheDocument();
    const cta = screen.getByTestId('connect-workspace-action');
    expect(cta).toHaveTextContent('Connect a workspace');
    await user.click(cta);
    expect(screen.getByTestId('switch-dialog-stub')).toBeInTheDocument();
  });

  it('shows the connect call to action on mobile too', async () => {
    mockUseIsDesktop.mockReturnValue(false);
    const user = userEvent.setup();
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('workspace-bottom-bar')).toBeInTheDocument();
    const cta = screen.getByTestId('connect-workspace-action');
    expect(cta).toHaveTextContent('Connect a workspace');
    await user.click(cta);
    expect(screen.getByTestId('switch-dialog-stub')).toBeInTheDocument();
  });

  it('mobile: shows No workspace when workspaces exist but none is active', () => {
    mockUseIsDesktop.mockReturnValue(false);
    const workspace: Workspace = {
      id: 'machine-1::/code/app',
      machineId: 'machine-1',
      hostname: 'host-a',
      workingDir: '/code/app',
      agentRoles: [],
      fileTreeSyncEnabled: true,
    };
    mockUseChatroomWorkspace.mockReturnValue({
      chatroomId: 'chatroom-1',
      workspaces: [workspace],
      activeWorkspace: null,
      isLoading: false,
      setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
      removeWorkspace: vi.fn().mockResolvedValue(undefined),
      switchWorkspace: vi.fn(),
    });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTitle('View workspace details')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-workspace-empty')).toHaveTextContent('No workspace');
  });

  it('renders nothing while the workspace list is loading', () => {
    mockUseChatroomWorkspace.mockReturnValue({
      chatroomId: 'chatroom-1',
      workspaces: [],
      activeWorkspace: null,
      isLoading: true,
      setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
      removeWorkspace: vi.fn().mockResolvedValue(undefined),
      switchWorkspace: vi.fn(),
    });
    render(<WorkspaceBottomBar />);

    expect(screen.queryByTestId('workspace-bottom-bar')).not.toBeInTheDocument();
  });

  it('returns focus to the connect call to action when the dialog closes', async () => {
    const user = userEvent.setup();
    render(<WorkspaceBottomBar />);

    const cta = screen.getByTestId('connect-workspace-action');
    await user.click(cta);
    await user.click(screen.getByRole('button', { name: 'close-switch' }));

    await waitFor(() => expect(document.activeElement).toBe(cta));
  });
});
