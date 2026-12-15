// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getAIGatewayShortcutLabel,
  isAIGatewayShortcut,
  isMacPlatform,
  useAIGatewayShortcut,
} from './use-ai-gateway-shortcut';

type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing' | 'repeat'
>;

function makeEvent(overrides: Partial<ShortcutEvent> = {}): ShortcutEvent {
  return {
    key: 'p',
    shiftKey: true,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    repeat: false,
    ...overrides,
  };
}

function setPlatform(platform: string) {
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: platform });
}

afterEach(() => {
  cleanup();
  setPlatform('');
  vi.restoreAllMocks();
});

describe('AI Gateway shortcut helpers', () => {
  it('detects Mac platforms from navigator', () => {
    expect(isMacPlatform({ platform: 'MacIntel' })).toBe(true);
    expect(isMacPlatform({ platform: 'Win32' })).toBe(false);
    expect(isMacPlatform({ platform: 'Linux x86_64' })).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });

  it('labels the shortcut per platform', () => {
    expect(getAIGatewayShortcutLabel(true)).toBe('⌘⇧P');
    expect(getAIGatewayShortcutLabel(false)).toBe('Ctrl+Shift+P');
  });

  it('accepts platform primary modifier plus Shift and P', () => {
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true }), true)).toBe(true);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, key: 'P' }), true)).toBe(true);
    expect(isAIGatewayShortcut(makeEvent({ ctrlKey: true }), false)).toBe(true);
    expect(isAIGatewayShortcut(makeEvent({ ctrlKey: true, key: 'P' }), false)).toBe(true);
  });

  it('rejects missing Shift, wrong keys, Alt, opposite modifiers, composing, and repeat', () => {
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, shiftKey: false }), true)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, key: 'q' }), true)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, altKey: true }), true)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, ctrlKey: true }), true)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ ctrlKey: true }), true)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true }), false)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ ctrlKey: true, metaKey: true }), false)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, isComposing: true }), true)).toBe(false);
    expect(isAIGatewayShortcut(makeEvent({ metaKey: true, repeat: true }), true)).toBe(false);
  });
});

describe('useAIGatewayShortcut', () => {
  it('switches from another tab, prevents default, and requests heading focus', () => {
    setPlatform('MacIntel');
    const setActiveTab = vi.fn();
    const requestHeadingFocus = vi.fn();
    renderHook(() =>
      useAIGatewayShortcut({ activeTab: 'logs', setActiveTab, requestHeadingFocus })
    );

    const event = new KeyboardEvent('keydown', {
      key: 'p',
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(setActiveTab).toHaveBeenCalledWith('ai-gateway');
    expect(requestHeadingFocus).toHaveBeenCalledTimes(1);
  });

  it('prevents default with no navigation or focus request when already on AI Gateway', () => {
    setPlatform('Win32');
    const setActiveTab = vi.fn();
    const requestHeadingFocus = vi.fn();
    renderHook(() =>
      useAIGatewayShortcut({ activeTab: 'ai-gateway', setActiveTab, requestHeadingFocus })
    );

    const event = new KeyboardEvent('keydown', {
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(setActiveTab).not.toHaveBeenCalled();
    expect(requestHeadingFocus).not.toHaveBeenCalled();
  });

  it('removes the window listener on cleanup', () => {
    setPlatform('MacIntel');
    const setActiveTab = vi.fn();
    const requestHeadingFocus = vi.fn();
    const { unmount } = renderHook(() =>
      useAIGatewayShortcut({ activeTab: 'logs', setActiveTab, requestHeadingFocus })
    );
    unmount();

    const event = new KeyboardEvent('keydown', {
      key: 'p',
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(setActiveTab).not.toHaveBeenCalled();
    expect(requestHeadingFocus).not.toHaveBeenCalled();
  });
});
