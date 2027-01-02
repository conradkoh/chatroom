const STORAGE_KEY = 'chatroom:notification-sound-settings';
const LEGACY_MUTE_KEY = 'chatroom:notification-sound-muted';

const PROFILES = ['subtle', 'standard', 'urgent', 'bright', 'alarm'] as const;

export type NotificationSoundProfile = (typeof PROFILES)[number];

export interface NotificationSoundSettings {
  muted: boolean;
  profile: NotificationSoundProfile;
  /** 0..1 */
  volume: number;
}

export const DEFAULT_NOTIFICATION_SOUND_SETTINGS: NotificationSoundSettings = {
  muted: false,
  profile: 'standard',
  volume: 0.75,
};

export const NOTIFICATION_SOUND_PROFILE_OPTIONS: {
  id: NotificationSoundProfile;
  label: string;
  description: string;
}[] = [
  { id: 'subtle', label: 'Subtle', description: 'Soft bell note — minimal interruption' },
  { id: 'standard', label: 'Standard', description: 'Rising fifth — balanced everyday attention' },
  { id: 'urgent', label: 'Urgent', description: 'Double rising fifth — high attention' },
  { id: 'bright', label: 'Bright', description: 'Triple ascending chime — clear and lively' },
  { id: 'alarm', label: 'Alarm', description: 'Repeating three-beat motif — maximum attention' },
];

function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume;
  return Math.min(1, Math.max(0, v));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNotificationSoundProfile(value: unknown): value is NotificationSoundProfile {
  return PROFILES.some((profile) => profile === value);
}

function parseSettings(raw: string | null): NotificationSoundSettings {
  if (raw === null) return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  }
  if (!isRecord(parsed)) return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  return {
    muted: parsed.muted === true,
    profile: isNotificationSoundProfile(parsed.profile)
      ? parsed.profile
      : DEFAULT_NOTIFICATION_SOUND_SETTINGS.profile,
    volume:
      typeof parsed.volume === 'number'
        ? clampVolume(parsed.volume)
        : DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume,
  };
}

export function getNotificationSoundSettings(): NotificationSoundSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) return parseSettings(raw);

    const legacy = localStorage.getItem(LEGACY_MUTE_KEY);
    if (legacy !== null) {
      const muted = JSON.parse(legacy) === true;
      const migrated = { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS, muted };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  } catch {
    return { ...DEFAULT_NOTIFICATION_SOUND_SETTINGS };
  }
}

export function setNotificationSoundSettings(
  patch: Partial<NotificationSoundSettings>
): NotificationSoundSettings {
  const current = getNotificationSoundSettings();
  const next = {
    ...current,
    ...patch,
    volume: patch.volume !== undefined ? clampVolume(patch.volume) : current.volume,
  };
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}
