import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createFleetOwnership,
  FLEET_STOP_EXIT_TIMEOUT_MS,
  FLEET_STOP_IN_FLIGHT_TIMEOUT_MS,
  FLEET_STOP_KILL_TIMEOUT_MS,
} from './fleet-ownership.js';
import type { FleetStartResult } from '../../commands/ephemeral/daemon-start.js';

const STARTED: FleetStartResult = {
  status: 'started',
  pid: 123,
  convexUrl: 'http://127.0.0.1:4321',
  stateDir: '/tmp/fleet',
  log: '/tmp/fleet.log',
};

const NOT_READY: FleetStartResult = {
  ...STARTED,
  status: 'not-ready',
  pid: null,
};

describe('createFleetOwnership', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts once and reports a not-ready result as one warning', async () => {
    const start = vi.fn().mockResolvedValue(NOT_READY);
    const stop = vi.fn().mockResolvedValue({ wasRunning: true });
    const warn = vi.fn();
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn,
      start,
      stop,
    });

    await ownership.start();

    expect(start).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('did not become ready');
    await ownership.stop();
  });

  it('does not overlap two starts', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const start = vi.fn(async () => {
      await gate;
      return STARTED;
    });
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn: vi.fn(),
      start,
      stop: vi.fn().mockResolvedValue({ wasRunning: true }),
    });

    const first = ownership.start();
    const second = ownership.start();
    release();
    await Promise.all([first, second]);

    expect(start).toHaveBeenCalledOnce();
    await ownership.stop();
  });

  it('doubles the interval after a failure and resets it after a success', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const start = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(STARTED);
    const warn = vi.fn();
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn,
      start,
      stop: vi.fn().mockResolvedValue({ wasRunning: true }),
      intervalMs: 1_000,
    });

    await ownership.start();
    expect(warn).toHaveBeenCalledOnce();
    expect(setTimeoutSpy.mock.calls.map((call) => call[1])).toEqual([2_000]);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(start).toHaveBeenCalledTimes(2);
    expect(setTimeoutSpy.mock.calls.map((call) => call[1])).toEqual([2_000, 1_000]);

    await ownership.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the timer and stops the daemon once', async () => {
    vi.useFakeTimers();
    const start = vi.fn().mockResolvedValue(STARTED);
    const stop = vi.fn().mockResolvedValue({ wasRunning: true });
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn: vi.fn(),
      start,
      stop,
    });

    await ownership.start();
    expect(vi.getTimerCount()).toBe(1);

    const first = await ownership.stop();
    expect(first).toEqual({ wasRunning: true });
    expect(stop).toHaveBeenCalledWith(
      expect.objectContaining({
        convexUrl: STARTED.convexUrl,
        hasSuccessor: expect.any(Function),
      })
    );
    expect(vi.getTimerCount()).toBe(0);

    const second = await ownership.stop();
    expect(second).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('leaves the child running when another main daemon owns it', async () => {
    const stop = vi.fn().mockResolvedValue({ wasRunning: true });
    const warn = vi.fn();
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn,
      start: vi.fn().mockResolvedValue(STARTED),
      stop,
      hasNewOwner: () => true,
    });

    await ownership.start();

    expect(await ownership.stop()).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain('new main daemon');
  });

  it('gives the whole stop budget to the stop when no attempt is in flight', async () => {
    const stop = vi.fn().mockResolvedValue({ wasRunning: true });
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn: vi.fn(),
      start: vi.fn().mockResolvedValue(STARTED),
      stop,
    });

    await ownership.start();
    await ownership.stop();

    expect(stop).toHaveBeenCalledWith(
      expect.objectContaining({
        exitTimeoutMs: FLEET_STOP_EXIT_TIMEOUT_MS,
        killTimeoutMs: FLEET_STOP_KILL_TIMEOUT_MS,
      })
    );
  });

  it('gives up on a start attempt that never settles and stops with the rest of the budget', async () => {
    vi.useFakeTimers();
    const stop = vi.fn().mockResolvedValue({ wasRunning: true });
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn: vi.fn(),
      start: vi.fn(() => new Promise<FleetStartResult>(() => undefined)),
      stop,
    });

    void ownership.start();
    const stopping = ownership.stop();

    await vi.advanceTimersByTimeAsync(FLEET_STOP_IN_FLIGHT_TIMEOUT_MS - 1);
    expect(stop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(await stopping).toEqual({ wasRunning: true });
    expect(stop).toHaveBeenCalledWith(
      expect.objectContaining({
        // 13 s budget - 3 s wait for the stuck attempt - 3 s reserved for the SIGKILL.
        exitTimeoutMs: 7_000,
        killTimeoutMs: FLEET_STOP_KILL_TIMEOUT_MS,
      })
    );
  });

  it('warns instead of throwing when the stop fails', async () => {
    const warn = vi.fn();
    const ownership = createFleetOwnership({
      convexUrl: STARTED.convexUrl,
      warn,
      start: vi.fn().mockResolvedValue(STARTED),
      stop: vi.fn().mockRejectedValue(new Error('wedged')),
    });

    await ownership.start();
    expect(await ownership.stop()).toBeNull();
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain('did not stop');
  });
});
