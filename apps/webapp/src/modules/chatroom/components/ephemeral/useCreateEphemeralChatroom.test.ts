import { act, renderHook } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it, vi, type Mock } from 'vitest';

import { CREATE_FAILED_COPY } from './ephemeralCopy';
import type { CreateEphemeralChatroomArgs } from './useCreateEphemeralChatroom';
import { useCreateEphemeralChatroom } from './useCreateEphemeralChatroom';

const PARENT = 'parent-1' as Id<'chatroom_rooms'>;

type Create = (args: CreateEphemeralChatroomArgs) => Promise<unknown>;

function setup(overrides: { create?: Mock<Create>; newIdempotencyKey?: () => string } = {}) {
  const create = overrides.create ?? vi.fn<Create>().mockResolvedValue(undefined);
  const reportFailure = vi.fn();
  const hook = renderHook(() =>
    useCreateEphemeralChatroom({
      parentChatroomId: PARENT,
      create,
      reportFailure,
      ...(overrides.newIdempotencyKey === undefined
        ? {}
        : { newIdempotencyKey: overrides.newIdempotencyKey }),
    })
  );
  return { create, reportFailure, ...hook };
}

describe('useCreateEphemeralChatroom', () => {
  it('sends one create with the parent and a fresh key', async () => {
    const { create, result } = setup({ newIdempotencyKey: () => 'key-1' });

    await act(() => result.current());

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ parentChatroomId: PARENT, idempotencyKey: 'key-1' });
  });

  it('drops a second click while the first create is pending', async () => {
    let resolveCreate!: (value: unknown) => void;
    const create = vi.fn<Create>(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );
    const { result } = setup({ create });

    const first = result.current();
    const second = result.current();

    expect(create).toHaveBeenCalledTimes(1);

    resolveCreate(undefined);
    await act(async () => {
      await Promise.all([first, second]);
    });
  });

  it('sends a new idempotency key on the next attempt', async () => {
    const keys = ['key-1', 'key-2'];
    const { create, result } = setup({
      newIdempotencyKey: () => keys.shift() ?? 'unexpected',
    });

    await act(() => result.current());
    await act(() => result.current());

    expect(create.mock.calls).toEqual([
      [{ parentChatroomId: PARENT, idempotencyKey: 'key-1' }],
      [{ parentChatroomId: PARENT, idempotencyKey: 'key-2' }],
    ]);
  });

  it('reports one failure sentence and lets the next click retry', async () => {
    const create = vi
      .fn<Create>()
      .mockRejectedValueOnce(new Error('host offline'))
      .mockResolvedValueOnce(undefined);
    const { reportFailure, result } = setup({ create });

    await act(() => result.current());

    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledWith(CREATE_FAILED_COPY);

    await act(() => result.current());

    expect(create).toHaveBeenCalledTimes(2);
    expect(reportFailure).toHaveBeenCalledTimes(1);
  });
});
