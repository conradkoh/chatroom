import type { NotificationSoundProfile } from './notificationSoundSettings';
import { getNotificationSoundSettings } from './notificationSoundSettings';
import { synthesizeNotificationSound } from './synthesizeNotificationSound';

export interface PlayNotificationSoundOptions {
  /** When true, plays even if the user has muted notification sounds (e.g. test preview). */
  force?: boolean;
  /** Override profile/volume for preview (e.g. while user is editing in dialog). */
  preview?: { profile: NotificationSoundProfile; volume: number };
}

let sharedContext: AudioContext | null = null;
let gestureUnlockAttached = false;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ??
    null
  );
}

function ensureSharedContext(): AudioContext | null {
  if (sharedContext) return sharedContext;
  const AudioContextCtor = getAudioContextConstructor();
  if (!AudioContextCtor) return null;
  try {
    sharedContext = new AudioContextCtor();
    return sharedContext;
  } catch {
    return null;
  }
}

function resumeIfSuspended(ctx: AudioContext): void {
  if (ctx.state !== 'suspended') return;
  void Promise.resolve(ctx.resume()).catch(() => {});
}

function unlockAudioOnFirstGesture(): void {
  const ctx = ensureSharedContext();
  if (ctx) resumeIfSuspended(ctx);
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
  const volume = options?.preview?.volume ?? settings.volume;
  if (volume <= 0) return;

  try {
    const ctx = ensureSharedContext();
    if (!ctx) return;
    resumeIfSuspended(ctx);
    synthesizeNotificationSound(ctx, profile, volume);
  } catch {
    // Audio unavailable in this environment
  }
}
