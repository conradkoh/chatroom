import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { playNotificationSound as PlayNotificationSound } from './playNotificationSound';

const STORAGE_KEY = 'chatroom:notification-sound-settings';

interface MockGainNode {
  gain: {
    value: number;
    setValueAtTime: ReturnType<typeof vi.fn>;
    linearRampToValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
    setTargetAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
}

interface MockAudioContext {
  createOscillator: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
  destination: { name: string };
  currentTime: number;
  state: AudioContextState;
  resume: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

interface CapturedListener {
  type: string;
  listener: EventListener;
  capture: boolean;
}

function createMockGain(): MockGainNode {
  return {
    gain: {
      value: 1,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
    },
    connect: vi.fn(),
  };
}

function createMockContext(): MockAudioContext {
  return {
    createOscillator: vi.fn(() => ({
      type: 'sine' as OscillatorType,
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
    createGain: vi.fn(() => createMockGain()),
    destination: { name: 'mock-destination' },
    currentTime: 1000,
    state: 'running',
    resume: vi.fn(async () => {}),
    close: vi.fn(),
  };
}

let ctxMock: MockAudioContext;
let contextCount: number;
let playNotificationSound: typeof PlayNotificationSound;
let originalAudioContext: typeof AudioContext | undefined;
let capturedListeners: CapturedListener[] = [];

beforeEach(async () => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));

  ctxMock = createMockContext();
  contextCount = 0;

  originalAudioContext = window.AudioContext;
  window.AudioContext = class {
    constructor() {
      contextCount += 1;
      return ctxMock;
    }
  } as unknown as typeof AudioContext;

  vi.resetModules();
  capturedListeners = [];
  const addListenerSpy = vi.spyOn(window, 'addEventListener');
  const mod = await import('./playNotificationSound');
  const calls = [...addListenerSpy.mock.calls];
  addListenerSpy.mockRestore();

  for (const call of calls) {
    const type = call[0];
    if (type !== 'pointerdown' && type !== 'keydown') continue;
    capturedListeners.push({
      type,
      listener: call[1] as EventListener,
      capture: Boolean(call[2]),
    });
  }
  playNotificationSound = mod.playNotificationSound;
});

afterEach(() => {
  for (const { type, listener, capture } of capturedListeners) {
    window.removeEventListener(type, listener, capture);
  }
  capturedListeners = [];
  if (originalAudioContext === undefined) {
    delete (window as { AudioContext?: unknown }).AudioContext;
  } else {
    window.AudioContext = originalAudioContext;
  }
  vi.useRealTimers();
});

describe('playNotificationSound', () => {
  it('creates one shared AudioContext across repeated plays and never closes it', () => {
    playNotificationSound();
    expect(contextCount).toBe(1);
    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1000);
    playNotificationSound();

    expect(contextCount).toBe(1);
    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(4);
    expect(ctxMock.close).not.toHaveBeenCalled();
  });

  it('routes every tone through one master gain connected to the destination', () => {
    playNotificationSound();

    const master = ctxMock.createGain.mock.results[0]?.value as MockGainNode;
    expect(master.connect).toHaveBeenCalledTimes(1);
    expect(master.connect).toHaveBeenCalledWith(ctxMock.destination);
    expect(master.gain.value).toBeGreaterThan(0);
    expect(master.gain.value).toBeLessThanOrEqual(1);

    const toneGains = ctxMock.createGain.mock.results.slice(1).map((r) => r.value as MockGainNode);
    expect(toneGains).toHaveLength(2);
    for (const gain of toneGains) {
      expect(gain.connect).toHaveBeenCalledWith(master);
    }
  });

  it('unlocks the shared context on the first user gesture and only once', () => {
    ctxMock.state = 'suspended';
    expect(contextCount).toBe(0);

    window.dispatchEvent(new Event('pointerdown'));
    expect(contextCount).toBe(1);
    expect(ctxMock.resume).toHaveBeenCalledTimes(1);
    expect(ctxMock.createOscillator).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('keydown'));
    expect(contextCount).toBe(1);
    expect(ctxMock.resume).toHaveBeenCalledTimes(1);
  });

  it('unlocks the shared context on a keydown gesture when no pointerdown happened', () => {
    expect(contextCount).toBe(0);

    window.dispatchEvent(new Event('keydown'));

    expect(contextCount).toBe(1);
  });

  it('resumes a suspended context before scheduling the sound', () => {
    ctxMock.state = 'suspended';

    playNotificationSound();

    expect(ctxMock.resume).toHaveBeenCalledTimes(1);
    expect(ctxMock.createOscillator).toHaveBeenCalled();
    expect(ctxMock.resume.mock.invocationCallOrder[0]).toBeLessThan(
      ctxMock.createOscillator.mock.invocationCallOrder[0]
    );
  });

  it('does not resume a running context', () => {
    playNotificationSound();

    expect(ctxMock.resume).not.toHaveBeenCalled();
  });

  it('still plays when resuming the context rejects', async () => {
    ctxMock.state = 'suspended';
    ctxMock.resume.mockRejectedValue(new Error('autoplay policy'));

    expect(() => playNotificationSound()).not.toThrow();
    await Promise.resolve();

    expect(ctxMock.createOscillator).toHaveBeenCalled();
  });

  it('does not create a context when muted', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ muted: true }));

    playNotificationSound();

    expect(contextCount).toBe(0);
    expect(ctxMock.createOscillator).not.toHaveBeenCalled();
  });

  it('plays sound when muted if force is true', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ muted: true }));

    playNotificationSound({ force: true });

    expect(contextCount).toBe(1);
    expect(ctxMock.createOscillator).toHaveBeenCalled();
  });

  it('no-ops when volume is 0', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ volume: 0, muted: false }));

    playNotificationSound();

    expect(contextCount).toBe(0);
    expect(ctxMock.createOscillator).not.toHaveBeenCalled();
  });

  it('uses preview profile/volume over settings', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ profile: 'subtle', volume: 0.5 }));

    playNotificationSound({ preview: { profile: 'urgent', volume: 1 } });

    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(4);
  });

  it('maps preview volume through a perceptual curve on the synthesized peak gain', () => {
    playNotificationSound({ preview: { profile: 'standard', volume: 1 } });
    const highGain = ctxMock.createGain.mock.results[1]?.value as MockGainNode;
    const highPeak = highGain.gain.linearRampToValueAtTime.mock.calls[0][0] as number;

    playNotificationSound({ preview: { profile: 'standard', volume: 0.5 } });
    const lowGain = ctxMock.createGain.mock.results[3]?.value as MockGainNode;
    const lowPeak = lowGain.gain.linearRampToValueAtTime.mock.calls[0][0] as number;

    expect(highPeak).toBeGreaterThan(0);
    expect(lowPeak).toBeCloseTo(highPeak * 0.25);
    expect(lowPeak).toBeLessThan(highPeak * 0.5);
  });

  it('coalesces a second notification sound inside the 750 ms minimum gap', () => {
    playNotificationSound();
    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(749);
    playNotificationSound();
    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1);
    playNotificationSound();
    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(4);
  });

  it('does not let the sound gap suppress an explicit preview', () => {
    playNotificationSound();
    playNotificationSound({ force: true, preview: { profile: 'subtle', volume: 0.75 } });

    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(3);
  });

  it('keeps the global gap for a forced sound that is not a preview', () => {
    playNotificationSound();
    playNotificationSound({ force: true });

    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(2);
  });

  it('does not start the global gap from a preview', () => {
    playNotificationSound({ preview: { profile: 'subtle', volume: 1 } });
    playNotificationSound();

    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(3);
  });

  it('plays again after the system clock jumps backwards', () => {
    playNotificationSound();
    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date('2026-12-31T23:59:59.000Z'));
    playNotificationSound();

    expect(ctxMock.createOscillator).toHaveBeenCalledTimes(4);
  });

  it('clamps a preview volume above 1 to full scale', () => {
    playNotificationSound({ preview: { profile: 'standard', volume: 2 } });
    const gain = ctxMock.createGain.mock.results[1]?.value as MockGainNode;
    const peak = gain.gain.linearRampToValueAtTime.mock.calls[0][0] as number;

    expect(peak).toBeCloseTo(0.5);
  });

  it('plays nothing for a non-finite preview volume', () => {
    playNotificationSound({ preview: { profile: 'standard', volume: Number.NaN } });

    expect(contextCount).toBe(0);
    expect(ctxMock.createOscillator).not.toHaveBeenCalled();
  });
});
