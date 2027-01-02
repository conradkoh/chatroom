import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSidebar } from './ChatroomSidebar';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';

import {
  PARENT_ID,
  resetListingState,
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

function parentRowTrigger(): HTMLElement {
  return screen.getByRole('button', { name: /Parent room/ });
}

beforeEach(() => {
  resetListingState();
});

describe('ephemeral child completion restores focus to the parent sidebar row', () => {
  it('keeps focus on the parent row when the completion moves it to a recency section', async () => {
    seedOfflineParentWithOnlineChild();

    render(
      <ChatroomListingProvider>
        <ChatroomSidebar activeChatroomId={PARENT_ID} />
      </ChatroomListingProvider>
    );

    // The parent starts in the Active section because its ready child is online.
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Last Day')).toBeInTheDocument();
    expect(parentRowTrigger()).toBeInTheDocument();

    const childRow = screen.getByTestId('ephemeral-child-row');
    fireEvent.contextMenu(within(childRow).getByText('Child room'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as Complete' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => {
      expect(screen.queryByText('Active')).toBeNull();
    });
    expect(screen.queryByTestId('ephemeral-child-row')).toBeNull();
    await waitFor(() => {
      expect(parentRowTrigger()).toHaveFocus();
    });
  });
});
