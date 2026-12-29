/**
 * Regression test for the reported bug:
 * the top-right privacy-mode toggle does not change the branch label in the sidebar.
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

function seedParentWithBranchChild() {
  seedOfflineParentAndIdleRoom();
  const child = {
    ...childRow(CHILD_ID, PARENT_ID, 'Child room'),
    branch: BRANCH,
  };
  listingState.ownedChildren = [child];
  listingState.childrenByParent.set(PARENT_ID, [child]);
  listingState.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'working', 'running'));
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
  it('masks the sidebar branch while privacy mode is on, then restores it on a second click', async () => {
    seedParentWithBranchChild();
    render(<ChatroomView chatroomId={PARENT_ID} />);

    // Privacy mode starts on when nothing is stored.
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(MASKED_BRANCH));
    expect(sidebarBranch().row.innerHTML).not.toContain(BRANCH);
    expect(sidebarBranch().row.querySelector('svg.lucide-git-branch')).not.toBeNull();

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(MASKED_BRANCH));
    expect(sidebarBranch().row.innerHTML).not.toContain(BRANCH);
  });

  it('keeps the stored preference when the open chatroom changes', async () => {
    seedParentWithBranchChild();
    const { rerender } = render(<ChatroomView chatroomId={PARENT_ID} />);
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(MASKED_BRANCH));

    fireEvent.click(screen.getByTestId('privacy-mode-toggle'));
    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));
    expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false');

    rerender(<ChatroomView chatroomId="chr_other" />);

    await waitFor(() => expect(sidebarBranch().branch).toHaveTextContent(BRANCH));
    expect(sidebarBranch().row.innerHTML).toContain(BRANCH);
  });
});
