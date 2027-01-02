import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';
import { GlobalNotificationListener } from './GlobalNotificationListener';
import {
  ChatroomListingProvider,
  type ListedEphemeralChild,
} from '../context/ChatroomListingContext';
import { PrivacyModeProvider } from '../context/PrivacyModeContext';

import { PrivacyModeToggleProbe } from '@/test/privacyModeHarness';

const { mockState, pathnameState, mockReplace } = vi.hoisted(() => ({
  mockState: { throwOwnedChildren: false },
  pathnameState: { current: '/app' },
  mockReplace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameState.current,
  useRouter: () => ({ replace: mockReplace }),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listByUser: { name: 'chatrooms:listByUser' },
      listFavoriteIds: { name: 'chatrooms:listFavoriteIds' },
      listUnreadStatus: { name: 'chatrooms:listUnreadStatus' },
      listOwnedEphemeralChildren: { name: 'chatrooms:listOwnedEphemeralChildren' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (queryRef: unknown) => {
    const name = (queryRef as { name?: string })?.name ?? '';
    if (name === 'chatrooms:listOwnedEphemeralChildren' && mockState.throwOwnedChildren) {
      throw new Error('owned children read failed');
    }
    return sessionQueryMocks[name];
  },
}));

const sessionQueryMocks: Record<string, unknown> = {};
const MAIN_ID = 'main-1';
const CHILD_ID = 'child-1';
const BASE_PAGE_STARTED_AT = new Date('2026-01-01T00:00:00.000Z').getTime();
let PAGE_STARTED_AT = BASE_PAGE_STARTED_AT;
let testClockOffset = 0;

function mainRoom(_id: string, name: string) {
  return {
    _id,
    _creationTime: 0,
    status: 'active' as const,
    name,
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
    lastActivityAt: 0,
    sensitive: false,
  };
}

function listedChild(
  chatroomId: string,
  name: string,
  overrides: Partial<ListedEphemeralChild> = {}
): ListedEphemeralChild {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: MAIN_ID as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    phase: 'ready',
    completed: false,
    archived: false,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 0,
    name,
    ...overrides,
  };
}

const swPostMessage = vi.fn();
const swAddEventListener = vi.fn();
const swRemoveEventListener = vi.fn();

function enableServiceWorker() {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller: { postMessage: swPostMessage },
      addEventListener: swAddEventListener,
      removeEventListener: swRemoveEventListener,
      register: vi.fn().mockResolvedValue({}),
    },
  });
}

const oscillatorStart = vi.fn();
const oscillatorStop = vi.fn();
const audioClose = vi.fn();

class MockAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {});

  createOscillator() {
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: oscillatorStart,
      stop: oscillatorStop,
      onended: null as (() => void) | null,
    };
  }

  createGain() {
    return {
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }

  close = audioClose;
}

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn().mockResolvedValue('granted' as const);
}

function renderListener() {
  const ui = (
    <ChatroomListingProvider>
      <GlobalNotificationListener />
    </ChatroomListingProvider>
  );
  const result = render(ui);
  return { ...result, ui };
}

function rerenderListener(rerender: (ui: React.ReactElement) => void) {
  rerender(
    <ChatroomListingProvider>
      <GlobalNotificationListener />
    </ChatroomListingProvider>
  );
}

function listenerTreeWithPrivacy(includeToggle = false) {
  return (
    <PrivacyModeProvider>
      <ChatroomListingProvider>
        {includeToggle && <PrivacyModeToggleProbe />}
        <GlobalNotificationListener />
      </ChatroomListingProvider>
    </PrivacyModeProvider>
  );
}

function renderListenerWithPrivacy(includeToggle = false) {
  return render(listenerTreeWithPrivacy(includeToggle));
}

const SENSITIVE_CHILD = {
  branch: 'feat/invoices',
  sensitive: false,
  effectiveSensitive: true,
};

function setChildUnread(hasUnreadHandoff: boolean, handoffEventAt?: number) {
  sessionQueryMocks['chatrooms:listUnreadStatus'] = [
    { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    { chatroomId: CHILD_ID, hasUnread: hasUnreadHandoff, hasUnreadHandoff, handoffEventAt },
  ];
}

beforeEach(() => {
  // The shared audio module keeps the last played time across tests in this file.
  testClockOffset += 24 * 60 * 60 * 1000;
  PAGE_STARTED_AT = BASE_PAGE_STARTED_AT + testClockOffset;
  vi.useFakeTimers();
  vi.setSystemTime(PAGE_STARTED_AT);
  mockState.throwOwnedChildren = false;
  pathnameState.current = '/app';
  swPostMessage.mockClear();
  swAddEventListener.mockClear();
  swRemoveEventListener.mockClear();
  mockReplace.mockClear();
  oscillatorStart.mockClear();
  oscillatorStop.mockClear();
  audioClose.mockClear();
  MockNotification.permission = 'granted';
  MockNotification.requestPermission.mockClear();

  enableServiceWorker();
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: MockAudioContext,
  });
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: MockNotification,
  });
  // The single-note profile keeps one oscillator start per played sound.
  localStorage.setItem(
    'chatroom:notification-sound-settings',
    JSON.stringify({ muted: false, profile: 'subtle', volume: 0.75 })
  );

  sessionQueryMocks['chatrooms:listByUser'] = [mainRoom(MAIN_ID, 'Main task')];
  sessionQueryMocks['chatrooms:listFavoriteIds'] = [MAIN_ID];
  sessionQueryMocks['chatrooms:listUnreadStatus'] = [
    { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    { chatroomId: CHILD_ID, hasUnread: false, hasUnreadHandoff: false },
  ];
  sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [listedChild(CHILD_ID, 'Child task')];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('GlobalNotificationListener', () => {
  it('notifies and plays sound when an owned child handoff completes after page start', () => {
    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
      {
        chatroomId: CHILD_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Child task',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-child-1',
        chatroomId: 'child-1',
      },
    });
    expect(oscillatorStart).toHaveBeenCalled();
  });

  it('does not notify for an already-unread child that resolves after the main listing', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = undefined;
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
      {
        chatroomId: CHILD_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT - 1000,
      },
    ];

    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task'),
    ];
    rerenderListener(rerender);

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();
  });

  it('notifies for a child that first appears after the baseline with a handoff', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task'),
    ];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
      {
        chatroomId: CHILD_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Child task',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-child-1',
        chatroomId: 'child-1',
      },
    });
    expect(oscillatorStart).toHaveBeenCalled();
  });

  it('notifies and plays sound when a main room handoff completes after page start', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Main task',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-main-1',
        chatroomId: 'main-1',
      },
    });
    expect(oscillatorStart).toHaveBeenCalled();
    expect(MockNotification.requestPermission).not.toHaveBeenCalled();
  });

  it('notifies with the masked branch of a sensitive child while privacy mode is on', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task', SENSITIVE_CHILD),
    ];
    const { rerender } = renderListenerWithPrivacy();

    setChildUnread(true, PAGE_STARTED_AT + 1000);
    rerender(listenerTreeWithPrivacy());

    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: `Main task · ${MASKED_BRANCH}`,
        body: 'Tasks complete',
        tag: 'chatroom-handoff-child-1',
        chatroomId: 'child-1',
      },
    });
  });

  it('notifies with the real branch of a sensitive child when privacy mode is off', () => {
    localStorage.setItem('chatroom:privacy-mode', 'false');
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task', SENSITIVE_CHILD),
    ];
    const { rerender } = renderListenerWithPrivacy();

    setChildUnread(true, PAGE_STARTED_AT + 1000);
    rerender(listenerTreeWithPrivacy());

    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Main task · feat/invoices',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-child-1',
        chatroomId: 'child-1',
      },
    });
  });

  it('does not notify when privacy mode changes alone and uses the new state for the next handoff', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task', SENSITIVE_CHILD),
    ];
    const { rerender } = renderListenerWithPrivacy(true);

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(swPostMessage).not.toHaveBeenCalled();

    setChildUnread(true, PAGE_STARTED_AT + 1000);
    rerender(listenerTreeWithPrivacy(true));

    expect(swPostMessage).toHaveBeenCalledTimes(1);
    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Main task · feat/invoices',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-child-1',
        chatroomId: 'child-1',
      },
    });

    fireEvent.click(screen.getByTestId('privacy-mode-toggle-probe'));
    expect(swPostMessage).toHaveBeenCalledTimes(1);
  });

  it('still notifies for main rooms when the owned-child read fails', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockState.throwOwnedChildren = true;
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    try {
      const { rerender } = renderListener();

      expect(swPostMessage).not.toHaveBeenCalled();

      sessionQueryMocks['chatrooms:listUnreadStatus'] = [
        {
          chatroomId: MAIN_ID,
          hasUnread: true,
          hasUnreadHandoff: true,
          handoffEventAt: PAGE_STARTED_AT + 1000,
        },
      ];
      rerenderListener(rerender);

      expect(swPostMessage).toHaveBeenCalledWith({
        type: 'SHOW_NOTIFICATION',
        payload: {
          title: 'Main task',
          body: 'Tasks complete',
          tag: 'chatroom-handoff-main-1',
          chatroomId: 'main-1',
        },
      });
      expect(oscillatorStart).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('notifies once for a handoff that resolves after page start and before the first target list', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = undefined;

    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();

    vi.setSystemTime(PAGE_STARTED_AT + 1000);
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).toHaveBeenCalledTimes(1);
    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Main task',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-main-1',
        chatroomId: 'main-1',
      },
    });
    expect(oscillatorStart).toHaveBeenCalledTimes(1);
  });

  it('does not notify for an already-unread main room from before page start', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT - 1000,
      },
    ];

    renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();
  });

  it('does not notify for a handoff marker equal to page start', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();
  });

  it('notifies and plays the sound on a visible tab, including the open room', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();
    expect(document.hidden).toBe(false);

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).toHaveBeenCalledTimes(1);
    expect(oscillatorStart).toHaveBeenCalledTimes(1);
  });

  it('delays a second completion inside the 3000 ms window and notifies after the window elapses', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);
    expect(swPostMessage).toHaveBeenCalledTimes(1);

    vi.setSystemTime(PAGE_STARTED_AT + 2000);
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 2000,
      },
    ];
    rerenderListener(rerender);
    expect(swPostMessage).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(swPostMessage).toHaveBeenCalledTimes(2);
    expect(oscillatorStart).toHaveBeenCalledTimes(2);
  });

  it('notifies again when a second handoff completes while the room is still unread', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerenderListener(rerender);
    expect(swPostMessage).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 5000,
      },
    ];
    rerenderListener(rerender);

    expect(swPostMessage).toHaveBeenCalledTimes(2);
    expect(oscillatorStart).toHaveBeenCalledTimes(2);
  });
});
