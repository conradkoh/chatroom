import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { PrivacyModeProvider, usePrivacyMode, usePrivacyModeActive } from './PrivacyModeContext';

const STORAGE_KEY = 'chatroom:privacy-mode';

function PrivacyModeProbe() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return (
    <button
      type="button"
      data-testid="privacy-mode-probe"
      data-active={String(privacyModeActive)}
      onClick={togglePrivacyMode}
    >
      Toggle privacy mode
    </button>
  );
}

function renderView() {
  return render(
    <PrivacyModeProvider>
      <PrivacyModeProbe />
    </PrivacyModeProvider>
  );
}

function ActiveProbe() {
  return <span data-testid="privacy-mode-active-probe">{String(usePrivacyModeActive())}</span>;
}

function probeActive() {
  return screen.getByTestId('privacy-mode-probe').getAttribute('data-active');
}

function toggle() {
  fireEvent.click(screen.getByTestId('privacy-mode-probe'));
}

beforeEach(() => {
  localStorage.clear();
});

describe('usePrivacyModeActive', () => {
  it('reads privacy mode off when no provider wraps the reader', () => {
    render(<ActiveProbe />);
    expect(screen.getByTestId('privacy-mode-active-probe')).toHaveTextContent('false');
  });

  it('reads the provider preference', () => {
    render(
      <PrivacyModeProvider>
        <PrivacyModeProbe />
        <ActiveProbe />
      </PrivacyModeProvider>
    );
    expect(screen.getByTestId('privacy-mode-active-probe')).toHaveTextContent('true');

    toggle();
    expect(screen.getByTestId('privacy-mode-active-probe')).toHaveTextContent('false');
  });
});

describe('PrivacyModeProvider persistence', () => {
  it('starts with privacy mode on when storage is empty', () => {
    renderView();
    expect(probeActive()).toBe('true');
  });

  it('reads an off preference from storage', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(false));
    renderView();
    expect(probeActive()).toBe('false');
  });

  it('writes the preference to one storage key on toggle', () => {
    renderView();

    toggle();
    expect(probeActive()).toBe('false');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('false');

    toggle();
    expect(probeActive()).toBe('true');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true');
    expect(localStorage.length).toBe(1);
  });

  it('keeps an off preference after a reload', () => {
    const { unmount } = renderView();
    toggle();
    unmount();

    renderView();
    expect(probeActive()).toBe('false');
  });

  it('keeps an on preference after a reload', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(false));
    const { unmount } = renderView();
    toggle();
    unmount();

    renderView();
    expect(probeActive()).toBe('true');
  });

  it('falls back to on when the stored value is invalid', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify('off'));
    renderView();
    expect(probeActive()).toBe('true');
  });

  it('keeps the view working when storage reads and writes throw', () => {
    const originalGetItem = Storage.prototype.getItem;
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.getItem = () => {
      throw new Error('storage disabled');
    };
    Storage.prototype.setItem = () => {
      throw new Error('storage disabled');
    };

    try {
      renderView();
      expect(probeActive()).toBe('true');

      toggle();
      expect(probeActive()).toBe('false');
    } finally {
      Storage.prototype.getItem = originalGetItem;
      Storage.prototype.setItem = originalSetItem;
    }
  });
});
