/**
 * Regression test for the reported placement bug: the "New Ephemeral Chatroom"
 * entry belongs in the per-chatroom vertical dots menu of the `/app` listing.
 *
 * The test replaces only external boundaries (Convex, Next router, media query,
 * visual viewport). Every listing component, the menu and the dialog run as in
 * the app.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSelector } from './ChatroomSelector';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';
import { CommandDialogProvider } from '../context/CommandDialogContext';
import { resetContextManagedDialogsForTests } from '../context/contextManagedDialogsController';

import {
  PARENT_ID,
  listingState,
  makeStatus,
  resetListingState,
  seedOfflineParentAndIdleRoom,
} from '@/test/ephemeralListingHarness';

const mocks = vi.hoisted(() => ({
  eligibilityByChatroom: new Map<string, EphemeralEligibility | undefined>(),
  eligibilityArgs: [] as unknown[],
  createCalls: [] as unknown[],
  push: vi.fn(),
  pathname: '/app',
}));

vi.mock('convex/react', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexReact>()),
  ...(await import('@/test/ephemeralListingHarness')).convexReactMock,
}));

vi.mock('convex-helpers/react/sessions', async () => {
  const harness = await import('@/test/ephemeralListingHarness');
  return {
    ...harness.sessionHooksMock,
    useSessionQuery: (queryRef: { name?: string }, args?: unknown) => {
      const harnessArgs =
        typeof args === 'object' && args !== null
          ? (args as { chatroomId?: string; parentChatroomId?: string })
          : {};
      const result = harness.sessionHooksMock.useSessionQuery(queryRef, harnessArgs);
      if (queryRef?.name !== 'chatrooms:getEphemeralEligibility') return result;
      if (args === 'skip') return undefined;
      mocks.eligibilityArgs.push(args);
      const parentChatroomId = (args as { parentChatroomId: string }).parentChatroomId;
      return mocks.eligibilityByChatroom.get(parentChatroomId);
    },
    useSessionMutation: (mutationRef: { name?: string }) => {
      if (mutationRef?.name === 'chatrooms:createEphemeralChatroom') {
        return (args: unknown) => {
          mocks.createCalls.push(args);
          return Promise.resolve({ chatroomId: 'chr_new_child' });
        };
      }
      return harness.sessionHooksMock.useSessionMutation(mutationRef);
    },
  };
});

vi.mock('@workspace/backend/convex/_generated/api', async () => ({
  api: (await import('@/test/ephemeralListingHarness')).apiMock,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, prefetch: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => mocks.pathname,
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock('next/link', async () => ({
  default: (await import('@/test/ephemeralListingHarness')).LinkMock,
}));

vi.mock(
  '@/hooks/useIsDesktop',
  async () => (await import('@/test/ephemeralListingHarness')).useIsDesktopMock
);

vi.mock('@/hooks/useMobileKeyboard', () => ({
  useVisualViewportKeyboardInset: () => 0,
  useVisualViewportOffsetTop: () => 0,
}));

vi.mock(
  '../features/new-chatroom/NewChatroomWizard',
  async () => (await import('@/test/ephemeralListingHarness')).newChatroomWizardMock
);

function eligible(parentChatroomId: string): EphemeralEligibility {
  return {
    eligible: true,
    parentChatroomId: parentChatroomId as EphemeralEligibility['parentChatroomId'],
    targetHostId: 'host-1',
    sourceMachineId: 'machine-1',
    sourceWorkingDir: '/repo',
  };
}

function ineligible(
  parentChatroomId: string,
  reason: 'not-main' | 'workspace-missing' | 'host-offline' | 'host-unbound'
): EphemeralEligibility {
  return {
    eligible: false,
    reason,
    parentChatroomId: parentChatroomId as EphemeralEligibility['parentChatroomId'],
  };
}

const REASON_COPY = {
  'workspace-missing': 'This chatroom has no workspace to copy.',
  'host-offline': 'The workspace host is offline.',
  'host-unbound': 'The workspace host does not report its machine id.',
} as const;

function renderListing() {
  const onSelect = vi.fn();
  render(
    <ChatroomListingProvider>
      <CommandDialogProvider>
        <ChatroomSelector onSelect={onSelect} />
      </CommandDialogProvider>
    </ChatroomListingProvider>
  );
  return { onSelect };
}

function cardFor(chatroomId: string): HTMLElement {
  const cell = document.querySelector<HTMLElement>(
    `[data-testid="chatroom-card-cell"][data-chatroom-id="${chatroomId}"]`
  );
  if (!cell) throw new Error(`Card not found for ${chatroomId}`);
  return cell;
}

function rowFor(chatroomId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-testid="chatroom-table-row"][data-chatroom-id="${chatroomId}"]`
  );
  if (!row) throw new Error(`Row not found for ${chatroomId}`);
  return row;
}

function actionsTrigger(container: HTMLElement): HTMLElement {
  return within(container).getByRole('button', { name: 'Chatroom actions' });
}

async function openMenuFor(trigger: HTMLElement) {
  const user = userEvent.setup();
  await user.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
  return user;
}

async function openCardMenu(chatroomId: string) {
  const trigger = actionsTrigger(cardFor(chatroomId));
  const user = await openMenuFor(trigger);
  return { user, trigger };
}

async function openRowMenu(chatroomId: string) {
  const trigger = actionsTrigger(rowFor(chatroomId));
  const user = await openMenuFor(trigger);
  return { user, trigger };
}

function newEphemeralItem(): HTMLElement {
  return screen.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
}

function getBackdrop(): HTMLElement {
  const backdrop = document.querySelector<HTMLElement>('[role="presentation"]');
  if (!backdrop) throw new Error('Backdrop not found');
  return backdrop;
}

async function closeDialogBy(
  user: ReturnType<typeof userEvent.setup>,
  path: 'Cancel' | 'Escape' | 'Close' | 'backdrop'
) {
  if (path === 'Cancel') {
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  } else if (path === 'Escape') {
    fireEvent.keyDown(window, { key: 'Escape' });
  } else if (path === 'Close') {
    await user.click(screen.getByRole('button', { name: 'Close' }));
  } else {
    await user.click(getBackdrop());
  }
}

beforeEach(() => {
  resetListingState();
  resetContextManagedDialogsForTests();
  mocks.eligibilityByChatroom.clear();
  mocks.eligibilityArgs.length = 0;
  mocks.createCalls.length = 0;
  mocks.push.mockReset();
  mocks.pathname = '/app';
});

describe('New Ephemeral Chatroom entry on the /app listing', () => {
  it("offers New Ephemeral Chatroom in a listing card's vertical dots menu", async () => {
    seedOfflineParentAndIdleRoom();
    mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
    renderListing();

    await openCardMenu(PARENT_ID);

    const item = await screen.findByRole('menuitem', { name: /New Ephemeral Chatroom/i });
    expect(item).toBeInTheDocument();
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    expect(mocks.eligibilityArgs).toContainEqual({ parentChatroomId: PARENT_ID });
  });

  it('opens the dialog for that card without selecting the chatroom or navigating', async () => {
    seedOfflineParentAndIdleRoom();
    mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
    const { onSelect } = renderListing();

    const { user } = await openCardMenu(PARENT_ID);
    await user.click(await screen.findByRole('menuitem', { name: /New Ephemeral Chatroom/i }));

    expect(await screen.findByRole('textbox', { name: 'First message' })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.pathname).toBe('/app');
    expect(mocks.eligibilityArgs).toContainEqual({ parentChatroomId: PARENT_ID });
  });

  it('creates the child from the listing dialog and opens it at its own route', async () => {
    seedOfflineParentAndIdleRoom();
    mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
    const { onSelect } = renderListing();

    const { user } = await openCardMenu(PARENT_ID);
    await user.click(newEphemeralItem());
    await user.type(await screen.findByRole('textbox', { name: 'First message' }), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Create Chatroom' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=chr_new_child'));
    expect(mocks.createCalls).toEqual([
      expect.objectContaining({ parentChatroomId: PARENT_ID, firstMessage: 'Hello' }),
    ]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers New Ephemeral Chatroom in a listing table row menu', async () => {
    seedOfflineParentAndIdleRoom();
    mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
    renderListing();

    const user = userEvent.setup();
    await user.click(screen.getByTitle('Table view'));
    await openRowMenu(PARENT_ID);

    const item = screen.getByRole('menuitem', { name: /New Ephemeral Chatroom/i });
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    expect(rowFor(PARENT_ID)).toHaveAttribute('data-chatroom-id', PARENT_ID);
  });

  it('hides the item while eligibility loads', async () => {
    seedOfflineParentAndIdleRoom();
    renderListing();

    await openCardMenu(PARENT_ID);

    expect(await screen.findByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: /New Ephemeral Chatroom/i })
    ).not.toBeInTheDocument();
  });

  it('hides the item for not-main', async () => {
    seedOfflineParentAndIdleRoom();
    mocks.eligibilityByChatroom.set(PARENT_ID, ineligible(PARENT_ID, 'not-main'));
    renderListing();

    await openCardMenu(PARENT_ID);

    expect(await screen.findByRole('menuitem', { name: 'Mark as Complete' })).toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: /New Ephemeral Chatroom/i })
    ).not.toBeInTheDocument();
  });

  for (const reason of ['workspace-missing', 'host-offline', 'host-unbound'] as const) {
    it(`shows the item disabled with the ${reason} reason and opens no dialog`, async () => {
      seedOfflineParentAndIdleRoom();
      mocks.eligibilityByChatroom.set(PARENT_ID, ineligible(PARENT_ID, reason));
      const { onSelect } = renderListing();

      const { user } = await openCardMenu(PARENT_ID);
      const item = newEphemeralItem();
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent(REASON_COPY[reason]);

      await user.click(item);

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
      expect(mocks.push).not.toHaveBeenCalled();
    });
  }

  for (const path of ['Cancel', 'Escape', 'Close', 'backdrop'] as const) {
    it(`closes the dialog by ${path} with no create and restores focus to the card trigger`, async () => {
      seedOfflineParentAndIdleRoom();
      mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
      const { onSelect } = renderListing();

      const { user, trigger } = await openCardMenu(PARENT_ID);
      await user.click(newEphemeralItem());
      await screen.findByRole('textbox', { name: 'First message' });

      await closeDialogBy(user, path);

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mocks.createCalls).toHaveLength(0);
      expect(mocks.push).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      await waitFor(() => expect(trigger).toHaveFocus());
    });
  }

  it('restores focus to the table row trigger after the dialog closes', async () => {
    seedOfflineParentAndIdleRoom();
    mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
    renderListing();

    const user = userEvent.setup();
    await user.click(screen.getByTitle('Table view'));
    const trigger = actionsTrigger(rowFor(PARENT_ID));
    const menuUser = await openMenuFor(trigger);
    await menuUser.click(newEphemeralItem());
    await screen.findByRole('textbox', { name: 'First message' });

    await closeDialogBy(menuUser, 'Escape');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.createCalls).toHaveLength(0);
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('renders the Chatroom actions trigger for a completed chatroom in card and table view', async () => {
    seedOfflineParentAndIdleRoom();
    listingState.statuses.set(PARENT_ID, makeStatus(PARENT_ID, 'completed', 'none'));
    mocks.eligibilityByChatroom.set(PARENT_ID, eligible(PARENT_ID));
    renderListing();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Complete' }));

    expect(
      within(cardFor(PARENT_ID)).getByRole('button', { name: 'Chatroom actions' })
    ).toBeInTheDocument();

    await user.click(screen.getByTitle('Table view'));

    expect(
      within(rowFor(PARENT_ID)).getByRole('button', { name: 'Chatroom actions' })
    ).toBeInTheDocument();
  });
});
