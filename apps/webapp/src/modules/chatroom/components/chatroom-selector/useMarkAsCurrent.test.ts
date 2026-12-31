import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMarkAsCurrent, type MarkAsCurrentOutcome } from './useMarkAsCurrent';

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn(async () => undefined),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: (ref: { name?: string }) =>
    ref?.name === 'chatrooms:updateStatus' ? mocks.updateStatus : vi.fn(async () => undefined),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      updateStatus: { name: 'chatrooms:updateStatus' },
    },
  },
}));

const CHATROOM_ID = 'chr-1';
const FAILED_MESSAGE = 'Could not mark this chatroom as current. Try again.';

describe('useMarkAsCurrent', () => {
  beforeEach(() => {
    mocks.updateStatus.mockReset();
    mocks.updateStatus.mockResolvedValue(undefined);
  });

  it('writes status active once and resolves restored', async () => {
    const { result } = renderHook(() => useMarkAsCurrent(CHATROOM_ID));

    let outcome: MarkAsCurrentOutcome | undefined;
    await act(async () => {
      outcome = await result.current.markAsCurrent();
    });

    expect(outcome).toBe('restored');
    expect(mocks.updateStatus).toHaveBeenCalledTimes(1);
    expect(mocks.updateStatus).toHaveBeenCalledWith({ chatroomId: CHATROOM_ID, status: 'active' });
    expect(result.current.pending).toBe(false);
    expect(result.current.feedback).toBeNull();
  });

  it('resolves already-in-progress for a concurrent call and writes only once', async () => {
    let resolveWrite: (() => void) | undefined;
    mocks.updateStatus.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          resolveWrite = () => resolve(undefined);
        })
    );
    const { result } = renderHook(() => useMarkAsCurrent(CHATROOM_ID));

    let first: Promise<MarkAsCurrentOutcome> | undefined;
    act(() => {
      first = result.current.markAsCurrent();
    });
    expect(result.current.pending).toBe(true);

    let second: MarkAsCurrentOutcome | undefined;
    await act(async () => {
      second = await result.current.markAsCurrent();
    });
    expect(second).toBe('already-in-progress');
    expect(mocks.updateStatus).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);

    await act(async () => {
      resolveWrite?.();
      expect(await first).toBe('restored');
    });
    expect(result.current.pending).toBe(false);
  });

  it('shows the exact fallback on failure, hides the raw error, and allows a retry', async () => {
    mocks.updateStatus.mockRejectedValueOnce(new Error('secret internals'));
    const { result } = renderHook(() => useMarkAsCurrent(CHATROOM_ID));

    let failedOutcome: MarkAsCurrentOutcome | undefined;
    await act(async () => {
      failedOutcome = await result.current.markAsCurrent();
    });

    expect(failedOutcome).toBe('failed');
    expect(result.current.pending).toBe(false);
    expect(result.current.feedback?.tone).toBe('error');
    expect(result.current.feedback?.message).toBe(FAILED_MESSAGE);
    expect(result.current.feedback?.message).not.toContain('secret');

    let retryOutcome: MarkAsCurrentOutcome | undefined;
    await act(async () => {
      retryOutcome = await result.current.markAsCurrent();
    });

    expect(retryOutcome).toBe('restored');
    expect(mocks.updateStatus).toHaveBeenCalledTimes(2);
    expect(result.current.feedback).toBeNull();
  });
});
