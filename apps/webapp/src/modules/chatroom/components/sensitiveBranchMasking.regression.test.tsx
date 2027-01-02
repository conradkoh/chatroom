import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSelector } from './ChatroomSelector';
import { ChatroomSidebar } from './ChatroomSidebar';
import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';
import { ChatroomListingProvider, useChatroomListing } from '../context/ChatroomListingContext';
import { PrivacyModeProvider, usePrivacyModeActive } from '../context/PrivacyModeContext';
import { buildHandoffNotificationContent } from '../hooks/handoffNotificationContent';

import {
  CHILD_ID,
  childRow,
  listingState,
  makeStatus,
  PARENT_ID,
  resetListingState,
  seedOfflineParentAndIdleRoom,
} from '@/test/ephemeralListingHarness';
import { PrivacyModeToggleProbe } from '@/test/privacyModeHarness';

// ── Convex boundary ──────────────────────────────────────────────────────────
// The tests replace only the Convex client, the external dependency. The shared
// harness runs every listing component, hook and context as it does in the app.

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

// The listing no longer gates ephemeral children on the viewport.
vi.mock(
  '@/hooks/useIsDesktop',
  async () => (await import('@/test/ephemeralListingHarness')).useIsDesktopMock
);

vi.mock(
  '../features/new-chatroom/NewChatroomWizard',
  async () => (await import('@/test/ephemeralListingHarness')).newChatroomWizardMock
);

// ── Fixtures ─────────────────────────────────────────────────────────────────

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

/** Seed the parent main room with the branch, like the live listing read does. */
function seedMainWithBranch() {
  seedOfflineParentAndIdleRoom();
  listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
    room._id === PARENT_ID ? { ...room, branch: BRANCH } : room
  );
}

function HandoffTargetProbe() {
  const privacyModeActive = usePrivacyModeActive();
  const { handoffNotificationTargets } = useChatroomListing();
  const target = handoffNotificationTargets?.find((entry) => entry._id === CHILD_ID);
  return (
    <div data-testid="handoff-target">
      {target ? buildHandoffNotificationContent(target, privacyModeActive).title : 'no target'}
    </div>
  );
}

function childRowElement() {
  return screen.getByTestId('ephemeral-child-row');
}

/** The nested row identity button: its accessible name is the displayed name. */
function childIdentityButton() {
  return within(childRowElement()).getByRole('button', { name: /^Parent room · / });
}

beforeEach(() => {
  localStorage.clear();
  resetListingState();
});

describe('sensitive branch masking across listing surfaces', () => {
  it('masks the sidebar nested row and handoff target after Mark as Sensitive, then restores the branch', async () => {
    seedParentWithBranchChild();
    render(
      <PrivacyModeProvider>
        <ChatroomListingProvider>
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
          <HandoffTargetProbe />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
      BRANCH
    );
    expect(screen.getByTestId('handoff-target')).toHaveTextContent(BRANCH);

    fireEvent.contextMenu(childIdentityButton());
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() =>
      expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
        MASKED_BRANCH
      )
    );
    expect(childRowElement()).toHaveTextContent(`Parent room · ${MASKED_BRANCH}`);
    expect(childRowElement().innerHTML).not.toContain(BRANCH);
    expect(screen.getByTestId('handoff-target')).toHaveTextContent(MASKED_BRANCH);
    expect(screen.getByTestId('handoff-target').textContent).not.toContain(BRANCH);

    fireEvent.contextMenu(childIdentityButton());
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Clear Sensitive Mark' }));

    await waitFor(() =>
      expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
        BRANCH
      )
    );
    expect(screen.getByTestId('handoff-target')).toHaveTextContent(BRANCH);
  });

  it('masks an inherited sensitive child row and handoff title only while privacy mode is on', () => {
    seedParentWithBranchChild();
    listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
      room._id === PARENT_ID ? { ...room, sensitive: true } : room
    );
    const sensitiveChild = {
      ...listingState.ownedChildren[0]!,
      sensitive: false,
      effectiveSensitive: true,
    };
    listingState.ownedChildren = [sensitiveChild];
    listingState.childrenByParent.set(PARENT_ID, [sensitiveChild]);

    render(
      <PrivacyModeProvider>
        <ChatroomListingProvider>
          <PrivacyModeToggleProbe />
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
          <HandoffTargetProbe />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    const branch = () => within(childRowElement()).getByTestId('ephemeral-child-branch');
    const title = () => screen.getByTestId('handoff-target');

    expect(branch()).toHaveTextContent(MASKED_BRANCH);
    expect(title()).toHaveTextContent(MASKED_BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(branch()).toHaveTextContent(BRANCH);
    expect(title()).toHaveTextContent(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(branch()).toHaveTextContent(MASKED_BRANCH);
    expect(title()).toHaveTextContent(MASKED_BRANCH);
  });

  it('masks the /app listing child row after Mark as Sensitive, then restores the branch', async () => {
    seedParentWithBranchChild();
    render(
      <PrivacyModeProvider>
        <ChatroomListingProvider>
          <ChatroomSelector onSelect={vi.fn()} />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
      BRANCH
    );

    fireEvent.click(within(childRowElement()).getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() =>
      expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
        MASKED_BRANCH
      )
    );
    expect(childRowElement().innerHTML).not.toContain(BRANCH);

    fireEvent.click(within(childRowElement()).getByRole('button', { name: 'Chatroom actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Clear Sensitive Mark' }));

    await waitFor(() =>
      expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
        BRANCH
      )
    );
  });

  it('masks child rows from the parent mark while the child menu still reads Mark as Sensitive', async () => {
    seedParentWithBranchChild();
    render(
      <PrivacyModeProvider>
        <ChatroomListingProvider>
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    const parentRow = screen.getByText('Parent room').closest('[role="button"]') as HTMLElement;
    fireEvent.contextMenu(parentRow, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() =>
      expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
        MASKED_BRANCH
      )
    );

    fireEvent.contextMenu(childIdentityButton());
    expect(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Clear Sensitive Mark' })).toBeNull();
  });

  it('shows the main room branch on the sidebar and /app card, masks it after Mark as Sensitive, then restores it', async () => {
    seedMainWithBranch();
    render(
      <PrivacyModeProvider>
        <PrivacyModeToggleProbe />
        <ChatroomListingProvider>
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
          <ChatroomSelector onSelect={vi.fn()} />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    const cardSurface = () =>
      screen
        .getByTestId('chatroom-card-branch')
        .closest('[data-testid="chatroom-card-surface"]') as HTMLElement;
    expect(screen.getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(BRANCH);
    expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(BRANCH);

    let sidebarRow = screen
      .getByTestId('chatroom-sidebar-item-branch')
      .closest('[role="button"]') as HTMLElement;
    fireEvent.contextMenu(sidebarRow, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() => {
      expect(screen.getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(MASKED_BRANCH);
      expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(MASKED_BRANCH);
    });
    expect(cardSurface().innerHTML).not.toContain(BRANCH);
    expect(
      (screen.getByTestId('chatroom-sidebar-item-branch').closest('[role="button"]') as HTMLElement)
        .innerHTML
    ).not.toContain(BRANCH);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    await waitFor(() => {
      expect(screen.getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(BRANCH);
      expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(BRANCH);
    });

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    await waitFor(() => {
      expect(screen.getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(MASKED_BRANCH);
      expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(MASKED_BRANCH);
    });

    sidebarRow = screen
      .getByTestId('chatroom-sidebar-item-branch')
      .closest('[role="button"]') as HTMLElement;
    fireEvent.contextMenu(sidebarRow, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Clear Sensitive Mark' }));

    await waitFor(() => {
      expect(screen.getByTestId('chatroom-sidebar-item-branch')).toHaveTextContent(BRANCH);
      expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(BRANCH);
    });
  });

  it('matches a main room by branch in /app search and stops matching it while the room is sensitive', async () => {
    seedMainWithBranch();
    render(
      <PrivacyModeProvider>
        <PrivacyModeToggleProbe />
        <ChatroomListingProvider>
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
          <ChatroomSelector onSelect={vi.fn()} />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );
    const search = screen.getByPlaceholderText('Search chatrooms...');

    fireEvent.change(search, { target: { value: 'invoices' } });
    expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(BRANCH);

    const sidebarRow = screen
      .getByTestId('chatroom-sidebar-item-branch')
      .closest('[role="button"]') as HTMLElement;
    fireEvent.contextMenu(sidebarRow, { button: 2 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() => expect(screen.queryByTestId('chatroom-card-surface')).toBeNull());

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    await waitFor(() =>
      expect(screen.getByTestId('chatroom-card-branch')).toHaveTextContent(BRANCH)
    );

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    await waitFor(() => expect(screen.queryByTestId('chatroom-card-surface')).toBeNull());

    fireEvent.change(search, { target: { value: 'parent' } });
    expect(screen.getAllByTestId('chatroom-card-surface').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Parent room').length).toBeGreaterThan(0);
  });

  it('keeps the old mask state and shows the inline alert when setSensitive rejects', async () => {
    seedParentWithBranchChild();
    listingState.failSensitive = true;
    render(
      <PrivacyModeProvider>
        <ChatroomListingProvider>
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    fireEvent.contextMenu(childIdentityButton());
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark as Sensitive' }));

    await waitFor(() => {
      const feedback = screen.getByTestId('ephemeral-child-feedback');
      expect(feedback).toHaveAttribute('role', 'alert');
      expect(feedback).toHaveTextContent('Could not update the sensitive mark. Try again.');
    });
    expect(within(childRowElement()).getByTestId('ephemeral-child-branch')).toHaveTextContent(
      BRANCH
    );
    expect(childRowElement().innerHTML).not.toContain(MASKED_BRANCH);
  });

  it('masks the branch part of a composed child name and restores it when privacy mode is off', () => {
    seedOfflineParentAndIdleRoom();
    const child = {
      ...childRow(CHILD_ID, PARENT_ID, 'Child room', {
        branch: 'main',
        rememberedBranch: BRANCH,
        defaultBranch: 'main',
        sensitive: false,
        effectiveSensitive: true,
      }),
    };
    listingState.ownedChildren = [child];
    listingState.childrenByParent.set(PARENT_ID, [child]);
    render(
      <PrivacyModeProvider>
        <PrivacyModeToggleProbe />
        <ChatroomListingProvider>
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
          <HandoffTargetProbe />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );

    expect(childRowElement()).toHaveTextContent(`Parent room · ${MASKED_BRANCH}`);
    expect(childRowElement().innerHTML).not.toContain(BRANCH);
    expect(screen.getByTestId('handoff-target')).toHaveTextContent(
      `Parent room · ${MASKED_BRANCH}`
    );

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(childRowElement()).toHaveTextContent(`Parent room · ${BRANCH}`);
    expect(screen.getByTestId('handoff-target')).toHaveTextContent(`Parent room · ${BRANCH}`);
  });

  it('masks both branch names of a resting label and restores both when privacy mode is off', () => {
    seedOfflineParentAndIdleRoom();
    listingState.mainChatrooms = listingState.mainChatrooms.map((room) =>
      room._id === PARENT_ID
        ? {
            ...room,
            branch: 'main',
            rememberedBranch: 'feat/invoices',
            defaultBranch: 'main',
            sensitive: true,
          }
        : room
    );
    render(
      <PrivacyModeProvider>
        <ChatroomListingProvider>
          <PrivacyModeToggleProbe />
          <ChatroomSidebar activeChatroomId={PARENT_ID} />
        </ChatroomListingProvider>
      </PrivacyModeProvider>
    );
    const row = screen.getByText('Parent room').closest('[role="button"]') as HTMLElement;
    const label = () => within(row).getByTestId('chatroom-sidebar-item-branch');

    expect(label()).toHaveTextContent(MASKED_BRANCH);
    expect(row.innerHTML).not.toContain('feat/invoices');
    expect(label()).not.toHaveTextContent('main');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(label()).toHaveTextContent('main (previously: feat/invoices)');
    expect(row.innerHTML).toContain('main (previously: feat/invoices)');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(label()).toHaveTextContent(MASKED_BRANCH);
  });
});
