import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';
import { GlobalNotificationListener } from './GlobalNotificationListener';
import {
  ChatroomListingProvider,
  type ListedEphemeralChild,
} from '../context/ChatroomListingContext';
import { PrivacyModeProvider, usePrivacyMode } from '../context/PrivacyModeContext';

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

function PrivacyModeToggleProbe() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return (
    <button
      type="button"
      data-testid="privacy-mode-toggle-probe"
      aria-pressed={privacyModeActive}
      onClick={togglePrivacyMode}
    >
      Toggle privacy mode
    </button>
  );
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
  currentTime = 0;
  destination = {};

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
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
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

function setChildUnread(hasUnreadHandoff: boolean) {
  sessionQueryMocks['chatrooms:listUnreadStatus'] = [
    { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    { chatroomId: CHILD_ID, hasUnread: hasUnreadHandoff, hasUnreadHandoff },
  ];
}

beforeEach(() => {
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
  localStorage.setItem(
    'chatroom:notification-sound-settings',
    JSON.stringify({ muted: false, profile: 'standard', volume: 0.75 })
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
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('GlobalNotificationListener', () => {
  it('notifies and plays sound when an owned child handoff transitions false to true', () => {
    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
      { chatroomId: CHILD_ID, hasUnread: true, hasUnreadHandoff: true },
    ];
    rerender(
      <ChatroomListingProvider>
        <GlobalNotificationListener />
      </ChatroomListingProvider>
    );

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
      { chatroomId: CHILD_ID, hasUnread: true, hasUnreadHandoff: true },
    ];

    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStart).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task'),
    ];
    rerender(
      <ChatroomListingProvider>
        <GlobalNotificationListener />
      </ChatroomListingProvider>
    );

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
      { chatroomId: CHILD_ID, hasUnread: true, hasUnreadHandoff: true },
    ];
    rerender(
      <ChatroomListingProvider>
        <GlobalNotificationListener />
      </ChatroomListingProvider>
    );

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

  it('notifies and plays sound when a main room handoff transitions false to true', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
    ];

    const { rerender } = renderListener();

    expect(swPostMessage).not.toHaveBeenCalled();

    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: MAIN_ID, hasUnread: true, hasUnreadHandoff: true },
    ];
    rerender(
      <ChatroomListingProvider>
        <GlobalNotificationListener />
      </ChatroomListingProvider>
    );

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
  });

  it('notifies with the masked branch of a sensitive child while privacy mode is on', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild(CHILD_ID, 'Child task', SENSITIVE_CHILD),
    ];
    const { rerender } = renderListenerWithPrivacy();

    setChildUnread(true);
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

    setChildUnread(true);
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

    setChildUnread(true);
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
        { chatroomId: MAIN_ID, hasUnread: true, hasUnreadHandoff: true },
      ];
      rerender(
        <ChatroomListingProvider>
          <GlobalNotificationListener />
        </ChatroomListingProvider>
      );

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
});
