import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  deriveChatroomState,
  isChatroomStopAvailable,
} from '@workspace/shared/domain/chatroom-activity-status';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatroomSwitcher } from './ChatroomSwitcher';
import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { CommandDialogProvider } from '@/modules/chatroom/context/CommandDialogContext';
import {
  getChatroomSwitcherOpen,
  resetContextManagedDialogsForTests,
} from '@/modules/chatroom/context/contextManagedDialogsController';
import { PrivacyModeProvider } from '@/modules/chatroom/context/PrivacyModeContext';
import { takePendingComposerFocus } from '@/modules/chatroom/utils/pendingComposerFocus';
import { PrivacyModeToggleProbe } from '@/test/privacyModeHarness';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  currentChatroomId: null as string | null,
  listing: {
    chatrooms: [] as unknown[],
    statuses: new Map() as Map<string, ChatroomStatus>,
    childrenByParentId: new Map<string, unknown[]>(),
    activeEphemeralParentIds: new Set<string>(),
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app/chatroom',
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () =>
    new URLSearchParams(mocks.currentChatroomId ? { id: mocks.currentChatroomId } : undefined),
}));
vi.mock('@/modules/chatroom/hooks/useChatroomListingStatuses', () => ({
  useChatroomListingStatuses: () => ({
    chatrooms: mocks.listing.chatrooms,
    isLoading: false,
    statuses: mocks.listing.statuses,
    ephemeralChildrenByParentId: mocks.listing.childrenByParentId,
    activeEphemeralParentIds: mocks.listing.activeEphemeralParentIds,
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
  sensitive: boolean;
  branch?: string;
  rememberedBranch?: string;
  defaultBranch?: string;
};

function chatroom(
  id: string,
  name: string,
  overrides: Partial<ChatroomFixture> = {}
): ChatroomFixture {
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
    sensitive: false,
    ...overrides,
  };
}

const ACTIVITY_BY_STATE: Record<ChatroomStatus['state'], ChatroomStatus['activityStatus']> = {
  active: 'working',
  attention: 'transitioning',
  offline: 'idle',
  completed: 'completed',
};

function makeStatus(chatroomId: string, state: ChatroomStatus['state']): ChatroomStatus {
  const activityStatus = ACTIVITY_BY_STATE[state];
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus: 'none',
    canStop: isChatroomStopAvailable(activityStatus),
  };
}

function child(
  chatroomId: string,
  parentChatroomId: string,
  overrides: Record<string, unknown> = {}
) {
  const completed = overrides.completed === true;
  return {
    chatroomId,
    parentChatroomId,
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

const COMMAND_INPUT_SELECTOR = '[data-slot="command-input"]';

function optionValues(): (string | null)[] {
  return screen.queryAllByRole('option').map((option) => option.getAttribute('data-value'));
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

function renderSwitcherWithPrivacy() {
  return render(
    <PrivacyModeProvider>
      <PrivacyModeToggleProbe />
      <CommandDialogProvider>
        <ChatroomSwitcher />
      </CommandDialogProvider>
    </PrivacyModeProvider>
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
    mocks.currentChatroomId = null;
    takePendingComposerFocus();
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.statuses = new Map();
    mocks.listing.activeEphemeralParentIds = new Set();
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
    mocks.currentChatroomId = null;
    takePendingComposerFocus();
    // jsdom has no scrolling; cmdk scrolls the selection into view.
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.statuses = new Map();
    mocks.listing.activeEphemeralParentIds = new Set();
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
    expect(childOption.querySelector('svg.lucide-corner-down-right')).not.toBeNull();
    expect(childOption.querySelector('.ml-4')).not.toBeNull();
    expect(childOption.querySelector('.text-xs')?.textContent).toBe('chr-alpha-2 copy');
  });

  it('hides a completed child row in browse mode', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-alpha-completed', 'chr-parent', {
            completed: true,
            cleanupState: 'failed',
          }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-parent', 'chr-beta']);
    expect(screen.queryByText('chr-alpha-completed copy')).toBeNull();
  });

  it('returns no parent row when a search matches only a completed child', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-alpha-completed', 'chr-parent', {
            name: 'completed-only',
            completed: true,
          }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'completed-only' } });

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

  it('matches a child by name, omits the non-matching parent row and navigates to the child', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'alpha-2' } });

    expect(optionValues()).toEqual(['chr-alpha-2']);
    expect(selectedValues()).toEqual(['chr-alpha-2']);

    fireEvent.keyDown(commandInput(), { key: 'Enter' });

    expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=chr-alpha-2');
  });

  it('hides the child icon and indentation for a child row while a search is active', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'alpha-2' } });

    expect(optionValues()).toEqual(['chr-alpha-2']);
    const childOption = screen.getAllByRole('option')[0]!;
    expect(childOption.querySelector('svg.lucide-corner-down-right')).toBeNull();
    expect(childOption.querySelector('.ml-4')).toBeNull();
  });

  it('shows the child icon and indentation when the search text is only whitespace', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: '   ' } });

    expect(optionValues()).toEqual(['chr-parent', 'chr-alpha-2', 'chr-beta']);
    const childOption = screen.getAllByRole('option')[1]!;
    expect(childOption.querySelector('svg.lucide-corner-down-right')).not.toBeNull();
    expect(childOption.querySelector('.ml-4')).not.toBeNull();
  });

  it('lists preparing, starting and failed child rows at 32px with the glyph and word', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-preparing', 'chr-parent', { name: 'Preparing child', phase: 'preparing' }),
          child('chr-starting', 'chr-parent', { name: 'Starting child', phase: 'starting' }),
          child('chr-failed', 'chr-parent', { name: 'Failed child', phase: 'failed' }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual([
      'chr-parent',
      'chr-preparing',
      'chr-starting',
      'chr-failed',
      'chr-beta',
    ]);
    const options = screen.getAllByRole('option').slice(1, 4);
    for (const option of options) {
      expect(option.style.height).toBe('32px');
      expect(option.querySelector('.ml-4')).not.toBeNull();
      expect(option.querySelector('svg.lucide-corner-down-right')).not.toBeNull();
    }
    expect(within(options[0]!).getByText('Preparing child')).toBeInTheDocument();
    expect(within(options[0]!).getByText('Preparing')).toHaveClass('text-chatroom-text-muted');
    expect(within(options[1]!).getByText('Starting')).toHaveClass('text-chatroom-text-muted');
    expect(within(options[2]!).getByText('Failed')).toHaveClass('text-chatroom-status-error');
  });

  it.each(['preparing', 'starting', 'failed'] as const)(
    'selects a %s child row with ArrowDown and opens it on Enter',
    (phase) => {
      mocks.listing.childrenByParentId = new Map([
        ['chr-parent', [child(`chr-${phase}`, 'chr-parent', { phase })]],
      ]);
      ({ unmount } = renderSwitcher());
      cmdK();

      expect(selectedValues()).toEqual(['chr-parent']);
      fireEvent.keyDown(commandInput(), { key: 'ArrowDown' });
      expect(selectedValues()).toEqual([`chr-${phase}`]);

      fireEvent.keyDown(commandInput(), { key: 'Enter' });

      expect(mocks.push).toHaveBeenCalledWith(`/app/chatroom?id=chr-${phase}`);
      expect(getChatroomSwitcherOpen()).toBe(false);
      expect(takePendingComposerFocus()).toBe(true);
    }
  );

  it('hides deleting, delete-failed and completed child rows', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-preparing', 'chr-parent', { name: 'Preparing child', phase: 'preparing' }),
          child('chr-deleting', 'chr-parent', { name: 'Deleting child', phase: 'deleting' }),
          child('chr-delete-failed', 'chr-parent', {
            name: 'Delete failed child',
            phase: 'delete-failed',
          }),
          child('chr-completed', 'chr-parent', {
            name: 'Completed child',
            completed: true,
            cleanupState: 'failed',
          }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-parent', 'chr-preparing', 'chr-beta']);
    expect(screen.queryByText('Deleting child')).toBeNull();
    expect(screen.queryByText('Delete failed child')).toBeNull();
    expect(screen.queryByText('Completed child')).toBeNull();
  });
});

describe('ChatroomSwitcher branch labels', () => {
  let unmount: () => void;

  beforeEach(() => {
    localStorage.clear();
    resetContextManagedDialogsForTests();
    mocks.push.mockClear();
    mocks.currentChatroomId = null;
    takePendingComposerFocus();
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.statuses = new Map();
    mocks.listing.activeEphemeralParentIds = new Set();
    mocks.listing.chatrooms = [chatroom('chr-parent', 'Alpha')];
  });

  afterEach(() => {
    unmount?.();
    resetContextManagedDialogsForTests();
  });

  function renderChildren(children: unknown[]) {
    mocks.listing.childrenByParentId = new Map([['chr-parent', children]]);
    ({ unmount } = renderSwitcherWithPrivacy());
    cmdK();
  }

  function renderChildRow(overrides: Record<string, unknown> = {}) {
    renderChildren([child('chr-alpha-2', 'chr-parent', overrides)]);
    return screen.getAllByRole('option')[1]!;
  }

  function optionFor(value: string): HTMLElement {
    const option = screen
      .getAllByRole('option')
      .find((candidate) => candidate.getAttribute('data-value') === value);
    if (!option) throw new Error(`no option for ${value}`);
    return option;
  }

  it('matches the branch child row identity target markup', () => {
    const option = renderChildRow({ branch: 'feat/invoices' });

    const branch = within(option).getByTestId('chatroom-switcher-child-branch');
    expect(branch.parentElement?.parentElement).toMatchInlineSnapshot(`
      <span
        class="flex min-w-0 flex-1 flex-col justify-center gap-0.5"
      >
        <span
          class="min-w-0 truncate text-xs font-bold uppercase leading-4 tracking-wide text-chatroom-text-primary"
        >
          Alpha · feat/invoices
        </span>
        <span
          aria-hidden="true"
          class="flex min-w-0 items-center gap-1 leading-3 text-[9px] font-mono uppercase tracking-wider text-chatroom-text-secondary"
        >
          <svg
            aria-hidden="true"
            class="lucide lucide-git-branch shrink-0 text-chatroom-text-muted"
            fill="none"
            height="10"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="2"
            viewBox="0 0 24 24"
            width="10"
            xmlns="http://www.w3.org/2000/svg"
          >
            <line
              x1="6"
              x2="6"
              y1="3"
              y2="15"
            />
            <circle
              cx="18"
              cy="6"
              r="3"
            />
            <circle
              cx="6"
              cy="18"
              r="3"
            />
            <path
              d="M18 9a9 9 0 0 1-9 9"
            />
          </svg>
          <span
            class="min-w-0 flex-1 truncate"
            data-testid="chatroom-switcher-child-branch"
          >
            feat/invoices
          </span>
        </span>
      </span>
    `);
  });

  it('renders the branch under the child name and makes the row 46 px', () => {
    const option = renderChildRow({ branch: 'feat/invoices' });

    expect(option.style.height).toBe('46px');
    const branch = within(option).getByTestId('chatroom-switcher-child-branch');
    expect(branch).toHaveTextContent('feat/invoices');
    expect(branch).toHaveClass('min-w-0', 'flex-1', 'truncate');
    const branchLine = branch.parentElement!;
    expect(branchLine).toHaveClass(
      'flex',
      'min-w-0',
      'items-center',
      'gap-1',
      'leading-3',
      'text-[9px]',
      'font-mono',
      'uppercase',
      'tracking-wider',
      'text-chatroom-text-secondary'
    );
    expect(branchLine).toHaveAttribute('aria-hidden', 'true');
    const identity = branchLine.parentElement!;
    expect(identity.firstElementChild).toHaveTextContent('Alpha · feat/invoices');
    expect(identity.lastElementChild).toBe(branchLine);
    const icon = option.querySelector('svg.lucide-git-branch');
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass('shrink-0', 'text-chatroom-text-muted');
    expect(icon).toHaveAttribute('width', '10');
    expect(icon).toHaveAttribute('height', '10');
  });

  it('renders detached HEAD for a raw HEAD branch and never HEAD', () => {
    const option = renderChildRow({ branch: 'HEAD' });

    const branch = within(option).getByTestId('chatroom-switcher-child-branch');
    expect(branch).toHaveTextContent('detached HEAD');
    expect(branch).not.toHaveTextContent(/^HEAD$/);
    expect(option.style.height).toBe('46px');
  });

  it('masks an effectively sensitive child only while privacy mode is on', () => {
    const option = renderChildRow({ branch: 'feat/invoices', effectiveSensitive: true });

    expect(within(option).getByTestId('chatroom-switcher-child-branch')).toHaveTextContent(
      MASKED_BRANCH
    );
    expect(option.innerHTML).not.toContain('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    const unmasked = optionFor('chr-alpha-2');
    expect(within(unmasked).getByTestId('chatroom-switcher-child-branch')).toHaveTextContent(
      'feat/invoices'
    );
    expect(unmasked.innerHTML).toContain('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(
      within(optionFor('chr-alpha-2')).getByTestId('chatroom-switcher-child-branch')
    ).toHaveTextContent(MASKED_BRANCH);
  });

  it('shows the real branch of a non-sensitive child with privacy mode on and off', () => {
    expect(
      within(renderChildRow({ branch: 'feat/invoices', effectiveSensitive: false })).getByTestId(
        'chatroom-switcher-child-branch'
      )
    ).toHaveTextContent('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(
      within(optionFor('chr-alpha-2')).getByTestId('chatroom-switcher-child-branch')
    ).toHaveTextContent('feat/invoices');
  });

  it('shows the real branch of a sensitive child when no privacy provider wraps the switcher', () => {
    mocks.listing.childrenByParentId = new Map([
      [
        'chr-parent',
        [
          child('chr-alpha-2', 'chr-parent', {
            branch: 'feat/invoices',
            effectiveSensitive: true,
          }),
        ],
      ],
    ]);
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(
      within(optionFor('chr-alpha-2')).getByTestId('chatroom-switcher-child-branch')
    ).toHaveTextContent('feat/invoices');
  });

  it.each([
    ['a missing branch', {}, 'chr-alpha-2 copy'],
    ['a blank branch', { branch: '   ' }, 'chr-alpha-2 copy'],
    [
      'a preparing row with a branch',
      { phase: 'preparing', branch: 'feat/invoices' },
      'Alpha · feat/invoices Preparing',
    ],
    [
      'a starting row with a branch',
      { phase: 'starting', branch: 'feat/invoices' },
      'Alpha · feat/invoices Starting',
    ],
  ] as [string, Record<string, unknown>, string][])(
    'renders no branch element and a 32 px row for %s',
    (_label, overrides, expectedText) => {
      const option = renderChildRow(overrides);

      expect(option.style.height).toBe('32px');
      expect(within(option).queryByTestId('chatroom-switcher-child-branch')).toBeNull();
      expect(option.querySelector('svg.lucide-git-branch')).toBeNull();
      expect(option.textContent?.trim()).toBe(expectedText);
    }
  );

  it('renders the branch on a failed child and keeps the Failed word', () => {
    const option = renderChildRow({ phase: 'failed', branch: 'fix/login' });

    expect(option.style.height).toBe('46px');
    expect(within(option).getByTestId('chatroom-switcher-child-branch')).toHaveTextContent(
      'fix/login'
    );
    expect(within(option).getByText('Failed')).toHaveClass('text-chatroom-status-error');
  });

  it('truncates a long branch on one line and keeps the 46 px row', () => {
    const long = `feat/${'a'.repeat(195)}`;
    const option = renderChildRow({ branch: long });

    const branch = within(option).getByTestId('chatroom-switcher-child-branch');
    expect(branch).toHaveTextContent(long);
    expect(branch).toHaveClass('truncate');
    expect(option.style.height).toBe('46px');
  });

  it('keeps the option accessible name as the displayed name plus the phase word', () => {
    renderChildren([
      child('chr-alpha-2', 'chr-parent', { branch: 'feat/invoices' }),
      child('chr-failed', 'chr-parent', { phase: 'failed', branch: 'fix/login' }),
    ]);

    expect(screen.getByRole('option', { name: 'Alpha · feat/invoices' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Alpha · fix/login Failed' })).toBeInTheDocument();
  });

  it('shows the composed child name, keeps 46 px, and finds it by the remembered branch', () => {
    renderChildRow({ name: 'fix-login', branch: 'main', rememberedBranch: 'fix-login' });
    const option = optionFor('chr-alpha-2');
    expect(option).toHaveTextContent('Alpha · fix-login');
    expect(within(option).getByTestId('chatroom-switcher-child-branch')).toHaveTextContent('main');
    expect(option.style.height).toBe('46px');

    fireEvent.change(commandInput(), { target: { value: 'fix-login' } });
    expect(optionValues()).toEqual(['chr-alpha-2']);
  });

  it('matches a masked composed child only on the mask', () => {
    renderChildRow({
      name: 'fix-login',
      branch: 'main',
      rememberedBranch: 'fix-login',
      effectiveSensitive: true,
    });

    fireEvent.change(commandInput(), { target: { value: 'fix-login' } });
    expect(optionValues()).toEqual([]);
    fireEvent.change(commandInput(), { target: { value: MASKED_BRANCH } });
    expect(optionValues()).toEqual(['chr-alpha-2']);
  });

  it('matches a child by its displayed branch, omits the non-matching parent row and opens the child', () => {
    renderChildRow({ branch: 'feat/invoices' });

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });

    expect(optionValues()).toEqual(['chr-alpha-2']);
    const option = optionFor('chr-alpha-2');
    expect(within(option).getByTestId('chatroom-switcher-child-branch')).toHaveTextContent(
      'feat/invoices'
    );
    expect(option.style.height).toBe('46px');

    expect(selectedValues()).toEqual(['chr-alpha-2']);
    fireEvent.keyDown(commandInput(), { key: 'Enter' });

    expect(mocks.push).toHaveBeenCalledWith('/app/chatroom?id=chr-alpha-2');
    expect(getChatroomSwitcherOpen()).toBe(false);
    expect(takePendingComposerFocus()).toBe(true);
  });

  it('does not match a sensitive child by its real branch while privacy mode is on', () => {
    renderChildren([
      child('chr-alpha-2', 'chr-parent', {
        branch: 'feat/invoices',
        effectiveSensitive: true,
      }),
    ]);

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });
    expect(optionValues()).toEqual([]);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(optionValues()).toEqual(['chr-alpha-2']);
    expect(
      within(optionFor('chr-alpha-2')).getByTestId('chatroom-switcher-child-branch')
    ).toHaveTextContent('feat/invoices');

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(optionValues()).toEqual([]);
  });

  it('matches a raw HEAD branch on the displayed detached HEAD label', () => {
    renderChildRow({ branch: 'HEAD' });

    fireEvent.change(commandInput(), { target: { value: 'detached' } });

    expect(optionValues()).toEqual(['chr-alpha-2']);
    expect(
      within(optionFor('chr-alpha-2')).getByTestId('chatroom-switcher-child-branch')
    ).toHaveTextContent('detached HEAD');
  });

  it.each([
    ['a missing branch', {}],
    ['a blank branch', { branch: '   ' }],
  ] as [string, Record<string, unknown>][])(
    'adds no branch search match for %s',
    (_label, overrides) => {
      renderChildRow(overrides);

      fireEvent.change(commandInput(), { target: { value: 'invoices' } });

      expect(optionValues()).toEqual([]);
    }
  );

  it('matches a preparing child by the branch part in its displayed name', () => {
    renderChildRow({ phase: 'preparing', branch: 'feat/invoices' });

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });

    expect(optionValues()).toEqual(['chr-alpha-2']);
  });
});

describe('ChatroomSwitcher main item branch labels', () => {
  let unmount: () => void;

  beforeEach(() => {
    localStorage.clear();
    resetContextManagedDialogsForTests();
    mocks.push.mockClear();
    mocks.currentChatroomId = null;
    takePendingComposerFocus();
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.statuses = new Map();
    mocks.listing.activeEphemeralParentIds = new Set();
    mocks.listing.childrenByParentId = new Map();
  });

  afterEach(() => {
    unmount?.();
    resetContextManagedDialogsForTests();
  });

  function renderItems(rooms: ChatroomFixture[]) {
    mocks.listing.chatrooms = rooms;
    ({ unmount } = renderSwitcherWithPrivacy());
    cmdK();
  }

  it('renders the branch under the main item name and makes the row 46 px', () => {
    renderItems([chatroom('chr-alpha', 'Alpha', { branch: 'feat/invoices' })]);
    const option = screen.getByRole('option', { name: 'Alpha' });

    expect(option.style.height).toBe('46px');
    const branch = within(option).getByTestId('chatroom-switcher-item-branch');
    expect(branch).toHaveTextContent('feat/invoices');
    expect(branch).toHaveClass('min-w-0', 'flex-1', 'truncate');

    const line = branch.parentElement!;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(line).toHaveClass(
      'flex',
      'min-w-0',
      'items-center',
      'gap-1',
      'leading-3',
      'text-[9px]',
      'font-mono',
      'uppercase',
      'tracking-wider',
      'text-chatroom-text-secondary'
    );
    const stack = line.parentElement!;
    expect(stack).toHaveClass('flex', 'min-w-0', 'flex-1', 'flex-col', 'justify-center', 'gap-0.5');
    expect(stack.firstElementChild).toHaveTextContent('Alpha');
    expect(stack.lastElementChild).toBe(line);

    const icon = option.querySelector('svg.lucide-git-branch');
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass('shrink-0', 'text-chatroom-text-muted');
    expect(icon).toHaveAttribute('width', '10');
    expect(icon).toHaveAttribute('height', '10');
  });

  it('keeps the 32 px row and no branch element without a branch', () => {
    renderItems([chatroom('chr-alpha', 'Alpha')]);
    const option = screen.getByRole('option', { name: 'Alpha' });

    expect(option.style.height).toBe('32px');
    expect(within(option).queryByTestId('chatroom-switcher-item-branch')).toBeNull();
    expect(option.querySelector('svg.lucide-git-branch')).toBeNull();
  });

  it('masks a sensitive room and keeps the raw branch out of the option HTML', () => {
    renderItems([chatroom('chr-alpha', 'Alpha', { branch: 'feat/invoices', sensitive: true })]);
    const option = screen.getByRole('option', { name: 'Alpha' });

    expect(within(option).getByTestId('chatroom-switcher-item-branch')).toHaveTextContent(
      MASKED_BRANCH
    );
    expect(option.innerHTML).not.toContain('feat/invoices');
  });

  it('shows the real branch of a sensitive room when privacy mode is off', () => {
    renderItems([chatroom('chr-alpha', 'Alpha', { branch: 'feat/invoices', sensitive: true })]);
    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));

    const option = screen.getByRole('option', { name: 'Alpha' });
    expect(within(option).getByTestId('chatroom-switcher-item-branch')).toHaveTextContent(
      'feat/invoices'
    );
    expect(option.style.height).toBe('46px');
  });

  it('renders detached HEAD for a raw HEAD branch', () => {
    renderItems([chatroom('chr-alpha', 'Alpha', { branch: 'HEAD' })]);
    const option = screen.getByRole('option', { name: 'Alpha' });

    expect(within(option).getByTestId('chatroom-switcher-item-branch')).toHaveTextContent(
      'detached HEAD'
    );
  });

  it('truncates a 90-character branch on one line and keeps the 46 px row', () => {
    const long = `feat/${'a'.repeat(85)}`;
    renderItems([chatroom('chr-alpha', 'Alpha', { branch: long })]);
    const option = screen.getByRole('option', { name: 'Alpha' });

    const branch = within(option).getByTestId('chatroom-switcher-item-branch');
    expect(branch).toHaveTextContent(long);
    expect(branch).toHaveClass('truncate');
    expect(option.style.height).toBe('46px');
  });

  it('keeps the option accessible name free of the branch', () => {
    renderItems([chatroom('chr-alpha', 'Alpha', { branch: 'feat/invoices' })]);

    expect(screen.getByRole('option', { name: 'Alpha' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /invoices/i })).toBeNull();
  });

  it('shows the resting label with its previous clause and finds the room by the remembered branch', () => {
    renderItems([
      chatroom('chr-alpha', 'Alpha', {
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
      }),
    ]);
    const option = screen.getByRole('option', { name: 'Alpha' });
    const label = within(option).getByTestId('chatroom-switcher-item-branch');
    expect(label).toHaveTextContent('main (previously: feat/invoices)');
    expect(option.style.height).toBe('46px');

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });
    expect(optionValues()).toEqual(['chr-alpha']);
  });

  it('matches only the mask for a masked resting label', () => {
    renderItems([
      chatroom('chr-secret', 'Secret room', {
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
        sensitive: true,
      }),
    ]);
    const option = screen.getByRole('option', { name: 'Secret room' });
    expect(within(option).getByTestId('chatroom-switcher-item-branch')).toHaveTextContent(
      MASKED_BRANCH
    );
    expect(option.innerHTML).not.toContain('feat/invoices');

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });
    expect(optionValues()).toEqual([]);

    fireEvent.change(commandInput(), { target: { value: MASKED_BRANCH } });
    expect(optionValues()).toEqual(['chr-secret']);
  });

  it('finds a non-sensitive room by branch and excludes a sensitive room while privacy mode is on', () => {
    renderItems([
      chatroom('chr-open', 'Open room', { branch: 'feat/invoices' }),
      chatroom('chr-secret', 'Secret room', { branch: 'feat/invoices', sensitive: true }),
    ]);

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });
    expect(optionValues()).toEqual(['chr-open']);

    fireEvent.change(commandInput(), { target: { value: 'secret' } });
    expect(optionValues()).toEqual(['chr-secret']);
  });

  it('finds a sensitive room by its real branch after privacy mode turns off', () => {
    renderItems([
      chatroom('chr-open', 'Open room', { branch: 'feat/invoices' }),
      chatroom('chr-secret', 'Secret room', { branch: 'feat/invoices', sensitive: true }),
    ]);

    fireEvent.change(commandInput(), { target: { value: 'invoices' } });
    expect(optionValues()).toEqual(['chr-open']);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(optionValues()).toEqual(expect.arrayContaining(['chr-open', 'chr-secret']));
    expect(optionValues()).toHaveLength(2);
  });
});

describe('ChatroomSwitcher online-first ordering', () => {
  let unmount: () => void;

  beforeEach(() => {
    resetContextManagedDialogsForTests();
    mocks.push.mockClear();
    mocks.currentChatroomId = null;
    takePendingComposerFocus();
    Element.prototype.scrollIntoView = vi.fn();
    mocks.listing.childrenByParentId = new Map();
    mocks.listing.activeEphemeralParentIds = new Set();
    mocks.listing.chatrooms = [
      chatroom('chr-alpha', 'Alpha'),
      chatroom('chr-alpha-project', 'Alpha Project'),
      chatroom('chr-beta', 'Beta'),
    ];
    mocks.listing.statuses = new Map([
      ['chr-alpha', makeStatus('chr-alpha', 'offline')],
      ['chr-alpha-project', makeStatus('chr-alpha-project', 'active')],
      ['chr-beta', makeStatus('chr-beta', 'offline')],
    ]);
  });

  afterEach(() => {
    unmount?.();
    resetContextManagedDialogsForTests();
  });

  it('renders online chatrooms before offline chatrooms in browse mode', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-alpha-project', 'chr-alpha', 'chr-beta']);
  });

  it('keeps the current chatroom first even when it is offline', () => {
    mocks.currentChatroomId = 'chr-beta';
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-beta', 'chr-alpha-project', 'chr-alpha']);
  });

  it('renders matching online chatrooms before matching offline chatrooms in search mode', () => {
    ({ unmount } = renderSwitcher());
    cmdK();

    fireEvent.change(commandInput(), { target: { value: 'alpha' } });

    expect(optionValues()).toEqual(['chr-alpha-project', 'chr-alpha']);
  });

  it('treats a chatroom with an online ephemeral child as online', () => {
    mocks.listing.statuses = new Map([
      ['chr-alpha', makeStatus('chr-alpha', 'offline')],
      ['chr-alpha-project', makeStatus('chr-alpha-project', 'offline')],
      ['chr-beta', makeStatus('chr-beta', 'offline')],
    ]);
    mocks.listing.activeEphemeralParentIds = new Set(['chr-beta']);
    ({ unmount } = renderSwitcher());
    cmdK();

    expect(optionValues()).toEqual(['chr-beta', 'chr-alpha', 'chr-alpha-project']);
  });

  it('reorders rows when a chatroom status changes', () => {
    const view = renderSwitcher();
    unmount = view.unmount;
    cmdK();
    expect(optionValues()).toEqual(['chr-alpha-project', 'chr-alpha', 'chr-beta']);

    mocks.listing.statuses = new Map([
      ['chr-alpha', makeStatus('chr-alpha', 'active')],
      ['chr-alpha-project', makeStatus('chr-alpha-project', 'offline')],
      ['chr-beta', makeStatus('chr-beta', 'offline')],
    ]);
    act(() => {
      view.rerender(
        <CommandDialogProvider>
          <ChatroomSwitcher />
        </CommandDialogProvider>
      );
    });

    expect(optionValues()).toEqual(['chr-alpha', 'chr-alpha-project', 'chr-beta']);
  });
});
