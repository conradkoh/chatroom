import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomActionsMenu, type ChatroomActionsMenuProps } from './ChatroomActionsMenu';
import type { MarkAsCurrentOutcome } from './useMarkAsCurrent';

const mocks = vi.hoisted(() => ({
  eligibilityByChatroom: new Map<string, EphemeralEligibility | undefined>(),
  queryCalls: [] as { name?: string; args: unknown }[],
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (queryRef: { name?: string }, args: unknown) => {
    mocks.queryCalls.push({ name: queryRef?.name, args });
    if (args === 'skip' || typeof args !== 'object' || args === null) return undefined;
    return mocks.eligibilityByChatroom.get((args as { parentChatroomId: string }).parentChatroomId);
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getEphemeralEligibility: { name: 'chatrooms:getEphemeralEligibility' },
    },
  },
}));

const CHATROOM_ID = 'chr_listing_parent';

const ELIGIBLE: EphemeralEligibility = {
  eligible: true,
  parentChatroomId: CHATROOM_ID as EphemeralEligibility['parentChatroomId'],
  targetHostId: 'host-1',
  sourceMachineId: 'machine-1',
  sourceWorkingDir: '/repo',
};

function ineligible(
  reason: 'not-main' | 'workspace-missing' | 'host-offline' | 'host-unbound'
): EphemeralEligibility {
  return {
    eligible: false,
    reason,
    parentChatroomId: CHATROOM_ID as EphemeralEligibility['parentChatroomId'],
  };
}

const REASON_COPY: Record<'workspace-missing' | 'host-offline' | 'host-unbound', string> = {
  'workspace-missing': 'This chatroom has no workspace to copy.',
  'host-offline': 'The workspace host is offline.',
  'host-unbound': 'The workspace host does not report its machine id.',
};

/** Strips the Base UI generated id so the snapshot stays stable. */
function withoutGeneratedId(element: HTMLElement): HTMLElement {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.removeAttribute('id');
  return clone;
}

function renderMenu(overrides: Partial<ChatroomActionsMenuProps> = {}) {
  const onComplete = vi.fn();
  const onNewEphemeralChatroom = vi.fn();
  const onMarkAsCurrent = vi.fn(async (): Promise<MarkAsCurrentOutcome> => 'failed');
  const focusListingFallback = vi.fn();
  const onAncestorClick = vi.fn();
  const tree = (extra: Partial<ChatroomActionsMenuProps> = {}) => (
    <div onClick={onAncestorClick}>
      <ChatroomActionsMenu
        chatroomId={CHATROOM_ID}
        canComplete
        canMarkAsCurrent={false}
        markAsCurrentPending={false}
        allowNewEphemeral
        triggerHoverClassName="hover:bg-chatroom-bg-hover"
        onComplete={onComplete}
        onMarkAsCurrent={onMarkAsCurrent}
        focusListingFallback={focusListingFallback}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        {...overrides}
        {...extra}
      />
    </div>
  );
  const { rerender } = render(tree());
  return {
    onComplete,
    onNewEphemeralChatroom,
    onMarkAsCurrent,
    focusListingFallback,
    onAncestorClick,
    rerenderMenu: (extra: Partial<ChatroomActionsMenuProps> = {}) => rerender(tree(extra)),
  };
}

async function openMenu() {
  const user = userEvent.setup();
  const trigger = screen.getByRole('button', { name: 'Chatroom actions' });
  await user.click(trigger);
  await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
  return { user, trigger };
}

beforeEach(() => {
  mocks.eligibilityByChatroom.clear();
  mocks.queryCalls.length = 0;
});

describe('ChatroomActionsMenu', () => {
  it('matches the target markup for the item and its reason line', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ineligible('host-offline'));
    renderMenu();
    await openMenu();

    const item = withoutGeneratedId(screen.getByTestId('listing-new-ephemeral-chatroom'));
    expect(item).toMatchInlineSnapshot(`
      <div
        aria-disabled="true"
        class="relative px-2.5 py-1.5 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 rounded-none text-chatroom-text-primary focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-highlighted:bg-chatroom-bg-hover data-highlighted:text-chatroom-text-primary flex items-start gap-2 cursor-pointer"
        data-disabled=""
        data-slot="dropdown-menu-item"
        data-testid="listing-new-ephemeral-chatroom"
        role="menuitem"
        tabindex="-1"
      >
        <svg
          aria-hidden="true"
          class="lucide lucide-plus mt-0.5 shrink-0"
          fill="none"
          height="14"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          viewBox="0 0 24 24"
          width="14"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M5 12h14"
          />
          <path
            d="M12 5v14"
          />
        </svg>
        <span
          class="flex min-w-0 flex-col"
        >
          <span
            class="whitespace-nowrap"
          >
            New Ephemeral Chatroom
          </span>
          <span
            class="max-w-[208px] whitespace-normal text-[10px] leading-3 text-chatroom-text-muted"
            data-testid="listing-new-ephemeral-chatroom-reason"
          >
            The workspace host is offline.
          </span>
        </span>
      </div>
    `);
  });

  it('keeps the 28x28 Chatroom actions trigger', () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu();

    const trigger = screen.getByRole('button', { name: 'Chatroom actions' });
    expect(trigger.className).toContain('w-7 h-7');
    expect(trigger.className).toContain('hover:bg-chatroom-bg-hover');
  });

  it('shows New Ephemeral Chatroom above the separator and Mark as Complete when eligible', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu();
    await openMenu();

    const menu = screen.getByRole('menu');
    expect(menu.className).toContain('min-w-[180px]');
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(2);
    const newItem = screen.getByTestId('listing-new-ephemeral-chatroom');
    expect(items[0]).toBe(newItem);
    expect(items[1]).toHaveTextContent('Mark as Complete');
    expect(newItem).not.toHaveAttribute('aria-disabled', 'true');
    expect(within(newItem).getByText('New Ephemeral Chatroom')).toHaveClass('whitespace-nowrap');
    expect(newItem.querySelector('svg.lucide-plus')).toBeInTheDocument();
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom-reason')).toBeNull();

    const children = Array.from(menu.children);
    expect(
      children.findIndex((child) => child.getAttribute('data-slot') === 'dropdown-menu-separator')
    ).toBe(1);
  });

  it('shows a neutral Mark as Complete item with a red CheckCircle icon and the mr-2 spacing', async () => {
    renderMenu();
    await openMenu();

    const item = screen.getByRole('menuitem', { name: 'Mark as Complete' });
    expect(item).not.toHaveClass('text-chatroom-status-error');
    const icon = item.querySelector('svg');
    expect(icon).toHaveClass('lucide-circle-check-big');
    expect(icon).toHaveClass('text-chatroom-status-error');
    expect(icon).toHaveClass('mr-2');
  });

  it('hides the item and the separator while eligibility loads', async () => {
    renderMenu();
    await openMenu();

    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Complete',
    ]);
  });

  it('hides the item and the separator for not-main', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ineligible('not-main'));
    renderMenu();
    await openMenu();

    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Complete',
    ]);
  });

  for (const reason of ['workspace-missing', 'host-offline', 'host-unbound'] as const) {
    it(`shows the item disabled with the ${reason} reason and ignores the click`, async () => {
      mocks.eligibilityByChatroom.set(CHATROOM_ID, ineligible(reason));
      const { onNewEphemeralChatroom } = renderMenu();
      const { user } = await openMenu();

      const item = screen.getByTestId('listing-new-ephemeral-chatroom');
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('listing-new-ephemeral-chatroom-reason')).toHaveTextContent(
        REASON_COPY[reason]
      );
      await user.click(item);

      expect(onNewEphemeralChatroom).not.toHaveBeenCalled();
    });
  }

  it('skips the eligibility read and renders no trigger when the chatroom cannot complete or create', () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu({ allowNewEphemeral: false, canComplete: false });

    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).toBeNull();
    expect(mocks.queryCalls.length).toBeGreaterThan(0);
    expect(mocks.queryCalls.every((call) => call.args === 'skip')).toBe(true);
  });

  it('skips the eligibility read and shows only Mark as Complete when allowNewEphemeral is false', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu({ allowNewEphemeral: false });
    await openMenu();

    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(mocks.queryCalls.every((call) => call.args === 'skip')).toBe(true);
  });

  it('keeps the trigger when canComplete is false and the item is visible, with no Mark as Complete', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu({ canComplete: false });
    await openMenu();

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'New Ephemeral Chatroom',
    ]);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.queryByText('Mark as Complete')).toBeNull();
  });

  it('opens the dialog from the item without selecting the row and passes the trigger', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    const { onNewEphemeralChatroom, onAncestorClick, onComplete } = renderMenu();
    const { user, trigger } = await openMenu();

    await user.click(screen.getByTestId('listing-new-ephemeral-chatroom'));

    expect(onNewEphemeralChatroom).toHaveBeenCalledTimes(1);
    expect(onNewEphemeralChatroom).toHaveBeenCalledWith(CHATROOM_ID, trigger);
    expect(onAncestorClick).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('matches the target markup for the Mark as Current item', async () => {
    renderMenu({ canComplete: false, canMarkAsCurrent: true, allowNewEphemeral: false });
    await openMenu();

    const item = withoutGeneratedId(screen.getByTestId('listing-mark-as-current'));
    expect(item).toMatchInlineSnapshot(`
      <div
        class="relative flex items-center gap-1.5 px-2.5 py-1.5 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 rounded-none text-chatroom-text-primary focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-highlighted:bg-chatroom-bg-hover data-highlighted:text-chatroom-text-primary cursor-pointer"
        data-slot="dropdown-menu-item"
        data-testid="listing-mark-as-current"
        role="menuitem"
        tabindex="-1"
      >
        <svg
          aria-hidden="true"
          class="lucide lucide-rotate-ccw mr-2"
          fill="none"
          height="14"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          viewBox="0 0 24 24"
          width="14"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"
          />
          <path
            d="M3 3v5h5"
          />
        </svg>
        Mark as Current
      </div>
    `);
  });

  it('shows only Mark as Current for a completed chatroom', async () => {
    renderMenu({ canComplete: false, canMarkAsCurrent: true, allowNewEphemeral: false });

    const trigger = screen.getByRole('button', { name: 'Chatroom actions' });
    expect(trigger.className).toContain('w-7 h-7');
    await openMenu();

    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Mark as Current');
    expect(screen.getByTestId('listing-mark-as-current')).toBe(items[0]);
    expect(items[0]!.querySelector('svg.lucide-rotate-ccw')).toBeInTheDocument();
    expect(screen.queryByText('Mark as Complete')).toBeNull();
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('shows no Mark as Current item in the current menu', async () => {
    renderMenu();
    await openMenu();

    expect(screen.queryByText('Mark as Current')).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Mark as Complete',
    ]);
  });

  it('disables Mark as Current while pending, holds the menu open, and ignores a second activation', async () => {
    let resolveWrite!: (outcome: MarkAsCurrentOutcome) => void;
    const write = new Promise<MarkAsCurrentOutcome>((resolve) => {
      resolveWrite = resolve;
    });
    const onMarkAsCurrent = vi.fn(() => write);
    const { rerenderMenu, onAncestorClick } = renderMenu({
      canComplete: false,
      canMarkAsCurrent: true,
      allowNewEphemeral: false,
      onMarkAsCurrent,
    });
    const { trigger } = await openMenu();

    fireEvent.click(screen.getByTestId('listing-mark-as-current'));
    expect(onMarkAsCurrent).toHaveBeenCalledTimes(1);

    rerenderMenu({ markAsCurrentPending: true });
    const pendingItem = screen.getByTestId('listing-mark-as-current');
    expect(pendingItem).toHaveAttribute('aria-disabled', 'true');
    expect(pendingItem).toHaveClass('opacity-50');
    expect(pendingItem).toHaveTextContent('Mark as Current');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(pendingItem);
    expect(onMarkAsCurrent).toHaveBeenCalledTimes(1);
    expect(onAncestorClick).not.toHaveBeenCalled();

    resolveWrite('failed');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
    expect(screen.queryByTestId('listing-mark-as-current')).toBeNull();
  });

  it('closes on Escape during the pending write and writes only once', async () => {
    let resolveWrite!: (outcome: MarkAsCurrentOutcome) => void;
    const write = new Promise<MarkAsCurrentOutcome>((resolve) => {
      resolveWrite = resolve;
    });
    const onMarkAsCurrent = vi.fn(() => write);
    const { rerenderMenu } = renderMenu({
      canComplete: false,
      canMarkAsCurrent: true,
      allowNewEphemeral: false,
      onMarkAsCurrent,
    });
    const { user, trigger } = await openMenu();

    fireEvent.click(screen.getByTestId('listing-mark-as-current'));
    expect(onMarkAsCurrent).toHaveBeenCalledTimes(1);
    rerenderMenu({ markAsCurrentPending: true });

    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
    expect(onMarkAsCurrent).toHaveBeenCalledTimes(1);

    resolveWrite('failed');
    await waitFor(() => expect(screen.queryByTestId('listing-mark-as-current')).toBeNull());
    expect(onMarkAsCurrent).toHaveBeenCalledTimes(1);
  });

  it('closes on failure and returns focus to the trigger', async () => {
    const onMarkAsCurrent = vi.fn(async (): Promise<MarkAsCurrentOutcome> => 'failed');
    const { onAncestorClick } = renderMenu({
      canComplete: false,
      canMarkAsCurrent: true,
      allowNewEphemeral: false,
      onMarkAsCurrent,
    });
    const { user, trigger } = await openMenu();

    await user.click(screen.getByTestId('listing-mark-as-current'));

    expect(onMarkAsCurrent).toHaveBeenCalledTimes(1);
    expect(onAncestorClick).not.toHaveBeenCalled();
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('moves focus through the fallback after success', async () => {
    const onMarkAsCurrent = vi.fn(async (): Promise<MarkAsCurrentOutcome> => 'restored');
    const focusListingFallback = vi.fn();
    renderMenu({
      canComplete: false,
      canMarkAsCurrent: true,
      allowNewEphemeral: false,
      onMarkAsCurrent,
      focusListingFallback,
    });
    const { user } = await openMenu();

    await user.click(screen.getByTestId('listing-mark-as-current'));

    await waitFor(() => expect(focusListingFallback).toHaveBeenCalledTimes(1));
  });

  it('opens from the keyboard, highlights the item, and returns focus to the trigger on Escape', async () => {
    renderMenu({ canComplete: false, canMarkAsCurrent: true, allowNewEphemeral: false });
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Chatroom actions' });
    trigger.focus();

    await user.keyboard('{Enter}');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByTestId('listing-mark-as-current')).toHaveAttribute('data-highlighted');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('keeps Mark as Complete working alongside the new item', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    const { onComplete, onNewEphemeralChatroom } = renderMenu();
    const { user } = await openMenu();

    await user.click(screen.getByText('Mark as Complete'));

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onNewEphemeralChatroom).not.toHaveBeenCalled();
  });
});
