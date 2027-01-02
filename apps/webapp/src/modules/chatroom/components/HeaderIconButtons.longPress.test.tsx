import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationSoundToggleButton } from './NotificationSoundToggleButton';
import { PrivacyModeToggle } from './PrivacyModeToggle';
import { ChatroomHeaderBackButton, ChatroomHeaderSetupButton } from '../ChatroomDashboard';

import { ThemeToggleButton } from '@/modules/theme/ThemeToggleButton';

vi.mock('@/modules/theme/ThemeProvider', () => ({
  useTheme: () => ({ theme: 'light', setTheme: vi.fn(), isThemeReady: true }),
}));

const SETTINGS_KEY = 'chatroom:notification-sound-settings';

/**
 * Regression evidence for the mobile long-press selection bug.
 *
 * A long press on a header icon button must not start native text selection.
 * The guard is `user-select: none` (`select-none`) plus `-webkit-touch-callout: none`.
 * jsdom cannot run the browser gesture, so the assertion reads the class list.
 */
describe('Header icon buttons keep a long press from starting selection', () => {
  it('guards the sound button', () => {
    render(<NotificationSoundToggleButton />);
    const button = screen.getByTestId('notification-sound-toggle');
    expect(button).toHaveClass('select-none');
    expect(button).toHaveClass('[-webkit-touch-callout:none]');
  });

  it('guards the privacy button', () => {
    render(<PrivacyModeToggle privacyModeActive={false} onToggle={vi.fn()} />);
    const button = screen.getByTestId('privacy-mode-toggle');
    expect(button).toHaveClass('select-none');
    expect(button).toHaveClass('[-webkit-touch-callout:none]');
  });

  it('guards the theme button', () => {
    render(<ThemeToggleButton />);
    expect(screen.getByRole('button')).toHaveClass('select-none');
    expect(screen.getByRole('button')).toHaveClass('[-webkit-touch-callout:none]');
  });

  it('guards the back button', () => {
    render(<ChatroomHeaderBackButton onBack={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Back to chatroom list' });
    expect(button).toHaveClass('select-none');
    expect(button).toHaveClass('[-webkit-touch-callout:none]');
  });

  it('guards the setup button and keeps its warning colors', () => {
    render(<ChatroomHeaderSetupButton onClick={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Open setup' });
    expect(button).toHaveClass('select-none');
    expect(button).toHaveClass('[-webkit-touch-callout:none]');
    expect(button).toHaveClass('bg-chatroom-status-warning/15');
    expect(button).toHaveClass('text-chatroom-status-warning');
    expect(button).not.toHaveClass('hover:text-chatroom-text-primary');
  });
});

describe('Sound button long press', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens the context menu and does not toggle mute on the release click', () => {
    vi.useFakeTimers();
    render(<NotificationSoundToggleButton />);
    const button = screen.getByTestId('notification-sound-toggle');

    act(() => {
      fireEvent.touchStart(button, { touches: [{ clientX: 10, clientY: 10 }] });
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('notification-sound-open-settings')).toHaveTextContent(
      'Sound settings'
    );

    act(() => {
      fireEvent.touchEnd(button);
      fireEvent.click(button);
    });

    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it('still toggles mute and persists it on a short tap', () => {
    render(<NotificationSoundToggleButton />);
    const button = screen.getByTestId('notification-sound-toggle');

    fireEvent.touchStart(button, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchEnd(button);
    fireEvent.click(button);

    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).muted).toBe(true);
    expect(screen.queryByTestId('notification-sound-open-settings')).not.toBeInTheDocument();
  });

  it('still opens the menu on right click without toggling mute', () => {
    render(<NotificationSoundToggleButton />);
    const button = screen.getByTestId('notification-sound-toggle');

    fireEvent.contextMenu(button);

    expect(screen.getByTestId('notification-sound-open-settings')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it('still opens the menu for a keyboard contextmenu event on the focused trigger', () => {
    render(<NotificationSoundToggleButton />);
    const button = screen.getByTestId('notification-sound-toggle');

    button.focus();
    // Browsers dispatch contextmenu for the Menu key and Shift+F10.
    fireEvent.contextMenu(button, { button: -1 });

    expect(screen.getByTestId('notification-sound-open-settings')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });
});
