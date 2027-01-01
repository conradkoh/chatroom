import type { NotificationSoundProfile } from './notificationSoundSettings';

export interface OscillatorSchedule {
  frequency: number;
  startTime: number;
  duration: number;
  type: OscillatorType;
  peakGain: number;
}

interface ToneEnvelope {
  attack: number;
  hold: number;
  release: number;
  releaseStart: number;
  releaseTimeConstant: number;
  stopTime: number;
}

const ENVELOPE_ATTACK_SECONDS = 0.008;
const ENVELOPE_RELEASE_FRACTION = 0.3;
const ENVELOPE_RELEASE_MAX_SECONDS = 0.08;
const ENVELOPE_SILENCE_GAP_SECONDS = 0.004;
const RELEASE_TIME_CONSTANTS = 6;

export function getNotificationSoundSchedules(
  profile: NotificationSoundProfile,
  volume: number
): OscillatorSchedule[] {
  const v = Math.min(1, Math.max(0, volume));
  switch (profile) {
    case 'subtle':
      return [{ frequency: 440, startTime: 0, duration: 0.18, type: 'sine', peakGain: v * 0.35 }];
    case 'standard':
      return [{ frequency: 880, startTime: 0, duration: 0.25, type: 'sine', peakGain: v * 0.33 }];
    case 'urgent':
      return [
        { frequency: 587, startTime: 0, duration: 0.11, type: 'sine', peakGain: v * 0.4 },
        { frequency: 784, startTime: 0.14, duration: 0.13, type: 'sine', peakGain: v * 0.35 },
      ];
    case 'bright':
      return [
        { frequency: 784, startTime: 0, duration: 0.1, type: 'triangle', peakGain: v * 0.5 },
        { frequency: 988, startTime: 0.11, duration: 0.1, type: 'triangle', peakGain: v * 0.55 },
        { frequency: 1175, startTime: 0.22, duration: 0.15, type: 'triangle', peakGain: v * 0.6 },
      ];
    case 'alarm':
      return [
        { frequency: 880, startTime: 0, duration: 0.07, type: 'square', peakGain: v * 0.45 },
        { frequency: 880, startTime: 0.09, duration: 0.07, type: 'square', peakGain: v * 0.5 },
        { frequency: 1100, startTime: 0.2, duration: 0.08, type: 'square', peakGain: v * 0.55 },
        { frequency: 1100, startTime: 0.3, duration: 0.1, type: 'square', peakGain: v * 0.6 },
      ];
  }
}

function getToneEnvelope(duration: number): ToneEnvelope {
  const attack = Math.min(ENVELOPE_ATTACK_SECONDS, duration * 0.15);
  const release = Math.min(ENVELOPE_RELEASE_MAX_SECONDS, duration * ENVELOPE_RELEASE_FRACTION);
  const silenceGap = Math.min(ENVELOPE_SILENCE_GAP_SECONDS, duration * 0.05);
  const hold = Math.max(0, duration - attack - release - silenceGap);
  const releaseStart = attack + hold;
  return {
    attack,
    hold,
    release,
    releaseStart,
    releaseTimeConstant: release / RELEASE_TIME_CONSTANTS,
    stopTime: duration,
  };
}

export function synthesizeNotificationSound(
  ctx: AudioContext,
  profile: NotificationSoundProfile,
  volume: number
): void {
  const schedules = getNotificationSoundSchedules(profile, volume);
  if (schedules.length === 0 || volume <= 0) return;

  for (const s of schedules) {
    const envelope = getToneEnvelope(s.duration);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t0 = ctx.currentTime + s.startTime;
    const releaseStart = t0 + envelope.releaseStart;

    osc.type = s.type;
    osc.frequency.value = s.frequency;

    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(s.peakGain, t0 + envelope.attack);
    gain.gain.setValueAtTime(s.peakGain, releaseStart);
    gain.gain.setTargetAtTime(0, releaseStart, envelope.releaseTimeConstant);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + envelope.stopTime);
  }
}
