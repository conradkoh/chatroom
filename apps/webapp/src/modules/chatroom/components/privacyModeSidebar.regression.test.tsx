/**
 * Regression test for the reported bug:
 * privacy mode masked the branch of every sidebar child row, sensitive or not.
 *
 * The sidebar and the header toggle are siblings, like `ChatroomRouteBody` renders
 * them, and they share the real `PrivacyModeProvider` state.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSidebar } from './ChatroomSidebar';
import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';
import { PrivacyModeToggle } from './PrivacyModeToggle';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';
import { PrivacyModeProvider, usePrivacyMode } from '../context/PrivacyModeContext';

import {
  CHILD_ID,
  childRow,
  listingState,
  makeStatus,
  PARENT_ID,
  resetListingState,
  seedOfflineParentAndIdleRoom,
} from '@/test/ephemeralListingHarness';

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

vi.mock(
  '@/hooks/useIsDesktop',
  async () => (await import('@/test/ephemeralListingHarness')).useIsDesktopMock
);

vi.mock(
  '../features/new-chatroom/NewChatroomWizard',
  async () => (await import('@/test/ephemeralListingHarness')).newChatroomWizardMock
);

const BRANCH = 'feat/invoices';

function seedParentWithBranchChild(effectiveSensitive: boolean) {
  seedOfflineParentAndIdleRoom();
  const child = {
    ...childRow(CHILD_ID, PARENT_ID, 'Child room'),
    branch: BRANCH,
    sensitive: effectiveSensitive,
    effectiveSensitive,
  };
  listingState.ownedChildren = [child];
  listingState.childrenByParent.set(PARENT_ID, [child]);
  listingState.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'working', 'running'));
}

/** Seed a main room with a branch, like the live listing read does. */
function seedMainWithBranch(sensitive: boolean) {
  seedOfflineParentAndIdleRoom();
  listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
    room._id === PARENT_ID ? { ...room, branch: BRANCH, sensitive } : room
  );
}

/** Reads the shared privacy state for the header toggle, like `ChatroomDashboard` does. */
function HeaderPrivacyToggle() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return <PrivacyModeToggle privacyModeActive={privacyModeActive} onToggle={togglePrivacyMode} />;
}

/** Mirrors the app: `ChatroomRouteBody` owns the provider around the sidebar and the header toggle. */
function ChatroomView({ chatroomId }: { chatroomId: string }) {
  return (
    <PrivacyModeProvider>
      <ChatroomListingProvider>
        <HeaderPrivacyToggle />
        <ChatroomSidebar activeChatroomId={chatroomId} />
      </ChatroomListingProvider>
    </PrivacyModeProvider>
  );
}

function sidebarBranch() {
  const row = screen.getByTestId('ephemeral-child-row');
  return { row, branch: within(row).getByTestId('ephemeral-child-branch') };
}

beforeEach(() => {
  localStorage.clear();
  resetListingState();
});

describe('privacy-mode toggle and the sidebar branch label', () => {
  it('shows the real branch of a non-sensitive child while privacy mode is on and off', async () => {
    seedParentWithBranchChild(false);
    render(<ChatroomView chatroomId={PARENT_ID} />);

    // Privacy mode starts on when nothing is stored.
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));
    expect(sidebarBranch().row.innerHTML).toContain(BRANCH);
    expect(sidebarBranch().row.querySelector('svg.lucide-git-branch')).not.toBeNull();

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));
    expect(sidebarBranch().row.innerHTML).toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));
    expect(sidebarBranch().row.innerHTML).toContain(BRANCH);
  });

  it('masks a sensitive child only while privacy mode is on', async () => {
    seedParentWithBranchChild(true);
    render(<ChatroomView chatroomId={PARENT_ID} />);

    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(MASKED_BRANCH));
    expect(sidebarBranch().row.innerHTML).not.toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));
    expect(sidebarBranch().row.innerHTML).toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(MASKED_BRANCH));
    expect(sidebarBranch().row.innerHTML).not.toContain(BRANCH);
  });

  it('keeps a non-sensitive main room branch while privacy mode is on and off', async () => {
    seedMainWithBranch(false);
    render(<ChatroomView chatroomId={PARENT_ID} />);

    const branch = () => screen.getByTestId('chatroom-sidebar-item-branch');
    const row = () => branch().closest('[role="button"]') as HTMLElement;

    await waitFor(() => expect(branch()).toHaveTextContent(BRANCH));

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(branch()).toHaveTextContent(BRANCH));
    expect(row().innerHTML).toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(branch()).toHaveTextContent(BRANCH));
    expect(row().innerHTML).toContain(BRANCH);
  });

  it('masks a sensitive main room only while privacy mode is on', async () => {
    seedMainWithBranch(true);
    render(<ChatroomView chatroomId={PARENT_ID} />);

    const branch = () => screen.getByTestId('chatroom-sidebar-item-branch');
    const row = () => branch().closest('[role="button"]') as HTMLElement;

    await waitFor(() => expect(branch()).toHaveTextContent(MASKED_BRANCH));
    expect(row().innerHTML).not.toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(branch()).toHaveTextContent(BRANCH));
    expect(row().innerHTML).toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(branch()).toHaveTextContent(MASKED_BRANCH));
    expect(row().innerHTML).not.toContain(BRANCH);
  });

  it('keeps the stored preference when the open chatroom changes and leaves the non-sensitive child row unchanged', async () => {
    seedParentWithBranchChild(false);
    const { rerender } = render(<ChatroomView chatroomId={PARENT_ID} />);
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'false')
    );
    expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false');
    expect(sidebarBranch().branch).toHaveTextContent(BRANCH);

    rerender(<ChatroomView chatroomId="chr_other" />);

    await waitFor(() =>
      expect(screen.getByTestId('privacy-mode-toggle')).toHaveAttribute('aria-pressed', 'false')
    );
    expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false');
    expect(sidebarBranch().branch).toHaveTextContent(BRANCH);
    expect(sidebarBranch().row.innerHTML).toContain(BRANCH);
  });
});
