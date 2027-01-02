import { act, renderHook } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it, vi, type Mock } from 'vitest';

import type {
  CreateEphemeralChatroomArgs,
  CreateEphemeralChatroomOutcome,
  CreateEphemeralChatroomResponse,
} from './useCreateEphemeralChatroom';
import { useCreateEphemeralChatroom } from './useCreateEphemeralChatroom';

const PARENT = 'parent-1' as Id<'chatroom_rooms'>;
const CHILD = 'child-1' as Id<'chatroom_rooms'>;
const PRESET = 'preset-1' as Id<'chatroom_agentModelPresets'>;

type Create = (args: CreateEphemeralChatroomArgs) => Promise<CreateEphemeralChatroomResponse>;

function setup(overrides: { create?: Mock<Create>; newIdempotencyKey?: () => string } = {}) {
  const create = overrides.create ?? vi.fn<Create>().mockResolvedValue({ chatroomId: CHILD });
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
  it('returns created with the new child id and sends one create with the parent and a fresh key', async () => {
    const { create, result } = setup({ newIdempotencyKey: () => 'key-1' });

    let outcome: CreateEphemeralChatroomOutcome | undefined;
    await act(async () => {
      outcome = await result.current({});
    });

    expect(outcome).toEqual({ status: 'created', chatroomId: CHILD });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ parentChatroomId: PARENT, idempotencyKey: 'key-1' });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('firstMessage');
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('teamPresetId');
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('agentModelPresetId');
  });

  it('accepts a call with no argument object', async () => {
    const { create, result } = setup({ newIdempotencyKey: () => 'key-1' });

    let outcome: CreateEphemeralChatroomOutcome | undefined;
    await act(async () => {
      outcome = await result.current();
    });

    expect(outcome).toEqual({ status: 'created', chatroomId: CHILD });
    expect(create).toHaveBeenCalledWith({ parentChatroomId: PARENT, idempotencyKey: 'key-1' });
  });

  it('sends firstMessage only when it is provided', async () => {
    const keys = ['key-1', 'key-2'];
    const { create, result } = setup({ newIdempotencyKey: () => keys.shift() ?? 'unexpected' });

    await act(async () => {
      await result.current({ firstMessage: 'Review the diff' });
    });
    await act(async () => {
      await result.current({});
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

  it('sends the team and preset choices only when they are present', async () => {
    const keys = ['key-1', 'key-2', 'key-3'];
    const { create, result } = setup({ newIdempotencyKey: () => keys.shift() ?? 'unexpected' });

    await act(async () => {
      await result.current({ teamPresetId: 'duo' });
    });
    await act(async () => {
      await result.current({ agentModelPresetId: 'none' });
    });
    await act(async () => {
      await result.current({ teamPresetId: 'solo', agentModelPresetId: PRESET });
    });

    expect(create.mock.calls[0]?.[0]).toEqual({
      parentChatroomId: PARENT,
      idempotencyKey: 'key-1',
      teamPresetId: 'duo',
    });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('agentModelPresetId');
    expect(create.mock.calls[1]?.[0]).toEqual({
      parentChatroomId: PARENT,
      idempotencyKey: 'key-2',
      agentModelPresetId: 'none',
    });
    expect(create.mock.calls[1]?.[0]).not.toHaveProperty('teamPresetId');
    expect(create.mock.calls[2]?.[0]).toEqual({
      parentChatroomId: PARENT,
      idempotencyKey: 'key-3',
      teamPresetId: 'solo',
      agentModelPresetId: PRESET,
    });
  });

  it('returns dropped and sends no second create while one is pending', async () => {
    let resolveCreate!: (value: CreateEphemeralChatroomResponse) => void;
    const create = vi.fn<Create>(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );
    const { result } = setup({ create });

    let first: CreateEphemeralChatroomOutcome | undefined;
    let second: CreateEphemeralChatroomOutcome | undefined;
    await act(async () => {
      const firstPromise = result.current({});
      const secondPromise = result.current({});
      second = await secondPromise;
      expect(create).toHaveBeenCalledTimes(1);
      resolveCreate({ chatroomId: CHILD });
      first = await firstPromise;
    });

    expect(first).toEqual({ status: 'created', chatroomId: CHILD });
    expect(second).toEqual({ status: 'dropped' });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('sends a new idempotency key on the next attempt', async () => {
    const keys = ['key-1', 'key-2'];
    const { create, result } = setup({ newIdempotencyKey: () => keys.shift() ?? 'unexpected' });

    await act(async () => {
      await result.current({});
    });
    await act(async () => {
      await result.current({});
    });

    expect(create.mock.calls).toEqual([
      [{ parentChatroomId: PARENT, idempotencyKey: 'key-1' }],
      [{ parentChatroomId: PARENT, idempotencyKey: 'key-2' }],
    ]);
  });

  it('returns failed with the thrown error and lets the next attempt create', async () => {
    const error = new Error('host offline');
    const create = vi
      .fn<Create>()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ chatroomId: CHILD });
    const { result } = setup({ create });

    let first: CreateEphemeralChatroomOutcome | undefined;
    let second: CreateEphemeralChatroomOutcome | undefined;
    await act(async () => {
      first = await result.current({});
    });
    await act(async () => {
      second = await result.current({});
    });

    expect(first).toEqual({ status: 'failed', error });
    expect(second).toEqual({ status: 'created', chatroomId: CHILD });
    expect(create).toHaveBeenCalledTimes(2);
  });
});
