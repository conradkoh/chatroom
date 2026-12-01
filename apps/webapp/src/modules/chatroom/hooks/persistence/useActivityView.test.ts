import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useActivityView } from './useActivityView';

const CHATROOM_A = 'cr-a' as never;

beforeEach(() => {
  localStorage.clear();
});

describe('useActivityView', () => {
  it('defaults to messages when nothing is stored', () => {
    const { result } = renderHook(() => useActivityView(CHATROOM_A));
    expect(result.current[0]).toBe('messages');
  });

  it('reads the breakout rooms view from localStorage', () => {
    localStorage.setItem('chatroom:cr-a:activityView', JSON.stringify('breakout-rooms'));
    const { result } = renderHook(() => useActivityView(CHATROOM_A));
    expect(result.current[0]).toBe('breakout-rooms');
  });

  it('persists the breakout rooms view when set', () => {
    const { result } = renderHook(() => useActivityView(CHATROOM_A));
    act(() => result.current[1]('breakout-rooms'));
    expect(result.current[0]).toBe('breakout-rooms');
    expect(localStorage.getItem('chatroom:cr-a:activityView')).toBe('"breakout-rooms"');
  });

  it('reads and persists the documents view', () => {
    localStorage.setItem('chatroom:cr-a:activityView', JSON.stringify('documents'));
    const { result } = renderHook(() => useActivityView(CHATROOM_A));
    expect(result.current[0]).toBe('documents');
    act(() => result.current[1]('messages'));
    act(() => result.current[1]('documents'));
    expect(localStorage.getItem('chatroom:cr-a:activityView')).toBe('"documents"');
  });

  it('falls back to messages for an unknown stored value', () => {
    localStorage.setItem('chatroom:cr-a:activityView', JSON.stringify('nope'));
    const { result } = renderHook(() => useActivityView(CHATROOM_A));
    expect(result.current[0]).toBe('messages');
  });
});
