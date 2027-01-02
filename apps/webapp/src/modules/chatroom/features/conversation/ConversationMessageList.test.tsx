import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import type * as ConvexSessions from 'convex-helpers/react/sessions';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ConversationMessageList,
  LOAD_MORE_ROW_HEIGHT_PX,
  LOAD_MORE_THRESHOLD,
} from './ConversationMessageList';
import { AttachmentsProvider } from '../../attachments';
import type * as TimelineEventRowModule from '../../components/timeline/TimelineEventRow';
import { getTimelineVirtualRowZIndex } from '../../components/timeline/timelineRowStyles';
import { JUMP_TO_NEW_MESSAGES_Z_INDEX } from '../../components/timeline/timelineVirtualizerConfig';
import { mapMessageToTimelineEvent } from '../../timeline/mapMessageToTimelineEvent';
import type { Message } from '../../types/message';

// matchMedia polyfill needed by useIsDesktop (used by MessageDownloadMenu in the real row).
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

/**
 * Render-counting wrapper around the real `TimelineEventRow`.
 *
 * The wrapper is `memo`-ized like the real component, so a count is recorded
 * exactly when the row's props changed — which is what the conversation list must
 * keep minimal.
 */
const { rowRenderCounts, rowChatroomIds } = vi.hoisted(() => ({
  rowRenderCounts: new Map<string, number>(),
  rowChatroomIds: new Map<string, string>(),
}));

/**
 * Markdown render counter. Eager rows (user messages, user-facing handoffs) run
 * the real markdown body, so counting its calls proves which rows re-ran the
 * expensive render path after an append.
 */
const { markdownRenderMock } = vi.hoisted(() => ({ markdownRenderMock: vi.fn() }));

const { promptAvailabilityQuery } = vi.hoisted(() => ({
  promptAvailabilityQuery: vi.fn(),
}));

vi.mock('convex/react', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexReact>()),
  useConvex: () => ({ query: promptAvailabilityQuery }),
}));

vi.mock('convex-helpers/react/sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof ConvexSessions>()),
  useSessionId: () => ['session-1', vi.fn()],
  useSessionQuery: vi.fn(() => undefined),
}));

vi.mock('../../components/timeline/TimelineMarkdownBody', () => ({
  TimelineMarkdownBody: ({ content }: { content: string }) => {
    markdownRenderMock(content);
    return (
      <div className="prose" data-testid="timeline-markdown-body">
        {content
          .split('\n')
          .filter((line) => line.trim())
          .map((line, index) => (
            <p key={index}>{line}</p>
          ))}
      </div>
    );
  },
}));

vi.mock('../../components/timeline/TimelineEventRow', async (importOriginal) => {
  const actual = await importOriginal<typeof TimelineEventRowModule>();
  const { memo } = await import('react');
  return {
    TimelineEventRow: memo(function CountingTimelineEventRow(
      props: Parameters<typeof actual.TimelineEventRow>[0]
    ) {
      rowRenderCounts.set(props.event.id, (rowRenderCounts.get(props.event.id) ?? 0) + 1);
      rowChatroomIds.set(props.event.id, props.chatroomId);
      return (
        <div data-testid={`event-row-${props.event.id}`}>
          <actual.TimelineEventRow {...props} />
        </div>
      );
    }),
  };
});

const makeEvent = (id: string) => ({
  id,
  kind: 'user_message' as const,
  creationTime: 100,
  message: {
    _id: id,
    content: id,
    type: 'message' as const,
    senderRole: 'user' as const,
    _creationTime: 100,
  },
});

function setScrollMetrics(
  el: HTMLElement,
  metrics: { clientHeight: number; scrollHeight: number; scrollTop: number }
) {
  Object.defineProperty(el, 'clientHeight', { value: metrics.clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: metrics.scrollHeight, configurable: true });
  Object.defineProperty(el, 'scrollTop', {
    value: metrics.scrollTop,
    writable: true,
    configurable: true,
  });
}

function scrollToBottom(el: HTMLElement) {
  setScrollMetrics(el, { clientHeight: 400, scrollHeight: 1200, scrollTop: 1000 });
  fireEvent.scroll(el);
}

/**
 * jsdom has no layout, so a test supplies the feed's scroll metrics as a
 * prototype-level external port before the component mounts.
 */
function stubFeedMetrics(initial: {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
}) {
  const container = { ...initial };
  const keys = ['clientHeight', 'scrollHeight', 'scrollTop'] as const;
  const originals = keys.map((key) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
  const isList = (el: HTMLElement) => el.dataset.testid === 'conversation-message-list';
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isList(this) ? container.clientHeight : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return isList(this) ? container.scrollHeight : 0;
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
  return {
    container,
    restore() {
      keys.forEach((key, index) => {
        const original = originals[index];
        if (original) Object.defineProperty(HTMLElement.prototype, key, original);
      });
    },
  };
}

/** The real row renders attachment chips / footer, which need the provider. */
function renderList(ui: React.ReactElement) {
  return render(ui, { wrapper: AttachmentsProvider });
}

describe('scroll pinning and jump chip', () => {
  it('shows jump chip when scrolled away from bottom', () => {
    renderList(
      <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    expect(
      document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
    ).not.toBeNull();
  });

  it('positions jump chip above contained timeline rows with long feed', () => {
    const events = Array.from({ length: 40 }, (_, index) => makeEvent(`msg-${index}`));
    renderList(<ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />);

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    expect(list).toHaveClass('relative', 'z-0');
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    const chip = document.querySelector(
      '[data-testid="conversation-jump-to-new-messages"]'
    ) as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.style.zIndex).toBe(String(JUMP_TO_NEW_MESSAGES_Z_INDEX));
    expect(JUMP_TO_NEW_MESSAGES_Z_INDEX).toBe(20);
  });

  it('hides jump chip when at bottom (pinned)', () => {
    renderList(
      <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    scrollToBottom(list);

    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });

  it('clicking jump chip scrolls to bottom and hides chip', () => {
    renderList(
      <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    const chip = document.querySelector('[data-testid="conversation-jump-to-new-messages"]');
    expect(chip).not.toBeNull();

    const scrollTo = vi.fn((opts?: ScrollToOptions | number) => {
      if (opts && typeof opts === 'object' && typeof opts.top === 'number') {
        Object.defineProperty(list, 'scrollTop', {
          value: opts.top,
          writable: true,
          configurable: true,
        });
      }
    });
    list.scrollTo = scrollTo;

    fireEvent.click(chip as HTMLElement);

    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
    expect(list.scrollTop).toBe(1200);
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });

  it('pins and scrolls to the bottom when a send request arrives while scrolled up', () => {
    const events = [makeEvent('msg-1')];
    const onPinToBottomApplied = vi.fn();
    const { rerender } = renderList(
      <ConversationMessageList
        events={events}
        pageId="a1"
        chatroomId="room-1"
        pinToBottomPending={false}
      />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);
    expect(
      document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
    ).not.toBeNull();

    rerender(
      <ConversationMessageList
        events={events}
        pageId="a1"
        chatroomId="room-1"
        pinToBottomPending
        onPinToBottomApplied={onPinToBottomApplied}
      />
    );

    expect(list.scrollTop).toBe(800);
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
    expect(onPinToBottomApplied).toHaveBeenCalledTimes(1);
  });

  it('holds the send request while the feed has no events', () => {
    const onPinToBottomApplied = vi.fn();
    const { rerender } = renderList(
      <ConversationMessageList
        events={[]}
        pageId="a1"
        chatroomId="room-1"
        pinToBottomPending
        onPinToBottomApplied={onPinToBottomApplied}
      />
    );

    expect(screen.getByText('No messages yet')).toBeDefined();
    expect(onPinToBottomApplied).not.toHaveBeenCalled();

    rerender(
      <ConversationMessageList
        events={[makeEvent('msg-1')]}
        pageId="a1"
        chatroomId="room-1"
        pinToBottomPending
        onPinToBottomApplied={onPinToBottomApplied}
      />
    );

    expect(onPinToBottomApplied).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });

  it('anchors a new page at the bottom and stays pinned', () => {
    const events = [makeEvent('msg-1')];
    const { rerender } = renderList(
      <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    // Scroll up on the old page so the anchor must move the offset and re-pin.
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);
    expect(
      document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
    ).not.toBeNull();

    rerender(<ConversationMessageList events={events} pageId="a2" chatroomId="room-1" />);

    expect(list.scrollTop).toBe(800);
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });
});

describe('ConversationMessageList', () => {
  it('anchors the mounted page at the bottom', () => {
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 1200, scrollTop: 0 });
    try {
      renderList(
        <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
      );

      const list = document.querySelector(
        '[data-testid="conversation-message-list"]'
      ) as HTMLDivElement;
      expect(list.scrollTop).toBe(800);
      expect(
        document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
      ).toBeNull();
    } finally {
      stub.restore();
    }
  });

  it('uses timeline scroll container with scrollbar width variable', () => {
    renderList(
      <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
    );
    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    expect(list.className).toContain('min-h-0');
    expect(list.className).toContain('relative');
    expect(list.className).toContain('z-0');
    expect(list.className).toContain('flex-1');
    expect(list.className).toContain('[overflow-anchor:none]');
    expect(list.style.getPropertyValue('--timeline-scrollbar-width')).toBe('8px');
  });

  it('calls onLoadMore when scrolled near the top and canLoadMore is true', () => {
    const onLoadMore = vi.fn();
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1'), makeEvent('msg-2')]}
        pageId="a1"
        chatroomId="room-1"
        canLoadMore
        isLoadingMore={false}
        onLoadMore={onLoadMore}
      />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    onLoadMore.mockClear();
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(LOAD_MORE_THRESHOLD).toBe(120);
  });

  it('does not call onLoadMore past the top threshold or near the bottom', () => {
    const onLoadMore = vi.fn();
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1'), makeEvent('msg-2')]}
        pageId="a1"
        chatroomId="room-1"
        canLoadMore
        isLoadingMore={false}
        onLoadMore={onLoadMore}
      />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    onLoadMore.mockClear();
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 121 });
    fireEvent.scroll(list);
    expect(onLoadMore).not.toHaveBeenCalled();

    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 1000 });
    fireEvent.scroll(list);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('does not call onLoadMore when canLoadMore is false', () => {
    const onLoadMore = vi.fn();
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1')]}
        pageId="a1"
        chatroomId="room-1"
        canLoadMore={false}
        isLoadingMore={false}
        onLoadMore={onLoadMore}
      />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('does not call onLoadMore while already loading more', () => {
    const onLoadMore = vi.fn();
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1')]}
        pageId="a1"
        chatroomId="room-1"
        canLoadMore
        isLoadingMore
        onLoadMore={onLoadMore}
      />
    );

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('applies ascending z-index to row wrappers for sticky header stacking', () => {
    const events = [makeEvent('msg-1'), makeEvent('msg-2'), makeEvent('msg-3')];
    renderList(<ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />);

    const list = document.querySelector(
      '[data-testid="conversation-message-list"]'
    ) as HTMLDivElement;
    const rowWrappers = Array.from(list.querySelectorAll('div[style]'));
    rowWrappers.forEach((wrapper, index) => {
      expect((wrapper as HTMLElement).style.zIndex).toBe(
        String(getTimelineVirtualRowZIndex(index))
      );
    });
  });

  it('renders the loading-more row first with a 30px height', () => {
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1'), makeEvent('msg-2')]}
        pageId="a1"
        chatroomId="room-1"
        isLoadingMore
        onLoadMore={vi.fn()}
      />
    );

    const list = document.querySelector('[data-testid="conversation-message-list"]') as HTMLElement;
    const loader = list.firstElementChild as HTMLElement;
    const firstRow = list.querySelector('[data-message-id]') as HTMLElement;
    expect(loader).toHaveAttribute('data-testid', 'conversation-loading-more');
    expect(loader).toHaveClass('h-[30px]');
    expect(
      loader.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(LOAD_MORE_ROW_HEIGHT_PX).toBe(30);
  });

  it('does not render the loading-more indicator when not loading more', () => {
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1')]}
        pageId="a1"
        chatroomId="room-1"
        isLoadingMore={false}
        onLoadMore={vi.fn()}
      />
    );

    expect(document.querySelector('[data-testid="conversation-loading-more"]')).toBeNull();
  });
});

describe('handoff collapse behavior', () => {
  const AGENT_HANDOFF_BODY = 'Preview line one.\nPreview line two.\n\nDeferred body sentence.';

  const MESSAGES: Message[] = [
    {
      _id: 'user-1',
      type: 'message',
      senderRole: 'user',
      content: 'User message body.',
      _creationTime: 1,
    },
    {
      _id: 'handoff-1',
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'planner',
      content: AGENT_HANDOFF_BODY,
      _creationTime: 2,
    },
    {
      _id: 'handoff-user-1',
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
      content: 'Handoff to user body.',
      _creationTime: 3,
    },
    {
      _id: 'notice-1',
      type: 'notice',
      senderRole: 'builder',
      targetRole: 'user',
      content: 'Notice body.',
      _creationTime: 4,
    },
  ];

  function renderTimeline() {
    const events = MESSAGES.map((message) => mapMessageToTimelineEvent(message));
    return renderList(<ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />);
  }

  function row(messageId: string): HTMLElement {
    const el = document.querySelector(`[data-testid="event-row-${messageId}"]`);
    if (!el) throw new Error(`row ${messageId} is not rendered`);
    return el as HTMLElement;
  }

  it('collapses agent-to-agent handoffs to a summary bar', () => {
    renderTimeline();
    const agentRow = row('handoff-1');
    const trigger = within(agentRow).getByTestId('timeline-handoff-trigger');

    expect(within(trigger).getByTestId('timeline-handoff-preview')).toHaveTextContent(
      'Preview line one. Preview line two.'
    );
    expect(within(agentRow).queryByText('Deferred body sentence.')).not.toBeInTheDocument();
    expect(agentRow.querySelector('.prose')).toBeNull();
    // The sticky header and row identity survive; the footer does not render.
    expect(within(agentRow).getByTestId('timeline-message-header')).toBeInTheDocument();
    expect(within(agentRow).queryByTestId('timeline-message-footer')).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-message-id="handoff-1"]')).toHaveLength(1);
  });

  it('renders no per-message navigation controls on any row', () => {
    renderTimeline();
    expect(
      document.querySelector(
        '[data-testid^="timeline-header-nav"], [data-testid="timeline-message-header-nav"]'
      )
    ).toBeNull();
    expect(
      document.querySelectorAll('[data-testid="timeline-message-header"]').length
    ).toBeGreaterThan(0);
  });

  it('keeps user, agent-to-user handoffs, and notices expanded', () => {
    renderTimeline();

    for (const [messageId, text] of [
      ['user-1', 'User message body.'],
      ['handoff-user-1', 'Handoff to user body.'],
      ['notice-1', 'Notice body.'],
    ] as const) {
      const eagerRow = row(messageId);
      expect(within(eagerRow).getByText(text)).toBeInTheDocument();
      expect(eagerRow.querySelector('.prose')).not.toBeNull();
      expect(within(eagerRow).queryByTestId('timeline-handoff-preview')).not.toBeInTheDocument();
      expect(within(eagerRow).queryByText('Show full handoff')).not.toBeInTheDocument();
    }
  });

  it('opens the full handoff in a dialog when Show full handoff is clicked', () => {
    renderTimeline();
    const agentRow = row('handoff-1');

    fireEvent.click(within(agentRow).getByRole('button', { name: 'Show full handoff' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Deferred body sentence.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('timeline-message-footer')).toBeInTheDocument();
    // The summary bar is unchanged: the row does not mount the body or the footer.
    expect(within(row('handoff-1')).getByTestId('timeline-handoff-preview')).toBeInTheDocument();
    expect(
      within(row('handoff-1')).queryByTestId('timeline-message-footer')
    ).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-message-id="handoff-1"]')).toHaveLength(1);
  });
});

describe('row re-render behavior', () => {
  beforeEach(() => {
    rowRenderCounts.clear();
    rowChatroomIds.clear();
    markdownRenderMock.mockClear();
  });

  it('threads the addressed chatroom id into every row', () => {
    renderList(
      <ConversationMessageList
        events={[makeEvent('msg-1'), makeEvent('msg-2')]}
        pageId="a1"
        chatroomId="room-9"
      />
    );

    expect(rowChatroomIds.get('msg-1')).toBe('room-9');
    expect(rowChatroomIds.get('msg-2')).toBe('room-9');
  });

  it('does not invoke TimelineEventRow when the events array identity changes only', () => {
    const events = [makeEvent('msg-1'), makeEvent('msg-2')];
    const { rerender } = renderList(
      <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
    );
    rowRenderCounts.clear();

    rerender(<ConversationMessageList events={[...events]} pageId="a1" chatroomId="room-1" />);

    expect([...rowRenderCounts.keys()]).toEqual([]);
  });

  it('invokes TimelineEventRow only for the row whose event object changed', () => {
    const events = [makeEvent('msg-1'), makeEvent('msg-2')];
    const { rerender } = renderList(
      <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
    );
    rowRenderCounts.clear();

    rerender(
      <ConversationMessageList
        events={[events[0], { ...events[1], creationTime: 200 }]}
        pageId="a1"
        chatroomId="room-1"
      />
    );

    expect([...rowRenderCounts.keys()]).toEqual(['msg-2']);
  });

  it('re-renders only the appended row on append', () => {
    const events = [makeEvent('a'), makeEvent('b'), makeEvent('c')];
    const { rerender } = renderList(
      <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
    );
    rowRenderCounts.clear();
    markdownRenderMock.mockClear();

    rerender(
      <ConversationMessageList
        events={[...events, makeEvent('d')]}
        pageId="a1"
        chatroomId="room-1"
      />
    );

    // Existing rows keep their event object and index, so only the appended row `d` renders.
    expect([...rowRenderCounts.keys()]).toEqual(['d']);
    expect(markdownRenderMock.mock.calls.map(([content]) => content)).toEqual(['d']);
  });
});

describe('jump to top button', () => {
  const baseMatchMedia = window.matchMedia;

  function renderLongFeed(events = Array.from({ length: 40 }, (_, i) => makeEvent(`msg-${i}`))) {
    const result = renderList(
      <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
    );
    const list = document.querySelector('[data-testid="conversation-message-list"]') as HTMLElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 3000, scrollTop: 0 });
    return { ...result, list };
  }

  function scrollList(list: HTMLElement, scrollTop: number) {
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 3000, scrollTop });
    fireEvent.scroll(list);
  }

  function userScrollList(
    list: HTMLElement,
    scrollTop: number,
    via: 'wheel' | 'keydown' = 'wheel'
  ) {
    if (via === 'wheel') fireEvent.wheel(list);
    else fireEvent.keyDown(list, { key: 'ArrowUp' });
    scrollList(list, scrollTop);
  }

  function jumpButton() {
    return document.querySelector('[data-testid="conversation-jump-to-top"]');
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.matchMedia = baseMatchMedia;
  });

  it('hidden after mount', () => {
    renderLongFeed();
    expect(jumpButton()).toBeNull();
  });

  it('hidden after a small upward scroll', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 950);
    expect(jumpButton()).toBeNull();
  });

  it('visible after an 80px upward scroll, focus stays put', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);

    const button = screen.getByRole('button', { name: 'Jump to top' });
    expect(button).toBeInTheDocument();
    expect(document.activeElement).not.toBe(button);
  });

  it('not shown for an upward scroll that ends at scrollTop <= 200', () => {
    const { list } = renderLongFeed();
    scrollList(list, 250);
    userScrollList(list, 150);
    expect(jumpButton()).toBeNull();
  });

  it('a feed that shrinks to non-scrollable never shows the button', () => {
    const { list, rerender } = renderLongFeed(); // 40 events, scrollHeight 3000
    scrollList(list, 1000); // lastTop 1000, no user input
    rerender(
      <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
    );
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 400, scrollTop: 0 });
    fireEvent.wheel(list);
    fireEvent.scroll(list); // clamp to 0 after the user's wheel
    expect(jumpButton()).toBeNull();
  });

  it('auto-hides 3000 ms after the last upward move', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);
    expect(jumpButton()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(jumpButton()).toBeNull();
  });

  it('hides after 40px of downward scroll', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);
    expect(jumpButton()).not.toBeNull();

    scrollList(list, 960);
    expect(jumpButton()).toBeNull();
  });

  it('click scrolls to top smoothly, hides the button, and does not re-show during the smooth scroll', () => {
    const { list } = renderLongFeed();
    Object.defineProperty(list, 'scrollTo', { value: vi.fn(), configurable: true });
    scrollList(list, 1000);
    userScrollList(list, 920);

    const button = screen.getByRole('button', { name: 'Jump to top' });
    fireEvent.click(button);

    expect(list.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(jumpButton()).toBeNull();

    scrollList(list, 900);
    scrollList(list, 800);
    scrollList(list, 700);
    expect(jumpButton()).toBeNull();
    expect(document.activeElement).toBe(list);
  });

  it('click uses instant scroll under reduced motion', () => {
    const { list } = renderLongFeed();
    Object.defineProperty(list, 'scrollTo', { value: vi.fn(), configurable: true });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    scrollList(list, 1000);
    userScrollList(list, 920);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to top' }));

    expect(list.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('hover pauses the timer', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);
    const button = screen.getByRole('button', { name: 'Jump to top' });

    fireEvent.mouseEnter(button);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(jumpButton()).not.toBeNull();

    fireEvent.mouseLeave(button);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(jumpButton()).toBeNull();
  });

  it('focus pauses the timer', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);
    const button = screen.getByRole('button', { name: 'Jump to top' });

    fireEvent.focus(button);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(jumpButton()).not.toBeNull();

    fireEvent.blur(button);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(jumpButton()).toBeNull();
  });

  it('focus and hover holds are independent, so leaving with the mouse keeps the focused button', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);
    const button = screen.getByRole('button', { name: 'Jump to top' });

    fireEvent.focus(button);
    fireEvent.mouseEnter(button);
    fireEvent.mouseLeave(button);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(jumpButton()).not.toBeNull();

    fireEvent.blur(button);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(jumpButton()).toBeNull();
  });

  it('keyboard input releases suppression after a click', () => {
    const { list } = renderLongFeed();
    Object.defineProperty(list, 'scrollTo', { value: vi.fn(), configurable: true });
    scrollList(list, 1000);
    userScrollList(list, 920);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to top' }));
    expect(jumpButton()).toBeNull();

    fireEvent.keyDown(list, { key: 'ArrowDown' });
    userScrollList(list, 900, 'keydown');
    userScrollList(list, 800, 'keydown');
    expect(jumpButton()).not.toBeNull();
  });

  it('page change hides it', () => {
    const events = Array.from({ length: 40 }, (_, i) => makeEvent(`msg-${i}`));
    const { rerender } = renderList(
      <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
    );
    const list = document.querySelector('[data-testid="conversation-message-list"]') as HTMLElement;
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 3000, scrollTop: 0 });
    scrollList(list, 1000);
    userScrollList(list, 920);
    expect(jumpButton()).not.toBeNull();

    // The list's page effect re-anchors the feed; pin the position so that write cannot
    // move it and the hide can only come from the hook's resetKey effect.
    Object.defineProperty(list, 'scrollTop', {
      get: () => 920,
      set: () => {},
      configurable: true,
    });
    rerender(<ConversationMessageList events={events} pageId="a2" chatroomId="room-1" />);
    expect(jumpButton()).toBeNull();
  });

  it('Jump to new messages hides the button', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 920);
    expect(jumpButton()).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(200); // let the scroll controller mark the feed unpinned
    });

    Object.defineProperty(list, 'scrollTo', {
      value: vi.fn(() => {
        setScrollMetrics(list, { clientHeight: 400, scrollHeight: 3000, scrollTop: 3000 });
        fireEvent.scroll(list);
      }),
      configurable: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Jump to new messages' }));
    expect(jumpButton()).toBeNull();
  });

  it('coexists with the jump-to-new-messages chip', () => {
    const { list } = renderLongFeed();
    scrollList(list, 1000);
    userScrollList(list, 900);
    act(() => {
      vi.advanceTimersByTime(200); // let the scroll controller mark the feed unpinned
    });

    const top = document.querySelector(
      '[data-testid="conversation-jump-to-top"]'
    ) as HTMLElement | null;
    const chip = document.querySelector(
      '[data-testid="conversation-jump-to-new-messages"]'
    ) as HTMLElement | null;

    expect(top).not.toBeNull();
    expect(chip).not.toBeNull();
    expect(chip?.style.zIndex).toBe(top?.style.zIndex);
    expect(chip?.style.zIndex).toBe(String(JUMP_TO_NEW_MESSAGES_Z_INDEX));
    expect(chip?.className).toContain('left-1/2');
    expect(top?.className).toContain('right-3');
  });

  it('exposes the message list surface and neither control for an empty feed', () => {
    renderList(<ConversationMessageList events={[]} pageId="a1" chatroomId="room-1" />);
    const list = screen.getByTestId('conversation-message-list');
    expect(list).toHaveTextContent('No messages yet');
    expect(screen.getByText('No messages yet')).toBeInTheDocument();
    expect(document.querySelector('[data-testid="conversation-jump-to-top"]')).toBeNull();
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });
});

describe('prompt record availability', () => {
  beforeEach(() => {
    promptAvailabilityQuery.mockReset();
    rowRenderCounts.clear();
    rowChatroomIds.clear();
  });

  function promptRow(id: string): HTMLElement {
    const el = document.querySelector(`[data-testid="event-row-${id}"]`);
    if (!el) throw new Error(`row ${id} is not rendered`);
    return el as HTMLElement;
  }

  const TASK_MESSAGE: Message = {
    _id: 'msg-user-task',
    type: 'message',
    senderRole: 'user',
    content: 'Task message',
    taskId: 'task-1',
    _creationTime: 1,
  };

  const PLAIN_MESSAGE: Message = {
    _id: 'msg-user-plain',
    type: 'message',
    senderRole: 'user',
    content: 'Plain message',
    _creationTime: 2,
  };

  const HANDOFF_MESSAGE: Message = {
    _id: 'handoff-1',
    type: 'handoff',
    senderRole: 'builder',
    targetRole: 'planner',
    content: 'Handoff body',
    _creationTime: 3,
  };

  function renderEvents(messages: Message[]) {
    const events = messages.map((message) => mapMessageToTimelineEvent(message));
    return renderList(<ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />);
  }

  it('shows the control only on the delivered user row that created a task', async () => {
    promptAvailabilityQuery.mockResolvedValue({ messageIds: [TASK_MESSAGE._id] });
    renderEvents([TASK_MESSAGE, PLAIN_MESSAGE]);

    await waitFor(() =>
      expect(
        within(promptRow(TASK_MESSAGE._id)).getByTestId('view-system-prompt')
      ).toBeInTheDocument()
    );
    expect(within(promptRow(PLAIN_MESSAGE._id)).queryByTestId('view-system-prompt')).toBeNull();
  });

  it('never requests or shows a control on a team handoff row', async () => {
    promptAvailabilityQuery.mockResolvedValue({ messageIds: [TASK_MESSAGE._id] });
    renderEvents([TASK_MESSAGE, HANDOFF_MESSAGE]);

    await waitFor(() =>
      expect(
        within(promptRow(TASK_MESSAGE._id)).getByTestId('view-system-prompt')
      ).toBeInTheDocument()
    );

    expect(within(promptRow(HANDOFF_MESSAGE._id)).queryByTestId('view-system-prompt')).toBeNull();
    const requested = promptAvailabilityQuery.mock.calls.flatMap(
      (call) => (call[1] as { messageIds: string[] }).messageIds
    );
    expect(requested).toEqual([TASK_MESSAGE._id]);
  });

  it('does not re-render unaffected rows when the availability set grows', async () => {
    let resolveBatch!: (value: { messageIds: string[] }) => void;
    promptAvailabilityQuery.mockReturnValue(
      new Promise((resolve) => {
        resolveBatch = resolve;
      })
    );

    renderEvents([TASK_MESSAGE, PLAIN_MESSAGE]);
    rowRenderCounts.clear();

    act(() => {
      resolveBatch({ messageIds: [TASK_MESSAGE._id] });
    });

    await waitFor(() =>
      expect(
        within(promptRow(TASK_MESSAGE._id)).getByTestId('view-system-prompt')
      ).toBeInTheDocument()
    );

    expect([...rowRenderCounts.keys()]).toEqual([TASK_MESSAGE._id]);
  });

  it('silently misses when the availability query rejects', async () => {
    promptAvailabilityQuery.mockRejectedValue(new Error('boom'));
    renderEvents([TASK_MESSAGE, PLAIN_MESSAGE]);

    await waitFor(() => expect(promptAvailabilityQuery).toHaveBeenCalledTimes(1));

    expect(promptRow(TASK_MESSAGE._id)).toBeInTheDocument();
    expect(promptRow(PLAIN_MESSAGE._id)).toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid="view-system-prompt"]')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the control on an agent-only page once the details dialog asks for it', async () => {
    promptAvailabilityQuery.mockResolvedValue({ messageIds: [HANDOFF_MESSAGE._id] });
    renderEvents([HANDOFF_MESSAGE]);

    fireEvent.click(
      within(promptRow(HANDOFF_MESSAGE._id)).getByRole('button', { name: 'Show full handoff' })
    );

    await waitFor(() =>
      expect(screen.getByTestId('timeline-handoff-prompt-record')).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId('timeline-handoff-prompt-record')).getByRole('button', {
        name: 'View system prompt',
      })
    ).toBeVisible();

    // The page asked for nothing on its own: the only requested id is the dialog's.
    const requested = promptAvailabilityQuery.mock.calls.flatMap(
      (call) => (call[1] as { messageIds: string[] }).messageIds
    );
    expect(requested).toEqual([HANDOFF_MESSAGE._id]);
    expect((promptAvailabilityQuery.mock.calls[0][1] as { chatroomId: string }).chatroomId).toBe(
      'room-1'
    );
  });

  it('does not request a team id until its dialog mounts', async () => {
    promptAvailabilityQuery.mockResolvedValue({ messageIds: [HANDOFF_MESSAGE._id] });
    renderEvents([HANDOFF_MESSAGE]);

    await waitFor(() => expect(promptRow(HANDOFF_MESSAGE._id)).toBeInTheDocument());
    expect(promptAvailabilityQuery).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="view-system-prompt"]')).toBeNull();
  });
});

describe('bottom anchor and older-batch prepend', () => {
  function metricList() {
    return document.querySelector<HTMLElement>('[data-testid="conversation-message-list"]')!;
  }

  it('holds the top visible row while an older batch prepends', () => {
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 3000, scrollTop: 0 });
    try {
      const events = Array.from({ length: 50 }, (_, index) => makeEvent(`msg-${index}`));
      const { rerender } = renderList(
        <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" canLoadMore />
      );

      stub.container.scrollTop = 0;
      stub.container.scrollHeight = 3030;
      rerender(
        <ConversationMessageList
          events={events}
          pageId="a1"
          chatroomId="room-1"
          canLoadMore
          isLoadingMore
        />
      );

      const olderEvents = Array.from({ length: 100 }, (_, index) => makeEvent(`msg-${index}`));
      stub.container.scrollHeight = 6000;
      rerender(
        <ConversationMessageList
          events={olderEvents}
          pageId="a1"
          chatroomId="room-1"
          canLoadMore
          isLoadingMore={false}
        />
      );

      expect(metricList().scrollTop).toBe(3000);

      stub.container.scrollHeight = 6030;
      rerender(
        <ConversationMessageList
          events={olderEvents}
          pageId="a1"
          chatroomId="room-1"
          canLoadMore
          isLoadingMore
        />
      );

      const oldestEvents = Array.from({ length: 150 }, (_, index) => makeEvent(`msg-${index}`));
      stub.container.scrollHeight = 9000;
      rerender(
        <ConversationMessageList
          events={oldestEvents}
          pageId="a1"
          chatroomId="room-1"
          canLoadMore
          isLoadingMore={false}
        />
      );

      expect(metricList().scrollTop).toBe(6000);
    } finally {
      stub.restore();
    }
  });

  it('restores the position when an older batch is empty', () => {
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 3030, scrollTop: 0 });
    try {
      const events = Array.from({ length: 50 }, (_, index) => makeEvent(`msg-${index}`));
      const { rerender } = renderList(
        <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" isLoadingMore />
      );

      stub.container.scrollTop = 0;
      stub.container.scrollHeight = 3000;
      rerender(
        <ConversationMessageList
          events={events}
          pageId="a1"
          chatroomId="room-1"
          isLoadingMore={false}
        />
      );

      expect(metricList().scrollTop).toBe(0);
    } finally {
      stub.restore();
    }
  });

  it('keeps the anchor when a live row appends at the bottom while scrolled up', () => {
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 6000, scrollTop: 1000 });
    try {
      const events = Array.from({ length: 100 }, (_, index) => makeEvent(`msg-${index}`));
      const { rerender } = renderList(
        <ConversationMessageList events={events} pageId="a1" chatroomId="room-1" />
      );

      stub.container.scrollTop = 1000;
      fireEvent.scroll(metricList());
      expect(
        document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
      ).not.toBeNull();

      stub.container.scrollHeight = 6100;
      rerender(
        <ConversationMessageList
          events={[...events, makeEvent('msg-live')]}
          pageId="a1"
          chatroomId="room-1"
        />
      );

      expect(metricList().scrollTop).toBe(1000);
      expect(
        document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
      ).not.toBeNull();
    } finally {
      stub.restore();
    }
  });

  it('does not open a programmatic-scroll window on the page anchor', () => {
    renderList(
      <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
    );
    const list = metricList();
    setScrollMetrics(list, { clientHeight: 400, scrollHeight: 1200, scrollTop: 100 });
    fireEvent.scroll(list);

    expect(
      document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
    ).not.toBeNull();
  });
});

describe('pinned tail follow on append', () => {
  /** Geometry stubs: jsdom has no layout, so the scroll metrics are the external port. */
  let container: { clientHeight: number; scrollHeight: number; scrollTop: number };
  let restoreMetrics: () => void;

  beforeEach(() => {
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 800, scrollTop: 400 });
    container = stub.container;
    restoreMetrics = stub.restore;
  });

  afterEach(() => {
    restoreMetrics();
  });

  const userEvent = mapMessageToTimelineEvent({
    _id: 'user-1',
    type: 'message',
    senderRole: 'user',
    content: 'Hello',
    _creationTime: 1,
  });
  const appendedEvent = mapMessageToTimelineEvent({
    _id: 'user-2',
    type: 'message',
    senderRole: 'user',
    content: 'Next',
    _creationTime: 3,
  });

  function listEl() {
    return document.querySelector<HTMLElement>('[data-testid="conversation-message-list"]')!;
  }

  it('snaps a pinned feed to the bottom when a non-plan row is appended', () => {
    const { rerender } = renderList(
      <ConversationMessageList events={[userEvent]} pageId="a1" chatroomId="room-1" />
    );
    // The mount anchor pins the feed at the bottom; keep it there.
    container.scrollTop = 400;
    fireEvent.scroll(listEl());
    container.scrollHeight = 1600;

    rerender(
      <ConversationMessageList
        events={[userEvent, appendedEvent]}
        pageId="a1"
        chatroomId="room-1"
      />
    );

    expect(listEl().scrollTop).toBe(1200);
  });

  it('keeps an unpinned feed in place and shows the jump chip when a row is appended', () => {
    const { rerender } = renderList(
      <ConversationMessageList events={[userEvent]} pageId="a1" chatroomId="room-1" />
    );
    container.scrollTop = 100;
    fireEvent.scroll(listEl());
    container.scrollHeight = 1000;

    rerender(
      <ConversationMessageList
        events={[userEvent, appendedEvent]}
        pageId="a1"
        chatroomId="room-1"
      />
    );

    expect(listEl().scrollTop).toBe(100);
    expect(
      document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
    ).not.toBeNull();
  });

  it('stays pinned at the bottom when a row appends after a send request was applied', () => {
    const onPinToBottomApplied = vi.fn();
    const { rerender } = renderList(
      <ConversationMessageList events={[userEvent]} pageId="a1" chatroomId="room-1" />
    );
    // Unpin the feed: the send request must pin it again.
    container.scrollTop = 100;
    fireEvent.scroll(listEl());

    rerender(
      <ConversationMessageList
        events={[userEvent]}
        pageId="a1"
        chatroomId="room-1"
        pinToBottomPending
        onPinToBottomApplied={onPinToBottomApplied}
      />
    );
    expect(listEl().scrollTop).toBe(400);
    expect(onPinToBottomApplied).toHaveBeenCalledTimes(1);

    // The parent clears the request; the pinned tail follow alone keeps the bottom.
    container.scrollHeight = 1000;
    rerender(
      <ConversationMessageList
        events={[userEvent, appendedEvent]}
        pageId="a1"
        chatroomId="room-1"
      />
    );

    expect(listEl().scrollTop).toBe(600);
    expect(document.querySelector('[data-testid="conversation-jump-to-new-messages"]')).toBeNull();
  });
});
