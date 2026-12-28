import { describe, expect, test, vi } from 'vitest';

import { ScrollController } from './useScrollController';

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
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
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
    frame.mockRestore();
  });

  test('stays pinned and snaps in the same turn when the observed container resizes', () => {
    let notifyContainer: (() => void) | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notifyContainer = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el);
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 376 });
    notifyContainer!();
    expect(el.scrollTop).toBe(824);
    expect(frame).not.toHaveBeenCalled();
    frame.mockRestore();
  });

  test('snaps when observed content grows while pinned, but not after the user leaves the bottom', () => {
    const observed: { callback: () => void; targets: Element[] }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly record: { callback: () => void; targets: Element[] };
        constructor(callback: () => void) {
          this.record = { callback, targets: [] };
          observed.push(this.record);
        }
        observe(target: Element) {
          this.record.targets.push(target);
        }
        disconnect() {}
      }
    );
    const content = document.createElement('div');
    const el = feed(400, 1200, 800);
    const controller = new ScrollController(() => {});
    controller.attach(el, content);
    const notifyContent = () => {
      for (const record of observed) {
        if (record.targets.includes(content)) record.callback();
      }
    };

    // Pinned and at the bottom: a row growing after mount re-anchors the feed.
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1236 });
    notifyContent();
    expect(el.scrollTop).toBe(836);

    // The user leaves the bottom: content growth keeps the scroll position.
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 200 });
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(false);
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1500 });
    notifyContent();
    expect(el.scrollTop).toBe(200);
  });

  test('unchanged dimensions still unpin when away from bottom', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    const el = feed(400, 1200, 100);
    const controller = new ScrollController(() => {});
    controller.attach(el);
    el.dispatchEvent(new Event('scroll'));
    expect(controller.isPinned).toBe(false);
  });

  test('snapToBottom pins an unpinned feed and snaps to the bottom', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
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
    frame.mockRestore();
  });

  test('re-pins when a user reaches the bottom', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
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
