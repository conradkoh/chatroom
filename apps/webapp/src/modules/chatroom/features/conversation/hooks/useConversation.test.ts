import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useConversation } from './useConversation';

const mockUsePaginatedQuery = vi.fn();
const mockUseSessionQuery = vi.fn();
const mockUseSessionId = vi.fn(() => ['session-1']);

vi.mock('convex/react', () => ({
  usePaginatedQuery: (...args: unknown[]) => mockUsePaginatedQuery(...args),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => mockUseSessionId(),
  useSessionQuery: (...args: unknown[]) => mockUseSessionQuery(...args),
}));

vi.mock('../../../timeline/mapMessageToTimelineEvent', async () => {
  const actual = (await vi.importActual('../../../timeline/mapMessageToTimelineEvent')) as {
    mapMessageToTimelineEvent: (
      message: never,
      handoffDurationMs?: number,
      handoffDurationSlow?: boolean
    ) => unknown;
  };
  return { mapMessageToTimelineEvent: vi.fn(actual.mapMessageToTimelineEvent) };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    conversation: {
      listSessions: 'listSessions',
      listSessionMessages: 'listSessionMessages',
      listPreSessionMessages: 'listPreSessionMessages',
      getLatestTimelineCreationTime: 'getLatestTimelineCreationTime',
      subscribePageTail: 'subscribePageTail',
    },
  },
}));

const baseResults = [
  { _id: 'msg-1', type: 'message', senderRole: 'user', content: 'hello', _creationTime: 100 },
  { _id: 'msg-2', type: 'message', senderRole: 'builder', content: 'reply', _creationTime: 101 },
];

/** The default `getLatestTimelineCreationTime` answer: the newest row of `baseResults`. */
const LATEST_CREATION_TIME = 101;

const sessionWindowResult = {
  sessions: [
    { sessionId: 'marker-1', startedAt: 100, endExclusive: null, contentPreview: 'hello' },
  ],
  selectedSessionId: 'marker-1',
  prevSessionId: null,
  nextSessionId: null,
  hasTimelineMessages: true,
  preSession: null,
};

function mockSessionQueryForWindow(
  sessionWindow: unknown,
  latestCreationTime: number | null = LATEST_CREATION_TIME
) {
  mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
    if (queryRef === 'subscribePageTail') {
      if (args === 'skip') return undefined;
      return null;
    }
    if (queryRef === 'getLatestTimelineCreationTime') {
      if (args === 'skip') return undefined;
      return latestCreationTime;
    }
    return sessionWindow;
  });
}

function lastQueryArgs(queryRef: string) {
  return mockUseSessionQuery.mock.calls
    .filter((call) => call[0] === queryRef)
    .map((call) => call[1])
    .at(-1);
}

function lastPaginatedCall(queryRef: string) {
  return mockUsePaginatedQuery.mock.calls.filter((call) => call[0] === queryRef).at(-1);
}

describe('useConversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseSessionId.mockReturnValue(['session-1']);
    mockSessionQueryForWindow(sessionWindowResult);
    mockUsePaginatedQuery.mockReturnValue({
      results: baseResults,
      status: 'Exhausted',
      loadMore: vi.fn(),
    });
  });

  it('loads the session window and paginated messages on mount', () => {
    const { result } = renderHook(() => useConversation('room-1'));

    expect(mockUseSessionQuery).toHaveBeenCalledWith('listSessions', {
      chatroomId: 'room-1',
      fallbackToLatest: true,
    });
    expect(mockUsePaginatedQuery).toHaveBeenCalledWith(
      'listSessionMessages',
      {
        chatroomId: 'room-1',
        sessionId: 'session-1',
        sessionMarkerId: 'marker-1',
        endExclusive: null,
        newestFirst: true,
        newestCreationTime: LATEST_CREATION_TIME,
      },
      { initialNumItems: 50 }
    );
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-1');
    expect(result.current.events).toHaveLength(2);
    expect(result.current.isOnLatestPage).toBe(true);
    expect(result.current.hasPrevPage).toBe(false);
    expect(result.current.hasNextPage).toBe(false);
  });

  it('returns pageKind none for an empty chatroom', () => {
    mockSessionQueryForWindow({
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: false,
      preSession: null,
    });
    mockUsePaginatedQuery.mockReturnValue({
      results: [],
      status: 'LoadingFirstPage',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.pageKind).toBe('none');
    expect(result.current.pageId).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.events).toHaveLength(0);
    expect(result.current.hasPrevPage).toBe(false);
    expect(result.current.hasNextPage).toBe(false);
    expect(result.current.isOnLatestPage).toBe(true);
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toBe('skip');
    expect(lastPaginatedCall('listPreSessionMessages')?.[1]).toBe('skip');
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
  });

  it('selects the pre-session page as the only page when rows exist and no marker does', () => {
    mockSessionQueryForWindow({
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: { endExclusive: null, nextSessionId: null },
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.pageKind).toBe('pre-session');
    expect(result.current.pageId).toBe('pre-session');
    expect(result.current.isOnLatestPage).toBe(true);
    expect(result.current.hasPrevPage).toBe(false);
    expect(result.current.hasNextPage).toBe(false);
    expect(lastPaginatedCall('listPreSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      endExclusive: null,
      newestFirst: true,
      newestCreationTime: LATEST_CREATION_TIME,
    });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toBe('skip');
  });

  it('returns pageKind none and isLoading true while the session window loads', () => {
    mockUseSessionQuery.mockReturnValue(undefined);
    mockUsePaginatedQuery.mockReturnValue({
      results: [],
      status: 'LoadingFirstPage',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.pageKind).toBe('none');
    expect(result.current.pageId).toBeNull();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isOnLatestPage).toBe(true);
    expect(result.current.hasPrevPage).toBe(false);
    expect(result.current.hasNextPage).toBe(false);
    // The newest-time read starts with `listSessions`, not after it resolves.
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
  });

  it('skips queries when session is missing', () => {
    mockUseSessionId.mockReturnValue([undefined as unknown as string]);
    mockUseSessionQuery.mockReturnValue(undefined);
    mockUsePaginatedQuery.mockReturnValue({
      results: [],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });
    const { result } = renderHook(() => useConversation('room-1'));

    expect(mockUseSessionQuery).toHaveBeenCalledWith('listSessions', 'skip');
    expect(mockUseSessionQuery).toHaveBeenCalledWith('getLatestTimelineCreationTime', 'skip');
    expect(result.current.events).toHaveLength(0);
    expect(result.current.pageNav).toBeUndefined();
    expect(result.current.pageKind).toBe('none');
    expect(result.current.pageId).toBeNull();
  });

  it('exposes session nav state including prev/next and endExclusive', () => {
    const windowsBySelection: Record<string, unknown> = {
      latest: {
        sessions: [
          { sessionId: 'marker-mid', startedAt: 150, endExclusive: 200, contentPreview: 'middle' },
        ],
        selectedSessionId: 'marker-mid',
        prevSessionId: 'marker-old',
        nextSessionId: 'marker-new',
        hasTimelineMessages: true,
        preSession: null,
      },
      'marker-old': {
        sessions: [
          { sessionId: 'marker-old', startedAt: 100, endExclusive: 150, contentPreview: 'old' },
        ],
        selectedSessionId: 'marker-old',
        prevSessionId: null,
        nextSessionId: 'marker-mid',
        hasTimelineMessages: true,
        preSession: null,
      },
    };
    mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
      if (queryRef === 'subscribePageTail') {
        if (args === 'skip') return undefined;
        return null;
      }
      if (queryRef === 'getLatestTimelineCreationTime') {
        if (args === 'skip') return undefined;
        return 250;
      }
      if (args === 'skip') return undefined;
      const selection =
        (args as { selectedSessionMarkerId?: string }).selectedSessionMarkerId ?? 'latest';
      return windowsBySelection[selection] ?? windowsBySelection.latest;
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-mid');
    expect(result.current.hasPrevPage).toBe(true);
    expect(result.current.hasNextPage).toBe(true);
    // The served session has an endExclusive, so it is not the open latest session.
    expect(result.current.isOnLatestPage).toBe(false);

    act(() => {
      result.current.goToPrevPage();
    });

    expect(lastQueryArgs('listSessions')).toEqual({
      chatroomId: 'room-1',
      fallbackToLatest: true,
      selectedSessionMarkerId: 'marker-old',
    });
    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-old');
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-old',
      endExclusive: 150,
      newestFirst: true,
    });
  });

  it('flows the session endExclusive into listSessionMessages and subscribePageTail', () => {
    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-mid', startedAt: 150, endExclusive: 200, contentPreview: 'middle' },
      ],
      selectedSessionId: 'marker-mid',
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: null,
    });

    renderHook(() => useConversation('room-1'));

    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual(
      expect.objectContaining({ sessionMarkerId: 'marker-mid', endExclusive: 200 })
    );
    expect(lastQueryArgs('subscribePageTail')).toEqual({
      chatroomId: 'room-1',
      afterCreationTime: 101,
      endExclusive: 200,
    });
  });

  it('steps from the first session page to the pre-session page and back', () => {
    const firstSessionWindow = {
      sessions: [
        { sessionId: 'marker-1', startedAt: 200, endExclusive: null, contentPreview: 'one' },
      ],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: { endExclusive: 200, nextSessionId: 'marker-1' },
    };
    mockSessionQueryForWindow(firstSessionWindow);

    const { result } = renderHook(() => useConversation('room-1'));
    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-1');
    expect(result.current.hasPrevPage).toBe(true);
    expect(result.current.hasNextPage).toBe(false);

    act(() => {
      result.current.goToPrevPage();
    });

    expect(result.current.pageKind).toBe('pre-session');
    expect(result.current.pageId).toBe('pre-session');
    expect(result.current.isOnLatestPage).toBe(false);
    expect(result.current.hasPrevPage).toBe(false);
    expect(result.current.hasNextPage).toBe(true);
    expect(lastQueryArgs('listSessions')).toEqual({
      chatroomId: 'room-1',
      fallbackToLatest: true,
    });
    expect(lastPaginatedCall('listPreSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      endExclusive: 200,
      newestFirst: true,
    });
    // A closed page never receives new rows: the tail stays off.
    expect(lastQueryArgs('subscribePageTail')).toBe('skip');

    act(() => {
      result.current.goToNextPage();
    });

    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-1');
    expect(result.current.isOnLatestPage).toBe(true);
    expect(lastQueryArgs('subscribePageTail')).toEqual({
      chatroomId: 'room-1',
      afterCreationTime: 101,
      endExclusive: null,
    });
  });

  it('goToLatestPage selects the latest page and restores pageKind to session', () => {
    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-1', startedAt: 200, endExclusive: null, contentPreview: 'one' },
      ],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: { endExclusive: 200, nextSessionId: 'marker-1' },
    });

    const { result } = renderHook(() => useConversation('room-1'));
    act(() => {
      result.current.goToPrevPage();
    });
    expect(result.current.pageKind).toBe('pre-session');

    act(() => {
      result.current.goToLatestPage();
    });

    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-1');
    expect(result.current.isOnLatestPage).toBe(true);
    expect(lastQueryArgs('listSessions')).toEqual({
      chatroomId: 'room-1',
      fallbackToLatest: true,
    });
  });

  it('gives every page a distinct pageId across navigation', () => {
    const sessionOne = { sessionId: 'marker-1', startedAt: 200, endExclusive: 300 };
    const sessionTwo = { sessionId: 'marker-2', startedAt: 300, endExclusive: null };
    const preSession = { endExclusive: 200, nextSessionId: 'marker-1' };
    const windows: Record<string, unknown> = {
      latest: {
        sessions: [{ ...sessionTwo, contentPreview: 'two' }],
        selectedSessionId: 'marker-2',
        prevSessionId: 'marker-1',
        nextSessionId: null,
        hasTimelineMessages: true,
        preSession,
      },
      'marker-1': {
        sessions: [{ ...sessionOne, contentPreview: 'one' }],
        selectedSessionId: 'marker-1',
        prevSessionId: null,
        nextSessionId: 'marker-2',
        hasTimelineMessages: true,
        preSession,
      },
      'marker-2': {
        sessions: [{ ...sessionTwo, contentPreview: 'two' }],
        selectedSessionId: 'marker-2',
        prevSessionId: 'marker-1',
        nextSessionId: null,
        hasTimelineMessages: true,
        preSession,
      },
    };
    mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
      if (queryRef === 'subscribePageTail') {
        if (args === 'skip') return undefined;
        return null;
      }
      if (queryRef === 'getLatestTimelineCreationTime') {
        if (args === 'skip') return undefined;
        return 350;
      }
      if (args === 'skip') return undefined;
      const selection =
        (args as { selectedSessionMarkerId?: string }).selectedSessionMarkerId ?? 'latest';
      return windows[selection] ?? windows.latest;
    });

    const { result } = renderHook(() => useConversation('room-1'));

    const pageIds = [result.current.pageId];
    act(() => {
      result.current.goToPrevPage();
    });
    pageIds.push(result.current.pageId);
    act(() => {
      result.current.goToPrevPage();
    });
    pageIds.push(result.current.pageId);
    expect(result.current.pageKind).toBe('pre-session');
    act(() => {
      result.current.goToNextPage();
    });
    pageIds.push(result.current.pageId);

    expect(pageIds).toEqual(['marker-2', 'marker-1', 'pre-session', 'marker-1']);
    for (let index = 1; index < pageIds.length; index += 1) {
      expect(pageIds[index]).not.toBe(pageIds[index - 1]);
    }
  });

  it('falls back to the latest page when the server did not honour the selection', () => {
    const latestWindow = {
      sessions: [
        {
          sessionId: 'marker-latest',
          startedAt: 200,
          endExclusive: null,
          contentPreview: 'latest',
        },
      ],
      selectedSessionId: 'marker-latest',
      prevSessionId: 'marker-gone',
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: null,
    };
    mockSessionQueryForWindow(latestWindow);

    const { result } = renderHook(() => useConversation('room-1'));
    expect(result.current.hasPrevPage).toBe(true);

    act(() => {
      result.current.goToPrevPage();
    });

    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-latest');
    expect(result.current.isOnLatestPage).toBe(true);
    expect(lastQueryArgs('listSessions')).toEqual({
      chatroomId: 'room-1',
      fallbackToLatest: true,
    });
  });

  it('returns to the latest session page when the pre-session page disappears', () => {
    const sessionOne = { sessionId: 'marker-1', startedAt: 200, endExclusive: null };
    mockSessionQueryForWindow({
      sessions: [{ ...sessionOne, contentPreview: 'one' }],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: { endExclusive: 200, nextSessionId: 'marker-1' },
    });

    const { result, rerender } = renderHook(() => useConversation('room-1'));
    act(() => {
      result.current.goToPrevPage();
    });
    expect(result.current.pageKind).toBe('pre-session');
    expect(result.current.pageId).toBe('pre-session');

    // The rows before the first marker are gone, so the server reports no pre-session page.
    mockSessionQueryForWindow({
      sessions: [{ ...sessionOne, contentPreview: 'one' }],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: null,
    });
    rerender();

    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-1');
    expect(result.current.hasPrevPage).toBe(false);
    expect(result.current.isOnLatestPage).toBe(true);
  });

  it('skips the message queries until the newly selected session window resolves', () => {
    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-mid', startedAt: 150, endExclusive: 200, contentPreview: 'mid' },
      ],
      selectedSessionId: 'marker-mid',
      prevSessionId: 'marker-old',
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: null,
    });

    const { result, rerender } = renderHook(() => useConversation('room-1'));
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-mid',
      endExclusive: 200,
      newestFirst: true,
    });

    // The previous window no longer answers the new selection.
    mockUseSessionQuery.mockReturnValue(undefined);
    act(() => {
      result.current.goToPrevPage();
    });

    expect(lastQueryArgs('listSessions')).toEqual({
      chatroomId: 'room-1',
      fallbackToLatest: true,
      selectedSessionMarkerId: 'marker-old',
    });
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toBe('skip');
    expect(lastPaginatedCall('listPreSessionMessages')?.[1]).toBe('skip');
    expect(result.current.pageId).toBe('marker-old');
    expect(result.current.isLoading).toBe(true);

    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-old', startedAt: 100, endExclusive: 150, contentPreview: 'old' },
      ],
      selectedSessionId: 'marker-old',
      prevSessionId: null,
      nextSessionId: 'marker-mid',
      hasTimelineMessages: true,
      preSession: null,
    });
    rerender();

    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-old',
      endExclusive: 150,
      newestFirst: true,
    });
    expect(result.current.pageId).toBe('marker-old');
    expect(result.current.isLoading).toBe(false);
    expect(result.current.hasNextPage).toBe(true);
    expect(result.current.isOnLatestPage).toBe(false);
  });

  it('selects the new latest page when a new marker arrives', () => {
    const firstWindow = {
      sessions: [
        { sessionId: 'marker-1', startedAt: 100, endExclusive: null, contentPreview: 'one' },
      ],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: null,
    };
    mockSessionQueryForWindow(firstWindow);
    const { result, rerender } = renderHook(() => useConversation('room-1'));
    expect(result.current.pageId).toBe('marker-1');
    expect(result.current.hasPrevPage).toBe(false);

    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-2', startedAt: 200, endExclusive: null, contentPreview: 'two' },
      ],
      selectedSessionId: 'marker-2',
      prevSessionId: 'marker-1',
      nextSessionId: null,
      hasTimelineMessages: true,
      preSession: null,
    });
    rerender();

    expect(result.current.pageKind).toBe('session');
    expect(result.current.pageId).toBe('marker-2');
    expect(result.current.hasPrevPage).toBe(true);
    expect(result.current.isOnLatestPage).toBe(true);
  });

  it('derives messages directly from paginated results (no reducer dispatch)', () => {
    const { result, rerender } = renderHook(() => useConversation('room-1'));

    expect(result.current.events).toHaveLength(2);
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[0]._id).toBe('msg-1');
    expect(result.current.messages[1]._id).toBe('msg-2');

    // When paginated.results updates, messages reflect the new results directly.
    mockUsePaginatedQuery.mockReturnValue({
      results: [
        {
          _id: 'msg-3',
          type: 'message',
          senderRole: 'user',
          content: 'third',
          _creationTime: 102,
        },
      ],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    rerender();

    expect(result.current.messages.map((m) => m._id)).toEqual(['msg-3']);
  });

  it('reuses unchanged event objects when one message changes in place', () => {
    const { result, rerender } = renderHook(() => useConversation('room-1'));
    const before = result.current.events;
    expect(before).toHaveLength(2);

    // A Convex update re-creates every message object; only msg-2 changed.
    mockUsePaginatedQuery.mockReturnValue({
      results: [
        { ...baseResults[0] },
        {
          _id: 'msg-2',
          type: 'notice',
          senderRole: 'builder',
          content: 'reply',
          _creationTime: 101,
        },
      ],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    rerender();

    const after = result.current.events;
    expect(after).toHaveLength(2);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1].message.type).toBe('notice');
  });

  it('reuses unchanged event objects when a message is appended', () => {
    const { result, rerender } = renderHook(() => useConversation('room-1'));
    const before = result.current.events;

    mockUsePaginatedQuery.mockReturnValue({
      results: [
        ...baseResults.map((message) => ({ ...message })),
        {
          _id: 'msg-3',
          type: 'message',
          senderRole: 'reviewer',
          content: 'third',
          _creationTime: 102,
        },
      ],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    rerender();

    const after = result.current.events;
    expect(after).toHaveLength(3);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[2].id).toBe('msg-3');
  });

  it('reuses message identity when rebuilt nested attachment arrays are equal', () => {
    const withAttachments = {
      ...baseResults[0],
      attachedTasks: [{ _id: 'task-1', content: 'do it' }],
    };
    mockUsePaginatedQuery.mockReturnValue({
      results: [withAttachments],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result, rerender } = renderHook(() => useConversation('room-1'));
    const before = result.current.events;

    // Convex re-runs the query and rebuilds the nested collection.
    mockUsePaginatedQuery.mockReturnValue({
      results: [
        {
          ...withAttachments,
          attachedTasks: [{ _id: 'task-1', content: 'do it' }],
        },
      ],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    rerender();

    expect(result.current.events[0]).toBe(before[0]);
    expect(result.current.messages[0]).toBe(before[0].message);
  });

  it('keeps loadMore identity stable across rerenders', () => {
    const firstLoadMore = vi.fn();
    mockUsePaginatedQuery.mockReturnValue({
      results: baseResults,
      status: 'CanLoadMore',
      loadMore: firstLoadMore,
    });

    const { result, rerender } = renderHook(() => useConversation('room-1'));
    const initialLoadMore = result.current.loadMore;

    // usePaginatedQuery allocates a new loadMore on every render.
    const nextLoadMore = vi.fn();
    mockUsePaginatedQuery.mockReturnValue({
      results: baseResults,
      status: 'CanLoadMore',
      loadMore: nextLoadMore,
    });
    rerender();

    expect(result.current.loadMore).toBe(initialLoadMore);

    act(() => {
      result.current.loadMore();
    });
    expect(nextLoadMore).toHaveBeenCalledWith(50);
  });

  it('subscribes the live tail on the latest page while older rows remain unloaded', () => {
    mockUsePaginatedQuery.mockReturnValue({
      results: baseResults,
      status: 'CanLoadMore',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('subscribePageTail')).toEqual({
      chatroomId: 'room-1',
      afterCreationTime: 101,
      endExclusive: null,
    });
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages.map((m) => m._id)).toEqual(['msg-1', 'msg-2']);
  });

  it('keeps the tail off on a closed page', () => {
    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-1', startedAt: 100, endExclusive: 200, contentPreview: 'hello' },
      ],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: 'marker-2',
      hasTimelineMessages: true,
      preSession: null,
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('subscribePageTail')).toBe('skip');
    expect(result.current.isOnLatestPage).toBe(false);
  });

  it('keeps the live tail when pagination is exhausted', () => {
    const { result } = renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('subscribePageTail')).toEqual({
      chatroomId: 'room-1',
      afterCreationTime: 101,
      endExclusive: null,
    });
    expect(result.current.messages).toHaveLength(2);
  });

  it('skips the live tail until the latest page has a loaded row', () => {
    mockUsePaginatedQuery.mockReturnValue({
      results: [],
      status: 'LoadingFirstPage',
      loadMore: vi.fn(),
    });

    renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('subscribePageTail')).toBe('skip');
  });

  it('starts the newest-time read with the session window and still gates messages on the bound', () => {
    const state: {
      sessionWindow: unknown;
      latestCreationTime: number | null | undefined;
    } = { sessionWindow: undefined, latestCreationTime: undefined };
    mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
      if (queryRef === 'getLatestTimelineCreationTime') {
        return args === 'skip' ? undefined : state.latestCreationTime;
      }
      if (queryRef === 'subscribePageTail') return args === 'skip' ? undefined : null;
      return args === 'skip' ? undefined : state.sessionWindow;
    });
    mockUsePaginatedQuery.mockImplementation((_queryRef: string, args: unknown) =>
      args === 'skip'
        ? { results: [], status: 'LoadingFirstPage', loadMore: vi.fn() }
        : { results: baseResults, status: 'Exhausted', loadMore: vi.fn() }
    );

    const { rerender } = renderHook(() => useConversation('room-1'));

    // 1. While listSessions is unresolved, the newest-time read is already sent.
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toBe('skip');

    // 2. listSessions resolves before the newest time: messages still wait for the bound.
    state.sessionWindow = sessionWindowResult;
    rerender();
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toBe('skip');

    // 3. The newest time arrives: the open page requests with the frozen bound.
    state.latestCreationTime = LATEST_CREATION_TIME;
    rerender();
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-1',
      endExclusive: null,
      newestFirst: true,
      newestCreationTime: LATEST_CREATION_TIME,
    });
  });

  it('waits for the snapshot bound before fetching the open page', () => {
    mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
      // The newest-row query has not answered yet.
      if (queryRef === 'getLatestTimelineCreationTime') return undefined;
      if (queryRef === 'subscribePageTail') return args === 'skip' ? undefined : null;
      return sessionWindowResult;
    });
    mockUsePaginatedQuery.mockImplementation((_queryRef: string, args: unknown) =>
      args === 'skip'
        ? { results: [], status: 'LoadingFirstPage', loadMore: vi.fn() }
        : { results: baseResults, status: 'Exhausted', loadMore: vi.fn() }
    );

    const { result, rerender } = renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toBe('skip');
    expect(result.current.isLoading).toBe(true);

    mockSessionQueryForWindow(sessionWindowResult, 500);
    rerender();

    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-1',
      endExclusive: null,
      newestFirst: true,
      newestCreationTime: 500,
    });
    expect(result.current.isLoading).toBe(false);
  });

  it('re-captures the snapshot bound when the latest page is selected again', () => {
    const windows: Record<string, unknown> = {
      latest: {
        sessions: [
          { sessionId: 'marker-2', startedAt: 300, endExclusive: null, contentPreview: 'two' },
        ],
        selectedSessionId: 'marker-2',
        prevSessionId: 'marker-1',
        nextSessionId: null,
        hasTimelineMessages: true,
        preSession: null,
      },
      'marker-1': {
        sessions: [
          { sessionId: 'marker-1', startedAt: 100, endExclusive: 300, contentPreview: 'one' },
        ],
        selectedSessionId: 'marker-1',
        prevSessionId: null,
        nextSessionId: 'marker-2',
        hasTimelineMessages: true,
        preSession: null,
      },
    };
    let head = 500;
    mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
      if (queryRef === 'getLatestTimelineCreationTime') {
        return args === 'skip' ? undefined : head;
      }
      if (queryRef === 'subscribePageTail') return args === 'skip' ? undefined : null;
      if (args === 'skip') return undefined;
      const selection =
        (args as { selectedSessionMarkerId?: string }).selectedSessionMarkerId ?? 'latest';
      return windows[selection] ?? windows.latest;
    });

    const { result } = renderHook(() => useConversation('room-1'));
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toMatchObject({
      sessionMarkerId: 'marker-2',
      newestCreationTime: 500,
    });

    act(() => {
      result.current.goToPrevPage();
    });
    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });

    head = 900;
    act(() => {
      result.current.goToLatestPage();
    });

    expect(lastPaginatedCall('listSessionMessages')?.[1]).toMatchObject({
      sessionMarkerId: 'marker-2',
      newestCreationTime: 900,
    });
  });

  it('passes newestFirst and a frozen newestCreationTime to the open page', () => {
    mockSessionQueryForWindow(sessionWindowResult, 500);
    const { rerender } = renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-1',
      endExclusive: null,
      newestFirst: true,
      newestCreationTime: 500,
    });

    // A newer head value arrives on the same selection: the bound stays frozen.
    mockSessionQueryForWindow(sessionWindowResult, 900);
    rerender();

    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-1',
      endExclusive: null,
      newestFirst: true,
      newestCreationTime: 500,
    });
  });

  it('passes endExclusive and no newestCreationTime to a closed page', () => {
    mockSessionQueryForWindow({
      sessions: [
        { sessionId: 'marker-1', startedAt: 100, endExclusive: 200, contentPreview: 'hello' },
      ],
      selectedSessionId: 'marker-1',
      prevSessionId: null,
      nextSessionId: 'marker-2',
      hasTimelineMessages: true,
      preSession: null,
    });

    renderHook(() => useConversation('room-1'));

    expect(lastQueryArgs('getLatestTimelineCreationTime')).toEqual({ chatroomId: 'room-1' });
    expect(lastPaginatedCall('listSessionMessages')?.[1]).toEqual({
      chatroomId: 'room-1',
      sessionId: 'session-1',
      sessionMarkerId: 'marker-1',
      endExclusive: 200,
      newestFirst: true,
    });
  });

  it('sorts newest-first batches into ascending events before display', () => {
    mockSessionQueryForWindow(sessionWindowResult, 300);
    mockUsePaginatedQuery.mockReturnValue({
      results: [
        {
          _id: 'msg-200',
          type: 'message',
          senderRole: 'user',
          content: 'newer',
          _creationTime: 200,
        },
        {
          _id: 'msg-300',
          type: 'message',
          senderRole: 'user',
          content: 'newest',
          _creationTime: 300,
        },
        {
          _id: 'msg-100',
          type: 'message',
          senderRole: 'user',
          content: 'oldest',
          _creationTime: 100,
        },
        {
          _id: 'msg-150',
          type: 'message',
          senderRole: 'user',
          content: 'older',
          _creationTime: 150,
        },
      ],
      status: 'CanLoadMore',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.events.map((event) => event.id)).toEqual([
      'msg-100',
      'msg-150',
      'msg-200',
      'msg-300',
    ]);
    expect(lastQueryArgs('subscribePageTail')).toEqual({
      chatroomId: 'room-1',
      afterCreationTime: 300,
      endExclusive: null,
    });
  });

  it('merges tail messages without duplicates when pagination is exhausted', () => {
    const tailMessages = [
      // Duplicate of an already-loaded paginated message (id-based dedup)
      { _id: 'msg-1', type: 'message', senderRole: 'user', content: 'hello', _creationTime: 100 },
      // New live message after the loaded page
      {
        _id: 'msg-live',
        type: 'message',
        senderRole: 'builder',
        content: 'live',
        _creationTime: 150,
      },
    ];
    mockUseSessionQuery.mockImplementation((queryRef: string, args: unknown) => {
      if (queryRef === 'subscribePageTail') {
        if (args === 'skip') return 'skip';
        return tailMessages;
      }
      if (queryRef === 'getLatestTimelineCreationTime') {
        if (args === 'skip') return undefined;
        return LATEST_CREATION_TIME;
      }
      return sessionWindowResult;
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.messages).toHaveLength(3);
    expect(result.current.messages.map((m) => m._id)).toEqual(['msg-1', 'msg-2', 'msg-live']);
    expect(result.current.events).toHaveLength(3);
  });

  it('exposes pagination controls', () => {
    const loadMore = vi.fn();
    mockUsePaginatedQuery.mockReturnValue({
      results: baseResults,
      status: 'CanLoadMore',
      loadMore,
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.canLoadMore).toBe(true);
    expect(result.current.isLoadingMore).toBe(false);

    act(() => {
      result.current.loadMore();
    });

    expect(loadMore).toHaveBeenCalledWith(50);
  });

  it('maps user, notice, and handoff to user_message, team_message, team_message with notice carrying no duration', () => {
    const userMessage = {
      _id: 'msg-u',
      type: 'message',
      senderRole: 'user',
      content: 'do it',
      _creationTime: 100,
      acknowledgedAt: 100,
    };
    const notice = {
      _id: 'msg-n',
      type: 'notice',
      senderRole: 'builder',
      targetRole: 'user',
      content: 'heads up',
      _creationTime: 200,
    };
    const handoff = {
      _id: 'msg-h',
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: 'done',
      _creationTime: 500,
    };
    mockUsePaginatedQuery.mockReturnValue({
      results: [userMessage, notice, handoff],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(result.current.events.map((event) => event.kind)).toEqual([
      'user_message',
      'team_message',
      'team_message',
    ]);
    expect(result.current.events.map((event) => event.id)).toEqual(['msg-u', 'msg-n', 'msg-h']);

    const noticeEvent = result.current.events[1];
    expect(noticeEvent.message.type).toBe('notice');
    expect((noticeEvent as { handoffDurationMs?: number }).handoffDurationMs).toBeUndefined();

    expect(result.current.events[2]).toMatchObject({
      kind: 'team_message',
      handoffDurationMs: 400, // measured from the user message at 100, not the notice at 200
    });
  });

  it('reports each handoff duration as the gap from the last user message or handoff, not the shared origin lifecycle', () => {
    // The bug scenario: one origin task acknowledged at 0 and completed at 67s,
    // with a five-handoff chain that all reference it. The frozen origin lifecycle
    // made every row show 67_000; the true elapsed times differ per row.
    const origin = {
      _id: 'msg-u',
      type: 'message',
      senderRole: 'user',
      content: 'do it',
      _creationTime: 0,
      acknowledgedAt: 0,
      completedAt: 67_000,
    };
    const chain = [72_000, 180_000, 600_000, 660_000, 690_000].map((creationTime, index) => ({
      _id: `msg-h${index + 1}`,
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: `step ${index + 1}`,
      _creationTime: creationTime,
      taskOriginMessageId: origin._id,
    }));
    mockUsePaginatedQuery.mockReturnValue({
      results: [origin, ...chain],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(
      result.current.events.map(
        (event) => (event as { handoffDurationMs?: number }).handoffDurationMs
      )
    ).toEqual([undefined, 72_000, 108_000, 420_000, 60_000, 30_000]);
  });

  it('measures a handoff that follows a grounding from the last user message', () => {
    const user = {
      _id: 'msg-u',
      type: 'message',
      senderRole: 'user',
      content: 'do it',
      _creationTime: 0,
    };
    const grounding = {
      _id: 'msg-g',
      type: 'grounding',
      senderRole: 'builder',
      content: 'context',
      _creationTime: 50_000,
    };
    const handoff = {
      _id: 'msg-h',
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: 'done',
      _creationTime: 60_000,
    };
    mockUsePaginatedQuery.mockReturnValue({
      results: [user, grounding, handoff],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(
      result.current.events.map(
        (event) => (event as { handoffDurationMs?: number }).handoffDurationMs
      )
    ).toEqual([undefined, undefined, 60_000]);
  });

  it('has no handoff duration when no user message or handoff precedes it in the loaded window', () => {
    const grounding = {
      _id: 'msg-g',
      type: 'grounding',
      senderRole: 'builder',
      content: 'context',
      _creationTime: 10_000,
    };
    const handoff = {
      _id: 'msg-h',
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: 'done',
      _creationTime: 60_000,
    };
    mockUsePaginatedQuery.mockReturnValue({
      results: [grounding, handoff],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(
      result.current.events.map(
        (event) => (event as { handoffDurationMs?: number }).handoffDurationMs
      )
    ).toEqual([undefined, undefined]);
  });

  it('marks handoffs that are much longer than the window median as slow', () => {
    // The screenshot scenario: gaps 60k,120k,420k,480k,60k -> median 120k,
    // threshold 3x = 360k -> the 7m and 8m handoffs are slow.
    const user = {
      _id: 'msg-u',
      type: 'message',
      senderRole: 'user',
      content: 'do it',
      _creationTime: 0,
    };
    const chain = [60_000, 180_000, 600_000, 1_080_000, 1_140_000].map((creationTime, index) => ({
      _id: `msg-h${index + 1}`,
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: `step ${index + 1}`,
      _creationTime: creationTime,
    }));
    mockUsePaginatedQuery.mockReturnValue({
      results: [user, ...chain],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(
      result.current.events.map(
        (event) => (event as { handoffDurationMs?: number }).handoffDurationMs
      )
    ).toEqual([undefined, 60_000, 120_000, 420_000, 480_000, 60_000]);
    expect(
      result.current.events.map(
        (event) => (event as { handoffDurationSlow?: boolean }).handoffDurationSlow
      )
    ).toEqual([undefined, false, false, true, true, false]);
  });

  it('marks no handoff slow with fewer than four gaps in the window', () => {
    const user = {
      _id: 'msg-u',
      type: 'message',
      senderRole: 'user',
      content: 'do it',
      _creationTime: 0,
    };
    const chain = [10_000, 20_000, 600_000].map((creationTime, index) => ({
      _id: `msg-h${index + 1}`,
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: `step ${index + 1}`,
      _creationTime: creationTime,
    }));
    mockUsePaginatedQuery.mockReturnValue({
      results: [user, ...chain],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    expect(
      result.current.events.map(
        (event) => (event as { handoffDurationSlow?: boolean }).handoffDurationSlow
      )
    ).toEqual([undefined, false, false, false]);
  });

  it('gives notices and user messages no slow flag even when the window is slow-heavy', () => {
    const user = {
      _id: 'msg-u',
      type: 'message',
      senderRole: 'user',
      content: 'do it',
      _creationTime: 0,
    };
    const messages = [
      {
        _id: 'msg-h1',
        type: 'handoff',
        senderRole: 'builder',
        targetRole: 'user',
        content: 'a',
        _creationTime: 60_000,
      },
      {
        _id: 'msg-n',
        type: 'notice',
        senderRole: 'builder',
        targetRole: 'user',
        content: 'heads up',
        _creationTime: 600_000,
      },
      {
        _id: 'msg-h2',
        type: 'handoff',
        senderRole: 'builder',
        targetRole: 'user',
        content: 'b',
        _creationTime: 1_080_000,
      },
      {
        _id: 'msg-h3',
        type: 'handoff',
        senderRole: 'builder',
        targetRole: 'user',
        content: 'c',
        _creationTime: 1_200_000,
      },
    ];
    mockUsePaginatedQuery.mockReturnValue({
      results: [user, ...messages],
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result } = renderHook(() => useConversation('room-1'));

    const noticeEvent = result.current.events[2];
    expect(noticeEvent.message.type).toBe('notice');
    expect((noticeEvent as { handoffDurationMs?: number }).handoffDurationMs).toBeUndefined();
    expect((noticeEvent as { handoffDurationSlow?: boolean }).handoffDurationSlow).toBeFalsy();
    expect(
      (result.current.events[0] as { handoffDurationSlow?: boolean }).handoffDurationSlow
    ).toBeUndefined();
  });

  it('keeps handoff event identity stable when the results array is rebuilt with equal values', () => {
    const results = [
      { _id: 'msg-u', type: 'message', senderRole: 'user', content: 'do it', _creationTime: 0 },
      {
        _id: 'msg-h',
        type: 'handoff',
        senderRole: 'builder',
        targetRole: 'user',
        content: 'done',
        _creationTime: 500,
      },
    ];
    mockUsePaginatedQuery.mockReturnValue({
      results,
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    const { result, rerender } = renderHook(() => useConversation('room-1'));
    const before = result.current.events;
    expect(before).toHaveLength(2);

    mockUsePaginatedQuery.mockReturnValue({
      results: results.map((message) => ({ ...message })),
      status: 'Exhausted',
      loadMore: vi.fn(),
    });

    rerender();

    const after = result.current.events;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect((after[1] as { handoffDurationMs?: number }).handoffDurationMs).toBe(500);
  });
});
