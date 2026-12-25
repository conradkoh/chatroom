import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConversationPanel } from './ConversationPanel';

const mockUseConversation = vi.fn();
const mockUseHandoffNotification = vi.fn();
const { mockComposerPreflightBar, listingState } = vi.hoisted(() => ({
  mockComposerPreflightBar: vi.fn(),
  listingState: {
    targets: [] as {
      _id: string;
      name?: string;
      teamName?: string;
      hasUnreadHandoff: boolean;
    }[],
  },
}));

const PREV_NAME = 'Previous session page';
const JUMP_NAME = 'Jump to latest session page';
const NEXT_NAME = 'Next session page';

vi.mock('./hooks/useConversation', () => ({
  useConversation: (...args: unknown[]) => mockUseConversation(...args),
}));

vi.mock('../../hooks/useHandoffNotification', () => ({
  useHandoffNotification: (...args: unknown[]) => mockUseHandoffNotification(...args),
}));

vi.mock('../../components/timeline/ComposerPreflightBar', () => ({
  ComposerPreflightBar: (props: unknown) => {
    mockComposerPreflightBar(props);
    return <div data-testid="composer-preflight-bar" />;
  },
}));

vi.mock('../../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({
    chatrooms: [{ _id: 'room-1', name: 'Foo', teamName: 'Duo' }],
    isLoading: false,
    handoffNotificationTargets: listingState.targets,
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

describe('ConversationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listingState.targets = [
      { _id: 'room-1', name: 'Foo', teamName: 'Duo', hasUnreadHandoff: false },
    ];
    mockUseConversation.mockReturnValue({
      events: [],
      messages: [],
      pageNav: null,
      pageKind: 'session',
      isLoading: false,
      isLoadingMore: false,
      canLoadMore: false,
      loadMore: vi.fn(),
      goToPrevPage: vi.fn(),
      goToNextPage: vi.fn(),
      hasPrevPage: false,
      hasNextPage: false,
      isOnLatestPage: true,
      pageId: 'marker-1',
      goToLatestPage: vi.fn(),
    });
  });

  it('renders the session navigator and loader during loading state', () => {
    mockUseConversation.mockReturnValue({
      events: [],
      messages: [],
      pageNav: null,
      pageKind: 'session',
      isLoading: true,
      hasPrevPage: true,
      hasNextPage: false,
      isOnLatestPage: false,
      pageId: 'marker-1',
      goToPrevPage: vi.fn(),
      goToNextPage: vi.fn(),
      goToLatestPage: vi.fn(),
    });

    render(<ConversationPanel chatroomId="room-1" />);

    expect(screen.getByTestId('conversation-page-navigator')).toBeDefined();
    expect(screen.getByRole('status')).toBeDefined();
    expect((screen.getByRole('button', { name: PREV_NAME }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect((screen.getByRole('button', { name: JUMP_NAME }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect((screen.getByRole('button', { name: NEXT_NAME }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId('conversation-page-label').textContent).toBe('Session');
  });

  it('renders the session names and band with jump to latest disabled on the latest page', () => {
    render(<ConversationPanel chatroomId="room-1" />);

    expect(screen.getByTestId('conversation-page-navigator')).toBeDefined();
    const jumpButton = screen.getByRole('button', { name: JUMP_NAME });
    expect((jumpButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: PREV_NAME })).toBeDefined();
    expect(screen.getByRole('button', { name: NEXT_NAME })).toBeDefined();
    expect(screen.queryByLabelText('Previous user message')).toBeNull();
    expect(screen.queryByLabelText('Next user message')).toBeNull();
    expect(screen.getByTestId('conversation-page-label').textContent).toBe('Session');
  });

  it('renders the pre-session band label', () => {
    mockUseConversation.mockReturnValue({
      events: [],
      messages: [],
      pageNav: null,
      pageKind: 'pre-session',
      isLoading: false,
      hasPrevPage: false,
      hasNextPage: true,
      isOnLatestPage: false,
      pageId: 'pre-session',
      goToPrevPage: vi.fn(),
      goToNextPage: vi.fn(),
      goToLatestPage: vi.fn(),
    });

    render(<ConversationPanel chatroomId="room-1" />);

    expect(screen.getByTestId('conversation-page-label').textContent).toBe('Before first session');
    expect((screen.getByRole('button', { name: PREV_NAME }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect((screen.getByRole('button', { name: NEXT_NAME }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect((screen.getByRole('button', { name: JUMP_NAME }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('renders the empty chatroom state with disabled controls and an empty band', () => {
    mockUseConversation.mockReturnValue({
      events: [],
      messages: [],
      pageNav: null,
      pageKind: 'none',
      isLoading: false,
      hasPrevPage: false,
      hasNextPage: false,
      isOnLatestPage: true,
      pageId: null,
      goToPrevPage: vi.fn(),
      goToNextPage: vi.fn(),
      goToLatestPage: vi.fn(),
    });

    render(<ConversationPanel chatroomId="room-1" />);

    expect(screen.getByText('No messages yet')).toBeDefined();
    expect(screen.getByTestId('conversation-page-label').textContent).toBe('');
    for (const name of [PREV_NAME, JUMP_NAME, NEXT_NAME]) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('renders message list and navigator with page preview', () => {
    mockUseConversation.mockReturnValue({
      events: [
        {
          id: 'msg-1',
          kind: 'user_message' as const,
          creationTime: 100,
          message: { _id: 'msg-1', content: 'hello' },
        },
      ],
      messages: [{ _id: 'msg-1', content: 'hello' }],
      pageNav: {
        sessions: [
          { sessionId: 'marker-1', startedAt: 100, endExclusive: null, contentPreview: 'hello' },
        ],
        selectedSessionId: 'marker-1',
        prevSessionId: null,
        nextSessionId: null,
        hasTimelineMessages: true,
        preSession: null,
      },
      pageKind: 'session',
      pageId: 'marker-1',
      isLoading: false,
      hasPrevPage: false,
      hasNextPage: false,
      isOnLatestPage: true,
    });

    render(<ConversationPanel chatroomId="room-1" />);

    expect(screen.getByTestId('conversation-page-navigator')).toBeDefined();
    expect(screen.getByTestId('event-row-msg-1')).toBeDefined();
    expect(screen.getByTestId('conversation-page-label').textContent).toBe('Session');
  });

  it('disables arrow buttons at bounds', () => {
    render(<ConversationPanel chatroomId="room-1" />);

    const prevButton = screen.getByRole('button', { name: PREV_NAME });
    const nextButton = screen.getByRole('button', { name: NEXT_NAME });
    expect((prevButton as HTMLButtonElement).disabled).toBe(true);
    expect((nextButton as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables arrow buttons when pages exist', () => {
    mockUseConversation.mockReturnValue({
      events: [],
      messages: [],
      pageNav: {
        sessions: [
          { sessionId: 'marker-1', startedAt: 100, endExclusive: 200, contentPreview: 'middle' },
        ],
        selectedSessionId: 'marker-1',
        prevSessionId: 'marker-prev',
        nextSessionId: 'marker-next',
        hasTimelineMessages: true,
        preSession: null,
      },
      pageKind: 'session',
      pageId: 'marker-1',
      isLoading: false,
      hasPrevPage: true,
      hasNextPage: true,
      isOnLatestPage: false,
    });

    render(<ConversationPanel chatroomId="room-1" />);

    const prevButton = screen.getByRole('button', { name: PREV_NAME });
    const nextButton = screen.getByRole('button', { name: NEXT_NAME });
    expect((prevButton as HTMLButtonElement).disabled).toBe(false);
    expect((nextButton as HTMLButtonElement).disabled).toBe(false);
  });

  it('registers conversation navigation actions on mount', () => {
    const goToLatestPage = vi.fn();
    const onRegisterConversationNavigation = vi.fn();
    mockUseConversation.mockReturnValue({
      events: [],
      messages: [],
      pageNav: null,
      pageKind: 'session',
      isLoading: false,
      hasPrevPage: false,
      hasNextPage: false,
      goToPrevPage: vi.fn(),
      goToNextPage: vi.fn(),
      pageId: 'marker-1',
      goToLatestPage,
    });

    render(
      <ConversationPanel
        chatroomId="room-1"
        onRegisterConversationNavigation={onRegisterConversationNavigation}
      />
    );

    expect(onRegisterConversationNavigation).toHaveBeenCalledWith({
      goToLatestPage,
      goToLatestPageAfterSend: expect.any(Function),
    });
  });

  it('pins the latest page feed to the bottom after a send from an older page', () => {
    const originalScrollHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollHeight'
    );
    const originalClientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientHeight'
    );
    const originalScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop');
    const container = { clientHeight: 400, scrollHeight: 800, scrollTop: 0 };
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

    const oldPage = {
      events: [
        {
          id: 'old-1',
          kind: 'user_message' as const,
          creationTime: 100,
          message: { _id: 'old-1', content: 'old' },
        },
      ],
      messages: [],
      pageNav: null,
      pageKind: 'session',
      isLoading: false,
      hasPrevPage: true,
      hasNextPage: false,
      isOnLatestPage: false,
      pageId: 'marker-old',
      goToPrevPage: vi.fn(),
      goToNextPage: vi.fn(),
      goToLatestPage: vi.fn(),
    };
    const latestPage = {
      ...oldPage,
      events: [
        {
          id: 'latest-1',
          kind: 'user_message' as const,
          creationTime: 200,
          message: { _id: 'latest-1', content: 'latest' },
        },
        {
          id: 'latest-2',
          kind: 'user_message' as const,
          creationTime: 300,
          message: { _id: 'latest-2', content: 'sent' },
        },
      ],
      hasPrevPage: true,
      isOnLatestPage: true,
      pageId: 'marker-latest',
    };

    try {
      let actions: { goToLatestPageAfterSend: () => void } | null = null;
      let state = oldPage;
      mockUseConversation.mockImplementation(() => state);
      const { rerender } = render(
        <ConversationPanel
          chatroomId="room-1"
          onRegisterConversationNavigation={(registered) => {
            actions = registered;
          }}
        />
      );

      act(() => {
        actions?.goToLatestPageAfterSend();
      });
      state = { ...latestPage, isLoading: true };
      rerender(
        <ConversationPanel
          chatroomId="room-1"
          onRegisterConversationNavigation={(registered) => {
            actions = registered;
          }}
        />
      );
      expect(screen.getByRole('status')).toBeDefined();

      state = latestPage;
      rerender(
        <ConversationPanel
          chatroomId="room-1"
          onRegisterConversationNavigation={(registered) => {
            actions = registered;
          }}
        />
      );

      expect(container.scrollTop).toBe(400);
      expect(
        document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
      ).toBeNull();
    } finally {
      if (originalScrollHeight) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
      }
      if (originalClientHeight) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
      }
      if (originalScrollTop) {
        Object.defineProperty(HTMLElement.prototype, 'scrollTop', originalScrollTop);
      }
    }
  });

  it('passes the matching chatroom to useHandoffNotification', () => {
    render(<ConversationPanel chatroomId="room-1" />);

    expect(mockUseHandoffNotification).toHaveBeenCalledWith(
      expect.anything(),
      'room-1',
      expect.objectContaining({ name: 'Foo' })
    );
  });

  it('passes the child name to useHandoffNotification for an ephemeral child', () => {
    listingState.targets = [
      { _id: 'room-1', name: 'Foo', teamName: 'Duo', hasUnreadHandoff: false },
      { _id: 'child-1', name: 'Child task', hasUnreadHandoff: false },
    ];
    render(<ConversationPanel chatroomId="child-1" />);

    expect(mockUseHandoffNotification).toHaveBeenCalledWith(
      expect.anything(),
      'child-1',
      expect.objectContaining({ name: 'Child task' })
    );
  });

  it('forwards onRequestComposerFocus to ComposerPreflightBar', () => {
    const onRequestComposerFocus = vi.fn();
    render(
      <ConversationPanel chatroomId="room-1" onRequestComposerFocus={onRequestComposerFocus} />
    );

    expect(mockComposerPreflightBar).toHaveBeenCalledWith(
      expect.objectContaining({ onRequestComposerFocus })
    );
  });
});
