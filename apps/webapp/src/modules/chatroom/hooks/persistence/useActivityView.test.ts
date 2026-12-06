import { renderHook } from '@testing-library/react';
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

  it('falls back to messages for a stored value outside the union', () => {
    localStorage.setItem('chatroom:cr-a:activityView', JSON.stringify('nope'));
    const { result } = renderHook(() => useActivityView(CHATROOM_A));
    expect(result.current[0]).toBe('messages');
  });
});
