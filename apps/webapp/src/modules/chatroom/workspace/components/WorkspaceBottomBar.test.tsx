import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WorkspaceBottomBar,
  WorkspaceBottomBarShell,
  getWorkspaceBottomBarShellStyle,
  shouldSuppressWorkspaceBottomBarSafeArea,
} from './WorkspaceBottomBar';
import { MASKED_BRANCH } from '../../components/ephemeral/ephemeralRowState';
import type { Workspace } from '../../types/workspace';
import type { GitPullRequest, GitRemote, WorkspaceGitState } from '../types/git';

const mockUseIsDesktop = vi.fn();
const mockUseKeyboardInset = vi.fn(); // raw visualViewport inset (Android)
const mockUseViewportOffsetTop = vi.fn(); // raw visualViewport offsetTop (iOS)
const mockUseViewportScale = vi.fn(); // visualViewport.scale (pinch-zoom factor)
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
    useVisualViewportKeyboardInset: (enabled?: boolean) => (enabled ? mockUseKeyboardInset() : 0),
    useVisualViewportOffsetTop: (enabled?: boolean) => (enabled ? mockUseViewportOffsetTop() : 0),
    useVisualViewportScale: (enabled?: boolean) => (enabled ? mockUseViewportScale() : 1),
  };
});

beforeEach(() => {
  mockUseWorkspaceGit.mockReset();
  mockUseWorkspaceGit.mockReturnValue({ status: 'loading' });
});

const workspace: Workspace = {
  id: 'm1::/code/app',
  machineId: 'm1',
  hostname: 'host-a',
  workingDir: '/code/app',
  agentRoles: [],
  fileTreeSyncEnabled: true,
};
const remotes: GitRemote[] = [{ name: 'origin', url: 'git@github.com:acme/app.git' }];
const pr: GitPullRequest = {
  prNumber: 42,
  title: 'Ship invoices',
  url: 'https://github.com/acme/app/pull/42',
  headRefName: 'feat/invoices',
  state: 'OPEN',
};

type AvailableGitState = Extract<WorkspaceGitState, { status: 'available' }>;

function gitAvailable(overrides: Partial<AvailableGitState> = {}): AvailableGitState {
  return {
    status: 'available',
    branch: 'feat/invoices',
    isDirty: false,
    diffStat: { filesChanged: 0, insertions: 0, deletions: 0 },
    openPullRequests: [],
    remotes,
    commitsAhead: 0,
    commitsBehind: 0,
    updatedAt: 1,
    ...overrides,
  };
}

function mockWorkspaceContext(activeWorkspace: Workspace = workspace) {
  mockUseChatroomWorkspace.mockReturnValue({
    chatroomId: 'chatroom-1',
    workspaces: [activeWorkspace],
    activeWorkspace,
    isLoading: false,
    setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
    removeWorkspace: vi.fn().mockResolvedValue(undefined),
  });
}

describe('WorkspaceBottomBarShell', () => {
  beforeEach(() => {
    mockUseIsDesktop.mockReturnValue(false);
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
  });

  const bar = () => screen.getByTestId('workspace-bottom-bar');
  const renderShell = () =>
    render(
      <WorkspaceBottomBarShell>
        <span>content</span>
      </WorkspaceBottomBarShell>
    );

  it('uses opaque primary background instead of translucent surface', () => {
    renderShell();
    const outer = screen.getByTestId('workspace-bottom-bar');
    expect(outer.className).toContain('bg-chatroom-bg-primary');
    expect(outer.className).not.toContain('bg-chatroom-bg-surface');
    expect(outer.className).toContain('border-t-2');
    expect(outer.className).toContain('border-chatroom-border-strong');
    expect(outer.className).toContain('select-none');
  });

  it('renders the bar on mobile', () => {
    renderShell();
    expect(bar()).toBeInTheDocument();
  });

  it('keeps bottom inset present with no keyboard present', () => {
    vi.useFakeTimers();
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('present');
    expect(bar().style.transform).toBe('');
    vi.useRealTimers();
  });

  it('suppresses bottom inset with an Android-style visualViewport inset and never transforms the bar', () => {
    vi.useFakeTimers();
    mockUseKeyboardInset.mockReturnValue(300);
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('suppressed');
    expect(bar().style.transform).toBe('');
    vi.useRealTimers();
  });

  it('suppresses bottom inset without lifting with iOS-style offsetTop', () => {
    vi.useFakeTimers();
    mockUseViewportOffsetTop.mockReturnValue(300);
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('suppressed');
    expect(bar().style.transform).toBe('');
    vi.useRealTimers();
  });

  it('suppresses bottom inset when a keyboard covers the bar but composer is not focused (dialog input)', () => {
    vi.useFakeTimers();
    mockUseKeyboardInset.mockReturnValue(300);
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('suppressed');
    expect(bar().style.transform).toBe('');
    vi.useRealTimers();
  });

  it('restores bottom inset once the keyboard closes', () => {
    vi.useFakeTimers();
    mockUseKeyboardInset.mockReturnValue(300);
    const { rerender } = renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('suppressed');
    mockUseKeyboardInset.mockReturnValue(0);
    rerender(
      <WorkspaceBottomBarShell>
        <span>content</span>
      </WorkspaceBottomBarShell>
    );
    expect(bar().getAttribute('data-bottom-inset')).toBe('present');
    vi.useRealTimers();
  });

  it('does not suppress before the settle window elapses', () => {
    vi.useFakeTimers();
    mockUseKeyboardInset.mockReturnValue(300);
    renderShell();
    expect(bar().getAttribute('data-bottom-inset')).toBe('present');
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('suppressed');
    vi.useRealTimers();
  });

  it('desktop: no suppression, no inline shell styles', () => {
    vi.useFakeTimers();
    mockUseIsDesktop.mockReturnValue(true);
    mockUseKeyboardInset.mockReturnValue(300);
    mockUseViewportOffsetTop.mockReturnValue(300);
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('present');
    expect(bar().style.cssText).toBe('');
    vi.useRealTimers();
  });

  it('adds no CSS transition to the bar', () => {
    renderShell();
    expect(bar().className).not.toMatch(/transition/);
  });

  it('never translates the bar when a keyboard inset is present', () => {
    mockUseKeyboardInset.mockReturnValue(300);
    vi.useFakeTimers();
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    const outer = screen.getByTestId('workspace-bottom-bar');
    expect(outer.style.paddingBottom).toBe('');
    expect(outer.style.transform).toBe('');
    vi.useRealTimers();
  });

  it('keeps safe-area padding outside the fixed-height content row', () => {
    renderShell();
    const outer = screen.getByTestId('workspace-bottom-bar');
    expect(outer.className).toContain('shrink-0');
    expect(outer.className).not.toMatch(/\bh-8\b/);
    const inner = outer.firstElementChild as HTMLElement;
    expect(inner).toHaveAttribute('data-testid', 'workspace-bottom-bar-content');
    expect(inner.className).toMatch(/\bh-8\b/);
    expect(inner.className).toContain('min-h-[32px]');
    expect(inner.className).toContain('flex');
    expect(inner.className).toContain('items-center');
    expect(inner.className).toContain('px-2');
  });

  it('composes mobile shell safe-area styles without a keyboard transform', () => {
    expect(getWorkspaceBottomBarShellStyle(true, true).transform).toBeUndefined();
    expect(getWorkspaceBottomBarShellStyle(false, true).transform).toBeUndefined();
  });

  it('keeps env() bottom padding when not suppressed, drops it when suppressed (mobile)', () => {
    expect(getWorkspaceBottomBarShellStyle(true, false).paddingBottom).toBe(
      'env(safe-area-inset-bottom, 0px)'
    );
    expect(getWorkspaceBottomBarShellStyle(true, true).paddingBottom).toBeUndefined();
  });

  it('keeps bottom inset present under pinch-zoom with no keyboard', () => {
    vi.useFakeTimers();
    // 800px layout viewport pinched to 2x: visualViewport.height is 400, so the
    // occlusion reads as 400px with no keyboard on screen.
    mockUseKeyboardInset.mockReturnValue(400);
    mockUseViewportScale.mockReturnValue(2);
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('present');
    expect(bar().style.transform).toBe('');
    vi.useRealTimers();
  });

  it('keeps bottom inset present when a keyboard is up but the view is pinch-zoomed', () => {
    vi.useFakeTimers();
    mockUseKeyboardInset.mockReturnValue(300);
    mockUseViewportScale.mockReturnValue(1.5);
    renderShell();
    act(() => vi.advanceTimersByTime(300)); // settle window
    expect(bar().getAttribute('data-bottom-inset')).toBe('present');
    vi.useRealTimers();
  });
});

describe('shouldSuppressWorkspaceBottomBarSafeArea', () => {
  it('suppresses only when settled and keyboard occlusion reaches the 120px threshold', () => {
    expect(shouldSuppressWorkspaceBottomBarSafeArea(0)).toBe(false);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(119)).toBe(false);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(120)).toBe(true);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(300, false)).toBe(false);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(300, true)).toBe(true);
  });

  it('does not suppress under pinch-zoom, even with a large occlusion', () => {
    // 800px layout at 2x: visualViewport.height = 400, occlusion = 400 with no keyboard.
    expect(shouldSuppressWorkspaceBottomBarSafeArea(400, true, 2)).toBe(false);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(300, true, 1.5)).toBe(false);
  });

  it('treats scale up to 1.01 as not zoomed and anything above as zoomed', () => {
    expect(shouldSuppressWorkspaceBottomBarSafeArea(300, true, 1)).toBe(true);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(300, true, 1.01)).toBe(true);
    expect(shouldSuppressWorkspaceBottomBarSafeArea(300, true, 1.02)).toBe(false);
  });
});

describe('WorkspaceBottomBarShell tap guard', () => {
  beforeEach(() => {
    mockUseIsDesktop.mockReturnValue(false);
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
  });

  const renderWithComposer = (onChildClick: () => void = () => {}) =>
    render(
      <>
        <div data-main-chat-composer>
          <textarea aria-label="composer" />
        </div>
        <input aria-label="dialog input" />
        <WorkspaceBottomBarShell>
          <button type="button" onClick={onChildClick}>
            act
          </button>
        </WorkspaceBottomBarShell>
      </>
    );

  it('prevents default on mousedown when mobile and the main composer is focused', () => {
    renderWithComposer();
    const composer = screen.getByLabelText('composer');
    composer.focus();
    const notPrevented = fireEvent.mouseDown(screen.getByTestId('workspace-bottom-bar'));
    expect(notPrevented).toBe(false);
    expect(document.activeElement).toBe(composer);
  });

  it('does not prevent mousedown when focus is outside the main composer', () => {
    renderWithComposer();
    screen.getByLabelText('dialog input').focus();
    expect(fireEvent.mouseDown(screen.getByTestId('workspace-bottom-bar'))).toBe(true);
  });

  it('does not prevent mousedown on desktop', () => {
    mockUseIsDesktop.mockReturnValue(true);
    renderWithComposer();
    screen.getByLabelText('composer').focus();
    expect(fireEvent.mouseDown(screen.getByTestId('workspace-bottom-bar'))).toBe(true);
  });

  it('child button still receives click after a guarded mousedown', () => {
    const onChildClick = vi.fn();
    renderWithComposer(onChildClick);
    screen.getByLabelText('composer').focus();
    const button = screen.getByRole('button', { name: 'act' });
    fireEvent.mouseDown(button);
    fireEvent.click(button);
    expect(onChildClick).toHaveBeenCalledTimes(1);
  });
});

describe('WorkspaceBottomBar workspace-path copy', () => {
  const workspace = {
    id: 'machine-1::/Users/alice/repo',
    machineId: 'machine-1',
    hostname: 'host-a',
    workingDir: '/Users/alice/repo',
    agentRoles: [],
    fileTreeSyncEnabled: true,
  };

  beforeEach(() => {
    mockUseIsDesktop.mockReturnValue(false);
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
    mockUseChatroomWorkspace.mockReturnValue({
      chatroomId: 'chatroom-1',
      workspaces: [workspace],
      activeWorkspace: workspace,
      isLoading: false,
      setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
      removeWorkspace: vi.fn().mockResolvedValue(undefined),
    });
  });

  it('reports a rejected workspace-path copy from the mobile modal', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onCopied = vi.fn();
    const onCopyError = vi.fn();

    render(<WorkspaceBottomBar onCopied={onCopied} onCopyError={onCopyError} />);

    fireEvent.click(screen.getByTitle('View workspace details'));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /host-a/i })
    );
    fireEvent.click(await screen.findByText('Copy workspace path'));

    await vi.waitFor(() => {
      expect(onCopyError).toHaveBeenCalledTimes(1);
    });
    expect(onCopyError).toHaveBeenCalledWith('Failed to copy to clipboard');
    expect(onCopied).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('/Users/alice/repo');
  });
});

describe('WorkspaceBottomBar switch-workspace entry points', () => {
  const workspace = {
    id: 'm1::/code/app',
    machineId: 'm1',
    hostname: 'host-a',
    workingDir: '/code/app',
    agentRoles: [],
    fileTreeSyncEnabled: true,
  };

  beforeEach(() => {
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
    mockUseChatroomWorkspace.mockReturnValue({
      chatroomId: 'chatroom-1',
      workspaces: [workspace],
      activeWorkspace: workspace,
      isLoading: false,
      setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
      removeWorkspace: vi.fn().mockResolvedValue(undefined),
      switchWorkspace: vi.fn(),
    });
  });

  it('opens the switch dialog from the desktop picker', async () => {
    const user = userEvent.setup();
    mockUseIsDesktop.mockReturnValue(true);
    render(<WorkspaceBottomBar />);

    await user.click(screen.getByTitle('/code/app'));
    await user.click(await screen.findByTestId('switch-workspace-action'));

    expect(screen.getByTestId('switch-dialog-stub')).toBeInTheDocument();
  });

  it('restores focus to the desktop picker trigger on close', async () => {
    const user = userEvent.setup();
    mockUseIsDesktop.mockReturnValue(true);
    render(<WorkspaceBottomBar />);

    const trigger = screen.getByTitle('/code/app');
    await user.click(trigger);
    await user.click(await screen.findByTestId('switch-workspace-action'));
    await user.click(screen.getByRole('button', { name: 'close-switch' }));

    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('opens the switch dialog from the mobile modal row', async () => {
    mockUseIsDesktop.mockReturnValue(false);
    render(<WorkspaceBottomBar />);

    fireEvent.click(screen.getByTitle('View workspace details'));
    expect(await screen.findByText('Workspace')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('switch-workspace-action-mobile'));

    expect(screen.getByTestId('switch-dialog-stub')).toBeInTheDocument();
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument();
  });

  it('disables both entry points while the context is loading', async () => {
    const user = userEvent.setup();
    mockUseIsDesktop.mockReturnValue(true);
    mockUseChatroomWorkspace.mockReturnValue({
      chatroomId: 'chatroom-1',
      workspaces: [workspace],
      activeWorkspace: workspace,
      isLoading: true,
      setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
      removeWorkspace: vi.fn().mockResolvedValue(undefined),
      switchWorkspace: vi.fn(),
    });
    const { unmount } = render(<WorkspaceBottomBar />);

    await user.click(screen.getByTitle('/code/app'));
    expect(await screen.findByTestId('switch-workspace-action')).toHaveAttribute(
      'aria-disabled',
      'true'
    );

    unmount();

    mockUseIsDesktop.mockReturnValue(false);
    render(<WorkspaceBottomBar />);
    fireEvent.click(screen.getByTitle('View workspace details'));

    expect(await screen.findByTestId('switch-workspace-action-mobile')).toBeDisabled();
  });

  it('mobile: switch entry is enabled when a workspace is active and idle', () => {
    mockUseIsDesktop.mockReturnValue(false);
    render(<WorkspaceBottomBar />);

    fireEvent.click(screen.getByTitle('View workspace details'));

    expect(screen.getByTestId('switch-workspace-action-mobile')).not.toBeDisabled();
  });

  it('mobile: no switch entry is reachable without an active workspace', () => {
    mockUseIsDesktop.mockReturnValue(false);
    const workspace = {
      id: 'machine-1::/Users/alice/repo',
      machineId: 'machine-1',
      hostname: 'host-a',
      workingDir: '/Users/alice/repo',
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

    // One workspace is listed, so the mobile bar renders its trigger. Asserting it first proves the bar is not returning null.
    fireEvent.click(screen.getByTitle('View workspace details'));

    // With no active workspace the mobile modal does not mount, so the switch entry does not exist.
    expect(screen.queryByTestId('switch-workspace-action-mobile')).not.toBeInTheDocument();
  });
});

describe('WorkspaceBottomBar branch display', () => {
  beforeEach(() => {
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
    mockWorkspaceContext();
    mockUseWorkspaceGit.mockReturnValue(gitAvailable());
  });

  it('desktop: shows the real branch and its title and never masks', () => {
    mockUseIsDesktop.mockReturnValue(true);
    render(<WorkspaceBottomBar />);

    const trigger = screen.getByTitle('feat/invoices');
    expect(trigger).toHaveTextContent('feat/invoices');
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('desktop: shows a detached head as detached HEAD and never the literal HEAD', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ branch: 'HEAD' }));
    mockUseIsDesktop.mockReturnValue(true);
    render(<WorkspaceBottomBar />);

    const trigger = screen.getByTitle('detached HEAD');
    expect(trigger).toHaveTextContent('detached HEAD');
    expect(screen.queryByText('HEAD')).toBeNull();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('desktop: leaves an unknown branch empty', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ branch: '' }));
    mockUseIsDesktop.mockReturnValue(true);
    const { container } = render(<WorkspaceBottomBar />);

    const trigger = container.querySelector('button[title=""]');
    expect(trigger).not.toBeNull();
    expect(trigger?.querySelector('span')?.textContent).toBe('');
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('desktop: keeps the PR title as the trigger title and shows the real branch', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ openPullRequests: [pr] }));
    mockUseIsDesktop.mockReturnValue(true);
    render(<WorkspaceBottomBar />);

    const trigger = screen.getByTitle('Ship invoices');
    expect(trigger).toHaveTextContent('feat/invoices');
    expect(trigger).toHaveTextContent('(#42)');
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('desktop: keeps the popover actions and shows the real branch', async () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ openPullRequests: [pr] }));
    mockUseIsDesktop.mockReturnValue(true);
    render(<WorkspaceBottomBar />);

    fireEvent.click(screen.getByTitle('Ship invoices'));

    expect(
      await screen.findByRole('button', { name: 'Open in GitHub Desktop' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View PR #42 on GitHub' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Github: View Repository' })).toBeInTheDocument();
    expect(screen.queryByText(/copy.*branch/i)).toBeNull();
    expect(screen.getByTitle('Ship invoices')).toHaveTextContent('feat/invoices');
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('mobile: shows the real branch in the compact bar and the modal branch row and never masks', () => {
    mockUseIsDesktop.mockReturnValue(false);
    render(<WorkspaceBottomBar />);

    expect(screen.getAllByText('feat/invoices')).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTitle('View workspace details'));
    expect(screen.getAllByText('feat/invoices')).toHaveLength(2);
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });
});

describe('WorkspaceBottomBar mobile bar layout', () => {
  beforeEach(() => {
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
    mockUseIsDesktop.mockReturnValue(false);
    mockWorkspaceContext();
    mockUseWorkspaceGit.mockReturnValue(gitAvailable());
  });

  it('mobile: places workspace info left and the branch group right inside the bar button', () => {
    const invoicesWorkspace: Workspace = {
      ...workspace,
      id: 'm1::/code/invoices-app',
      workingDir: '/code/invoices-app',
    };
    mockWorkspaceContext(invoicesWorkspace);
    render(<WorkspaceBottomBar />);

    const button = screen.getByTitle('View workspace details');
    const workspaceInfo = screen.getByTestId('mobile-workspace-info');
    const statusGroup = screen.getByTestId('mobile-status-group');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(button).toContainElement(workspaceInfo);
    expect(button).toContainElement(statusGroup);
    expect(
      workspaceInfo.compareDocumentPosition(statusGroup) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(workspaceInfo.className).toContain('flex-1');
    expect(workspaceInfo.className).toContain('min-w-0');
    expect(statusGroup.className).toContain('ml-auto');
    expect(statusGroup.className).toContain('max-w-[62%]');
    expect(statusGroup.className).toContain('min-w-0');
    expect(screen.getByTestId('mobile-workspace-name')).toHaveTextContent('invoices-app');
    expect(screen.getByTestId('mobile-machine-label')).toHaveTextContent('host-a');
  });

  it('mobile: truncates workspace and branch text and hides the machine label and diff stat below 360px', () => {
    render(<WorkspaceBottomBar />);

    const workspaceName = screen.getByTestId('mobile-workspace-name');
    expect(workspaceName.className).toContain('truncate');
    expect(workspaceName.className).toContain('min-w-0');
    const branchLabel = screen.getByTestId('mobile-branch-label');
    expect(branchLabel.className).toContain('truncate');
    expect(branchLabel.className).toContain('min-w-0');
    const machine = screen.getByTestId('mobile-machine-label');
    expect(machine.className).toContain('hidden');
    expect(machine.className).toContain('min-[360px]:block');
    expect(machine.className).toContain('max-w-[72px]');
    const diff = screen.getByTestId('mobile-diff-stat');
    expect(diff.className).toContain('hidden');
    expect(diff.className).toContain('min-[360px]:flex');
  });

  it('mobile: orders branch, commit status and diff stat from left to right', () => {
    mockUseWorkspaceGit.mockReturnValue(
      gitAvailable({
        headCommitStatus: { state: 'success', totalCount: 1, checkRuns: [] },
        diffStat: { filesChanged: 1, insertions: 45, deletions: 12 },
      })
    );
    render(<WorkspaceBottomBar />);

    const branch = screen.getByTestId('mobile-branch-label');
    const commitStatus = screen.getByTitle('CI: success (1 check)');
    const diffText = screen.getByText('+45');
    expect(
      branch.compareDocumentPosition(commitStatus) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      commitStatus.compareDocumentPosition(diffText) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByText('1 file')).toBeNull();
  });

  it('mobile: keeps workspace info left and shows loading… at the right', () => {
    mockUseWorkspaceGit.mockReturnValue({ status: 'loading' });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-workspace-info')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-status-group')).toBeNull();
    expect(screen.getByText('loading…').className).toContain('ml-auto');
  });

  const unavailableGitStates: WorkspaceGitState[] = [
    { status: 'error', message: 'boom', updatedAt: 1 },
    { status: 'not_found', updatedAt: 1 },
  ];

  it.each(unavailableGitStates)(
    'mobile: omits the status group on $status and keeps the bar tappable',
    async (gitState) => {
      mockUseWorkspaceGit.mockReturnValue(gitState);
      render(<WorkspaceBottomBar />);

      expect(screen.queryByTestId('mobile-status-group')).toBeNull();
      fireEvent.click(screen.getByTestId('mobile-workspace-info'));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    }
  );

  it('mobile: leaves an unknown branch empty and never shows HEAD', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ branch: '' }));
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-branch-label').textContent).toBe('');
    expect(screen.queryByText('HEAD')).toBeNull();
  });

  it('mobile: shows a detached head as detached HEAD and never the literal HEAD', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ branch: 'HEAD' }));
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-branch-label')).toHaveTextContent('detached HEAD');
    expect(screen.queryByText('HEAD')).toBeNull();
  });

  it('mobile: shows the PR number in the branch group when a PR exists', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ openPullRequests: [pr] }));
    render(<WorkspaceBottomBar />);

    const statusGroup = screen.getByTestId('mobile-status-group');
    expect(statusGroup).toHaveTextContent('feat/invoices');
    expect(statusGroup).toHaveTextContent('(#42)');
  });

  it('mobile: shows the machine alias in place of the hostname', () => {
    mockWorkspaceContext({ ...workspace, machineAlias: 'studio-mac' });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-machine-label')).toHaveTextContent('studio-mac');
  });

  it('mobile: a tap on the workspace info or the status group opens MobileWorkspaceModal', async () => {
    render(<WorkspaceBottomBar />);

    fireEvent.click(screen.getByTestId('mobile-workspace-info'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('mobile-status-group'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
