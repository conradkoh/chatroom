/**
 * End-to-end send scroll: real MessageInput → registered conversation navigation action
 * → ConversationPanel → ConversationMessageList scroll position.
 * The conversation page state, the Convex queries, and the timeline row renderer are stubs.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useRef } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConversationNavigationActions } from './ConversationPanel';
import type * as UseConversationModule from './hooks/useConversation';
import { AttachmentsProvider } from '../../attachments';
import { MessageInput } from '../../components/MessageInput';
import { ChatroomMessagesPanel } from '../../components/timeline/ChatroomMessagesPanel';
import { StartInNewSessionPreferenceProvider } from '../../hooks/useStartInNewSessionPreference';
import { mapMessageToTimelineEvent } from '../../timeline/mapMessageToTimelineEvent';
import type { TimelineEvent } from '../../timeline/types';

const mockUseConversation = vi.fn();
const mockSendMessage = vi.fn();

vi.mock('convex/react', () => ({
  useConvex: () => ({ query: async () => ({ activeTeam: null, workspaceCount: 0, offers: [] }) }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mockSendMessage,
  useSessionId: () => ['test-session'],
  useSessionQuery: () => undefined,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    messages: { sendMessage: 'messages:sendMessage' },
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
  },
}));

vi.mock('./hooks/useConversation', () => ({
  useConversation: (...args: unknown[]) => mockUseConversation(...args),
}));

vi.mock('../../hooks/useHandoffNotification', () => ({
  useHandoffNotification: vi.fn(),
}));

vi.mock('../../hooks/useConversationMode', () => ({
  useConversationMode: () => ({
    mode: 'code',
    setMode: vi.fn(),
    hasUserSelected: false,
  }),
}));

vi.mock('../../hooks/useTriggerAutocomplete', () => ({
  useTriggerAutocomplete: () => ({
    state: { visible: false, results: [], selectedIndex: 0, position: null },
    handleInputChange: vi.fn(),
    handleKeyDown: vi.fn(() => false),
    handleSelect: vi.fn(),
    setSelectedIndex: vi.fn(),
  }),
}));

vi.mock('../../components/FileReferenceAutocomplete', () => ({
  FileReferenceAutocomplete: () => null,
}));

vi.mock('../../hooks/useChatInputFileDrop', () => ({
  useChatInputFileDrop: () => ({
    uploadJobs: [],
    isDragging: false,
    handleDragEnter: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDragOver: vi.fn(),
    handleDrop: vi.fn(),
    fileInputRef: { current: null },
    handleAttachClick: vi.fn(),
    handleFileInputChange: vi.fn(),
    handlePaste: vi.fn(),
    attachFiles: vi.fn(),
  }),
}));

vi.mock('../../hooks/useFileReferenceAutocomplete', () => ({
  useFileReferenceAutocomplete: ({ onTextChange }: { onTextChange: (v: string) => void }) => ({
    autocompleteState: {
      visible: false,
      results: [],
      selectedIndex: 0,
      position: { top: 0, left: 0 },
    },
    handleTextareaChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      onTextChange(e.target.value);
    },
    handleAutocompleteKeyDown: vi.fn(() => false),
    handleFileSelect: vi.fn(),
    setSelectedIndex: vi.fn(),
  }),
}));

vi.mock('../../utils/pendingComposerFocus', () => ({
  takePendingComposerFocus: () => false,
}));

vi.mock('../../workspace/files/workspaceFileTreeAutocompleteVisible', () => ({
  setFileTreeAutocompleteVisible: vi.fn(),
}));

vi.mock('../../components/timeline/ComposerPreflightBar', () => ({
  ComposerPreflightBar: () => <div data-testid="composer-preflight-bar" />,
}));

vi.mock('../../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({
    chatrooms: [{ _id: 'room-1', name: 'Foo', teamName: 'Duo' }],
    isLoading: false,
    handoffNotificationTargets: [],
  }),
}));

vi.mock('../../components/QueuedMessagesIndicator', () => ({
  QueuedMessagesIndicator: () => <div data-testid="queued-messages-indicator" />,
}));

vi.mock('../../components/timeline/TimelineEventRow', () => ({
  TimelineEventRow: ({ event }: { event: { id: string; message: { content: string } } }) => (
    <div data-testid={`event-row-${event.id}`}>{event.message.content}</div>
  ),
}));

type ConversationState = ReturnType<typeof UseConversationModule.useConversation>;

/** A Convex `Id` is a branded string; a fixture has no database to mint one. */
const markerId = (id: string) => id as Id<'chatroom_messages'>;

function makeEvent(id: string, content: string, creationTime: number): TimelineEvent {
  return mapMessageToTimelineEvent({
    _id: id,
    type: 'message',
    senderRole: 'user',
    content,
    _creationTime: creationTime,
  });
}

function pageState(overrides: Partial<ConversationState>): ConversationState {
  return {
    events: [],
    messages: [],
    pageNav: undefined,
    pageKind: 'session',
    isLoading: false,
    isLoadingMore: false,
    canLoadMore: false,
    loadMore: vi.fn(),
    hasPrevPage: false,
    hasNextPage: false,
    isOnLatestPage: true,
    pageId: markerId('marker-latest'),
    goToPrevPage: vi.fn(),
    goToNextPage: vi.fn(),
    goToLatestPage: vi.fn(),
    ...overrides,
  };
}

function MessagesViewHarness() {
  const navigationRef = useRef<ConversationNavigationActions | null>(null);
  const registerNavigation = useCallback((actions: ConversationNavigationActions) => {
    navigationRef.current = actions;
  }, []);
  return (
    <ChatroomMessagesPanel
      chatroomId="room-1"
      onRegisterConversationNavigation={registerNavigation}
      footer={
        <MessageInput
          chatroomId="room-1"
          onMessageSent={() => navigationRef.current?.goToLatestPageAfterSend()}
        />
      }
    />
  );
}

function renderMessagesView() {
  return render(
    <AttachmentsProvider>
      <StartInNewSessionPreferenceProvider>
        <MessagesViewHarness />
      </StartInNewSessionPreferenceProvider>
    </AttachmentsProvider>
  );
}

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

describe('conversation send scroll', () => {
  let container: { clientHeight: number; scrollHeight: number; scrollTop: number };
  const originalDescriptors = {
    scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight'),
    clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight'),
    scrollTop: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop'),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockSendMessage.mockResolvedValue('msg-sent');
    container = { clientHeight: 400, scrollHeight: 1200, scrollTop: 0 };
    const isList = (el: HTMLElement) => el.dataset.testid === 'conversation-message-list';
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return isList(this) ? container.scrollHeight : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return isList(this) ? container.clientHeight : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return isList(this) ? container.scrollTop : 0;
      },
      set(this: HTMLElement, value: number) {
        if (isList(this)) container.scrollTop = value;
      },
    });
  });

  afterEach(() => {
    for (const key of ['scrollHeight', 'clientHeight', 'scrollTop'] as const) {
      const descriptor = originalDescriptors[key];
      if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
    }
  });

  function listEl() {
    return document.querySelector<HTMLElement>('[data-testid="conversation-message-list"]')!;
  }

  function sendMessage(text: string) {
    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: text } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
  }

  it('pins the feed to the bottom and stays pinned when the user sends from a scrolled-up latest page', async () => {
    let state = pageState({ events: [makeEvent('msg-1', 'hello', 100)] });
    mockUseConversation.mockImplementation(() => state);
    const { rerender } = renderMessagesView();

    container.scrollTop = 100;
    fireEvent.scroll(listEl());
    expect(
      document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
    ).not.toBeNull();

    sendMessage('new message');

    await waitFor(() => expect(container.scrollTop).toBe(800));
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();

    container.scrollHeight = 1400;
    state = pageState({
      events: [makeEvent('msg-1', 'hello', 100), makeEvent('msg-2', 'new message', 200)],
    });
    rerender(
      <AttachmentsProvider>
        <StartInNewSessionPreferenceProvider>
          <MessagesViewHarness />
        </StartInNewSessionPreferenceProvider>
      </AttachmentsProvider>
    );

    await waitFor(() => expect(container.scrollTop).toBe(1000));
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });

  it('lands at the bottom of the latest page after a send from an older session page', async () => {
    const goToLatestPage = vi.fn();
    let state = pageState({
      events: [makeEvent('old-1', 'old message', 100)],
      pageId: markerId('marker-old'),
      hasPrevPage: true,
      isOnLatestPage: false,
      goToLatestPage,
    });
    container.scrollHeight = 800;
    mockUseConversation.mockImplementation(() => state);
    const { rerender } = renderMessagesView();

    sendMessage('continue message');

    await waitFor(() => expect(goToLatestPage).toHaveBeenCalled());
    expect(mockSendMessage).toHaveBeenCalledTimes(1);

    container.scrollHeight = 1200;
    state = pageState({
      events: [makeEvent('old-1', 'old message', 100)],
      pageId: markerId('marker-latest'),
      isLoading: true,
      hasPrevPage: true,
      isOnLatestPage: true,
      goToLatestPage,
    });
    rerender(
      <AttachmentsProvider>
        <StartInNewSessionPreferenceProvider>
          <MessagesViewHarness />
        </StartInNewSessionPreferenceProvider>
      </AttachmentsProvider>
    );

    state = pageState({
      events: [makeEvent('latest-1', 'hello', 150), makeEvent('latest-2', 'continue message', 200)],
      pageId: markerId('marker-latest'),
      hasPrevPage: true,
      isOnLatestPage: true,
      goToLatestPage,
    });
    rerender(
      <AttachmentsProvider>
        <StartInNewSessionPreferenceProvider>
          <MessagesViewHarness />
        </StartInNewSessionPreferenceProvider>
      </AttachmentsProvider>
    );

    await waitFor(() => expect(container.scrollTop).toBe(800));
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });
});
