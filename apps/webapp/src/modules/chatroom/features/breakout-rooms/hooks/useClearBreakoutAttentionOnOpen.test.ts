import { renderHook } from '@testing-library/react';
import { BREAKOUT_SUPPORTED_HARNESSES } from '@workspace/backend/src/domain/entities/breakout-room';
import type { FunctionReference } from 'convex/server';
import { getFunctionName } from 'convex/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useClearBreakoutAttentionOnOpen } from './useClearBreakoutAttentionOnOpen';
import type { BreakoutRoomContext } from '../lib/breakoutCopy';

const mocks = vi.hoisted(() => ({ markSeen: vi.fn(), otherMutations: vi.fn() }));

/**
 * `useBreakoutRoomActions` binds every breakout mutation, so the port must answer all four.
 * The attention-seen binding is the one under test; the rest are inert.
 */
const OTHER_BREAKOUT_MUTATIONS = new Set([
  'breakoutRooms:createBreakoutRoom',
  'breakoutRooms:updateBreakoutRoomRetire',
  'breakoutRooms:updateBreakoutRoomRestart',
]);

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: (mutation: unknown) => {
    const name = getFunctionName(mutation as FunctionReference<'mutation'>);
    if (name === 'breakoutRooms:updateBreakoutAttentionSeen') return mocks.markSeen;
    if (OTHER_BREAKOUT_MUTATIONS.has(name)) return mocks.otherMutations;
    throw new Error(`Unexpected mutation: ${name}`);
  },
}));

function context(overrides: Partial<BreakoutRoomContext> = {}): BreakoutRoomContext {
  return {
    chatroomId: 'room-1' as never,
    parentChatroomId: 'parent-1' as never,
    parentName: 'Trio-parent',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    lifecycle: 'running',
    lifecycleUpdatedAt: 1,
    displayStatus: 'running',
    isReadOnly: false,
    canSend: true,
    supportedHarnesses: BREAKOUT_SUPPORTED_HARNESSES,
    ...overrides,
  };
}

describe('useClearBreakoutAttentionOnOpen', () => {
  beforeEach(() => {
    mocks.markSeen.mockReset();
    mocks.markSeen.mockResolvedValue({ success: true });
  });

  it('clears attention exactly once for a room', () => {
    const { rerender } = renderHook(
      ({ id, ctx }: { id: string; ctx: BreakoutRoomContext | null }) =>
        useClearBreakoutAttentionOnOpen(id as never, ctx),
      { initialProps: { id: 'room-1', ctx: context() } }
    );

    rerender({ id: 'room-1', ctx: context() });

    expect(mocks.markSeen).toHaveBeenCalledTimes(1);
    expect(mocks.markSeen).toHaveBeenCalledWith({ chatroomId: 'room-1' });
  });

  it('does nothing for a main room', () => {
    renderHook(() => useClearBreakoutAttentionOnOpen('main-1' as never, null));
    expect(mocks.markSeen).not.toHaveBeenCalled();
  });

  it('does nothing while the context is still loading', () => {
    renderHook(() => useClearBreakoutAttentionOnOpen('room-1' as never, undefined));
    expect(mocks.markSeen).not.toHaveBeenCalled();
  });

  it('never clears attention for a retired room', () => {
    renderHook(() =>
      useClearBreakoutAttentionOnOpen(
        'room-1' as never,
        context({
          lifecycle: 'retired',
          displayStatus: 'retired',
          isReadOnly: true,
          canSend: false,
          cannotSendReason: 'retired',
        })
      )
    );
    expect(mocks.markSeen).not.toHaveBeenCalled();
  });

  it('swallows a rejected mutation', async () => {
    mocks.markSeen.mockRejectedValue(new Error('offline'));
    renderHook(() => useClearBreakoutAttentionOnOpen('room-1' as never, context()));
    await Promise.resolve();
    expect(mocks.markSeen).toHaveBeenCalledTimes(1);
  });
});
