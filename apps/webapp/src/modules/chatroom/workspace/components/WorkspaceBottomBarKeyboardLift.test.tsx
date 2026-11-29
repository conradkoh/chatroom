import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceBottomBarShell, useWorkspaceBottomBarKeyboardLiftPx } from './WorkspaceBottomBar';

import { getKeyboardInsetLayoutStyle } from '@/hooks/getKeyboardInsetLayoutStyle';

vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => false }));

const LAYOUT_HEIGHT_PX = 800;
const KEYBOARD_PX = 300;
/** Shell's own settle window plus the hook's delayed rechecks (100 ms and 300 ms). */
const SETTLE_MS = 300;

type FakeVisualViewport = EventTarget & { height: number; offsetTop: number; scale: number };

let viewport: FakeVisualViewport;

beforeEach(() => {
  vi.useFakeTimers();
  viewport = Object.assign(new EventTarget(), {
    height: LAYOUT_HEIGHT_PX - KEYBOARD_PX, // keyboard open: visible height 500
    offsetTop: 0,
    scale: 1,
  });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    get: () => LAYOUT_HEIGHT_PX,
  });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  delete (window as { visualViewport?: unknown }).visualViewport;
  delete (document.documentElement as { clientHeight?: number }).clientHeight;
});

function installComposer(): HTMLTextAreaElement {
  const root = document.createElement('div');
  root.setAttribute('data-main-chat-composer', '');
  const textarea = document.createElement('textarea');
  root.appendChild(textarea);
  document.body.appendChild(root);
  return textarea;
}

const lift = (mobile = true) => renderHook(() => useWorkspaceBottomBarKeyboardLiftPx(mobile));

describe('useWorkspaceBottomBarKeyboardLiftPx', () => {
  it('returns the keyboard height once the composer is focused and the keyboard settles', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(300);
  });

  it('keeps the lift when the browser pans the viewport after the keyboard settles', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(1000)); // well past the follow window
    expect(result.current).toBe(300);
    act(() => {
      viewport.offsetTop = 120; // user pans the page up to reveal the header
      viewport.dispatchEvent(new Event('scroll'));
    });
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(300);
  });

  it('still follows a scroll that lands while the keyboard is settling (iOS scroll-into-view)', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus());
    act(() => {
      viewport.offsetTop = 40;
      viewport.dispatchEvent(new Event('scroll'));
    });
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(260);
  });

  it('does not follow a pan that lands after the follow window, even one trailing an in-window scroll', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus()); // window armed at t=0, closes at 600 ms
    act(() => vi.advanceTimersByTime(590));
    act(() => {
      viewport.offsetTop = 120; // still inside the window: lift follows once to 180
      viewport.dispatchEvent(new Event('scroll'));
    });
    act(() => vi.advanceTimersByTime(60)); // t=650 ms, window closed
    act(() => {
      viewport.offsetTop = 200; // a pan after the window: must not re-lift
      viewport.dispatchEvent(new Event('scroll'));
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(180);
  });

  it('re-lifts when the keyboard height changes', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(1000));
    act(() => {
      viewport.height = 450; // keyboard grew to 350px
      viewport.offsetTop = 120;
      viewport.dispatchEvent(new Event('resize'));
    });
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(230);
  });

  it('clears the lift when the composer loses focus', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    act(() => composer.blur());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(0);
  });

  it('returns 0 on desktop even when the composer is focused', () => {
    const composer = installComposer();
    const { result } = lift(false);
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(0);
  });

  it('returns 0 under pinch-zoom with a non-zero offsetTop instead of reserving the fake occlusion', () => {
    const composer = installComposer();
    // 800px layout pinched to 2x reads as 400px visible; panned 60px leaves 340px "occlusion".
    viewport.scale = 2;
    viewport.height = LAYOUT_HEIGHT_PX / 2;
    viewport.offsetTop = 60;
    const { result } = lift();
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(0);
    // The chatroom root maps 0 to no padding, so the column cannot reflow.
    expect(getKeyboardInsetLayoutStyle(result.current)).toEqual({});
  });

  it('keeps the lift at scale 1.01 and drops it once the scale exceeds the threshold', () => {
    const composer = installComposer();
    const { result } = lift();
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(300);

    act(() => {
      viewport.scale = 1.01;
      viewport.dispatchEvent(new Event('resize'));
    });
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(300);

    act(() => {
      viewport.scale = 1.02;
      viewport.dispatchEvent(new Event('resize'));
    });
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    expect(result.current).toBe(0);
  });
});

describe('WorkspaceBottomBarShell with a browser visualViewport', () => {
  it('never translates the bar itself and still suppresses the safe-area inset', () => {
    const composer = installComposer();
    render(
      <WorkspaceBottomBarShell>
        <span>content</span>
      </WorkspaceBottomBarShell>
    );
    act(() => composer.focus());
    act(() => vi.advanceTimersByTime(SETTLE_MS));
    const bar = screen.getByTestId('workspace-bottom-bar');
    expect(bar.style.transform).toBe('');
    expect(bar.getAttribute('data-bottom-inset')).toBe('suppressed');
  });
});
