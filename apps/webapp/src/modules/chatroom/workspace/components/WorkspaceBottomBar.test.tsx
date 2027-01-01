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
import type {
  CommitStatusSummary,
  GitPullRequest,
  GitRemote,
  WorkspaceGitState,
} from '../types/git';

const mockUseIsDesktop = vi.fn();
const mockUseKeyboardInset = vi.fn(); // raw visualViewport inset (Android)
const mockUseViewportOffsetTop = vi.fn(); // raw visualViewport offsetTop (iOS)
const mockUseViewportScale = vi.fn(); // visualViewport.scale (pinch-zoom factor)
const mockUseChatroomWorkspace = vi.fn();
const mockUseWorkspaceGit = vi.fn<() => WorkspaceGitState>();
const mockUseDaemonConnected = vi.fn();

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
  useDaemonConnected: () => mockUseDaemonConnected(),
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
  mockUseDaemonConnected.mockReset();
  mockUseDaemonConnected.mockReturnValue({ isConnected: true });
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

function mockWorkspaceContext(
  overrides: {
    workspaces?: Workspace[];
    activeWorkspace?: Workspace | null;
    isLoading?: boolean;
  } = {}
) {
  mockUseChatroomWorkspace.mockReturnValue({
    chatroomId: 'chatroom-1',
    workspaces: overrides.workspaces ?? [workspace],
    activeWorkspace:
      overrides.activeWorkspace === undefined ? workspace : overrides.activeWorkspace,
    isLoading: overrides.isLoading ?? false,
    setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
    removeWorkspace: vi.fn().mockResolvedValue(undefined),
    switchWorkspace: vi.fn(),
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

  it('mobile: the fixed-height content row adds no horizontal padding', () => {
    renderShell();
    const outer = screen.getByTestId('workspace-bottom-bar');
    expect(outer.className).toContain('shrink-0');
    expect(outer.className).not.toMatch(/\bh-8\b/);
    const inner = screen.getByTestId('workspace-bottom-bar-content');
    expect(outer).toContainElement(inner);
    expect(inner.className).toMatch(/\bh-8\b/);
    expect(inner.className).toContain('min-h-[32px]');
    expect(inner.className).toContain('flex');
    expect(inner.className).toContain('items-center');
    expect(inner.className).not.toMatch(/\b(?:px|pl|pr)-/);
  });

  it('desktop: keeps px-2 on the content row and no shell horizontal inset', () => {
    mockUseIsDesktop.mockReturnValue(true);
    renderShell();
    expect(screen.getByTestId('workspace-bottom-bar-content').className).toContain('px-2');
    // jsdom drops max() and env() values, so assert the style object, not the DOM style.
    expect(getWorkspaceBottomBarShellStyle(false, false)).toEqual({});
  });

  it('mobile: applies the 8px floor and safe-area inset as shell horizontal padding', () => {
    expect(getWorkspaceBottomBarShellStyle(true, false).paddingLeft).toBe(
      'max(8px, env(safe-area-inset-left, 0px))'
    );
    expect(getWorkspaceBottomBarShellStyle(true, false).paddingRight).toBe(
      'max(8px, env(safe-area-inset-right, 0px))'
    );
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
    const workspace: Workspace = {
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

const secondWorkspaceFixture: Workspace = {
  ...workspace,
  id: 'm2::/code/other',
  machineId: 'm2',
  hostname: 'host-b',
  workingDir: '/code/other',
};

const multiRemoteFixture = [
  { name: 'origin', url: 'git@github.com:acme/app.git' },
  { name: 'upstream', url: 'git@github.com:acme/upstream.git' },
];

const checkRunFixture = (name: string, status: string, conclusion: string | null) => ({
  name,
  status,
  conclusion,
});

const failingChecksFixture: CommitStatusSummary = {
  state: 'failure',
  totalCount: 5,
  checkRuns: [
    checkRunFixture('test', 'completed', 'success'),
    checkRunFixture('build', 'completed', 'failure'),
    checkRunFixture('e2e (ubuntu)', 'completed', 'timed_out'),
    checkRunFixture('lint', 'completed', 'skipped'),
    checkRunFixture('docs', 'in_progress', null),
  ],
};

const pendingChecksFixture: CommitStatusSummary = {
  state: 'pending',
  totalCount: 4,
  checkRuns: [
    checkRunFixture('build', 'in_progress', null),
    checkRunFixture('lint', 'in_progress', null),
    checkRunFixture('unit', 'queued', null),
    checkRunFixture('e2e', 'queued', null),
  ],
};

function setupMobileModal(overrides: { workspaces?: Workspace[]; isLoading?: boolean } = {}) {
  const setPrimaryWorkspace = vi.fn().mockResolvedValue(undefined);
  mockUseIsDesktop.mockReturnValue(false);
  mockUseKeyboardInset.mockReturnValue(0);
  mockUseViewportOffsetTop.mockReturnValue(0);
  mockUseViewportScale.mockReturnValue(1);
  mockUseChatroomWorkspace.mockReturnValue({
    chatroomId: 'chatroom-1',
    workspaces: overrides.workspaces ?? [workspace],
    activeWorkspace: workspace,
    isLoading: overrides.isLoading ?? false,
    setPrimaryWorkspace,
    removeWorkspace: vi.fn().mockResolvedValue(undefined),
    switchWorkspace: vi.fn(),
  });
  return { setPrimaryWorkspace };
}

function openMobileModal(): void {
  render(<WorkspaceBottomBar />);
  fireEvent.click(screen.getByTitle('View workspace details'));
}

function openMobileModalWithStatus(status: CommitStatusSummary): void {
  mockUseWorkspaceGit.mockReturnValue(
    gitAvailable({ headCommitStatus: status, openPullRequests: [pr] })
  );
  openMobileModal();
}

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

  it('mobile: the compact status content adds no horizontal padding', () => {
    mockUseIsDesktop.mockReturnValue(false);
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-status-content').className).not.toMatch(/\b(?:px|pl|pr)-/);
  });
});

describe('MobileStatusContent workspace identity', () => {
  const diffStatFixture = { filesChanged: 2, insertions: 45, deletions: 12 };

  const mobileGitAvailable = (overrides: Partial<AvailableGitState> = {}): AvailableGitState =>
    gitAvailable({ diffStat: diffStatFixture, ...overrides });

  beforeEach(() => {
    mockUseIsDesktop.mockReturnValue(false);
    mockUseKeyboardInset.mockReturnValue(0);
    mockUseViewportOffsetTop.mockReturnValue(0);
    mockUseViewportScale.mockReturnValue(1);
    mockWorkspaceContext();
    mockUseWorkspaceGit.mockReturnValue(mobileGitAvailable());
  });

  it('renders the workspace identity before the git segment inside the single trigger button', () => {
    render(<WorkspaceBottomBar />);

    const button = screen.getByTitle('View workspace details');
    const identity = screen.getByTestId('mobile-workspace-info');
    const name = screen.getByTestId('mobile-workspace-name');
    const machine = screen.getByTestId('mobile-machine-label');
    const branch = screen.getByTestId('mobile-branch-label');

    expect(name.textContent).toBe('app');
    expect(machine.textContent).toBe('host-a');
    expect(button).toContainElement(identity);
    expect(identity).toContainElement(name);
    expect(identity).toContainElement(machine);
    expect(screen.queryByTestId('mobile-workspace-empty')).toBeNull();
    expect(
      identity.compareDocumentPosition(branch) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows the machine alias when set', () => {
    const aliased: Workspace = { ...workspace, machineAlias: 'studio' };
    mockWorkspaceContext({ workspaces: [aliased], activeWorkspace: aliased });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-machine-label').textContent).toBe('studio');
  });

  it('updates the identity when the active workspace changes', () => {
    const second: Workspace = {
      ...workspace,
      id: 'm2::/code/other',
      machineId: 'm2',
      workingDir: '/code/other',
      hostname: 'host-b',
    };
    mockWorkspaceContext();
    // A real context update re-renders the memoized bar. A new callback prop forces the same render.
    const { rerender } = render(<WorkspaceBottomBar onCopied={vi.fn()} />);

    expect(screen.getByTestId('mobile-workspace-name').textContent).toBe('app');
    expect(screen.getByTestId('mobile-machine-label').textContent).toBe('host-a');

    mockWorkspaceContext({ workspaces: [workspace, second], activeWorkspace: second });
    rerender(<WorkspaceBottomBar onCopied={vi.fn()} />);

    expect(screen.getByTestId('mobile-workspace-name').textContent).toBe('other');
    expect(screen.getByTestId('mobile-machine-label').textContent).toBe('host-b');
  });

  it('caps the workspace name and the machine label and lets only the branch text shrink', () => {
    mockUseWorkspaceGit.mockReturnValue(
      mobileGitAvailable({
        openPullRequests: [pr],
        headCommitStatus: { state: 'success', checkRuns: [], totalCount: 1 },
      })
    );
    render(<WorkspaceBottomBar />);

    const identity = screen.getByTestId('mobile-workspace-info');
    expect(identity).toHaveClass('flex-1', 'min-w-0');
    expect(screen.getByTestId('mobile-workspace-name')).toHaveClass('truncate', 'min-w-0');
    expect(screen.getByTestId('mobile-machine-label')).toHaveClass('truncate', 'max-w-[72px]');

    const statusGroup = screen.getByTestId('mobile-status-group');
    expect(statusGroup).toHaveClass('ml-auto', 'max-w-[62%]', 'min-w-0');

    const branch = screen.getByTestId('mobile-branch-label');
    expect(branch).toHaveClass('truncate', 'min-w-0');
    expect(branch.parentElement).toHaveClass('min-w-0');

    // The PR suffix, diff stat and commit status hold their width so only the branch text shrinks.
    expect(screen.getByText('(#42)')).toHaveClass('shrink-0');
    const diffStatWrapper = screen.getByText('+45').closest('.shrink-0');
    expect(diffStatWrapper).not.toBeNull();
    expect(diffStatWrapper).toHaveClass('shrink-0');
    expect(screen.getByTitle('CI: success (1 check)')).toHaveClass('shrink-0');

    expect(screen.getByTestId('mobile-status-content')).toHaveClass('min-w-0', 'overflow-hidden');
  });

  it('keeps exactly one button and no interactive child in the mobile bar', () => {
    mockUseWorkspaceGit.mockReturnValue(
      mobileGitAvailable({
        headCommitStatus: { state: 'success', checkRuns: [], totalCount: 1 },
      })
    );
    render(<WorkspaceBottomBar />);

    const bar = screen.getByTestId('workspace-bottom-bar');
    const buttons = within(bar).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAttribute('title', 'View workspace details');
    expect(within(bar).queryAllByRole('link')).toHaveLength(0);

    const content = screen.getByTestId('mobile-status-content');
    expect(within(content).queryAllByRole('button')).toHaveLength(0);
    expect(within(content).queryAllByRole('link')).toHaveLength(0);
  });

  it('matches the available-state markup with the workspace identity', () => {
    mockUseWorkspaceGit.mockReturnValue(
      mobileGitAvailable({ headCommitStatus: { state: 'success', checkRuns: [], totalCount: 1 } })
    );
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-status-content')).toMatchInlineSnapshot(`
      <div
        class="flex items-center gap-2 min-w-0 flex-1 overflow-hidden"
        data-testid="mobile-status-content"
      >
        <div
          class="flex min-w-0 flex-1 items-center gap-1.5"
          data-testid="mobile-workspace-info"
        >
          <svg
            aria-hidden="true"
            class="lucide lucide-folder-open shrink-0 text-chatroom-text-muted"
            fill="none"
            height="11"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="2"
            viewBox="0 0 24 24"
            width="11"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
            />
          </svg>
          <span
            class="min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wider text-chatroom-text-primary"
            data-testid="mobile-workspace-name"
          >
            app
          </span>
          <span
            class="hidden min-[360px]:block max-w-[72px] shrink-0 truncate text-[10px] uppercase tracking-wider text-chatroom-text-muted"
            data-testid="mobile-machine-label"
          >
            host-a
          </span>
        </div>
        <div
          class="ml-auto flex min-w-0 max-w-[62%] items-center gap-1.5"
          data-testid="mobile-status-group"
        >
          <div
            class="inline-flex min-w-0 items-center gap-1 text-[11px] font-mono"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-git-branch shrink-0 text-chatroom-text-muted"
              fill="none"
              height="11"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="11"
              xmlns="http://www.w3.org/2000/svg"
            >
              <line
                x1="6"
                x2="6"
                y1="3"
                y2="15"
              />
              <circle
                cx="18"
                cy="6"
                r="3"
              />
              <circle
                cx="6"
                cy="18"
                r="3"
              />
              <path
                d="M18 9a9 9 0 0 1-9 9"
              />
            </svg>
            <span
              class="min-w-0 truncate uppercase tracking-wider text-chatroom-text-secondary"
              data-testid="mobile-branch-label"
            >
              feat/invoices
            </span>
          </div>
          <span
            class="inline-flex items-center shrink-0"
            title="CI: success (1 check)"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-check text-chatroom-status-success"
              fill="none"
              height="13"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="13"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M20 6 9 17l-5-5"
              />
            </svg>
          </span>
          <span
            class="hidden min-[360px]:flex shrink-0 items-center"
            data-testid="mobile-diff-stat"
          >
            <span
              class="text-[11px] text-chatroom-text-muted flex items-center gap-1"
            >
              <span
                class="text-chatroom-status-success"
              >
                +
                45
              </span>
              <span
                class="text-chatroom-status-error"
              >
                −
                12
              </span>
            </span>
          </span>
        </div>
      </div>
    `);
  });

  it('loading: keeps the identity and shows loading… without git data', () => {
    mockUseWorkspaceGit.mockReturnValue({ status: 'loading' });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-workspace-name').textContent).toBe('app');
    expect(screen.getByTestId('mobile-machine-label').textContent).toBe('host-a');
    const loading = screen.getByTestId('mobile-git-loading');
    expect(loading.textContent).toBe('loading…');
    expect(loading).toHaveClass('text-[10px]', 'text-chatroom-text-muted', 'shrink-0');
    expect(screen.queryByTestId('mobile-branch-label')).toBeNull();
    expect(screen.queryByText('+45')).toBeNull();
    expect(screen.queryByTitle(/^CI:/)).toBeNull();
  });

  it.each(['not_found', 'error'] as const)(
    '%s: shows the identity and no git segment',
    (status) => {
      mockUseWorkspaceGit.mockReturnValue(
        status === 'error'
          ? { status: 'error', message: 'git failed', updatedAt: 1 }
          : { status: 'not_found', updatedAt: 1 }
      );
      render(<WorkspaceBottomBar />);

      expect(screen.getByTestId('mobile-workspace-name').textContent).toBe('app');
      expect(screen.getByTestId('mobile-machine-label').textContent).toBe('host-a');
      expect(screen.queryByTestId('mobile-git-loading')).toBeNull();
      expect(screen.queryByTestId('mobile-branch-label')).toBeNull();
      expect(screen.queryByText('+45')).toBeNull();
      expect(screen.queryByText('git failed')).toBeNull();
    }
  );

  it('available: shows the identity with branch, diff stat and commit status', () => {
    mockUseWorkspaceGit.mockReturnValue(
      mobileGitAvailable({ headCommitStatus: { state: 'success', checkRuns: [], totalCount: 1 } })
    );
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-workspace-name').textContent).toBe('app');
    expect(screen.getByTestId('mobile-machine-label').textContent).toBe('host-a');
    expect(screen.getByTestId('mobile-branch-label').textContent).toBe('feat/invoices');
    expect(screen.getByText('+45')).toBeInTheDocument();
    expect(screen.getByText('−12')).toBeInTheDocument();
    expect(screen.getByTitle('CI: success (1 check)')).toBeInTheDocument();
  });

  it('activeWorkspace null with one workspace: shows the No workspace label in the same button', () => {
    mockWorkspaceContext({ activeWorkspace: null });
    render(<WorkspaceBottomBar />);

    const button = screen.getByTitle('View workspace details');
    const empty = screen.getByTestId('mobile-workspace-empty');
    expect(empty.textContent).toBe('No workspace');
    expect(button).toContainElement(empty);
    expect(within(screen.getByTestId('workspace-bottom-bar')).getAllByRole('button')).toHaveLength(
      1
    );
    expect(empty.querySelector('span')).toHaveClass(
      'text-[10px]',
      'uppercase',
      'tracking-wider',
      'text-chatroom-text-muted',
      'truncate'
    );
    expect(screen.queryByTestId('mobile-status-content')).toBeNull();
    expect(screen.queryByTestId('mobile-branch-label')).toBeNull();
  });

  it('mobile: the No workspace label adds no horizontal padding', () => {
    mockWorkspaceContext({ activeWorkspace: null });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-workspace-empty').className).not.toMatch(/\b(?:px|pl|pr)-/);
  });

  it('matches the No workspace markup', () => {
    mockWorkspaceContext({ activeWorkspace: null });
    render(<WorkspaceBottomBar />);

    expect(screen.getByTestId('mobile-workspace-empty')).toMatchInlineSnapshot(`
      <div
        class="flex items-center gap-1 min-w-0 flex-1 overflow-hidden"
        data-testid="mobile-workspace-empty"
      >
        <svg
          aria-hidden="true"
          class="lucide lucide-folder-open text-chatroom-text-muted shrink-0"
          fill="none"
          height="12"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          viewBox="0 0 24 24"
          width="12"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
          />
        </svg>
        <span
          class="text-[10px] uppercase tracking-wider text-chatroom-text-muted truncate"
        >
          No workspace
        </span>
      </div>
    `);
  });

  it('tapping the No workspace bar mounts no modal', () => {
    mockWorkspaceContext({ activeWorkspace: null });
    render(<WorkspaceBottomBar />);

    fireEvent.click(screen.getByTitle('View workspace details'));

    expect(screen.queryByText('Workspace')).toBeNull();
    expect(screen.getByTestId('mobile-workspace-empty')).toHaveTextContent('No workspace');
  });

  it('tapping the bar with an active workspace opens the modal with the identity row', () => {
    render(<WorkspaceBottomBar />);

    fireEvent.click(screen.getByTitle('View workspace details'));

    expect(screen.getByText('Workspace')).toBeInTheDocument();
    expect(screen.getAllByText('app').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('host-a').length).toBeGreaterThanOrEqual(2);
  });
});

describe('MobileWorkspaceModal default expansion', () => {
  beforeEach(() => {
    setupMobileModal({ workspaces: [workspace, secondWorkspaceFixture] });
    mockUseWorkspaceGit.mockReturnValue(
      gitAvailable({
        remotes: multiRemoteFixture,
        openPullRequests: [pr],
        headCommitStatus: failingChecksFixture,
      })
    );
  });

  it('opens with all three headers expanded and their chevrons rotated', () => {
    openMobileModal();

    const headers = [
      screen.getByTestId('mobile-workspace-header'),
      screen.getByTestId('mobile-remote-header'),
      screen.getByTestId('mobile-branch-header'),
    ];

    for (const header of headers) {
      expect(header).toHaveAttribute('data-expanded', 'true');
      expect(header.querySelector('.lucide-chevron-down')).toHaveClass('rotate-180');
    }
  });

  it('renders the row 1, remote and branch expansion content on open with no tap', () => {
    openMobileModal();

    expect(screen.getByText('Open workspace details')).toBeInTheDocument();
    expect(screen.getByText('Copy workspace path')).toBeInTheDocument();
    expect(screen.getByText('Open in Finder')).toBeInTheDocument();
    expect(screen.getByText('Open in VS Code')).toBeInTheDocument();
    expect(screen.getByText('Open in Cursor')).toBeInTheDocument();
    expect(screen.getByText('other')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'upstream' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in GitHub Desktop' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View PR #42 on GitHub' })).toBeInTheDocument();
  });

  it('collapses only the branch action links and keeps the checks section', () => {
    openMobileModal();

    const branchHeader = screen.getByTestId('mobile-branch-header');
    expect(screen.getByRole('button', { name: 'Open in GitHub Desktop' })).toBeInTheDocument();

    fireEvent.click(branchHeader);

    expect(branchHeader).toHaveAttribute('data-expanded', 'false');
    expect(branchHeader.querySelector('.lucide-chevron-down')).not.toHaveClass('rotate-180');
    expect(
      screen.queryByRole('button', { name: 'Open in GitHub Desktop' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'View PR #42 on GitHub' })).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-checks-section')).toBeInTheDocument();
    expect(screen.getAllByTestId('mobile-failing-check')).toHaveLength(2);

    fireEvent.click(branchHeader);

    expect(branchHeader).toHaveAttribute('data-expanded', 'true');
    expect(branchHeader.querySelector('.lucide-chevron-down')).toHaveClass('rotate-180');
    expect(screen.getByRole('button', { name: 'Open in GitHub Desktop' })).toBeInTheDocument();
  });

  it('resets all headers to expanded when the modal reopens after a close', () => {
    openMobileModal();

    fireEvent.click(screen.getByTestId('mobile-workspace-header'));
    fireEvent.click(screen.getByTestId('mobile-remote-header'));
    fireEvent.click(screen.getByTestId('mobile-branch-header'));
    expect(screen.getByTestId('mobile-workspace-header')).toHaveAttribute('data-expanded', 'false');
    expect(screen.getByTestId('mobile-remote-header')).toHaveAttribute('data-expanded', 'false');
    expect(screen.getByTestId('mobile-branch-header')).toHaveAttribute('data-expanded', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('mobile-branch-header')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle('View workspace details'));
    expect(screen.getByTestId('mobile-workspace-header')).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByTestId('mobile-remote-header')).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByTestId('mobile-branch-header')).toHaveAttribute('data-expanded', 'true');
  });

  it('keeps the workspace header expanded after switching workspace from the row 1 list', () => {
    const { setPrimaryWorkspace } = setupMobileModal({
      workspaces: [workspace, secondWorkspaceFixture],
    });
    openMobileModal();

    fireEvent.click(screen.getByRole('button', { name: /other/i }));

    expect(setPrimaryWorkspace).toHaveBeenCalledWith('m2::/code/other');
    expect(screen.getByTestId('mobile-workspace-header')).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByText('Copy workspace path')).toBeInTheDocument();
  });

  it('keeps rows without actions static while the checks block still renders', () => {
    mockUseDaemonConnected.mockReturnValue({ isConnected: false });
    setupMobileModal();
    mockUseWorkspaceGit.mockReturnValue(
      gitAvailable({ remotes: [], headCommitStatus: failingChecksFixture })
    );
    openMobileModal();

    expect(screen.queryByTestId('mobile-workspace-header')).toBeNull();
    expect(screen.queryByTestId('mobile-remote-header')).toBeNull();
    expect(screen.queryByTestId('mobile-branch-header')).toBeNull();
    expect(document.querySelectorAll('.lucide-chevron-down')).toHaveLength(0);
    expect(screen.queryByText('Open workspace details')).toBeNull();
    expect(screen.getByTestId('mobile-checks-section')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-checks-summary').textContent).toBe('2 failing · 5 checks');
    expect(screen.getAllByTestId('mobile-failing-check')).toHaveLength(2);
  });

  it('keeps a single remote as a link with no expansion block', () => {
    setupMobileModal();
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ openPullRequests: [pr] }));
    openMobileModal();

    expect(screen.queryByTestId('mobile-remote-header')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'origin' })).toHaveLength(1);
  });
});

describe('MobileWorkspaceModal inline checks', () => {
  beforeEach(() => {
    setupMobileModal();
  });

  it('renders the failing summary and every failing run inline with no tap', () => {
    openMobileModalWithStatus(failingChecksFixture);

    const section = screen.getByTestId('mobile-checks-section');
    expect(section).toHaveClass('flex', 'flex-col', 'gap-0.5', 'px-2', 'py-1');
    expect(section.className).not.toMatch(/max-h|overflow-y-auto/);
    expect(section.querySelector('[class*="max-h"], [class*="overflow-y-auto"]')).toBeNull();

    const branchHeader = screen.getByTestId('mobile-branch-header');
    const wrapper = branchHeader.nextElementSibling;
    expect(wrapper).toHaveClass('ml-3', 'pl-4', 'border-l-2', 'border-chatroom-border-strong');
    expect(wrapper).toContainElement(section);

    const summary = screen.getByTestId('mobile-checks-summary');
    expect(summary.textContent).toBe('2 failing · 5 checks');
    expect(summary).toHaveClass('text-chatroom-status-error');
    expect(summary.parentElement).toHaveClass('min-h-6');

    const rows = screen.getAllByTestId('mobile-failing-check');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveClass('min-h-6');
    expect(rows[0]).toHaveTextContent('build');
    expect(rows[0]).toHaveTextContent('failure');
    expect(rows[0].querySelector('.lucide-circle-x')).toHaveClass('text-chatroom-status-error');
    expect(rows[1]).toHaveTextContent('e2e (ubuntu)');
    expect(rows[1]).toHaveTextContent('timed_out');
    expect(rows[1].querySelector('.lucide-circle-x')).toHaveClass('text-chatroom-status-error');
  });

  it('singularises a single failing check', () => {
    openMobileModalWithStatus({
      state: 'failure',
      totalCount: 1,
      checkRuns: [checkRunFixture('build', 'completed', 'failure')],
    });

    expect(screen.getByTestId('mobile-checks-summary').textContent).toBe('1 failing · 1 check');
    expect(screen.getAllByTestId('mobile-failing-check')).toHaveLength(1);
  });

  it('renders every failing run with no cap and no inner scroll', () => {
    const names = [
      'build',
      'lint',
      'e2e (ubuntu)',
      'e2e (macos)',
      'typecheck',
      'unit',
      'integration',
      'docs',
    ];
    openMobileModalWithStatus({
      state: 'failure',
      totalCount: 12,
      checkRuns: names.map((name) => checkRunFixture(name, 'completed', 'failure')),
    });

    expect(screen.getByTestId('mobile-checks-summary').textContent).toBe('8 failing · 12 checks');
    const rows = screen.getAllByTestId('mobile-failing-check');
    expect(rows).toHaveLength(8);
    rows.forEach((row, index) => {
      expect(row).toHaveTextContent(names[index]!);
    });
    const section = screen.getByTestId('mobile-checks-section');
    expect(section.className).not.toMatch(/max-h|overflow-y-auto/);
    expect(section.querySelector('[class*="max-h"], [class*="overflow-y-auto"]')).toBeNull();
  });

  it.each(['pending', 'in_progress'] as const)(
    '%s state shows the state summary with a warning icon and no failing rows',
    (state) => {
      mockUseWorkspaceGit.mockReturnValue(
        gitAvailable({
          headCommitStatus: {
            state,
            totalCount: 4,
            checkRuns: pendingChecksFixture.checkRuns,
          },
        })
      );
      openMobileModal();

      const summary = screen.getByTestId('mobile-checks-summary');
      expect(summary.textContent).toBe(`${state} · 4 checks`);
      expect(summary).toHaveClass('text-chatroom-text-secondary');
      expect(summary).not.toHaveClass('text-chatroom-status-error');
      expect(summary.parentElement?.querySelector('.lucide-clock')).toHaveClass(
        'text-chatroom-status-warning'
      );
      expect(screen.queryAllByTestId('mobile-failing-check')).toHaveLength(0);
    }
  );

  it('success state shows the state summary with a success icon and no failing rows', () => {
    openMobileModalWithStatus({
      state: 'success',
      totalCount: 5,
      checkRuns: ['test', 'build', 'lint', 'unit', 'e2e'].map((name) =>
        checkRunFixture(name, 'completed', 'success')
      ),
    });

    const summary = screen.getByTestId('mobile-checks-summary');
    expect(summary.textContent).toBe('success · 5 checks');
    expect(summary).toHaveClass('text-chatroom-text-secondary');
    expect(summary.parentElement?.querySelector('.lucide-check')).toHaveClass(
      'text-chatroom-status-success'
    );
    expect(screen.queryAllByTestId('mobile-failing-check')).toHaveLength(0);
  });

  it.each(['neutral', 'mystery'] as const)(
    '%s state shows the raw state summary with a muted icon and no failing rows',
    (state) => {
      openMobileModalWithStatus({
        state,
        totalCount: 2,
        checkRuns: [
          checkRunFixture('docs', 'completed', 'skipped'),
          checkRunFixture('deploy', 'completed', 'cancelled'),
        ],
      });

      const summary = screen.getByTestId('mobile-checks-summary');
      expect(summary.textContent).toBe(`${state} · 2 checks`);
      expect(summary).toHaveClass('text-chatroom-text-secondary');
      expect(summary.parentElement?.querySelector('.lucide-circle-minus')).toHaveClass(
        'text-chatroom-text-muted'
      );
      expect(screen.queryAllByTestId('mobile-failing-check')).toHaveLength(0);
    }
  );

  it('empty runs with zero total show No checks and no detail line', () => {
    openMobileModalWithStatus({ state: 'neutral', totalCount: 0, checkRuns: [] });

    expect(screen.getByTestId('mobile-checks-summary').textContent).toBe('No checks');
    expect(screen.queryAllByTestId('mobile-failing-check')).toHaveLength(0);
    expect(screen.queryByTestId('mobile-checks-no-details')).toBeNull();
  });

  it.each(['failure', 'error'] as const)(
    'empty runs with a positive total show the error-coloured %s summary and No check runs found',
    (state) => {
      openMobileModalWithStatus({ state, totalCount: 3, checkRuns: [] });

      const summary = screen.getByTestId('mobile-checks-summary');
      expect(summary.textContent).toBe(`${state} · 3 checks`);
      expect(summary).toHaveClass('text-chatroom-status-error');

      const noDetails = screen.getByTestId('mobile-checks-no-details');
      expect(noDetails.textContent).toBe('No check runs found');
      expect(noDetails).toHaveClass('text-[11px]', 'leading-4', 'text-chatroom-text-muted');
      expect(screen.queryAllByTestId('mobile-failing-check')).toHaveLength(0);
    }
  );

  it('never lists a non-completed run or a non-failure conclusion as a failing row', () => {
    openMobileModalWithStatus({
      state: 'pending',
      totalCount: 6,
      checkRuns: [
        checkRunFixture('build', 'in_progress', null),
        checkRunFixture('lint', 'in_progress', 'failure'),
        checkRunFixture('unit', 'completed', 'success'),
        checkRunFixture('docs', 'completed', 'skipped'),
        checkRunFixture('e2e', 'completed', 'cancelled'),
        checkRunFixture('typecheck', 'completed', null),
      ],
    });

    expect(screen.getByTestId('mobile-checks-summary').textContent).toBe('pending · 6 checks');
    expect(screen.queryAllByTestId('mobile-failing-check')).toHaveLength(0);
  });

  it('renders no individual check list button, link or popover trigger', () => {
    openMobileModalWithStatus(failingChecksFixture);

    const section = screen.getByTestId('mobile-checks-section');
    expect(within(section).queryAllByRole('button')).toHaveLength(0);
    expect(within(section).queryAllByRole('link')).toHaveLength(0);

    const modal = document.querySelector('[data-slot="fixed-modal-content"]') as HTMLElement;
    expect(modal.querySelector('[title^="CI:"]')).toBeNull();
    // The bottom bar keeps its non-interactive status icon.
    expect(screen.getByTitle('CI: failure (5 checks)').tagName).toBe('SPAN');
  });

  it('renders no checks section when the head commit status is null', () => {
    mockUseWorkspaceGit.mockReturnValue(gitAvailable({ headCommitStatus: undefined }));
    openMobileModal();

    expect(screen.queryByTestId('mobile-checks-section')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open in GitHub Desktop' })).toBeInTheDocument();
  });
});

describe('MobileWorkspaceModal fixed footer', () => {
  beforeEach(() => {
    setupMobileModal();
  });

  it('pins the switch workspace action in a footer after the scrolling body', () => {
    openMobileModalWithStatus(failingChecksFixture);

    const footer = screen.getByTestId('mobile-workspace-footer');
    const switchButton = screen.getByTestId('switch-workspace-action-mobile');
    const body = document.querySelector('[data-slot="fixed-modal-body"]') as HTMLElement;

    expect(footer).toContainElement(switchButton);
    expect(footer.parentElement).toBe(document.querySelector('[data-slot="fixed-modal-content"]'));
    expect(body.contains(footer)).toBe(false);
    expect(body.nextElementSibling).toBe(footer);
    expect(footer).toHaveClass(
      'flex-shrink-0',
      'border-t',
      'border-chatroom-border',
      'bg-chatroom-bg-primary'
    );
    expect(switchButton).toHaveTextContent('Switch workspace…');
    expect(switchButton).toHaveClass('py-3');
    expect(switchButton).not.toBeDisabled();
  });

  it('disables the footer switch action while the workspace context loads', () => {
    setupMobileModal({ isLoading: true });
    mockUseWorkspaceGit.mockReturnValue(gitAvailable());
    openMobileModal();

    const footer = screen.getByTestId('mobile-workspace-footer');
    const switchButton = screen.getByTestId('switch-workspace-action-mobile');

    expect(footer).toContainElement(switchButton);
    expect(switchButton).toBeDisabled();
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
    mockWorkspaceContext({
      workspaces: [invoicesWorkspace],
      activeWorkspace: invoicesWorkspace,
    });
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
    const aliased: Workspace = { ...workspace, machineAlias: 'studio-mac' };
    mockWorkspaceContext({ workspaces: [aliased], activeWorkspace: aliased });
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
