'use client';

import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  DEFAULT_NOTIFICATION_SOUND_SETTINGS,
  NOTIFICATION_SOUND_PROFILE_OPTIONS,
  type NotificationSoundProfile,
  getNotificationSoundSettings,
  setNotificationSoundSettings,
} from '../utils/notificationSoundSettings';
import {
  playNotificationSound,
  type NotificationSoundPreview,
} from '../utils/playNotificationSound';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export interface NotificationSoundSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const DIALOG_BODY_MIN_HEIGHT_CLASS = 'min-h-[260px]';
const VOLUME_PREVIEW_DEBOUNCE_MS = 200;

export function NotificationSoundSettingsDialog({
  open,
  onOpenChange,
}: NotificationSoundSettingsDialogProps) {
  const [profile, setProfile] = useState<NotificationSoundProfile>(
    DEFAULT_NOTIFICATION_SOUND_SETTINGS.profile
  );
  const [volume, setVolume] = useState(DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume);
  const [isHydrated, setIsHydrated] = useState(false);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDraggingVolumeRef = useRef(false);
  const latestPreviewRef = useRef<NotificationSoundPreview>({
    profile: DEFAULT_NOTIFICATION_SOUND_SETTINGS.profile,
    volume: DEFAULT_NOTIFICATION_SOUND_SETTINGS.volume,
  });

  const cancelPendingPreview = useCallback(() => {
    if (previewTimerRef.current !== null) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => cancelPendingPreview();
  }, [cancelPendingPreview]);

  const scheduleVolumePreview = useCallback(() => {
    if (isDraggingVolumeRef.current) return;
    cancelPendingPreview();
    previewTimerRef.current = setTimeout(() => {
      previewTimerRef.current = null;
      playNotificationSound({ force: true, preview: latestPreviewRef.current });
    }, VOLUME_PREVIEW_DEBOUNCE_MS);
  }, [cancelPendingPreview]);

  useLayoutEffect(() => {
    if (!open) {
      setIsHydrated(false);
      isDraggingVolumeRef.current = false;
      cancelPendingPreview();
      return;
    }
    const s = getNotificationSoundSettings();
    setProfile(s.profile);
    setVolume(s.volume);
    latestPreviewRef.current = { profile: s.profile, volume: s.volume };
    setIsHydrated(true);
  }, [open, cancelPendingPreview]);

  const handleProfileChange = (next: NotificationSoundProfile) => {
    cancelPendingPreview();
    isDraggingVolumeRef.current = false;
    setProfile(next);
    setNotificationSoundSettings({ profile: next, volume });
    latestPreviewRef.current = { profile: next, volume };
    playNotificationSound({ force: true, preview: { profile: next, volume } });
  };

  const handleVolumeChange = (pct: number) => {
    if (!Number.isFinite(pct)) return;
    const nextVolume = Math.min(1, Math.max(0, pct / 100));
    setVolume(nextVolume);
    setNotificationSoundSettings({ profile, volume: nextVolume });
    latestPreviewRef.current = { profile, volume: nextVolume };
    scheduleVolumePreview();
  };

  const handleVolumePointerDown = () => {
    isDraggingVolumeRef.current = true;
    cancelPendingPreview();
  };

  const handleVolumeRelease = () => {
    if (!isDraggingVolumeRef.current) return;
    isDraggingVolumeRef.current = false;
    scheduleVolumePreview();
  };

  const handleReset = () => {
    cancelPendingPreview();
    isDraggingVolumeRef.current = false;
    const defaults = DEFAULT_NOTIFICATION_SOUND_SETTINGS;
    setProfile(defaults.profile);
    setVolume(defaults.volume);
    setNotificationSoundSettings({ profile: defaults.profile, volume: defaults.volume });
    latestPreviewRef.current = { profile: defaults.profile, volume: defaults.volume };
    playNotificationSound({
      force: true,
      preview: { profile: defaults.profile, volume: defaults.volume },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        floating
        className="sm:max-w-md"
        data-testid="notification-sound-settings-dialog"
      >
        <DialogHeader>
          <DialogTitle>Notification sound</DialogTitle>
          <DialogDescription>
            Choose how loudly you&apos;re notified when an agent hands off to you.
          </DialogDescription>
        </DialogHeader>

        {!isHydrated ? (
          <div
            className={`flex flex-col items-center justify-center gap-2 py-2 ${DIALOG_BODY_MIN_HEIGHT_CLASS}`}
            data-testid="notification-sound-settings-loading"
            aria-busy="true"
            aria-live="polite"
          >
            <Loader2 className="h-5 w-5 animate-spin text-chatroom-text-muted" />
            <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
              Loading settings...
            </span>
          </div>
        ) : (
          <div className={`flex flex-col gap-4 py-2 ${DIALOG_BODY_MIN_HEIGHT_CLASS}`}>
            {/* Profile radios */}
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium text-chatroom-text-primary mb-1">
                Sound profile
              </legend>
              {NOTIFICATION_SOUND_PROFILE_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className="flex items-start gap-3 cursor-pointer"
                  data-testid={`notification-sound-profile-${opt.id}`}
                >
                  <input
                    type="radio"
                    name="notification-sound-profile"
                    value={opt.id}
                    checked={profile === opt.id}
                    onChange={() => handleProfileChange(opt.id)}
                    className="mt-1 accent-chatroom-status-info"
                  />
                  <div className="flex flex-col">
                    <span className="text-sm font-medium text-chatroom-text-primary">
                      {opt.label}
                    </span>
                    <span className="text-xs text-chatroom-text-muted">{opt.description}</span>
                  </div>
                </label>
              ))}
            </fieldset>

            {/* Volume */}
            <div className="flex flex-col gap-1">
              <label
                htmlFor="notification-sound-volume"
                className="text-sm font-medium text-chatroom-text-primary"
              >
                Volume: {Math.round(volume * 100)}%
              </label>
              <input
                id="notification-sound-volume"
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(volume * 100)}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                onPointerDown={handleVolumePointerDown}
                onPointerUp={handleVolumeRelease}
                onPointerCancel={handleVolumeRelease}
                onBlur={handleVolumeRelease}
                className="w-full accent-chatroom-status-info"
                data-testid="notification-sound-volume-slider"
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <button
            type="button"
            disabled={!isHydrated}
            onClick={handleReset}
            data-testid="notification-sound-settings-reset"
            className="px-4 py-2 text-sm font-medium rounded-none border-2 border-chatroom-border-strong text-chatroom-text-primary bg-chatroom-bg-secondary hover:bg-chatroom-bg-hover transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Reset to defaults
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
