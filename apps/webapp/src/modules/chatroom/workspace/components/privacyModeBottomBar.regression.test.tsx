/**
 * Regression test for the open chatroom bottom bar:
 * the bottom bar never masks its branch, including a sensitive chatroom while
 * privacy mode is on. Privacy mode still toggles the persisted preference.
 *
 * The bar, the header toggle and the listing provider are wired like the app:
 * the `/app` layout wraps `ChatroomDashboard` in `PrivacyModeProvider`, and
 * the listing seeds mark the open chatroom sensitive.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceBottomBar } from './WorkspaceBottomBar';
import { MASKED_BRANCH } from '../../components/ephemeral/ephemeralRowState';
import { PrivacyModeToggle } from '../../components/PrivacyModeToggle';
import { ChatroomListingProvider } from '../../context/ChatroomListingContext';
import { PrivacyModeProvider, usePrivacyMode } from '../../context/PrivacyModeContext';
import type { WorkspaceGitState } from '../types/git';

import {
  CHILD_ID,
  childRow,
  listingState,
  PARENT_ID,
  resetListingState,
  seedOfflineParentAndIdleRoom,
} from '@/test/ephemeralListingHarness';

const BRANCH = 'feat/invoices';

const mockUseIsDesktop = vi.fn();
const mockUseChatroomWorkspace = vi.fn();
const mockUseWorkspaceGit = vi.fn<() => WorkspaceGitState>();

vi.mock('convex/react', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexReact>()),
  ...(await import('@/test/ephemeralListingHarness')).convexReactMock,
}));

vi.mock(
  'convex-helpers/react/sessions',
  async () => (await import('@/test/ephemeralListingHarness')).sessionHooksMock
);

vi.mock('@workspace/backend/convex/_generated/api', async () => ({
  api: (await import('@/test/ephemeralListingHarness')).apiMock,
}));

vi.mock(
  'next/navigation',
  async () => (await import('@/test/ephemeralListingHarness')).nextNavigationMock
);

vi.mock('next/link', async () => ({
  default: (await import('@/test/ephemeralListingHarness')).LinkMock,
}));

vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => mockUseIsDesktop() }));

vi.mock('@/hooks/useDaemonConnected', () => ({
  useDaemonConnected: () => ({ isConnected: true }),
}));

vi.mock('@/hooks/useSendLocalAction', () => ({
  useSendLocalAction: () => vi.fn(),
}));

vi.mock('../../context/ChatroomWorkspaceContext', () => ({
  useChatroomWorkspace: () => mockUseChatroomWorkspace(),
}));

vi.mock('../hooks/useWorkspaceGit', () => ({
  useWorkspaceGit: () => mockUseWorkspaceGit(),
  useGitRefresh: () => vi.fn(),
}));

vi.mock('../../features/switch-workspace/SwitchWorkspaceDialog', () => ({
  SwitchWorkspaceDialog: () => null,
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

const workspace = {
  id: 'm1::/code/app',
  machineId: 'm1',
  hostname: 'host-a',
  workingDir: '/code/app',
  agentRoles: [],
  fileTreeSyncEnabled: true,
};

function BottomBarInPrivacyMode() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return (
    <>
      <PrivacyModeToggle privacyModeActive={privacyModeActive} onToggle={togglePrivacyMode} />
      <WorkspaceBottomBar />
    </>
  );
}

function renderOpenChatroom() {
  return render(
    <PrivacyModeProvider>
      <ChatroomListingProvider>
        <BottomBarInPrivacyMode />
      </ChatroomListingProvider>
    </PrivacyModeProvider>
  );
}

function markParentSensitive() {
  listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
    room._id === PARENT_ID ? { ...room, sensitive: true } : room
  );
}

/** Marks the parent main room sensitive. */
function seedSensitiveParent() {
  seedOfflineParentAndIdleRoom();
  markParentSensitive();
}

/**
 * Seeds the parent main room and its child. `parentSensitive` marks the parent
 * (effectiveSensitive via inheritance); `childSensitive` marks the child only.
 */
function seedBranchChild({
  parentSensitive = false,
  childSensitive = false,
}: {
  parentSensitive?: boolean;
  childSensitive?: boolean;
} = {}) {
  seedOfflineParentAndIdleRoom();
  if (parentSensitive) markParentSensitive();
  const child = {
    ...childRow(CHILD_ID, PARENT_ID, 'Child room'),
    branch: BRANCH,
    sensitive: childSensitive,
    effectiveSensitive: parentSensitive || childSensitive,
  };
  listingState.ownedChildren = [child];
  listingState.childrenByParent.set(PARENT_ID, [child]);
}

beforeEach(() => {
  localStorage.clear();
  resetListingState();
  mockUseIsDesktop.mockReturnValue(true);
  mockUseChatroomWorkspace.mockReturnValue({
    chatroomId: 'chatroom-1',
    workspaces: [workspace],
    activeWorkspace: workspace,
    isLoading: false,
    setPrimaryWorkspace: vi.fn().mockResolvedValue(undefined),
    removeWorkspace: vi.fn().mockResolvedValue(undefined),
  });
  mockUseWorkspaceGit.mockReturnValue({
    status: 'available',
    branch: BRANCH,
    isDirty: false,
    diffStat: { filesChanged: 0, insertions: 0, deletions: 0 },
    openPullRequests: [],
    remotes: [{ name: 'origin', url: 'git@github.com:acme/app.git' }],
    commitsAhead: 0,
    commitsBehind: 0,
    updatedAt: 1,
  });
});

describe('privacy mode and the open chatroom bottom bar', () => {
  it('shows the real branch of a sensitive main chatroom in both privacy states', async () => {
    seedSensitiveParent();

    renderOpenChatroom();

    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false'));
    expect(screen.getByTitle(BRANCH)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'true')
    );
    expect(screen.getByTitle(BRANCH)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('shows the real branch of a non-sensitive chatroom and toggling privacy mode changes nothing', async () => {
    seedOfflineParentAndIdleRoom();

    renderOpenChatroom();

    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'false')
    );
    expect(screen.getByTitle(BRANCH)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'true')
    );
    expect(screen.getByTitle(BRANCH)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('shows the real branch of a child whose parent main chatroom is sensitive in both privacy states', async () => {
    seedBranchChild({ parentSensitive: true });

    renderOpenChatroom();

    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false'));
    expect(screen.getByTitle(BRANCH)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('shows the real branch of a child with its own sensitive mark while privacy mode is on', async () => {
    seedBranchChild({ childSensitive: true });

    renderOpenChatroom();

    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('shows the real branch of a non-sensitive child while privacy mode is on', async () => {
    seedBranchChild();

    renderOpenChatroom();

    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('mobile: shows the real branch in the compact bar and the details row for a sensitive chatroom while privacy mode is on', async () => {
    mockUseIsDesktop.mockReturnValue(false);
    seedSensitiveParent();

    renderOpenChatroom();

    await waitFor(() => expect(screen.getAllByText(BRANCH)).toHaveLength(1));
    expect(screen.getByTestId('mobile-workspace-name').textContent).toBe('app');
    expect(screen.getByTestId('mobile-workspace-machine').textContent).toBe('host-a');
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);

    fireEvent.click(screen.getByTitle('View workspace details'));
    expect(screen.getAllByText(BRANCH)).toHaveLength(2);
    expect(screen.getAllByText('host-a')).toHaveLength(2);
    expect(screen.queryByTestId('mobile-checks-section')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });
});
