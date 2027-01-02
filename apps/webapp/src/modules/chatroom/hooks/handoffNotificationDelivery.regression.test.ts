/**
 * Regression evidence for the reported defects:
 *  1. Notification sound never plays when the browser holds the AudioContext
 *     suspended (autoplay policy / background tab).
 *  2. One handoff in the open, hidden chatroom fires both notification paths
 *     and plays the sound twice.
 *  3. A second handoff in a chatroom whose previous handoff is still unread
 *     produces no notification (transition-only detection).
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGlobalHandoffNotification } from './useGlobalHandoffNotification';
import { GlobalNotificationListener } from '../components/GlobalNotificationListener';
import { ChatroomListingProvider } from '../context/ChatroomListingContext';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';
import { ConversationPanel } from '../features/conversation/ConversationPanel';
import type * as UseConversationModule from '../features/conversation/hooks/useConversation';
import { mapMessageToTimelineEvent } from '../timeline/mapMessageToTimelineEvent';
import type { TimelineEvent } from '../timeline/types';

// ─── External dependency mocks for the live mount path ───────────────────────

const { mockUseConversation, sessionQueryMocks } = vi.hoisted(() => ({
  mockUseConversation: vi.fn(),
  sessionQueryMocks: {} as Record<string, unknown>,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/app',
  useRouter: () => ({ replace: vi.fn() }),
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
    return sessionQueryMocks[name];
  },
}));

vi.mock('../features/conversation/hooks/useConversation', () => ({
  useConversation: (...args: unknown[]) => mockUseConversation(...args),
}));

vi.mock('../features/conversation/ConversationMessageList', async () => {
  const { createElement } = await import('react');
  return {
    ConversationMessageList: ({ events }: { events: { id: string }[] }) =>
      createElement(
        'div',
        { 'data-testid': 'open-chatroom-messages' },
        events.map((event) => event.id).join(',')
      ),
  };
});

vi.mock('../features/conversation/PageNavigator', () => ({
  PageNavigator: () => null,
}));

vi.mock('../components/QueuedMessagesIndicator', () => ({
  QueuedMessagesIndicator: () => null,
}));

vi.mock('../components/timeline/ComposerPreflightBar', () => ({
  ComposerPreflightBar: () => null,
}));

// ─── AudioContext spy ────────────────────────────────────────────────────────

let oscillatorStarts = 0;
let audioEvents: string[] = [];

class SuspendedAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {
    audioEvents.push('resume');
    this.state = 'running';
  });
  close = vi.fn();

  createOscillator() {
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(() => {
        audioEvents.push('oscillator-start');
        oscillatorStarts += 1;
      }),
      stop: vi.fn(),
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
}

// ─── Notification / Service Worker mocks ─────────────────────────────────────

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn().mockResolvedValue('granted' as const);
}

const swPostMessage = vi.fn();

function enableServiceWorker() {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller: { postMessage: swPostMessage },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      register: vi.fn().mockResolvedValue({}),
    },
  });
}

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

// ─── Listing and conversation fixtures ───────────────────────────────────────

const MAIN_ID = 'main-1';
const BASE_PAGE_STARTED_AT = new Date('2026-01-01T00:00:00.000Z').getTime();
let PAGE_STARTED_AT = BASE_PAGE_STARTED_AT;
let testClockOffset = 0;

type ConversationState = ReturnType<typeof UseConversationModule.useConversation>;

/** A Convex `Id` is a branded string; a fixture has no database to mint one. */
const markerId = (id: string) => id as Id<'chatroom_messages'>;

function mainRoom() {
  return {
    _id: MAIN_ID,
    _creationTime: 0,
    status: 'active' as const,
    name: 'Main task',
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
    lastActivityAt: 0,
    sensitive: false,
  };
}

function messageEvent(id: string, content: string, creationTime: number): TimelineEvent {
  return mapMessageToTimelineEvent({
    _id: markerId(id),
    type: 'message',
    senderRole: 'user',
    content,
    _creationTime: creationTime,
  });
}

function conversationState(events: TimelineEvent[]): ConversationState {
  return {
    events,
    messages: [],
    pageNav: undefined,
    pageKind: 'session',
    isLoading: false,
    isLoadingMore: false,
    canLoadMore: false,
    loadMore: vi.fn(),
    goToPrevPage: vi.fn(),
    goToNextPage: vi.fn(),
    goToLatestPage: vi.fn(),
    hasPrevPage: false,
    hasNextPage: false,
    isOnLatestPage: true,
    pageId: markerId('marker-1'),
  };
}

/** The app shell global listener and the open chatroom panel in one tree. */
function openChatroomUi() {
  return createElement(
    ChatroomListingProvider,
    null,
    createElement(GlobalNotificationListener),
    createElement(ConversationPanel, { chatroomId: MAIN_ID })
  );
}

beforeEach(() => {
  // The shared audio module keeps the last played time across tests in this file.
  testClockOffset += 24 * 60 * 60 * 1000;
  PAGE_STARTED_AT = BASE_PAGE_STARTED_AT + testClockOffset;
  vi.useFakeTimers();
  vi.setSystemTime(PAGE_STARTED_AT);
  oscillatorStarts = 0;
  audioEvents = [];
  swPostMessage.mockClear();
  MockNotification.permission = 'granted';
  MockNotification.requestPermission.mockClear();

  // The single-note profile keeps one oscillator start per played sound.
  localStorage.setItem(
    'chatroom:notification-sound-settings',
    JSON.stringify({ muted: false, profile: 'subtle', volume: 0.75 })
  );

  sessionQueryMocks['chatrooms:listByUser'] = [mainRoom()];
  sessionQueryMocks['chatrooms:listFavoriteIds'] = [MAIN_ID];
  sessionQueryMocks['chatrooms:listUnreadStatus'] = [
    { chatroomId: MAIN_ID, hasUnread: false, hasUnreadHandoff: false },
  ];
  sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];

  enableServiceWorker();
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: SuspendedAudioContext,
  });
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: MockNotification,
  });
  setDocumentHidden(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('handoff notification delivery regressions', () => {
  it('resumes a suspended AudioContext before scheduling the sound', async () => {
    // Import a fresh copy so the shared audio module starts without a context.
    vi.resetModules();
    const { playNotificationSound } = await import('../utils/playNotificationSound');

    playNotificationSound();

    expect(audioEvents).toEqual(['resume', 'oscillator-start']);
  });

  it('fires one notification and one sound for a handoff in the open, hidden chatroom', () => {
    setDocumentHidden(true);
    mockUseConversation.mockReturnValue(conversationState([]));

    const { rerender } = render(openChatroomUi());
    expect(swPostMessage).not.toHaveBeenCalled();
    expect(oscillatorStarts).toBe(0);

    // A handoff completes in the open room: the open panel renders the handoff
    // message and the listing advances the room's handoff event marker.
    mockUseConversation.mockReturnValue(
      conversationState([messageEvent('handoff-1', 'Tasks complete', PAGE_STARTED_AT + 1000)])
    );
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      {
        chatroomId: MAIN_ID,
        hasUnread: true,
        hasUnreadHandoff: true,
        handoffEventAt: PAGE_STARTED_AT + 1000,
      },
    ];
    rerender(openChatroomUi());

    expect(screen.getByTestId('open-chatroom-messages').textContent).toBe('handoff-1');
    expect(swPostMessage).toHaveBeenCalledTimes(1);
    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Main task',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-main-1',
        chatroomId: MAIN_ID,
      },
    });
    expect(oscillatorStarts).toBe(1);
  });

  it('notifies again when a second handoff completes while the previous handoff is still unread', () => {
    const pageStartedAt = Date.now();

    const initialTargets: HandoffNotificationTarget[] = [
      { _id: 'room-1', type: 'main', name: 'Room', hasUnreadHandoff: false },
    ];
    const { rerender } = renderHook(
      ({ targets }: { targets: HandoffNotificationTarget[] }) =>
        useGlobalHandoffNotification(targets),
      { initialProps: { targets: initialTargets } }
    );

    // First handoff completes: the marker advances past page start.
    rerender({
      targets: [
        {
          _id: 'room-1',
          type: 'main',
          name: 'Room',
          hasUnreadHandoff: true,
          handoffEventAt: pageStartedAt + 1,
        },
      ],
    });
    expect(swPostMessage).toHaveBeenCalledTimes(1);

    // Second handoff completes in the same room while the first stays unread.
    // The backend leaves hasUnreadHandoff true and advances handoffEventAt.
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    rerender({
      targets: [
        {
          _id: 'room-1',
          type: 'main',
          name: 'Room',
          hasUnreadHandoff: true,
          handoffEventAt: pageStartedAt + 4001,
        },
      ],
    });

    expect(swPostMessage).toHaveBeenCalledTimes(2);
    expect(oscillatorStarts).toBe(2);
  });
});
