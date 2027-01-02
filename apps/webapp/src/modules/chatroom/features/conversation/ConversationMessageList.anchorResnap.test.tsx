import { act, fireEvent, render } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import type * as ConvexSessions from 'convex-helpers/react/sessions';
import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConversationMessageList } from './ConversationMessageList';
import { AttachmentsProvider } from '../../attachments';
import type * as TimelineEventRowModule from '../../components/timeline/TimelineEventRow';

/**
 * Evidence tests for the "feed opens short of the bottom" report.
 *
 * jsdom has no layout, so the scroll metrics are supplied as an external port on
 * HTMLElement.prototype, exactly as ConversationMessageList.test.tsx does. The
 * difference here is that the metrics stay MUTABLE: a row growing after mount
 * (a prompt-record button appearing, an image loading) is a change of
 * `scrollHeight` only, and a composer growing is a change of `clientHeight`
 * only. Both are expressed by mutating the same metric object after mount and
 * delivering the ResizeObserver callback a browser would deliver for that change.
 */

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
  TimelineMarkdownBody: ({ content }: { content: string }) => (
    <div className="prose" data-testid="timeline-markdown-body">
      {content}
    </div>
  ),
}));

vi.mock('../../components/timeline/TimelineEventRow', async (importOriginal) => {
  const actual = await importOriginal<typeof TimelineEventRowModule>();
  const { memo } = await import('react');
  return {
    TimelineEventRow: memo(function CountingTimelineEventRow(
      props: Parameters<typeof actual.TimelineEventRow>[0]
    ) {
      return (
        <div data-testid={`event-row-${props.event.id}`}>
          <actual.TimelineEventRow {...props} />
        </div>
      );
    }),
  };
});

/** Mirrors the production user-row shape, including a taskId so it is a prompt-record candidate. */
const makeEvent = (id: string, taskId?: string) => ({
  id,
  kind: 'user_message' as const,
  creationTime: 100,
  message: {
    _id: id,
    content: id,
    type: 'message' as const,
    senderRole: 'user' as const,
    _creationTime: 100,
    ...(taskId ? { taskId } : {}),
  },
});

type Metrics = { clientHeight: number; scrollHeight: number; scrollTop: number };

/** Mutable feed metrics behind a prototype port, so a test can grow content or shrink the viewport. */
function stubFeedMetrics(initial: Metrics) {
  const container: Metrics = { ...initial };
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

type ObserverRecord = {
  callback: ResizeObserverCallback;
  targets: Element[];
};

/**
 * jsdom never delivers ResizeObserver callbacks. Record every observer and the targets
 * it watches, so a test can deliver the callback a browser sends for the element that
 * actually changed size. Only observers watching a changed element fire.
 */
function recordResizeObservers() {
  const original = globalThis.ResizeObserver;
  const records: ObserverRecord[] = [];
  // The controller ignores the observer argument, so a no-op handle is enough.
  const observer: ResizeObserver = { observe() {}, unobserve() {}, disconnect() {} };

  globalThis.ResizeObserver = class RecordingResizeObserver {
    private readonly record: ObserverRecord;

    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, targets: [] };
      records.push(this.record);
    }

    observe(target: Element) {
      this.record.targets.push(target);
    }

    unobserve() {}

    disconnect() {}
  };

  return {
    /** Deliver a resize notification for the elements whose size changed. */
    deliver(changed: Element[]) {
      act(() => {
        for (const record of records) {
          // The controller ignores entry details, so a target-only entry is enough.
          const entries = record.targets
            .filter((target) => changed.includes(target))
            .map((target) => ({ target }) as ResizeObserverEntry);
          if (entries.length > 0) {
            record.callback(entries, observer);
          }
        }
      });
    },
    restore() {
      globalThis.ResizeObserver = original;
    },
  };
}

function renderList(ui: React.ReactElement) {
  return render(ui, { wrapper: AttachmentsProvider });
}

/** Let pending microtasks run so an async provider settles after paint. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

function listElement(): HTMLElement {
  const list = document.querySelector('[data-testid="conversation-message-list"]');
  if (!list) throw new Error('conversation-message-list is not rendered');
  return list as HTMLElement;
}

function contentElement(): HTMLElement {
  const content = document.querySelector('[data-testid="conversation-message-content"]');
  if (!content) throw new Error('conversation-message-content is not rendered');
  return content as HTMLElement;
}

/** h-7 (28px) PromptRecordButton under mt-2 (8px). */
const PROMPT_RECORD_BLOCK_HEIGHT_PX = 36;

describe('feed anchor after post-mount layout changes', () => {
  afterEach(() => {
    promptAvailabilityQuery.mockReset();
  });

  it('re-anchors when a row grows after mount (scrollHeight grows, no events change)', () => {
    promptAvailabilityQuery.mockReturnValue(new Promise(() => {}));
    const resize = recordResizeObservers();
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 1200, scrollTop: 0 });
    try {
      renderList(
        <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
      );

      // The page anchor runs before paint.
      expect(listElement().scrollTop).toBe(800);

      // A row grows after mount. Nothing about the events array or the viewport changes.
      stub.container.scrollHeight = 1200 + PROMPT_RECORD_BLOCK_HEIGHT_PX;
      // A browser delivers the content resize callback after layout.
      resize.deliver([contentElement()]);

      // The feed follows the growth to stay at the bottom.
      expect(listElement().scrollTop).toBe(836);
    } finally {
      stub.restore();
      resize.restore();
    }
  });

  it('snaps in the same turn when the viewport shrinks (composer grows)', () => {
    promptAvailabilityQuery.mockReturnValue(new Promise(() => {}));
    // A frame that never runs proves the correction does not wait for animationFrame.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    const resize = recordResizeObservers();
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 1200, scrollTop: 0 });
    try {
      renderList(
        <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
      );

      expect(listElement().scrollTop).toBe(800);

      // The composer auto-resizes before paint: the feed viewport loses 24px.
      stub.container.clientHeight = 376;
      // A browser delivers the container resize callback after layout, before paint.
      resize.deliver([listElement()]);

      // The feed is at the new bottom in the same turn, without an animation frame.
      expect(listElement().scrollTop).toBe(824);
    } finally {
      stub.restore();
      resize.restore();
      frame.mockRestore();
    }
  });

  it('late prompt-record availability grows the row and keeps the tail at the bottom', async () => {
    promptAvailabilityQuery.mockResolvedValue({ messageIds: ['msg-1'] });
    const resize = recordResizeObservers();
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 1200, scrollTop: 0 });
    try {
      renderList(
        <ConversationMessageList
          events={[makeEvent('msg-1', 'task-1')]}
          pageId="a1"
          chatroomId="room-1"
        />
      );

      expect(listElement().scrollTop).toBe(800);
      expect(document.querySelector('[data-testid="timeline-user-prompt-record"]')).toBeNull();

      await settle();

      // The real PromptAvailabilityProvider resolved and the user row gained its control.
      const promptRecord = document.querySelector('[data-testid="timeline-user-prompt-record"]');
      expect(promptRecord).not.toBeNull();
      expect(contentElement()).toContainElement(promptRecord as HTMLElement);

      // The resolved control grew the row after the anchor commit.
      stub.container.scrollHeight = 1200 + PROMPT_RECORD_BLOCK_HEIGHT_PX;
      resize.deliver([contentElement()]);

      // The pinned feed re-anchors, so the prompt-record row stays fully visible at the bottom.
      const list = listElement();
      expect(list.scrollTop).toBe(836);
      expect(list.scrollTop + list.clientHeight).toBe(list.scrollHeight);
    } finally {
      stub.restore();
      resize.restore();
    }
  });

  it('does not snap when content grows while the feed is unpinned', () => {
    promptAvailabilityQuery.mockReturnValue(new Promise(() => {}));
    const resize = recordResizeObservers();
    const stub = stubFeedMetrics({ clientHeight: 400, scrollHeight: 1200, scrollTop: 0 });
    try {
      renderList(
        <ConversationMessageList events={[makeEvent('msg-1')]} pageId="a1" chatroomId="room-1" />
      );
      expect(listElement().scrollTop).toBe(800);

      // The user scrolls up; the feed leaves the bottom and becomes unpinned.
      stub.container.scrollTop = 200;
      fireEvent.scroll(listElement());
      expect(
        document.querySelector('[data-testid="conversation-jump-to-new-messages"]')
      ).not.toBeNull();

      // Content grows after the user left the bottom (an older-batch prepend or a row load).
      stub.container.scrollHeight = 1200 + PROMPT_RECORD_BLOCK_HEIGHT_PX;
      resize.deliver([contentElement()]);

      // The unpinned feed keeps the user's scroll position.
      expect(listElement().scrollTop).toBe(200);
    } finally {
      stub.restore();
      resize.restore();
    }
  });
});
