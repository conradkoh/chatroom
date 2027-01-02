'use client';

import { useState, useRef, useEffect, useCallback } from 'react';

// ─── Constants ──────────────────────────────────
const AT_BOTTOM_THRESHOLD = 50;
const USER_SCROLL_TIMEOUT_MS = 200;

// ─── Types ──────────────────────────────────────
type PinnedChangeCallback = (pinned: boolean) => void;

// ─── ScrollController ───────────────────────────

/**
 * Centralised scroll-management state machine for the message feed.
 *
 * Responsibilities:
 * - Track whether the feed is "pinned" to the bottom
 * - Snap to bottom on new messages / resize (when pinned)
 * - Preserve scroll position on load-more (paginate up)
 * - Distinguish programmatic scrolls from user scrolls (wheel/touch)
 * - Expose a smooth "scroll to bottom" action for the floating button
 */
export class ScrollController {
  // ─── State ──────────────────────────────────
  private pinned = true;
  private userScrolling = false;
  private userScrollTimeout: ReturnType<typeof setTimeout> | null = null;
  private resizing = false;

  // ─── DOM ────────────────────────────────────
  private el: HTMLElement | null = null;
  /** Remember dimensions so composer layout events are not treated as user intent. */
  private lastClientHeight: number | null = null;
  /**
   * Whether the feed sat at the bottom when it was last measured. Content growth
   * re-anchors only while this holds: an older-batch prepend runs with the user at
   * the top, so `lastAtBottom` is false even when `pinned` is still true inside the
   * wheel/touch grace window.
   */
  private lastAtBottom = false;

  // ─── Action queue (rAF-based) ───────────────
  private pendingSnap = false;
  private rafId: number | null = null;
  /** Suppress scrollbar-driven unpin while programmatically scrolling. */
  private programmaticScroll = false;

  // ─── Observers ──────────────────────────────
  private resizeObserver: ResizeObserver | null = null;
  private contentResizeObserver: ResizeObserver | null = null;

  // ─── React state sync ──────────────────────
  private onPinnedChange: PinnedChangeCallback;

  constructor(onPinnedChange: PinnedChangeCallback) {
    this.onPinnedChange = onPinnedChange;
  }

  // ─── Public API ─────────────────────────────

  /**
   * Attach to a DOM element.
   * Sets up ResizeObserver and wheel / touch / scroll listeners.
   *
   * @param el      Scroll container whose viewport size is observed.
   * @param content Optional scroll-content element, observed so row growth after mount
   *                (prompt-record button, image load) re-anchors a pinned feed.
   */
  attach(el: HTMLElement, content?: HTMLElement | null): void {
    // Detach any previous element first
    if (this.el) {
      this.detach();
    }

    this.el = el;
    this.lastClientHeight = el.clientHeight;
    this.lastAtBottom = this.computeIsAtBottom();

    // ResizeObserver — snap when pinned and the container resizes
    // (e.g., textarea height changes cause the feed container to shrink/grow).
    // The callback runs after layout and before paint, so snapping here lands in
    // the same frame. Setting scrollTop changes no observed size, so no loop results.
    // Skip during active textarea resize (beginResize/endResize bracket).
    this.resizeObserver = new ResizeObserver(() => {
      if (this.pinned && !this.resizing) {
        this.snapImmediate();
      }
    });
    this.resizeObserver.observe(el);

    // Content observer — keep a pinned feed at the bottom when row content grows
    // (prompt-record button, image load, mermaid swap) without resizing the viewport.
    // An older-batch prepend runs with the user at the top, so `lastAtBottom` is false
    // and the observer does not fight the prepend correction.
    if (content) {
      this.contentResizeObserver = new ResizeObserver(() => {
        if (this.pinned && !this.resizing && this.lastAtBottom) {
          this.snapImmediate();
        }
      });
      this.contentResizeObserver.observe(content);
    }

    // User-initiated scroll detection (wheel / touch)
    el.addEventListener('wheel', this.handleUserScroll, { passive: true });
    el.addEventListener('touchmove', this.handleUserScroll, { passive: true });

    // Generic scroll event — re-pin detection
    el.addEventListener('scroll', this.handleScrollEvent, { passive: true });
  }

  /**
   * Detach from DOM. Tears down all observers and listeners.
   */
  detach(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.contentResizeObserver) {
      this.contentResizeObserver.disconnect();
      this.contentResizeObserver = null;
    }

    if (this.el) {
      this.el.removeEventListener('wheel', this.handleUserScroll);
      this.el.removeEventListener('touchmove', this.handleUserScroll);
      this.el.removeEventListener('scroll', this.handleScrollEvent);
    }

    if (this.userScrollTimeout !== null) {
      clearTimeout(this.userScrollTimeout);
      this.userScrollTimeout = null;
    }

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.pendingSnap = false;
    this.el = null;
    this.lastClientHeight = null;
    this.lastAtBottom = false;
  }

  /** Get current pinned state */
  get isPinned(): boolean {
    return this.pinned;
  }

  /** Whether the scroll container is within the bottom threshold. */
  isAtBottom(): boolean {
    return this.computeIsAtBottom();
  }

  /**
   * Called when new messages arrive (from useLayoutEffect).
   *
   * @param heightDiff   Change in scrollHeight since last render
   * @param wasLoadingMore  True if we were paginating up
   * @param wasNearTop    True if scrollTop < 200 before the update
   */
  onNewMessages(heightDiff: number, wasLoadingMore: boolean, wasNearTop: boolean): void {
    if (!this.el) return;

    if (wasLoadingMore || wasNearTop) {
      // Preserve scroll position — offset by the height of newly-inserted content
      this.el.scrollTop += heightDiff;
      this.lastAtBottom = this.computeIsAtBottom();
    } else if (this.pinned) {
      // Pinned → snap to bottom immediately (synchronous for useLayoutEffect)
      this.snapImmediate();
    }
  }

  /** Called when queue section changes size */
  onQueueChange(): void {
    if (this.pinned) {
      this.enqueueSnap();
    }
  }

  /**
   * Mark the feed as pinned without changing scroll position.
   * Use with a virtualizer-owned scroll (e.g. `scrollToEnd`) so DOM scroll and
   * virtual item range stay in sync.
   */
  pinToEnd(): void {
    if (!this.pinned) {
      this.pinned = true;
      this.onPinnedChange(true);
    }
  }

  /** Pin the feed and snap to the bottom immediately (non-virtualized feeds). */
  snapToBottom(): void {
    this.pinned = true;
    this.onPinnedChange(true);
    this.runProgrammaticScroll(() => this.snapImmediate());
  }

  /**
   * Pin the feed and set the viewport to the bottom in the current commit.
   * Unlike `snapToBottom`, it opens no programmatic-scroll window: the anchor runs
   * from a layout effect before paint, and the scroll event it raises reports the
   * bottom position (`atBottom` true), which keeps the feed pinned.
   */
  // fallow-ignore-next-line unused-class-member
  anchorToBottom(): void {
    this.pinned = true;
    this.onPinnedChange(true);
    this.snapImmediate();
  }

  /**
   * Called when user clicks "scroll to bottom" button.
   * Re-pins and smooth-scrolls to the bottom (non-virtualized feeds).
   */
  scrollToBottom(): void {
    if (!this.el) return;

    this.pinned = true;
    this.onPinnedChange(true);
    this.runProgrammaticScroll(() => {
      const el = this.el;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
  }

  /**
   * Called from the onScroll handler — only returns scroll position for
   * load-more checks. NO snap-back. NO re-pin (that happens internally).
   */
  getScrollPosition(): { scrollTop: number } | null {
    if (!this.el) return null;
    return { scrollTop: this.el.scrollTop };
  }

  /**
   * Called before the textarea begins resizing.
   * Prevents the ResizeObserver from enqueuing snap-backs during the resize.
   */
  beginResize(): void {
    this.resizing = true;
  }

  /**
   * Called after the textarea finishes resizing.
   * Clears the resizing flag and, if pinned, snaps to bottom synchronously.
   */
  endResize(): void {
    this.resizing = false;
    if (this.pinned) {
      this.snapImmediate();
    }
  }

  // ─── Private ────────────────────────────────

  /** Enqueue a snap-to-bottom in the next animation frame */
  private enqueueSnap(): void {
    this.pendingSnap = true;

    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(() => {
        this.processQueue();
      });
    }
  }

  /** Process the pending action (called via rAF) */
  private processQueue(): void {
    if (this.pendingSnap && this.pinned && this.el) {
      this.snapImmediate();
    }

    this.pendingSnap = false;
    this.rafId = null;
  }

  /** Immediately set scrollTop to bottom (synchronous, for useLayoutEffect) */
  private snapImmediate(): void {
    if (this.el) {
      this.el.scrollTop = this.getMaxScrollTop();
      this.lastAtBottom = true;
    }
  }

  private getMaxScrollTop(): number {
    if (!this.el) return 0;
    return Math.max(0, this.el.scrollHeight - this.el.clientHeight);
  }

  private runProgrammaticScroll(action: () => void): void {
    this.programmaticScroll = true;
    action();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this.programmaticScroll = false;
      });
    });
  }

  /** Check whether the scroll container is at the bottom (within threshold) */
  private computeIsAtBottom(): boolean {
    if (!this.el) return false;
    const { scrollTop, scrollHeight, clientHeight } = this.el;
    return scrollHeight - scrollTop - clientHeight < AT_BOTTOM_THRESHOLD;
  }

  /**
   * Handle wheel / touchmove — mark as user-initiated scroll.
   * Sets `userScrolling = true` synchronously (before the scroll event fires).
   * After 200ms of inactivity, checks if user has scrolled away from bottom.
   */
  private handleUserScroll = (): void => {
    this.userScrolling = true;

    if (this.userScrollTimeout !== null) {
      clearTimeout(this.userScrollTimeout);
    }

    this.userScrollTimeout = setTimeout(() => {
      this.userScrolling = false;
      this.userScrollTimeout = null;

      // After the user stops scrolling, sync pinned state with position
      const atBottom = this.computeIsAtBottom();
      this.lastAtBottom = atBottom;
      if (!atBottom && this.pinned) {
        this.pinned = false;
        this.onPinnedChange(false);
      } else if (atBottom && !this.pinned) {
        this.pinned = true;
        this.onPinnedChange(true);
      }
    }, USER_SCROLL_TIMEOUT_MS);
  };

  /**
   * Handle scroll event — sync pin state from position (scrollbar drags, smooth scroll end).
   */
  private handleScrollEvent = (): void => {
    if (this.programmaticScroll) return;

    const el = this.el;
    if (!el) return;
    const atBottom = this.computeIsAtBottom();
    this.lastAtBottom = atBottom;
    const layoutResized =
      this.lastClientHeight !== null &&
      this.lastClientHeight > 0 &&
      el.clientHeight !== this.lastClientHeight;
    this.lastClientHeight = el.clientHeight;

    // Re-pin as soon as the user reaches the bottom (including during wheel/touch scroll).
    if (atBottom && !this.pinned) {
      this.pinned = true;
      this.onPinnedChange(true);
      return;
    }

    if (this.userScrolling) return;

    if (!atBottom && this.pinned) {
      // Composer growth changes height without user intent; keep the feed pinned.
      // Snap synchronously: the feed stays at the bottom in this turn.
      if (layoutResized) {
        this.snapImmediate();
        return;
      }
      this.pinned = false;
      this.onPinnedChange(false);
    }
  };
}

// ─── React Hook ─────────────────────────────────

/**
 * Hook that creates and manages a ScrollController instance.
 *
 * Returns:
 * - `controller` — ref to the ScrollController (pass to attach/detach)
 * - `isPinned`   — React state for driving UI (floating button visibility)
 * - `scrollToBottom` — stable callback for the button's onClick
 * - `beginResize` — call before textarea resize starts
 * - `endResize`   — call after textarea resize completes
 */
export function useScrollController(): {
  controller: React.MutableRefObject<ScrollController>;
  isPinned: boolean;
  scrollToBottom: () => void;
  beginResize: () => void;
  endResize: () => void;
} {
  const [isPinned, setIsPinned] = useState(true);
  const controllerRef = useRef<ScrollController>(new ScrollController(setIsPinned));

  // Cleanup on unmount
  useEffect(() => {
    return () => controllerRef.current.detach();
  }, []);

  const scrollToBottom = useCallback(() => {
    controllerRef.current.scrollToBottom();
  }, []);

  const beginResize = useCallback(() => {
    controllerRef.current.beginResize();
  }, []);

  const endResize = useCallback(() => {
    controllerRef.current.endResize();
  }, []);

  return { controller: controllerRef, isPinned, scrollToBottom, beginResize, endResize };
}
