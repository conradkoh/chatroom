import { describe, expect, it, vi } from 'vitest';

import type { NotificationSoundProfile } from './notificationSoundSettings';
import {
  getNotificationSoundSchedules,
  synthesizeNotificationSound,
} from './synthesizeNotificationSound';

const PROFILES: NotificationSoundProfile[] = ['subtle', 'standard', 'urgent', 'bright', 'alarm'];
const G_MAJOR_FREQUENCIES = [784, 988, 1175];

/**
 * The shortest silent gap each profile may keep between consecutive tones.
 * `bright` (10 ms) and the inner gaps of `standard` and `urgent` (40 ms) are
 * approved fast grace notes. `alarm` is a repeating pulse train, so every gap
 * in it, including the gap between cycles, must clear the 50 ms pulse-fusion
 * floor.
 */
const MINIMUM_TONE_GAP_MS: Record<NotificationSoundProfile, number> = {
  subtle: 0,
  standard: 40,
  bright: 10,
  urgent: 40,
  alarm: 50,
};

interface MockGainNode {
  gain: {
    value: number;
    setValueAtTime: ReturnType<typeof vi.fn>;
    linearRampToValueAtTime: ReturnType<typeof vi.fn>;
    setTargetAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
}

interface MockOscillatorNode {
  type: OscillatorType;
  frequency: { value: number };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function createMockAudio() {
  const oscillators: MockOscillatorNode[] = [];
  const gains: MockGainNode[] = [];
  const context = {
    currentTime: 10,
    destination: { name: 'destination' },
    createOscillator: vi.fn(() => {
      const osc: MockOscillatorNode = {
        type: 'sine',
        frequency: { value: 0 },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
    createGain: vi.fn(() => {
      const gain: MockGainNode = {
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
        },
        connect: vi.fn(),
      };
      gains.push(gain);
      return gain;
    }),
    close: vi.fn(),
  };
  return { context: context as unknown as AudioContext, oscillators, gains };
}

describe('getNotificationSoundSchedules', () => {
  it('uses triangle waves in G major for every profile', () => {
    for (const profile of PROFILES) {
      const schedules = getNotificationSoundSchedules(profile, 1);
      expect(schedules.length).toBeGreaterThan(0);
      for (const tone of schedules) {
        expect(tone.type).toBe('triangle');
        expect(G_MAJOR_FREQUENCIES).toContain(tone.frequency);
      }
    }
  });

  it('subtle plays one soft bell note at G5 for 220 ms', () => {
    const schedules = getNotificationSoundSchedules('subtle', 1);
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({
      frequency: 784,
      startTime: 0,
      duration: 0.22,
      type: 'triangle',
    });
  });

  it('standard plays a rising fifth in 130 ms notes with a 40 ms gap', () => {
    const schedules = getNotificationSoundSchedules('standard', 1);
    expect(schedules).toHaveLength(2);
    expect(schedules[0]).toMatchObject({ frequency: 784, startTime: 0, duration: 0.13 });
    expect(schedules[1]).toMatchObject({ frequency: 1175, startTime: 0.17, duration: 0.13 });
    expect(schedules[1].startTime - (schedules[0].startTime + schedules[0].duration)).toBeCloseTo(
      0.04
    );
  });

  it('bright keeps its rising triad notes and timing', () => {
    const schedules = getNotificationSoundSchedules('bright', 1);
    expect(schedules).toHaveLength(3);
    expect(schedules[0]).toMatchObject({
      frequency: 784,
      startTime: 0,
      duration: 0.1,
      type: 'triangle',
    });
    expect(schedules[1]).toMatchObject({
      frequency: 988,
      startTime: 0.11,
      duration: 0.1,
      type: 'triangle',
    });
    expect(schedules[2]).toMatchObject({
      frequency: 1175,
      startTime: 0.22,
      duration: 0.15,
      type: 'triangle',
    });
  });

  it('urgent plays two rising fifths with a 60 ms gap between the pairs', () => {
    const schedules = getNotificationSoundSchedules('urgent', 1);
    expect(schedules).toHaveLength(4);
    expect(schedules.map((tone) => tone.frequency)).toEqual([784, 1175, 784, 1175]);
    for (const tone of schedules) {
      expect(tone.duration).toBe(0.09);
      expect(tone.type).toBe('triangle');
    }
    const starts = schedules.map((tone) => tone.startTime);
    [0, 0.13, 0.28, 0.41].forEach((expected, index) => {
      expect(starts[index]).toBeCloseTo(expected);
    });
    const last = schedules[schedules.length - 1];
    expect(last.startTime + last.duration).toBeCloseTo(0.5);
  });

  it('alarm repeats the three-beat B5-D6-B5 motif in three 360 ms cycles with 60 ms gaps', () => {
    const schedules = getNotificationSoundSchedules('alarm', 1);
    expect(schedules).toHaveLength(9);
    expect(schedules.map((tone) => tone.frequency)).toEqual([
      988, 1175, 988, 988, 1175, 988, 988, 1175, 988,
    ]);
    for (const tone of schedules) {
      expect(tone.duration).toBe(0.06);
      expect(tone.type).toBe('triangle');
    }
    const starts = schedules.map((tone) => tone.startTime);
    [0, 0.12, 0.24, 0.36, 0.48, 0.6, 0.72, 0.84, 0.96].forEach((expected, index) => {
      expect(starts[index]).toBeCloseTo(expected);
    });
    for (let index = 1; index < schedules.length; index += 1) {
      const previous = schedules[index - 1];
      const gap = schedules[index].startTime - (previous.startTime + previous.duration);
      expect(gap).toBeCloseTo(0.06);
    }
    const last = schedules[schedules.length - 1];
    expect(last.startTime + last.duration).toBeCloseTo(1.02);
  });

  it('keeps every consecutive tone gap at or above its profile floor', () => {
    for (const profile of PROFILES) {
      const schedules = getNotificationSoundSchedules(profile, 1);
      for (let index = 1; index < schedules.length; index += 1) {
        const previous = schedules[index - 1];
        const gapMs =
          (schedules[index].startTime - (previous.startTime + previous.duration)) * 1000;
        expect(Math.round(gapMs), `${profile} gap ${index}`).toBeGreaterThanOrEqual(
          MINIMUM_TONE_GAP_MS[profile]
        );
      }
    }
  });

  it('equalizes peak loudness across every profile at the same volume', () => {
    for (const volume of [1, 0.75, 0.5]) {
      const reference = getNotificationSoundSchedules('subtle', volume)[0].peakGain;
      for (const profile of PROFILES) {
        const schedules = getNotificationSoundSchedules(profile, volume);
        for (const tone of schedules) {
          expect(tone.peakGain).toBeCloseTo(reference);
        }
      }
    }
  });

  it('maps volume through a perceptual squared curve, not linear gain', () => {
    const full = getNotificationSoundSchedules('standard', 1)[0].peakGain;
    const half = getNotificationSoundSchedules('standard', 0.5)[0].peakGain;
    const low = getNotificationSoundSchedules('standard', 0.2)[0].peakGain;

    expect(half).toBeCloseTo(full * 0.25);
    expect(low).toBeCloseTo(full * 0.04);
    expect(half).toBeLessThan(full * 0.5);
    expect(half).toBeGreaterThan(0);
  });

  it('volume=0 returns zero gain', () => {
    expect(getNotificationSoundSchedules('standard', 0)[0].peakGain).toBe(0);
  });
});

describe('synthesizeNotificationSound', () => {
  it('shapes each tone with attack, hold, and release before stopping', () => {
    const { context, oscillators, gains } = createMockAudio();
    synthesizeNotificationSound(context, 'subtle', 1);

    expect(oscillators).toHaveLength(1);
    expect(gains).toHaveLength(1);

    const osc = oscillators[0];
    const gain = gains[0];
    const peak = getNotificationSoundSchedules('subtle', 1)[0].peakGain;
    const startAt = 10;
    const stopAt = startAt + 0.22;

    expect(osc.type).toBe('triangle');
    expect(osc.frequency.value).toBe(784);
    expect(osc.connect).toHaveBeenCalledWith(gain);
    expect(gain.connect).toHaveBeenCalledWith(context.destination);
    expect(osc.start).toHaveBeenCalledWith(startAt);
    expect(osc.stop).toHaveBeenCalledWith(stopAt);

    expect(gain.gain.setValueAtTime.mock.calls[0]).toEqual([0, startAt]);
    const attackAt = gain.gain.linearRampToValueAtTime.mock.calls[0][1] as number;
    expect(attackAt).toBeCloseTo(startAt + 0.008);
    expect(gain.gain.linearRampToValueAtTime.mock.calls[0][0]).toBeCloseTo(peak);

    const holdPeak = gain.gain.setValueAtTime.mock.calls[1][0] as number;
    const releaseAt = gain.gain.setValueAtTime.mock.calls[1][1] as number;
    expect(holdPeak).toBeCloseTo(peak);
    expect(releaseAt - attackAt).toBeGreaterThan(0.05);
    expect(releaseAt).toBeLessThan(stopAt);

    const [releaseTarget, releaseStart, releaseTimeConstant] = gain.gain.setTargetAtTime.mock
      .calls[0] as [number, number, number];
    expect(releaseTarget).toBe(0);
    expect(releaseStart).toBeCloseTo(releaseAt);
    expect(releaseTimeConstant).toBeGreaterThan(0);
    expect(releaseStart + releaseTimeConstant * 6).toBeLessThan(stopAt);

    expect(context.close).not.toHaveBeenCalled();
  });

  it('routes every tone through the supplied output bus and shapes each envelope', () => {
    const { context, oscillators, gains } = createMockAudio();
    const output = { name: 'master-bus' } as unknown as AudioNode;

    synthesizeNotificationSound(context, 'bright', 1, output);

    expect(oscillators).toHaveLength(3);
    expect(gains).toHaveLength(3);
    for (const gain of gains) {
      expect(gain.connect).toHaveBeenCalledWith(output);
      expect(gain.gain.setValueAtTime).toHaveBeenCalledTimes(2);
      expect(gain.gain.linearRampToValueAtTime).toHaveBeenCalledTimes(1);
      expect(gain.gain.setTargetAtTime).toHaveBeenCalledTimes(1);
    }
    for (const osc of oscillators) {
      expect(osc.type).toBe('triangle');
    }
  });

  it('synthesizes equal peak gain across profiles at the same volume', () => {
    const peaks = PROFILES.map((profile) => {
      const { context, gains } = createMockAudio();
      synthesizeNotificationSound(context, profile, 0.5);
      return gains[0].gain.linearRampToValueAtTime.mock.calls[0][0] as number;
    });
    for (const peak of peaks) {
      expect(peak).toBeGreaterThan(0);
      expect(peak).toBeCloseTo(peaks[0]);
    }
  });

  it('does not synthesize when volume is 0', () => {
    const { context, oscillators, gains } = createMockAudio();

    synthesizeNotificationSound(context, 'standard', 0);

    expect(oscillators).toHaveLength(0);
    expect(gains).toHaveLength(0);
    expect(context.close).not.toHaveBeenCalled();
  });
});
