import { act, renderHook } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it, vi, type Mock } from 'vitest';

import type { CreateEphemeralChatroomArgs } from './useCreateEphemeralChatroom';
import { useCreateEphemeralChatroom } from './useCreateEphemeralChatroom';

const PARENT = 'parent-1' as Id<'chatroom_rooms'>;

type Create = (args: CreateEphemeralChatroomArgs) => Promise<unknown>;

function setup(overrides: { create?: Mock<Create>; newIdempotencyKey?: () => string } = {}) {
  const create = overrides.create ?? vi.fn<Create>().mockResolvedValue(undefined);
  const hook = renderHook(() =>
    useCreateEphemeralChatroom({
      parentChatroomId: PARENT,
      create,
      ...(overrides.newIdempotencyKey === undefined
        ? {}
        : { newIdempotencyKey: overrides.newIdempotencyKey }),
    })
  );
  return { create, ...hook };
}

describe('useCreateEphemeralChatroom', () => {
  it('returns created and sends one create with the parent and a fresh key', async () => {
    const { create, result } = setup({ newIdempotencyKey: () => 'key-1' });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current();
    });

    expect(outcome).toBe('created');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ parentChatroomId: PARENT, idempotencyKey: 'key-1' });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('firstMessage');
  });

  it('sends firstMessage only when it is provided', async () => {
    const keys = ['key-1', 'key-2'];
    const { create, result } = setup({ newIdempotencyKey: () => keys.shift() ?? 'unexpected' });

    await act(async () => {
      await result.current('Review the diff');
    });
    await act(async () => {
      await result.current();
    });

    expect(create.mock.calls[0]?.[0]).toEqual({
      parentChatroomId: PARENT,
      idempotencyKey: 'key-1',
      firstMessage: 'Review the diff',
    });
    expect(create.mock.calls[1]?.[0]).toEqual({
      parentChatroomId: PARENT,
      idempotencyKey: 'key-2',
    });
    expect(create.mock.calls[1]?.[0]).not.toHaveProperty('firstMessage');
  });

  it('returns dropped and sends no second create while one is pending', async () => {
    let resolveCreate!: (value: unknown) => void;
    const create = vi.fn<Create>(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );
    const { result } = setup({ create });

    let first: unknown;
    let second: unknown;
    await act(async () => {
      const firstPromise = result.current();
      const secondPromise = result.current();
      second = await secondPromise;
      expect(create).toHaveBeenCalledTimes(1);
      resolveCreate(undefined);
      first = await firstPromise;
    });

    expect(first).toBe('created');
    expect(second).toBe('dropped');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('sends a new idempotency key on the next attempt', async () => {
    const keys = ['key-1', 'key-2'];
    const { create, result } = setup({ newIdempotencyKey: () => keys.shift() ?? 'unexpected' });

    await act(async () => {
      await result.current();
    });
    await act(async () => {
      await result.current();
    });

    expect(create.mock.calls).toEqual([
      [{ parentChatroomId: PARENT, idempotencyKey: 'key-1' }],
      [{ parentChatroomId: PARENT, idempotencyKey: 'key-2' }],
    ]);
  });

  it('returns failed on rejection and lets the next attempt create', async () => {
    const create = vi
      .fn<Create>()
      .mockRejectedValueOnce(new Error('host offline'))
      .mockResolvedValueOnce(undefined);
    const { result } = setup({ create });

    let first: unknown;
    let second: unknown;
    await act(async () => {
      first = await result.current();
    });
    await act(async () => {
      second = await result.current();
    });

    expect(first).toBe('failed');
    expect(second).toBe('created');
    expect(create).toHaveBeenCalledTimes(2);
  });
});
