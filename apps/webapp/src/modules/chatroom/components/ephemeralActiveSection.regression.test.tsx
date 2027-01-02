import { render, screen } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSelector } from './ChatroomSelector';
import { ChatroomSidebar } from './ChatroomSidebar';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';

import {
  CHILD_ID,
  childRow,
  listingState,
  makeStatus,
  PARENT_ID,
  resetListingState,
  seedOfflineParentAndIdleRoom,
  seedOfflineParentWithOnlineChild,
} from '@/test/ephemeralListingHarness';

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

const COMPLETED_CHILD_ID = 'chr_child_completed';

/** True when `first` comes before `second` in document order. */
function precedes(first: Node, second: Node): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/**
 * An offline parent with a completed online child and a live offline child. The
 * group renders its live child row, but the completed child must not place the
 * parent in Active.
 */
function seedOfflineParentWithCompletedOnlineAndLiveChild() {
  const completedChild = {
    ...childRow(COMPLETED_CHILD_ID, PARENT_ID, 'Completed child'),
    completed: true,
    archived: true,
  };
  const liveChild = childRow(CHILD_ID, PARENT_ID, 'Child room');
  seedOfflineParentAndIdleRoom();
  listingState.ownedChildren = [liveChild, completedChild];
  listingState.childrenByParent.set(PARENT_ID, [liveChild, completedChild]);
  listingState.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'idle', 'none'));
  listingState.statuses.set(
    COMPLETED_CHILD_ID,
    makeStatus(COMPLETED_CHILD_ID, 'working', 'running')
  );
}

beforeEach(() => {
  resetListingState();
});

describe('ephemeral child activity places the group in the Active section', () => {
  it('shows the child group in the Active section of the chatroom listing sidebar', () => {
    seedOfflineParentWithOnlineChild();

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByText('Active');
    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(screen.getByText('Child room')).toBeInTheDocument();
    // The group sits after the Active header and before the recency section.
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByText('Last Day'))).toBe(true);
  });

  it('shows the child group in the Active section of the /app chatroom listing', () => {
    seedOfflineParentWithOnlineChild();

    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByRole('heading', { name: 'Active' });
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(screen.getByText('Child room')).toBeInTheDocument();
    // The group sits after the Active heading and before the recency heading.
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByRole('heading', { name: 'Last Day' }))).toBe(true);
  });
});

describe('ephemeral child state decides the Active section for the whole group', () => {
  it('places the group in Active when only an attention child is online (sidebar)', () => {
    seedOfflineParentWithOnlineChild({ activityStatus: 'stuck', remoteAgentStatus: 'running' });

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByText('Active');
    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(precedes(activeHeader, group)).toBe(true);
  });

  it('places the group in Active when only an attention child is online (/app)', () => {
    seedOfflineParentWithOnlineChild({ activityStatus: 'stuck', remoteAgentStatus: 'running' });

    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByRole('heading', { name: 'Active' });
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(precedes(activeHeader, group)).toBe(true);
  });

  it('keeps a completed online child out of Active in the sidebar', () => {
    seedOfflineParentWithOnlineChild({ completed: true });

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    expect(screen.getByText('Parent room')).toBeInTheDocument();
    expect(screen.queryByText('Active')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Ephemeral chatrooms' })).toBeNull();
    expect(screen.getByText('Last Day')).toBeInTheDocument();
  });

  it('keeps a completed online child out of Active in the /app listing', () => {
    seedOfflineParentWithOnlineChild({ completed: true });

    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    expect(screen.getByText('Parent room')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active' })).toBeNull();
    expect(screen.queryByTestId('listing-ephemeral-children')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Last Day' })).toBeInTheDocument();
  });
});

/**
 * Control: the same assertions pass on the current code when the parent itself
 * is online. This proves the assertions are satisfiable and the test harness
 * reaches the Active section on both surfaces.
 */
describe('control: an online parent already places the group in the Active section', () => {
  beforeEach(() => {
    seedOfflineParentWithOnlineChild();
    listingState.statuses.set(PARENT_ID, makeStatus(PARENT_ID, 'working', 'running'));
  });

  it('sidebar', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByText('Active');
    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByText('Last Day'))).toBe(true);
  });

  it('/app listing', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const activeHeader = screen.getByRole('heading', { name: 'Active' });
    const group = screen.getByTestId('listing-ephemeral-children');
    expect(precedes(activeHeader, group)).toBe(true);
    expect(precedes(group, screen.getByRole('heading', { name: 'Last Day' }))).toBe(true);
  });
});

describe('a completed online child does not place the parent in Active', () => {
  beforeEach(() => {
    seedOfflineParentWithCompletedOnlineAndLiveChild();
  });

  it('keeps the group in the recency section of the sidebar', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    const group = screen.getByRole('group', { name: 'Ephemeral chatrooms' });
    expect(screen.getByText('Child room')).toBeInTheDocument();
    expect(screen.queryByText('Active')).toBeNull();
    expect(precedes(screen.getByText('Last Day'), group)).toBe(true);
  });

  it('keeps the group in the recency section of the /app listing', () => {
    render(
      <ChatroomListingProvider>
        <ChatroomSelector onSelect={vi.fn()} />
      </ChatroomListingProvider>
    );

    const group = screen.getByTestId('listing-ephemeral-children');
    expect(screen.getByText('Child room')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active' })).toBeNull();
    expect(precedes(screen.getByRole('heading', { name: 'Last Day' }), group)).toBe(true);
  });
});
