import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationSoundSettingsDialog } from './NotificationSoundSettingsDialog';
import { playNotificationSound } from '../utils/playNotificationSound';

vi.mock('../utils/playNotificationSound', () => ({
  playNotificationSound: vi.fn(),
}));

const SETTINGS_KEY = 'chatroom:notification-sound-settings';
const VOLUME_PREVIEW_DEBOUNCE_MS = 200;

describe('NotificationSoundSettingsDialog', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(playNotificationSound).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders dialog content when open', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    expect(screen.getByTestId('notification-sound-settings-dialog')).toBeInTheDocument();
    expect(screen.getByText('Notification sound')).toBeInTheDocument();
  });

  it('shows profile options', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    expect(screen.getByTestId('notification-sound-profile-subtle')).toBeInTheDocument();
    expect(screen.getByTestId('notification-sound-profile-standard')).toBeInTheDocument();
    expect(screen.getByTestId('notification-sound-profile-urgent')).toBeInTheDocument();
    expect(screen.getByTestId('notification-sound-profile-bright')).toBeInTheDocument();
    expect(screen.getByTestId('notification-sound-profile-alarm')).toBeInTheDocument();
  });

  it('selecting urgent profile persists immediately', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByTestId('notification-sound-profile-urgent'));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).profile).toBe('urgent');
  });

  it('volume slider persists immediately', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');
    fireEvent.change(slider, { target: { value: '50' } });
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).volume).toBe(0.5);
  });

  it('reset restores default profile and volume', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByTestId('notification-sound-profile-urgent'));
    const slider = screen.getByTestId('notification-sound-volume-slider');
    fireEvent.change(slider, { target: { value: '40' } });
    fireEvent.click(screen.getByTestId('notification-sound-settings-reset'));
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY)!);
    expect(stored.profile).toBe('standard');
    expect(stored.volume).toBe(0.75);
  });

  it('profile change plays preview sound immediately with the new profile', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByTestId('notification-sound-profile-urgent'));
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    expect(playNotificationSound).toHaveBeenCalledWith({
      force: true,
      preview: { profile: 'urgent', volume: 0.75 },
    });
  });

  it('volume slider change plays one preview after the debounce settles', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.change(slider, { target: { value: '30' } });

    expect(playNotificationSound).not.toHaveBeenCalled();
    vi.advanceTimersByTime(VOLUME_PREVIEW_DEBOUNCE_MS - 1);
    expect(playNotificationSound).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    expect(playNotificationSound).toHaveBeenCalledWith({
      force: true,
      preview: { profile: 'standard', volume: 0.3 },
    });
  });

  it('rapid slider changes collapse into one preview at the last value', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.change(slider, { target: { value: '20' } });
    fireEvent.change(slider, { target: { value: '40' } });
    vi.advanceTimersByTime(150);
    fireEvent.change(slider, { target: { value: '60' } });
    vi.advanceTimersByTime(VOLUME_PREVIEW_DEBOUNCE_MS - 1);
    expect(playNotificationSound).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    expect(playNotificationSound).toHaveBeenCalledWith({
      force: true,
      preview: { profile: 'standard', volume: 0.6 },
    });
  });

  it('does not preview while dragging the slider', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: '30' } });
    fireEvent.change(slider, { target: { value: '50' } });
    vi.advanceTimersByTime(500);

    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).volume).toBe(0.5);
    expect(playNotificationSound).not.toHaveBeenCalled();

    fireEvent.pointerUp(slider);
    vi.advanceTimersByTime(VOLUME_PREVIEW_DEBOUNCE_MS - 1);
    expect(playNotificationSound).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    expect(playNotificationSound).toHaveBeenCalledWith({
      force: true,
      preview: { profile: 'standard', volume: 0.5 },
    });
  });

  it('profile selection previews once immediately and cancels a pending volume preview', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.change(slider, { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('notification-sound-profile-urgent'));

    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    expect(playNotificationSound).toHaveBeenCalledWith({
      force: true,
      preview: { profile: 'urgent', volume: 0.3 },
    });

    vi.advanceTimersByTime(500);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending volume preview when the dialog closes', () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />
    );
    fireEvent.change(screen.getByTestId('notification-sound-volume-slider'), {
      target: { value: '30' },
    });

    rerender(<NotificationSoundSettingsDialog open={false} onOpenChange={() => {}} />);
    vi.advanceTimersByTime(500);

    expect(playNotificationSound).not.toHaveBeenCalled();
  });

  it('hydrates profile and volume from localStorage without showing defaults', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ muted: false, profile: 'urgent', volume: 0.4 })
    );
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const urgentRadio = screen.getByRole('radio', { name: /urgent/i });
    expect(urgentRadio).toBeChecked();
    expect(screen.getByText('Volume: 40%')).toBeInTheDocument();
  });
});
