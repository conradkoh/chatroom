import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationSoundSettingsDialog } from './NotificationSoundSettingsDialog';

const SETTINGS_KEY = 'chatroom:notification-sound-settings';
const VOLUME_PREVIEW_DEBOUNCE_MS = 200;

interface RecordedTone {
  oscillator: { type: OscillatorType; frequency: { value: number } };
  peakGain: number;
}

let tones: RecordedTone[] = [];

function toneFrequencies(): number[] {
  return tones.map((tone) => tone.oscillator.frequency.value);
}

class StubAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {});
  close = vi.fn();

  createOscillator() {
    const oscillator = {
      type: 'sine' as OscillatorType,
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    tones.push({ oscillator, peakGain: 0 });
    return oscillator;
  }

  createGain() {
    const tone = tones[tones.length - 1];
    return {
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn((value: number) => {
          if (tone) tone.peakGain = value;
        }),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}

let originalAudioContext: PropertyDescriptor | undefined;

beforeEach(() => {
  tones = [];
  localStorage.clear();
  vi.useRealTimers();
  originalAudioContext = Object.getOwnPropertyDescriptor(window, 'AudioContext');
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: StubAudioContext,
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalAudioContext) {
    Object.defineProperty(window, 'AudioContext', originalAudioContext);
  } else {
    delete (window as { AudioContext?: unknown }).AudioContext;
  }
});

describe('NotificationSoundSettingsDialog', () => {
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

  it('profile change plays the new profile immediately at the current volume', () => {
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByTestId('notification-sound-profile-urgent'));

    expect(toneFrequencies()).toEqual([784, 1175, 784, 1175]);
    // 0.5 peak * 0.75 squared.
    expect(tones[0].peakGain).toBeCloseTo(0.28125);
  });

  it('volume slider change plays one preview after the debounce settles', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.change(slider, { target: { value: '30' } });

    expect(tones).toHaveLength(0);
    vi.advanceTimersByTime(VOLUME_PREVIEW_DEBOUNCE_MS - 1);
    expect(tones).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(toneFrequencies()).toEqual([784, 1175]);
    // 0.5 peak * 0.30 squared.
    expect(tones[0].peakGain).toBeCloseTo(0.045);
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
    expect(tones).toHaveLength(0);
    vi.advanceTimersByTime(1);

    expect(toneFrequencies()).toEqual([784, 1175]);
    // 0.5 peak * 0.60 squared.
    expect(tones[0].peakGain).toBeCloseTo(0.18);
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
    expect(tones).toHaveLength(0);

    fireEvent.pointerUp(slider);
    vi.advanceTimersByTime(VOLUME_PREVIEW_DEBOUNCE_MS - 1);
    expect(tones).toHaveLength(0);
    vi.advanceTimersByTime(1);

    expect(toneFrequencies()).toEqual([784, 1175]);
    // 0.5 peak * 0.50 squared.
    expect(tones[0].peakGain).toBeCloseTo(0.125);
  });

  it('profile selection previews once immediately and cancels a pending volume preview', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.change(slider, { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('notification-sound-profile-urgent'));

    expect(toneFrequencies()).toEqual([784, 1175, 784, 1175]);
    expect(tones[0].peakGain).toBeCloseTo(0.045);

    vi.advanceTimersByTime(500);
    expect(tones).toHaveLength(4);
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

    expect(tones).toHaveLength(0);
  });

  it('cancels a pending volume preview when the dialog unmounts', () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />
    );
    fireEvent.change(screen.getByTestId('notification-sound-volume-slider'), {
      target: { value: '30' },
    });

    unmount();
    vi.advanceTimersByTime(500);

    expect(tones).toHaveLength(0);
  });

  it('reset cancels a pending volume preview and previews the defaults once', () => {
    vi.useFakeTimers();
    render(<NotificationSoundSettingsDialog open={true} onOpenChange={() => {}} />);
    const slider = screen.getByTestId('notification-sound-volume-slider');

    fireEvent.change(slider, { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('notification-sound-settings-reset'));

    expect(toneFrequencies()).toEqual([784, 1175]);
    // 0.5 peak * 0.75 squared.
    expect(tones[0].peakGain).toBeCloseTo(0.28125);

    vi.advanceTimersByTime(500);
    expect(tones).toHaveLength(2);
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
