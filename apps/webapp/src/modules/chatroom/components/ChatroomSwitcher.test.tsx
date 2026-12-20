import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSwitcher } from './ChatroomSwitcher';

import { CommandDialogProvider } from '@/modules/chatroom/context/CommandDialogContext';
import {
  getChatroomSwitcherOpen,
  resetContextManagedDialogsForTests,
} from '@/modules/chatroom/context/contextManagedDialogsController';
import { takePendingComposerFocus } from '@/modules/chatroom/utils/pendingComposerFocus';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  listing: {
    chatrooms: [] as unknown[],
    statuses: new Map(),
    childrenByParentId: new Map<string, unknown[]>(),
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app/chatroom',
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/modules/chatroom/hooks/useChatroomListingStatuses', () => ({
  useChatroomListingStatuses: () => ({
    chatrooms: mocks.listing.chatrooms,
    isLoading: false,
    statuses: mocks.listing.statuses,
    ephemeralChildrenByParentId: mocks.listing.childrenByParentId,
    activeEphemeralParentIds: new Set<string>(),
  }),
}));
vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => false }));
vi.mock('@/hooks/useMobileKeyboard', () => ({ useVisualViewportOffsetTop: () => 0 }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: { getChatroomStatus: { name: 'agents:getChatroomStatus' } },
  },
}));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => undefined,
  useSessionId: () => ['session-1', () => {}],
}));

// jsdom has no layout, so the real virtualizer renders no rows. This stand-in
// keeps every row mounted in order; cmdk's item registry then behaves as in a browser.
vi.mock('./virtual-list', async () => {
  const React = await import('react');
  return {
    VirtualizedScrollList: ({
      items,
      renderItem,
    }: {
      items: unknown[];
      renderItem: (item: unknown, index: number) => React.ReactNode;
    }) =>
      React.createElement(
        React.Fragment,
        null,
        items.map((item, index) =>
          React.createElement('div', { key: index }, renderItem(item, index))
        )
      ),
  };
});

type ChatroomFixture = {
  _id: string;
  _creationTime: number;
  status: 'active';
  name: string;
  teamId: string;
  teamName: string;
  teamRoles: string[];
  isFavorite: boolean;
  hasUnread: boolean;
  hasUnreadHandoff: boolean;
};

function chatroom(id: string, name: string): ChatroomFixture {
  return {
    _id: id,
    _creationTime: 1,
    status: 'active',
    name,
    teamId: 'team-1',
    teamName: 'Team',
    teamRoles: [],
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
  };
}

function child(
  chatroomId: string,
  parentChatroomId: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    chatroomId,
    parentChatroomId,
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    archived: false,
    hasUnread: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

const COMMAND_INPUT_SELECTOR = '[data-slot="command-input"]';

function optionValues(): (string | null)[] {
  return screen.getAllByRole('option').map((option) => option.getAttribute('data-value'));
}

function selectedValues(): (string | null)[] {
  return screen
    .getAllByRole('option')
    .filter((option) => option.getAttribute('data-selected') === 'true')
    .map((option) => option.getAttribute('data-value'));
}

function commandInput(): HTMLInputElement {
  return document.querySelector(COMMAND_INPUT_SELECTOR) as HTMLInputElement;
}

// ── jsdom does not implement Touch/TouchEvent — build plain event-like objects ──

function makeTouch(identifier: number, clientX: number, clientY: number) {
  return { identifier, clientX, clientY, target: document.body };
}

function makeTouchEvent(type: string, touches: unknown[], changedTouches: unknown[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    touches: unknown[];
    targetTouches: unknown[];
    changedTouches: unknown[];
  };
  Object.defineProperty(event, 'touches', { value: touches, configurable: true });
  Object.defineProperty(event, 'targetTouches', { value: touches, configurable: true });
  Object.defineProperty(event, 'changedTouches', { value: changedTouches, configurable: true });
  return event;
}

function dispatchTouchEvent(type: string, touches: unknown[], changedTouches: unknown[]) {
  act(() => {
    document.dispatchEvent(makeTouchEvent(type, touches, changedTouches));
  });
}

function twoFingerTap() {
  const a = makeTouch(0, 100, 100);
  const b = makeTouch(1, 160, 100);
  dispatchTouchEvent('touchstart', [a, b], [a, b]);
  dispatchTouchEvent('touchend', [], [a, b]);
}

function cmdK() {
  const isMac = navigator.platform.toUpperCase().includes('MAC');
  act(() => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        bubbles: true,
        cancelable: true,
        metaKey: isMac,
        ctrlKey: !isMac,
      })
    );
  });
}

function renderSwitcher() {
  return render(
    <CommandDialogProvider>
      <ChatroomSwitcher />
    </CommandDialogProvider>
  );
}

describe('ChatroomSwitcher two-finger tap', () => {
  let unmount: () => void;

  beforeEach(() => {
    resetContextManagedDialogsForTests();
  });

  afterEach(() => {
    unmount?.();
    resetContextManagedDialogsForTests();
  });

  it('opens the switcher and focuses the input inside the touchend dispatch', () => {
    ({ unmount } = renderSwitcher());

    // Registered after the hook's mount listener, so it observes the state the
    // hook's callback left behind during the same touchend dispatch.
    const recorded: { open?: boolean; active?: Element | null } = {};
    const observer = () => {
      recorded.open = getChatroomSwitcherOpen();
      recorded.active = document.activeElement;
    };
    document.addEventListener('touchend', observer, { capture: true });

    try {
      twoFingerTap();
    } finally {
      document.removeEventListener('touchend', observer, { capture: true });
    }

    const input = document.querySelector(COMMAND_INPUT_SELECTOR);

    expect(recorded.open).toBe(true);
    expect(recorded.active).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it('still opens the switcher with the input focused via Cmd+K', () => {
    ({ unmount } = renderSwitcher());

    cmdK();

    expect(getChatroomSwitcherOpen()).toBe(true);
    expect(document.activeElement).toBe(document.querySelector(COMMAND_INPUT_SELECTOR));
  });

  it('closes the switcher on a second two-finger tap', () => {
    ({ unmount } = renderSwitcher());

    twoFingerTap();
    expect(getChatroomSwitcherOpen()).toBe(true);

    twoFingerTap();
    expect(getChatroomSwitcherOpen()).toBe(false);
  });
});

describe('ChatroomSwitcher chatroom search', () => {
  let unmount: () => void;

  beforeEach(() => {
    resetContextManagedDialogsForTests();
    mocks.push.mockClear();
    takePendingComposerFocus();
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.chatrooms = [
      chatroom('chr-adtech', 'dh-adtech-cli'),
      chatroom('chr-beta', 'Beta'),
    ];
    mocks.listing.childrenByParentId = new Map();
  });

  afterEach(() => {
    unmount?.();
    resetContextManagedDialogsForTests();
  });

  it('filters to a hyphenated chatroom name for a multi-word query', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'adtech cli' } });

    expect(optionValues()).toEqual(['chr-adtech']);
  });

  it('hides chatrooms when one query token does not match', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'adtech xyz' } });

    expect(screen.queryAllByRole('option')).toEqual([]);
  });
});

describe('ChatroomSwitcher ephemeral child rows', () => {
  let unmount: () => void;

  beforeEach(() => {
    resetContextManagedDialogsForTests();
    mocks.push.mockClear();
    takePendingComposerFocus();
    // jsdom has no scrolling; cmdk scrolls the selection into view.
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.chatrooms = [chatroom('chr-parent', 'Alpha'), chatroom('chr-beta', 'Beta')];
    mocks.listing.childrenByParentId = new Map([
      ['chr-parent', [child('chr-alpha-2', 'chr-parent')]],
    ]);
  });

  afterEach(() => {
    unmount?.();
    resetContextManagedDialogsForTests();
  });

  it('lists a child row directly below its parent', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-parent', 'chr-alpha-2', 'chr-beta']);

    const childOption = screen.getAllByRole('option')[1];
    expect(childOption.style.height).toBe('32px');
    expect(childOption.querySelector('.ml-4')).not.toBeNull();
    expect(childOption.querySelector('.text-xs')?.textContent).toBe('chr-alpha-2 copy');
  });

  it('hides an archived child row in browse mode', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-alpha-archived', 'chr-parent', {
            archived: true,
            cleanupState: 'failed',
          }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-parent', 'chr-beta']);
    expect(screen.queryByText('chr-alpha-archived copy')).toBeNull();
  });

  it('returns no parent row when a search matches only an archived child', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-alpha-archived', 'chr-parent', {
            name: 'archived-only',
            archived: true,
          }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'archived-only' } });

    expect(screen.queryAllByRole('option')).toEqual([]);
  });

  it('moves selection from the parent row to its child row with ArrowDown', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(selectedValues()).toEqual(['chr-parent']);

    fireEvent.keyDown(commandInput(), { key: 'ArrowDown' });

    expect(selectedValues()).toEqual(['chr-alpha-2']);
  });

  it('navigates to the child chatroom on Enter, closes the dialog and requests composer focus', () => {
    ({ unmount } = renderSwitcher());
    cmdK();
    fireEvent.keyDown(commandInput(), { key: 'ArrowDown' });

    fireEvent.keyDown(commandInput(), { key: 'Enter' });

    expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=chr-alpha-2');
    expect(getChatroomSwitcherOpen()).toBe(false);
    expect(takePendingComposerFocus()).toBe(true);
  });

  it('matches a child by name, keeps the parent row as the anchor and navigates to the child', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'alpha-2' } });

    expect(optionValues()).toEqual(['chr-parent', 'chr-alpha-2']);

    fireEvent.keyDown(commandInput(), { key: 'ArrowDown' });
    fireEvent.keyDown(commandInput(), { key: 'Enter' });

    expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=chr-alpha-2');
  });
});
