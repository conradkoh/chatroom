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
  releaseStart: number;
  releaseTimeConstant: number;
  stopTime: number;
}

const ENVELOPE_ATTACK_SECONDS = 0.008;
const ENVELOPE_RELEASE_FRACTION = 0.3;
const ENVELOPE_RELEASE_MAX_SECONDS = 0.08;
const ENVELOPE_SILENCE_GAP_SECONDS = 0.004;
const RELEASE_TIME_CONSTANTS = 6;

const G5 = 784;
const B5 = 988;
const D6 = 1175;

const PROFILE_PEAK_GAIN = 0.5;

function volumeToGain(volume: number): number {
  const v = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0));
  return v * v;
}

export function getNotificationSoundSchedules(
  profile: NotificationSoundProfile,
  volume: number
): OscillatorSchedule[] {
  const peakGain = PROFILE_PEAK_GAIN * volumeToGain(volume);
  const tone = (frequency: number, startTime: number, duration: number): OscillatorSchedule => ({
    frequency,
    startTime,
    duration,
    type: 'triangle',
    peakGain,
  });

  switch (profile) {
    case 'subtle':
      return [tone(G5, 0, 0.22)];
    case 'standard':
      return [tone(G5, 0, 0.13), tone(D6, 0.17, 0.13)];
    case 'bright':
      return [tone(G5, 0, 0.1), tone(B5, 0.11, 0.1), tone(D6, 0.22, 0.15)];
    case 'urgent':
      return [tone(G5, 0, 0.09), tone(D6, 0.13, 0.09), tone(G5, 0.28, 0.09), tone(D6, 0.41, 0.09)];
    case 'alarm': {
      // Three cycles of B5-D6-B5. Every gap, including the gap between cycles, lasts 60 ms.
      const noteDuration = 0.06;
      const gap = 0.06;
      const step = noteDuration + gap;
      const cycle = step * 3;
      return [0, 1, 2].flatMap((cycleIndex) =>
        [B5, D6, B5].map((frequency, noteIndex) =>
          tone(frequency, cycleIndex * cycle + noteIndex * step, noteDuration)
        )
      );
    }
  }
}

function getToneEnvelope(duration: number): ToneEnvelope {
  const attack = Math.min(ENVELOPE_ATTACK_SECONDS, duration * 0.15);
  const release = Math.min(ENVELOPE_RELEASE_MAX_SECONDS, duration * ENVELOPE_RELEASE_FRACTION);
  const silenceGap = Math.min(ENVELOPE_SILENCE_GAP_SECONDS, duration * 0.05);
  const hold = Math.max(0, duration - attack - release - silenceGap);
  return {
    attack,
    releaseStart: attack + hold,
    releaseTimeConstant: release / RELEASE_TIME_CONSTANTS,
    stopTime: duration,
  };
}

export function synthesizeNotificationSound(
  ctx: AudioContext,
  profile: NotificationSoundProfile,
  volume: number,
  output: AudioNode = ctx.destination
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
    gain.connect(output);
    osc.start(t0);
    osc.stop(t0 + envelope.stopTime);
  }
}
