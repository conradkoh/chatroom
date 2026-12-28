import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomActionsMenu, type ChatroomActionsMenuProps } from './ChatroomActionsMenu';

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

/** Strips generated Base UI ids and transition attributes so the snapshot stays stable. */
function stableMenuSnapshot(element: HTMLElement): HTMLElement {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.removeAttribute('data-starting-style');
  clone.removeAttribute('style');
  for (const node of [
    clone,
    ...Array.from(clone.querySelectorAll('[id], [aria-labelledby], [data-rootownerid]')),
  ]) {
    node.removeAttribute('id');
    node.removeAttribute('aria-labelledby');
    node.removeAttribute('data-rootownerid');
  }
  return clone;
}

function renderMenu(overrides: Partial<ChatroomActionsMenuProps> = {}) {
  const onArchive = vi.fn();
  const onNewEphemeralChatroom = vi.fn();
  const onAncestorClick = vi.fn();
  render(
    <div onClick={onAncestorClick}>
      <ChatroomActionsMenu
        chatroomId={CHATROOM_ID}
        canArchive
        allowNewEphemeral
        triggerHoverClassName="hover:bg-chatroom-bg-hover"
        onArchive={onArchive}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        {...overrides}
      />
    </div>
  );
  return { onArchive, onNewEphemeralChatroom, onAncestorClick };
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

    expect(stableMenuSnapshot(screen.getByRole('menu'))).toMatchInlineSnapshot(`
      <div
        aria-orientation="vertical"
        class="data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 max-h-(--available-height) origin-(--transform-origin) overflow-x-hidden overflow-y-auto p-0 z-50 pointer-events-auto outline-none bg-chatroom-bg-primary text-chatroom-text-primary border border-chatroom-border rounded-none shadow-md min-w-[180px]"
        data-align="end"
        data-base-ui-focusable=""
        data-open=""
        data-side="bottom"
        data-slot="dropdown-menu-content"
        role="menu"
        tabindex="-1"
      >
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
        <div
          aria-orientation="horizontal"
          class="bg-chatroom-border -mx-0 my-0.5 h-px"
          data-orientation="horizontal"
          data-slot="dropdown-menu-separator"
          role="separator"
        />
        <div
          class="relative flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 rounded-none text-chatroom-text-primary focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-highlighted:bg-chatroom-bg-hover data-highlighted:text-chatroom-text-primary"
          data-slot="dropdown-menu-item"
          role="menuitem"
          tabindex="-1"
        >
          <svg
            aria-hidden="true"
            class="lucide lucide-circle-check-big mr-2"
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
              d="M21.801 10A10 10 0 1 1 17 3.335"
            />
            <path
              d="m9 11 3 3L22 4"
            />
          </svg>
          Archive Chat
        </div>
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

  it('shows New Ephemeral Chatroom above the separator and Archive Chat when eligible', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu();
    await openMenu();

    const menu = screen.getByRole('menu');
    expect(menu.className).toContain('min-w-[180px]');
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(2);
    const newItem = screen.getByTestId('listing-new-ephemeral-chatroom');
    expect(items[0]).toBe(newItem);
    expect(items[1]).toHaveTextContent('Archive Chat');
    expect(newItem).not.toHaveAttribute('aria-disabled', 'true');
    expect(within(newItem).getByText('New Ephemeral Chatroom')).toHaveClass('whitespace-nowrap');
    expect(newItem.querySelector('svg.lucide-plus')).toBeInTheDocument();
    expect(screen.queryByTestId('listing-new-ephemeral-chatroom-reason')).toBeNull();

    const children = Array.from(menu.children);
    expect(
      children.findIndex((child) => child.getAttribute('data-slot') === 'dropdown-menu-separator')
    ).toBe(1);
  });

  it('hides the item and the separator while eligibility loads', async () => {
    renderMenu();
    await openMenu();

    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Archive Chat',
    ]);
  });

  it('hides the item and the separator for not-main', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ineligible('not-main'));
    renderMenu();
    await openMenu();

    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Archive Chat',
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

  it('skips the eligibility read and renders no trigger when the chatroom cannot archive or create', () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu({ allowNewEphemeral: false, canArchive: false });

    expect(screen.queryByRole('button', { name: 'Chatroom actions' })).toBeNull();
    expect(mocks.queryCalls.length).toBeGreaterThan(0);
    expect(mocks.queryCalls.every((call) => call.args === 'skip')).toBe(true);
  });

  it('skips the eligibility read and shows only Archive Chat when allowNewEphemeral is false', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu({ allowNewEphemeral: false });
    await openMenu();

    expect(screen.queryByTestId('listing-new-ephemeral-chatroom')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(mocks.queryCalls.every((call) => call.args === 'skip')).toBe(true);
  });

  it('keeps the trigger when canArchive is false and the item is visible, with no Archive Chat', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    renderMenu({ canArchive: false });
    await openMenu();

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'New Ephemeral Chatroom',
    ]);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.queryByText('Archive Chat')).toBeNull();
  });

  it('opens the dialog from the item without selecting the row and passes the trigger', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    const { onNewEphemeralChatroom, onAncestorClick, onArchive } = renderMenu();
    const { user, trigger } = await openMenu();

    await user.click(screen.getByTestId('listing-new-ephemeral-chatroom'));

    expect(onNewEphemeralChatroom).toHaveBeenCalledTimes(1);
    expect(onNewEphemeralChatroom).toHaveBeenCalledWith(CHATROOM_ID, trigger);
    expect(onAncestorClick).not.toHaveBeenCalled();
    expect(onArchive).not.toHaveBeenCalled();
  });

  it('keeps Archive Chat working alongside the new item', async () => {
    mocks.eligibilityByChatroom.set(CHATROOM_ID, ELIGIBLE);
    const { onArchive, onNewEphemeralChatroom } = renderMenu();
    const { user } = await openMenu();

    await user.click(screen.getByText('Archive Chat'));

    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onNewEphemeralChatroom).not.toHaveBeenCalled();
  });
});
