import { afterEach, describe, expect, test, vi } from 'vitest';

import { ScrollController } from './useScrollController';

type ObservedResize = { callback: ResizeObserverCallback; targets: Element[] };

/** Replace ResizeObserver so a test can deliver the callback for a changed element. */
function recordResizeObservers() {
  const observed: ObservedResize[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly record: ObservedResize;
      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, targets: [] };
        observed.push(this.record);
      }
      observe(target: Element) {
        this.record.targets.push(target);
      }
      unobserve() {}
      disconnect() {}
    }
  );
  // The controller ignores the entries and reads the scroll metrics only.
  const observer: ResizeObserver = { observe() {}, unobserve() {}, disconnect() {} };
  return {
    /** Deliver a resize notification to every observer watching `target`. */
    notify(target: Element) {
      for (const record of observed) {
        if (record.targets.includes(target)) record.callback([], observer);
      }
    },
  };
}

/** Replace ResizeObserver for tests that never deliver a callback. */
function stubSilentResizeObserver() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function feed(clientHeight: number, scrollHeight: number, scrollTop: number) {
  const el = document.createElement('div');
  Object.defineProperties(el, {
    clientHeight: { configurable: true, writable: true, value: clientHeight },
    scrollHeight: { configurable: true, writable: true, value: scrollHeight },
    scrollTop: { configurable: true, writable: true, value: scrollTop },
  });
  Object.defineProperty(el, 'scrollTo', {
    configurable: true,
    value: ({ top }: { top: number }) =>
      Object.defineProperty(el, 'scrollTop', { configurable: true, value: top }),
  });
  return el;
}

describe('ScrollController composer resize pinning', () => {
  test('stays pinned and snaps to the new bottom in the same turn when client height shrinks', () => {
    stubSilentResizeObserver();
    // A frame that never runs proves the snap does not wait for requestAnimationFrame.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el);
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 });
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(true);
    expect(el.scrollTop).toBe(900);
    expect(frame).not.toHaveBeenCalled();
  });

  test('stays pinned and snaps in the same turn when the observed container resizes', () => {
    const resize = recordResizeObservers();
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el);
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 376 });
    resize.notify(el);
    expect(el.scrollTop).toBe(824);
    expect(frame).not.toHaveBeenCalled();
  });

  test('snaps when observed content grows while pinned, but not after the user leaves the bottom', () => {
    const resize = recordResizeObservers();
    const content = document.createElement('div');
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el, content);

    // Pinned and at the bottom: a row growing after mount re-anchors the feed.
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1236 });
    resize.notify(content);
    expect(el.scrollTop).toBe(836);

    // The user leaves the bottom: content growth keeps the scroll position.
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 200 });
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(false);
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1500 });
    resize.notify(content);
    expect(el.scrollTop).toBe(200);
  });

  test('keeps the scroll position on content growth inside the wheel grace window', () => {
    const resize = recordResizeObservers();
    const content = document.createElement('div');
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el, content);

    // A wheel scroll keeps the feed pinned during the grace window, off the bottom.
    el.dispatchEvent(new Event('wheel'));
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 200 });
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(true);

    // Content growth (for example an older-batch prepend) must not snap back.
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1500 });
    resize.notify(content);
    expect(el.scrollTop).toBe(200);

    controller.detach();
  });

  test('unchanged dimensions still unpin when away from bottom', () => {
    stubSilentResizeObserver();
    const el = feed(400, 1200, 100);
    const controller = new ScrollController(() => {});
    controller.attach(el);
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(false);
  });

  test('snapToBottom pins an unpinned feed and snaps to the bottom', () => {
    stubSilentResizeObserver();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    const onPinnedChange = vi.fn();
    const el = feed(400, 1200, 100);
    const controller = new ScrollController(onPinnedChange);
    controller.attach(el);
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(false);

    controller.snapToBottom();

    expect(controller.isPinned).toBe(true);
    expect(onPinnedChange).toHaveBeenCalledWith(true);
    expect(el.scrollTop).toBe(800);
  });

  test('re-pins when a user reaches the bottom', () => {
    stubSilentResizeObserver();
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el);
    Object.defineProperty(el, 'scrollTop', { configurable: true, value: 100 });
    el.dispatchEvent(new Event('scroll'));
    Object.defineProperty(el, 'scrollTop', { configurable: true, value: 800 });
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(true);
  });
});
