/**
 * Regression test for privacy mode on the open chatroom bottom bar:
 * privacy mode masks the branch only when the open chatroom is sensitive.
 *
 * The bar, the header toggle and the listing provider are wired like the app:
 * `ChatroomRouteBody` wraps `ChatroomDashboard` in `PrivacyModeProvider`, and
 * the dashboard reads the open chatroom sensitivity from the listing.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceBottomBar } from './WorkspaceBottomBar';
import { MASKED_BRANCH } from '../../components/ephemeral/ephemeralRowState';
import { PrivacyModeToggle } from '../../components/PrivacyModeToggle';
import {
  ChatroomListingProvider,
  useOpenChatroomSensitive,
} from '../../context/ChatroomListingContext';
import { PrivacyModeProvider, usePrivacyMode } from '../../context/PrivacyModeContext';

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
const mockUseWorkspaceGit = vi.fn();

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

function BottomBarInPrivacyMode({ chatroomId }: { chatroomId: string }) {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  const chatroomSensitive = useOpenChatroomSensitive(chatroomId);
  return (
    <>
      <PrivacyModeToggle privacyModeActive={privacyModeActive} onToggle={togglePrivacyMode} />
      <WorkspaceBottomBar
        privacyModeActive={privacyModeActive}
        chatroomSensitive={chatroomSensitive}
      />
    </>
  );
}

function renderOpenChatroom(chatroomId: string) {
  return render(
    <PrivacyModeProvider>
      <ChatroomListingProvider>
        <BottomBarInPrivacyMode chatroomId={chatroomId} />
      </ChatroomListingProvider>
    </PrivacyModeProvider>
  );
}

/** Seeds the parent main room and its child; a parent mark makes the child effectiveSensitive. */
function seedBranchChild(effectiveSensitive: boolean) {
  seedOfflineParentAndIdleRoom();
  if (effectiveSensitive) {
    listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
      room._id === PARENT_ID ? { ...room, sensitive: true } : room
    );
  }
  const child = {
    ...childRow(CHILD_ID, PARENT_ID, 'Child room'),
    branch: BRANCH,
    sensitive: false,
    effectiveSensitive,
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
  it('masks a sensitive main chatroom and restores the branch when privacy mode turns off', async () => {
    seedOfflineParentAndIdleRoom();
    listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
      room._id === PARENT_ID ? { ...room, sensitive: true } : room
    );

    renderOpenChatroom(PARENT_ID);

    await waitFor(() => expect(screen.getByTitle(MASKED_BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(screen.getByTitle(MASKED_BRANCH)).toBeInTheDocument());
  });

  it('shows the real branch of a non-sensitive chatroom and toggling privacy mode changes nothing', async () => {
    seedOfflineParentAndIdleRoom();

    renderOpenChatroom(PARENT_ID);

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

  it('masks a child whose parent main chatroom is sensitive and restores it when privacy mode turns off', async () => {
    seedBranchChild(true);

    renderOpenChatroom(CHILD_ID);

    await waitFor(() => expect(screen.getByTitle(MASKED_BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
  });

  it('shows the real branch of a non-sensitive child while privacy mode is on', async () => {
    seedBranchChild(false);

    renderOpenChatroom(CHILD_ID);

    await waitFor(() => expect(screen.getByTitle(BRANCH)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(MASKED_BRANCH);
  });
});
