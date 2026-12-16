// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PrecedenceSetAck, PrecedenceSetInput } from '../schemas';
import { usePrecedenceOrder } from './use-precedence-order';
import type { ApplyNotice } from './use-precedence-order';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type HookInput = Parameters<typeof usePrecedenceOrder>[0];

const baseInput: HookInput = {
  model: 'm',
  displayModel: 'chatroom-local-ai-gateway/m',
  connectionIds: ['a', 'b'],
  onSetPrecedence: vi.fn(),
};

afterEach(() => {
  vi.useRealTimers();
});

describe('usePrecedenceOrder apply behavior', () => {
  it('shows applied feedback once per notice nonce and again for a new nonce', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook((input: HookInput) => usePrecedenceOrder(input), {
      initialProps: baseInput,
    });

    rerender({
      ...baseInput,
      applyNotice: { nonce: 1, sourceModel: 'chatroom-local-ai-gateway/a' },
    });
    expect(result.current.feedback).toEqual({
      kind: 'applied',
      sourceModel: 'chatroom-local-ai-gateway/a',
    });
    expect(result.current.autoMovedId).toBeNull();
    expect(result.current.announcement).toBe('');

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.feedback).toBeNull();

    rerender({
      ...baseInput,
      applyNotice: { nonce: 1, sourceModel: 'chatroom-local-ai-gateway/a' },
    });
    expect(result.current.feedback).toBeNull();

    rerender({
      ...baseInput,
      applyNotice: { nonce: 2, sourceModel: 'chatroom-local-ai-gateway/b' },
    });
    expect(result.current.feedback).toEqual({
      kind: 'applied',
      sourceModel: 'chatroom-local-ai-gateway/b',
    });
  });

  it('treats a notice already present on initial mount as seen', () => {
    vi.useFakeTimers();
    const { result } = renderHook((input: HookInput) => usePrecedenceOrder(input), {
      initialProps: {
        ...baseInput,
        connectionIds: ['b', 'a'],
        applyNotice: { nonce: 1, sourceModel: 'chatroom-local-ai-gateway/a' },
      },
    });

    expect(result.current.feedback).toBeNull();
    expect(result.current.displayIds).toEqual(['b', 'a']);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.feedback).toBeNull();
  });

  it('suppresses automatic bump feedback and highlight during apply', () => {
    const input = { ...baseInput, connectionIds: ['a', 'b', 'c'] };
    const { result, rerender } = renderHook((next: HookInput) => usePrecedenceOrder(next), {
      initialProps: { ...input, applyInProgress: true },
    });

    rerender({ ...input, connectionIds: ['b', 'c', 'a'], applyInProgress: true });

    expect(result.current.displayIds).toEqual(['b', 'c', 'a']);
    expect(result.current.feedback).toBeNull();
    expect(result.current.autoMovedId).toBeNull();
    expect(result.current.announcement).toBe('');
  });

  it('blocks manual commit and retry while apply is in progress', async () => {
    const pending = deferred<PrecedenceSetAck>();
    const onSetPrecedence = vi.fn().mockReturnValue(pending.promise);
    const input: Parameters<typeof usePrecedenceOrder>[0] = {
      ...baseInput,
      onSetPrecedence: onSetPrecedence as (value: PrecedenceSetInput) => Promise<PrecedenceSetAck>,
      applyInProgress: true,
    };
    const { result, rerender } = renderHook(
      (next: Parameters<typeof usePrecedenceOrder>[0]) => usePrecedenceOrder(next),
      { initialProps: input }
    );

    await act(async () => {
      await result.current.commit(['b', 'a']);
    });
    expect(onSetPrecedence).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);

    rerender({ ...input, applyInProgress: false });
    let commitPromise!: Promise<void>;
    act(() => {
      commitPromise = result.current.commit(['b', 'a']);
    });
    expect(onSetPrecedence).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);

    rerender({ ...input, applyInProgress: true });
    await act(async () => {
      pending.resolve({ ok: true, data: { model: 'm', connectionIds: ['b', 'a'] } });
      await commitPromise;
    });
    expect(result.current.feedback).toEqual({ kind: 'saved' });

    const notice: ApplyNotice = { nonce: 3, sourceModel: 'chatroom-local-ai-gateway/c' };
    rerender({ ...input, applyInProgress: false, connectionIds: ['b', 'a'], applyNotice: notice });
    expect(result.current.feedback).toEqual({
      kind: 'applied',
      sourceModel: 'chatroom-local-ai-gateway/c',
    });
  });
});
