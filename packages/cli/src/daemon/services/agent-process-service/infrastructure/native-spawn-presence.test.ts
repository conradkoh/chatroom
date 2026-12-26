import { describe, expect, it, vi } from 'vitest';

import {
  emitNativeWaitingAfterSpawn,
  wireTokenActivityReporting,
} from './native-spawn-presence.js';
import { createHarnessActivityEmitter } from '../index.js';

function mockSpawnResult() {
  const callbacks: (() => void)[] = [];
  return {
    onOutput: vi.fn((cb: () => void) => {
      callbacks.push(cb);
    }),
    _fireOutput: () => {
      for (const cb of callbacks) cb();
    },
    _callbacks: callbacks,
  };
}

describe('emitNativeWaitingAfterSpawn', () => {
  it('enqueues native:waiting activity for a team agent', async () => {
    const mutation = vi.fn().mockResolvedValue(undefined);
    const backend = { mutation };
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const ctx = {
      backend: backend as any,
      sessionId: 's',
      chatroomId: 'c',
      role: 'builder',
      lifecycleOutbox: { enqueue },
    };

    const result = await emitNativeWaitingAfterSpawn(ctx);

    expect(result).toBe(true);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'activity', action: 'native:waiting', role: 'builder' })
    );
    expect(mutation).not.toHaveBeenCalled();
  });

  it('enqueues native:waiting activity for architect on native harness', async () => {
    const mutation = vi.fn().mockResolvedValue(undefined);
    const backend = { mutation };
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const ctx = {
      backend: backend as any,
      sessionId: 's',
      chatroomId: 'c',
      role: 'architect',
      lifecycleOutbox: { enqueue },
    };

    const result = await emitNativeWaitingAfterSpawn(ctx);

    expect(result).toBe(true);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'activity', action: 'native:waiting', role: 'architect' })
    );
    expect(mutation).not.toHaveBeenCalled();
  });

  it('calls onError when mutation throws', async () => {
    const mutation = vi.fn().mockRejectedValue(new Error('session not found'));
    const backend = { mutation };
    const ctx = { backend: backend as any, sessionId: 's', chatroomId: 'c', role: 'builder' };
    const onError = vi.fn();

    const result = await emitNativeWaitingAfterSpawn(ctx, { onError });

    expect(result).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it('reports a missing lifecycle outbox through onError', async () => {
    const onError = vi.fn();
    const ctx = { backend: {} as any, sessionId: 's', chatroomId: 'c', role: 'builder' };

    const result = await emitNativeWaitingAfterSpawn(ctx, { onError });

    expect(result).toBe(false);
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(onError.mock.calls[0][0].message).toBe('lifecycle outbox missing');
  });
});

describe('wireTokenActivityReporting', () => {
  it('notifies turn progress for team agent roles', async () => {
    const onTurnProgress = vi.fn();
    const spawnResult = mockSpawnResult();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult,
      now: () => 1000,
      onTurnProgress,
    });
    spawnResult._fireOutput();

    expect(onTurnProgress).toHaveBeenCalledTimes(1);
    expect(onTurnProgress).toHaveBeenCalledWith({
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
  });

  it('notifies turn progress for an architect team role', async () => {
    const onTurnProgress = vi.fn();
    const spawnResult = mockSpawnResult();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'architect',
      spawnResult,
      now: () => 1000,
      onTurnProgress,
    });
    spawnResult._fireOutput();

    expect(onTurnProgress).toHaveBeenCalledTimes(1);
    expect(onTurnProgress).toHaveBeenCalledWith({
      chatroomId: 'c',
      role: 'architect',
      isFirstForTurn: true,
    });
  });

  it('notifies turn progress on first output, throttled afterwards', async () => {
    const onTurnProgress = vi.fn();
    const spawnResult = mockSpawnResult();
    let clock = 1000;
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult,
      now: () => clock,
      throttleMs: 30_000,
      onTurnProgress,
    });
    spawnResult._fireOutput(); // first — fires
    clock = 15000;
    spawnResult._fireOutput(); // within 30s — should not fire
    clock = 45000;
    spawnResult._fireOutput(); // after 30s from last — should fire again

    expect(onTurnProgress).toHaveBeenCalledTimes(2);
    expect(onTurnProgress).toHaveBeenNthCalledWith(1, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
    expect(onTurnProgress).toHaveBeenNthCalledWith(2, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: false,
    });
  });

  it('handles gracefully when onOutput is not available', () => {
    expect(() => {
      wireTokenActivityReporting({
        chatroomId: 'c',
        role: 'builder',
        spawnResult: {} as any, // no onOutput
        onTurnProgress: vi.fn(),
      });
    }).not.toThrow();
  });

  it('notifies exactly once for first progress in a turn', () => {
    const clock = 1000;
    const onTurnProgress = vi.fn();
    const emitter = createHarnessActivityEmitter();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult: mockSpawnResult(),
      activityEmitter: emitter,
      now: () => clock,
      throttleMs: 30_000,
      onTurnProgress,
    });

    emitter.emit({ kind: 'progress', source: 'test', at: 1000 });

    expect(onTurnProgress).toHaveBeenCalledTimes(1);
    expect(onTurnProgress).toHaveBeenCalledWith({
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
  });

  it('does not notify for transport, waiting, or failure signals', () => {
    let clock = 1000;
    const onTurnProgress = vi.fn();
    const emitter = createHarnessActivityEmitter();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult: mockSpawnResult(),
      activityEmitter: emitter,
      now: () => clock,
      throttleMs: 30_000,
      onTurnProgress,
    });

    emitter.emit({ kind: 'transport', source: 'test', at: 1000 });
    emitter.emit({ kind: 'waiting', source: 'test', at: 2000 });
    emitter.emit({ kind: 'failure', source: 'test', at: 3000 });
    clock = 100_000;
    emitter.emit({ kind: 'transport', source: 'test', at: 100_000 });

    expect(onTurnProgress).not.toHaveBeenCalled();
  });

  it('does not forward repeated progress inside the throttle window', () => {
    let clock = 1000;
    const onTurnProgress = vi.fn();
    const emitter = createHarnessActivityEmitter();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult: mockSpawnResult(),
      activityEmitter: emitter,
      now: () => clock,
      throttleMs: 30_000,
      onTurnProgress,
    });

    emitter.emit({ kind: 'progress', source: 'test', at: 1000 });
    clock = 30_999;
    emitter.emit({ kind: 'progress', source: 'test', at: 30_999 });

    expect(onTurnProgress).toHaveBeenCalledTimes(1);
    expect(onTurnProgress).toHaveBeenCalledWith({
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
  });

  it('forwards throttled ongoing progress with isFirstForTurn false', () => {
    let clock = 1000;
    const onTurnProgress = vi.fn();
    const emitter = createHarnessActivityEmitter();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult: mockSpawnResult(),
      activityEmitter: emitter,
      now: () => clock,
      throttleMs: 30_000,
      onTurnProgress,
    });

    emitter.emit({ kind: 'progress', source: 'test', at: 1000 });
    clock = 31_000;
    emitter.emit({ kind: 'progress', source: 'test', at: 31_000 });
    clock = 40_000;
    emitter.emit({ kind: 'progress', source: 'test', at: 40_000 });
    clock = 61_000;
    emitter.emit({ kind: 'progress', source: 'test', at: 61_000 });

    expect(onTurnProgress).toHaveBeenCalledTimes(3);
    expect(onTurnProgress).toHaveBeenNthCalledWith(1, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
    expect(onTurnProgress).toHaveBeenNthCalledWith(2, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: false,
    });
    expect(onTurnProgress).toHaveBeenNthCalledWith(3, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: false,
    });
  });

  it('beginTurn permits a new isFirstForTurn true progress update', () => {
    let clock = 1000;
    const onTurnProgress = vi.fn();
    const emitter = createHarnessActivityEmitter();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult: mockSpawnResult(),
      activityEmitter: emitter,
      now: () => clock,
      throttleMs: 30_000,
      onTurnProgress,
    });

    emitter.emit({ kind: 'progress', source: 'test', at: 1000 });
    emitter.beginTurn();
    clock = 2000;
    emitter.emit({ kind: 'progress', source: 'test', at: 2000 });

    expect(onTurnProgress).toHaveBeenCalledTimes(2);
    expect(onTurnProgress).toHaveBeenNthCalledWith(1, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
    expect(onTurnProgress).toHaveBeenNthCalledWith(2, {
      chatroomId: 'c',
      role: 'builder',
      isFirstForTurn: true,
    });
  });

  it('subscribes to the typed emitter only once', () => {
    const onTurnProgress = vi.fn();
    const emitter = createHarnessActivityEmitter();
    const onActivity = vi.spyOn(emitter, 'onActivity');
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult: mockSpawnResult(),
      activityEmitter: emitter,
      onTurnProgress,
    });

    expect(onActivity).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a turn-progress handler', () => {
    const spawnResult = mockSpawnResult();
    wireTokenActivityReporting({
      chatroomId: 'c',
      role: 'builder',
      spawnResult,
      now: () => 1000,
    });
    expect(() => spawnResult._fireOutput()).not.toThrow();
  });
});
