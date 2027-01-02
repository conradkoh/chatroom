import type { NotificationSoundSettings } from './notificationSoundSettings';
import { getNotificationSoundSettings } from './notificationSoundSettings';
import { synthesizeNotificationSound } from './synthesizeNotificationSound';

export type NotificationSoundPreview = Pick<NotificationSoundSettings, 'profile' | 'volume'>;

export interface PlayNotificationSoundOptions {
  /** When true, plays even if the user has muted notification sounds (e.g. test preview). */
  force?: boolean;
  /** Override profile/volume for preview (e.g. while user is editing in dialog). */
  preview?: NotificationSoundPreview;
}

interface SharedAudio {
  context: AudioContext;
  masterGain: GainNode;
}

const MASTER_GAIN = 0.8;
const MIN_SOUND_INTERVAL_MS = 750;

let sharedAudio: SharedAudio | null = null;
let lastPlayedAt: number | null = null;
let gestureUnlockAttached = false;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ??
    null
  );
}

function ensureSharedAudio(): SharedAudio | null {
  if (sharedAudio) return sharedAudio;
  const AudioContextCtor = getAudioContextConstructor();
  if (!AudioContextCtor) return null;
  try {
    const context = new AudioContextCtor();
    const masterGain = context.createGain();
    masterGain.gain.value = MASTER_GAIN;
    masterGain.connect(context.destination);
    sharedAudio = { context, masterGain };
    return sharedAudio;
  } catch {
    return null;
  }
}

function resumeIfSuspended(ctx: AudioContext): void {
  if (ctx.state !== 'suspended') return;
  void Promise.resolve(ctx.resume()).catch(() => {});
}

function unlockAudioOnFirstGesture(): void {
  const audio = ensureSharedAudio();
  if (audio) resumeIfSuspended(audio.context);
}

function attachGestureUnlock(): void {
  if (typeof window === 'undefined' || gestureUnlockAttached) return;
  gestureUnlockAttached = true;
  const onFirstGesture = () => {
    window.removeEventListener('pointerdown', onFirstGesture, true);
    window.removeEventListener('keydown', onFirstGesture, true);
    gestureUnlockAttached = false;
    unlockAudioOnFirstGesture();
  };
  window.addEventListener('pointerdown', onFirstGesture, true);
  window.addEventListener('keydown', onFirstGesture, true);
}

attachGestureUnlock();

export function playNotificationSound(options?: PlayNotificationSoundOptions): void {
  if (typeof window === 'undefined') return;
  const settings = getNotificationSoundSettings();
  if (!options?.force && settings.muted) return;

  const profile = options?.preview?.profile ?? settings.profile;
  const requestedVolume = options?.preview?.volume ?? settings.volume;
  if (!Number.isFinite(requestedVolume)) return;
  const volume = Math.min(1, Math.max(0, requestedVolume));
  if (volume <= 0) return;

  const isPreview = options?.preview !== undefined;
  const now = Date.now();
  const elapsed = lastPlayedAt === null ? Infinity : now - lastPlayedAt;
  if (!isPreview && elapsed >= 0 && elapsed < MIN_SOUND_INTERVAL_MS) {
    return;
  }

  try {
    const audio = ensureSharedAudio();
    if (!audio) return;
    resumeIfSuspended(audio.context);
    synthesizeNotificationSound(audio.context, profile, volume, audio.masterGain);
    if (!isPreview) lastPlayedAt = now;
  } catch {
    // Audio unavailable in this environment
  }
}
